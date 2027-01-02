import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { heldUrl } from '@/lib/libraryApi';
import { fetchResource } from '@/lib/resourceCache';
import { canSave } from '@/lib/savedSongs';

/*
 * Which songs are in a playlist of one's own, for the sign next to them. bside does not know this
 * itself like Liked Songs, Spotify is asked, so only songs that are on the screen and not in Liked
 * Songs are looked up.
 */

/** Songs asked for in one request. Spotify answers for as many at once. */
const MOST_AT_ONCE = 100;
/** Rows that only fly past while somebody scrolls are gone by then. */
const GATHER_MS = 150;
/** Songs can be put into playlists in Spotify too. The server remembers its answers longer. */
const ASK_AGAIN_MS = 60_000;
/** That look leaves out the songs that came and were asked about since half of the time. */
const JUST_NOW_MS = ASK_AGAIN_MS / 2;
/**
 * Songs that are remembered, about 3 MB. It is twice the longest playlist Spotify allows, and a page
 * only asks for the rows that are on the screen.
 */
export const HELD_SONGS_LIMIT = 20_000;
/** Nobody waits longer than this for something they pressed. */
const PATIENCE_MS = 2000;

interface Known {
  /** Null after a change that nobody has asked about yet. */
  isHeld: boolean | null;
  at: number;
  /** Taken out of a list, and nobody has said since whether it is still in another one. */
  isInDoubt?: boolean;
}

/** What was used longest ago comes first. */
const known = new Map<string, Known>();
/** How many places show a song and want to know about it. */
const watched = new Map<string, number>();
const listenersByUri = new Map<string, Set<() => void>>();
const NOOP_SUBSCRIBE = () => () => {};
let waiting = new Set<string>();
let gathering: ReturnType<typeof setTimeout> | null = null;
/** One request at a time. When Spotify is slow, they would take all the connections of the browser. */
let isAsking = false;
let again: ReturnType<typeof setInterval> | null = null;
/** Changes with the account. Answers about the one before do not count. */
let generation = 0;

function notifyUris(uris: Iterable<string>): void {
  const notified = new Set<() => void>();
  for (const uri of uris) {
    const bucket = listenersByUri.get(uri);
    if (!bucket) continue;
    for (const listener of [...bucket]) {
      if (notified.has(listener)) continue;
      notified.add(listener);
      listener();
    }
  }
}

function notifyAll(): void {
  const notified = new Set<() => void>();
  for (const bucket of listenersByUri.values()) {
    for (const listener of [...bucket]) {
      if (notified.has(listener)) continue;
      notified.add(listener);
      listener();
    }
  }
}

function remember(uri: string, now: Known): void {
  known.delete(uri);
  known.set(uri, now);
}

/** Makes room. What is on the screen stays. */
function forgetOldest(): void {
  for (const uri of known.keys()) {
    if (known.size <= HELD_SONGS_LIMIT) return;
    if (!listenersByUri.has(uri)) known.delete(uri);
  }
}

const isHeldAnswer = (value: unknown): value is { held: string[] } =>
  value !== null &&
  typeof value === 'object' &&
  Array.isArray((value as { held?: unknown }).held);

function ask(uris: Iterable<string>): void {
  for (const uri of uris) waiting.add(uri);
  if (waiting.size > 0 && !isAsking) gathering ??= setTimeout(askNow, GATHER_MS);
}

function askNow(): void {
  gathering = null;
  // Songs that left the screen meanwhile are not worth a question.
  waiting = new Set([...waiting].filter((uri) => watched.has(uri)));
  const next = [...waiting].slice(0, MOST_AT_ONCE);
  if (next.length === 0) return;
  for (const uri of next) waiting.delete(uri);
  isAsking = true;
  const askedIn = generation;
  void lookUp(next).finally(() => {
    if (askedIn !== generation) return;
    isAsking = false;
    if (waiting.size > 0) askNow();
  });
}

