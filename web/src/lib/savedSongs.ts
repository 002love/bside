import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { likedUrl } from '@/lib/libraryApi';
import { fetchResource } from '@/lib/resourceCache';

/*
 * Which songs are in Liked Songs, for every place that shows a song. Lists from the library say it
 * themselves; the player, the queue and the history do not know, so they ask here. What is changed
 * in bside shows everywhere at once.
 */

/** Songs asked for in one request. The server takes no more. */
const MOST_AT_ONCE = 200;
/** Lets rows that appear together share one request. */
const GATHER_MS = 30;
/** Songs on the screen are looked up again after this: they can be liked in Spotify too. */
const ASK_AGAIN_MS = 60_000;
/** That look leaves out the songs that came and were asked about since half of the time. */
const JUST_NOW_MS = ASK_AGAIN_MS / 2;
/**
 * Songs that are remembered, about 3 MB. It is twice the longest playlist Spotify allows, and a page
 * only asks for the rows that are on the screen.
 */
export const SAVED_SONGS_LIMIT = 20_000;

interface Known {
  isSaved: boolean;
  /** When it was changed or asked for. */
  at: number;
  /** An explicit removal wins even while the old list is still on screen. */
  edited?: boolean;
}

/** What was used longest ago comes first. */
const known = new Map<string, Known>();
/** Loaded rows of Liked Songs, including those outside the visible part of a long list. */
const likedLists = new Set<ReadonlySet<string>>();
/** Songs with a change on its way to the server, each with the number of its last one. */
const changing = new Map<string, number>();
let changes = 0;
/** How many places show a song and want to know about it. */
const watched = new Map<string, number>();
const listenersByUri = new Map<string, Set<() => void>>();
const NOOP_SUBSCRIBE = () => () => {};
let waiting = new Set<string>();
let gathering: ReturnType<typeof setTimeout> | null = null;
let again: ReturnType<typeof setInterval> | null = null;
/** Changes with the account. Answers about the one before do not count. */
let generation = 0;

/** Whether Spotify can keep it in Liked Songs. Files from a computer and podcasts are not songs. */
export const canSave = (uri: string | null | undefined): uri is string =>
  uri?.startsWith('spotify:track:') ?? false;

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

function inLikedSongs(uri: string): boolean {
  for (const list of likedLists) if (list.has(uri)) return true;
  return false;
}

function remember(uri: string, now: Known): void {
  known.delete(uri);
  known.set(uri, now);
}

/**
 * Makes room. What is on the screen stays, and so does what was changed here: lists from before the
 * change still say otherwise. Songs of an open list stay because nobody would ask for them.
 */
function forgetOldest(): void {
  for (const [uri, { edited }] of known) {
    if (known.size <= SAVED_SONGS_LIMIT) return;
    if (edited || changing.has(uri) || listenersByUri.has(uri) || inLikedSongs(uri)) continue;
    known.delete(uri);
  }
}

/** Share membership with the player and menus. The background sync can lag behind this list. */
export function showLikedSongs(
  songs: readonly ({ uri: string } | null)[],
  isCurrent: boolean,
): () => void {
  const list = new Set<string>();
  const saved = { isSaved: true, at: Date.now() };
  const changed: string[] = [];
  for (const song of songs) {
    if (!song || !canSave(song.uri)) continue;
    list.add(song.uri);
    const previous = known.get(song.uri);
    if (changing.has(song.uri) || (!isCurrent && previous?.edited)) continue;
    if (!previous?.isSaved) changed.push(song.uri);
    remember(song.uri, saved);
  }
  likedLists.add(list);
  forgetOldest();
  if (changed.length > 0) notifyUris(changed);
  return () => {
    likedLists.delete(list);
  };
}

const isLiked = (value: unknown): value is { saved: string[] } =>
  value !== null &&
  typeof value === 'object' &&
  Array.isArray((value as { saved?: unknown }).saved);

function ask(uris: readonly string[]): void {
  for (const uri of uris) waiting.add(uri);
  if (waiting.size === 0) return;
  gathering ??= setTimeout(() => {
    gathering = null;
    const all = [...waiting].filter((uri) => !inLikedSongs(uri));
    waiting = new Set();
    for (let start = 0; start < all.length; start += MOST_AT_ONCE) {
      void lookUp(all.slice(start, start + MOST_AT_ONCE));
    }
  }, GATHER_MS);
}

