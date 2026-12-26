import { useLayoutEffect, useSyncExternalStore } from 'react';
import { holdingUrl, isHolding } from '@/lib/libraryApi';
import { addSongs, removeSong } from '@/lib/libraryEdits';
import { cachedResource, putResource } from '@/lib/resourceCache';

/*
 * Which playlists have a song, as far as it was changed in the picker. Every press shows at once.
 * Only one request runs for a playlist, and when it is done the last press counts.
 */

interface Picked {
  /** What was pressed last, and so what the mark shows. */
  isIn: boolean;
  isRunning: boolean;
}

export type AllPicked = ReadonlyMap<string, Picked>;

let all: AllPicked = new Map();
const listeners = new Set<() => void>();

const keyOf = (songUri: string, playlistUri: string) => `${songUri} ${playlistUri}`;

function set(key: string, picked: Picked | null): void {
  const next = new Map(all);
  if (picked) next.set(key, picked);
  else next.delete(key);
  all = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const picked = (): AllPicked => all;

export function usePicked(held: ReadonlySet<string> | null): AllPicked {
  // A mark kept without a server answer belongs only to that open picker, until its next answer.
  // A change still in flight, on the other hand, must survive closing and reopening the picker.
  useLayoutEffect(() => {
    for (const [key, pick] of all) if (!pick.isRunning) set(key, null);
  }, [held]);
  return useSyncExternalStore(subscribe, picked);
}

/** Whether the song is in the playlist. `held` is what the server says. Null if nobody knows. */
export function markOf(
  all: AllPicked,
  songUri: string,
  playlistUri: string,
  held: ReadonlySet<string> | null,
): boolean | null {
  const own = all.get(keyOf(songUri, playlistUri));
  if (own?.isRunning) return own.isIn;
  return held?.has(playlistUri) ?? own?.isIn ?? null;
}

/** Takes a change over into what the server said. False if it has said nothing yet. */
function noteHeld(songUri: string, playlistUri: string, isIn: boolean): boolean {
  const url = holdingUrl(songUri);
  const held = cachedResource(url, isHolding);
  if (held === null) return false;
  // Left alone if nothing is new, so that an answer on its way still counts.
  if (held.playlists.includes(playlistUri) !== isIn) {
    const others = held.playlists.filter((uri) => uri !== playlistUri);
    putResource(url, { ...held, playlists: isIn ? [...others, playlistUri] : others });
  }
  return true;
}

/**
 * Puts the song into the playlist or takes it out. `was` is what the mark showed before, null if
 * nobody knew. Says `was-there` if the playlist turned out to have the song already. Rejects if it
 * was refused, and the mark is back then. A press during another change is only noted: whoever made
 * the first one hears how it ended.
 */
export async function pickSong(
  songUri: string,
  playlistUri: string,
  isIn: boolean,
  was: boolean | null,
): Promise<'done' | 'was-there' | 'noted'> {
  const key = keyOf(songUri, playlistUri);
  const before = all.get(key);
  set(key, { isIn, isRunning: true });
  if (before?.isRunning) return 'noted';

  let now = was;
  let end: 'done' | 'was-there' = 'done';
  try {
    for (let next = isIn; next !== now; next = all.get(key)!.isIn) {
      if (!next) {
        await removeSong(playlistUri, songUri);
      } else if ((await addSongs(playlistUri, [songUri])) === 0) {
        // Even an unchecked row can be out of date. There was no addition to undo.
        end = 'was-there';
        now = true;
        break;
      }
      now = next;
    }
  } finally {
    // As far as it got, also when it was refused.
    const isDone = now === null || (noteHeld(songUri, playlistUri, now) && was !== null);
    set(key, isDone ? null : { isIn: now!, isRunning: false });
  }
  return end;
}