async function lookUp(uris: readonly string[]): Promise<void> {
  const askedIn = generation;
  const at = Date.now();
  // Without an answer the plus stays a plus. The next look comes by itself.
  const answer = await fetchResource(heldUrl(uris), isHeldAnswer).catch(() => null);
  if (!answer || askedIn !== generation) return;
  const held = new Set(answer.held);
  const changed: string[] = [];
  for (const uri of uris) {
    // Changed while the answer was on its way.
    const previous = known.get(uri);
    if ((previous?.at ?? 0) > at) continue;
    const isHeld = held.has(uri);
    remember(uri, { isHeld, at });
    if (previous?.isHeld !== isHeld) changed.push(uri);
  }
  forgetOldest();
  if (changed.length > 0) notifyUris(changed);
}

/** Whether a song is in a playlist of one's own. Null as long as nobody knows. */
export const heldSong = (uri: string): boolean | null => known.get(uri)?.isHeld ?? null;

/** The same for somebody who does not want to wait for long. Not knowing counts as no. */
export async function findOutHeld(uri: string): Promise<boolean> {
  if (heldSong(uri) === null) {
    const patience = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS));
    await Promise.race([lookUp([uri]), patience]);
  }
  return heldSong(uri) ?? false;
}

/** These songs are in a playlist from now on. */
export function noteHeld(uris: readonly string[]): void {
  const changed: string[] = [];
  const at = Date.now();
  for (const uri of uris) {
    const previous = known.get(uri);
    remember(uri, { isHeld: true, at });
    if (previous?.isHeld !== true) changed.push(uri);
  }
  forgetOldest();
  if (changed.length > 0) notifyUris(changed);
}

/**
 * These songs were taken out of a list, and may still be in another one. The sign stays as it is
 * until the answer.
 */
export function askHeldAgain(uris: Iterable<string>): void {
  const changed = [...uris];
  for (const uri of changed) {
    remember(uri, { isHeld: known.get(uri)?.isHeld ?? null, at: Date.now(), isInDoubt: true });
  }
  forgetOldest();
  ask(changed);
}

/** Any song may be in one list less. */
export const askAllHeldAgain = (): void => {
  for (const uri of [...known.keys()]) if (!watched.has(uri)) known.delete(uri);
  askHeldAgain(watched.keys());
};

/** Forgets everything, e.g. when another account signs in, and asks again for what is shown. */
export function clearHeldSongs(): void {
  generation += 1;
  known.clear();
  if (gathering !== null) clearTimeout(gathering);
  gathering = null;
  isAsking = false;
  waiting.clear();
  notifyAll();
  ask(watched.keys());
}

function isOlderThan(ms: number, uri: string): boolean {
  const last = known.get(uri);
  return !last || last.isHeld === null || Boolean(last.isInDoubt) || Date.now() - last.at > ms;
}

function watch(uri: string): () => void {
  watched.set(uri, (watched.get(uri) ?? 0) + 1);
  if (isOlderThan(ASK_AGAIN_MS, uri)) ask([uri]);
  again ??= setInterval(() => {
    if (document.visibilityState !== 'hidden') {
      ask([...watched.keys()].filter((song) => isOlderThan(JUST_NOW_MS, song)));
    }
  }, ASK_AGAIN_MS);
  return () => {
    const left = watched.get(uri)! - 1;
    if (left > 0) watched.set(uri, left);
    else {
      watched.delete(uri);
      const last = known.get(uri);
      if (last) remember(uri, last);
    }
    if (watched.size > 0 || again === null) return;
    clearInterval(again);
    again = null;
  };
}

function subscribeUri(uri: string, listener: () => void): () => void {
  let bucket = listenersByUri.get(uri);
  if (!bucket) {
    bucket = new Set();
    listenersByUri.set(uri, bucket);
  }
  bucket.add(listener);
  return () => {
    bucket.delete(listener);
    // Unless there are others again since.
    if (bucket.size === 0 && listenersByUri.get(uri) === bucket) listenersByUri.delete(uri);
  };
}

/** Whether a song is in a playlist of one's own. False until that is known. Null asks nothing. */
export function useHeldSong(uri: string | null): boolean {
  const song = canSave(uri) ? uri : null;
  const subscribe = useCallback(
    (listener: () => void) => (song === null ? NOOP_SUBSCRIBE() : subscribeUri(song, listener)),
    [song],
  );
  useEffect(() => (song === null ? undefined : watch(song)), [song]);
  return useSyncExternalStore(
    subscribe,
    useCallback(() => song !== null && heldSong(song) === true, [song]),
  );
}