async function lookUp(uris: readonly string[]): Promise<void> {
  const askedIn = generation;
  const at = Date.now();
  // Without an answer the plus just is not there. The next look comes by itself.
  const answer = await fetchResource(likedUrl(uris), isLiked).catch(() => null);
  if (!answer || askedIn !== generation) return;
  const saved = new Set(answer.saved);
  const changed: string[] = [];
  for (const uri of uris) {
    // Changed while the answer was on its way, or the server does not have the change yet.
    const previous = known.get(uri);
    if (inLikedSongs(uri) || changing.has(uri) || (previous?.at ?? 0) > at) continue;
    const isSaved = saved.has(uri);
    remember(uri, { isSaved, at, edited: previous?.edited });
    if (previous?.isSaved !== isSaved) changed.push(uri);
  }
  forgetOldest();
  if (changed.length > 0) notifyUris(changed);
}

/** What is known here, which a change made in bside always is. Null if nothing is. */
export const savedSong = (uri: string): boolean | null => known.get(uri)?.isSaved ?? null;

/** Shows a change that the server does not have yet. Its number is for `endSaving`. */
export function beginSaving(uris: readonly string[], isSaved: boolean): number {
  changes += 1;
  for (const uri of uris) changing.set(uri, changes);
  noteSaved(uris, isSaved);
  return changes;
}

/** The songs of a change that is through, without those that were changed once more since. */
export function endSaving(uris: readonly string[], number: number): string[] {
  const last = uris.filter((uri) => changing.get(uri) === number);
  for (const uri of last) changing.delete(uri);
  return last;
}

/** Takes over what is true from now on. */
export function noteSaved(uris: readonly string[], isSaved: boolean): void {
  const changed: string[] = [];
  const at = Date.now();
  for (const uri of uris) {
    const previous = known.get(uri);
    remember(uri, { isSaved, at, edited: true });
    if (previous?.isSaved !== isSaved) changed.push(uri);
  }
  forgetOldest();
  if (changed.length > 0) notifyUris(changed);
}

/** Asks the server about songs on the screen, whatever is known about them. */
export const lookAgain = (uris: readonly string[]): void =>
  ask(uris.filter((uri) => watched.has(uri)));

/** Forgets everything, e.g. when another account signs in, and asks again for what is shown. */
export function clearSavedSongs(): void {
  generation += 1;
  known.clear();
  likedLists.clear();
  changing.clear();
  if (gathering !== null) clearTimeout(gathering);
  gathering = null;
  waiting.clear();
  notifyAll();
  ask([...watched.keys()]);
}

const isDue = (uri: string): boolean =>
  Date.now() - (known.get(uri)?.at ?? 0) > JUST_NOW_MS;

function watch(uri: string): () => void {
  watched.set(uri, (watched.get(uri) ?? 0) + 1);
  if (Date.now() - (known.get(uri)?.at ?? 0) > ASK_AGAIN_MS) ask([uri]);
  again ??= setInterval(() => {
    if (document.visibilityState !== 'hidden') ask([...watched.keys()].filter(isDue));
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

/**
 * Whether a song is in Liked Songs. `told` is what the list says that the song comes from; leave it
 * out where nothing says so. Null while it is not known, and for what cannot be saved.
 */
export function useSavedSong(
  uri: string | null | undefined,
  told: boolean | null = null,
): boolean | null {
  const song = canSave(uri) ? uri : null;
  const subscribe = useCallback(
    (listener: () => void) => (song === null ? NOOP_SUBSCRIBE() : subscribeUri(song, listener)),
    [song],
  );
  const own = useSyncExternalStore(
    subscribe,
    useCallback(() => (song === null ? null : savedSong(song)), [song]),
  );
  // A list is asked for again by itself, so only what differs from it has to be looked up.
  const isAsked = song !== null && (told === null || own !== null);
  useEffect(() => (isAsked && song !== null ? watch(song) : undefined), [isAsked, song]);
  return song === null ? null : (own ?? told);
}
