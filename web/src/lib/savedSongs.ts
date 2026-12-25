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

interface Known {
  isSaved: boolean;
  /** When it was changed or asked for. */
  at: number;
}

const known = new Map<string, Known>();
/** How many places show a song and want to know about it. */
const watched = new Map<string, number>();
const listeners = new Set<() => void>();
let waiting = new Set<string>();
let gathering: ReturnType<typeof setTimeout> | null = null;
let again: ReturnType<typeof setInterval> | null = null;
/** Changes with the account. Answers about the one before do not count. */
let generation = 0;

/** Whether Spotify can keep it in Liked Songs. Files from a computer and podcasts are not songs. */
export const canSave = (uri: string | null | undefined): uri is string =>
  uri?.startsWith('spotify:track:') ?? false;

function notify(): void {
  for (const listener of [...listeners]) listener();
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
    const all = [...waiting];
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
  for (const uri of uris) {
    // Changed while the answer was on its way.
    if ((known.get(uri)?.at ?? 0) > at) continue;
    known.set(uri, { isSaved: saved.has(uri), at });
  }
  notify();
}

/** What is known here, which a change made in bside always is. Null if nothing is. */
export const savedSong = (uri: string): boolean | null => known.get(uri)?.isSaved ?? null;

/** Takes over a change, or takes it back. */
export function noteSaved(uris: readonly string[], isSaved: boolean): void {
  for (const uri of uris) known.set(uri, { isSaved, at: Date.now() });
  notify();
}

/** Asks the server about songs on the screen, whatever is known about them. */
export const lookAgain = (uris: readonly string[]): void =>
  ask(uris.filter((uri) => watched.has(uri)));

/** Forgets everything, e.g. when another account signs in, and asks again for what is shown. */
export function clearSavedSongs(): void {
  generation += 1;
  known.clear();
  waiting.clear();
  notify();
  ask([...watched.keys()]);
}

function watch(uri: string): () => void {
  watched.set(uri, (watched.get(uri) ?? 0) + 1);
  if (Date.now() - (known.get(uri)?.at ?? 0) > ASK_AGAIN_MS) ask([uri]);
  again ??= setInterval(() => {
    if (document.visibilityState !== 'hidden') ask([...watched.keys()]);
  }, ASK_AGAIN_MS);
  return () => {
    const left = watched.get(uri)! - 1;
    if (left > 0) watched.set(uri, left);
    else watched.delete(uri);
    if (watched.size > 0 || again === null) return;
    clearInterval(again);
    again = null;
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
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
  const own = useSyncExternalStore(
    subscribe,
    useCallback(() => (song === null ? null : savedSong(song)), [song]),
  );
  // A list is asked for again by itself, so only what differs from it has to be looked up.
  const isAsked = song !== null && (told === null || own !== null);
  useEffect(() => (isAsked && song !== null ? watch(song) : undefined), [isAsked, song]);
  return song === null ? null : (own ?? told);
}
