import { SONGS_PER_REQUEST } from '@/lib/libraryApi';
import { plainText } from '@/lib/plainText';
import type { ListPart, Song } from '@/types/library';

export type SongOrder = 'own' | 'added' | 'title' | 'artist' | 'tempo' | 'key';

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** `songs` in another order. What is equal keeps the order it has. */
export function sortSongs(songs: readonly Song[], order: SongOrder): readonly Song[] {
  switch (order) {
    case 'own':
      return songs;
    case 'added':
      return [...songs].sort((a, b) => (b.added_at_ms ?? 0) - (a.added_at_ms ?? 0));
    case 'title':
      return [...songs].sort((a, b) => collator.compare(a.name, b.name));
    case 'artist': {
      const artist = (song: Song) => song.artists[0]?.name ?? '';
      return [...songs].sort((a, b) => collator.compare(artist(a), artist(b)));
    }
    case 'tempo':
      return [...songs].sort((a, b) => tempo(a) - tempo(b));
    case 'key':
      return [...songs].sort((a, b) => keyPlace(a) - keyPlace(b) || tempo(a) - tempo(b));
  }
}

/** Behind all others if it is not known. */
const LAST = 10_000;
const tempo = (song: Song) => song.bpm ?? LAST;

/** Where the key of a song is on the Camelot wheel: 1A, 1B, 2A and so on. */
function keyPlace({ key }: Song): number {
  return key ? parseInt(key.camelot, 10) * 2 + Number(key.camelot.endsWith('B')) : LAST;
}

/** How `124 12A` is read out loud: `124 beats per minute, key C sharp minor`. */
export function tuningInWords({ bpm, key }: Song): string {
  const words: string[] = [];
  if (bpm) words.push(`${bpm} beats per minute`);
  if (key) {
    const note = key.name.replace('♯', ' sharp').replace('♭', ' flat');
    words.push(`key ${note.endsWith('m') ? `${note.slice(0, -1)} minor` : `${note} major`}`);
  }
  return words.join(', ');
}

/** What is looked through, made once for every song: a list can have thousands of them. */
const namesInPlainText = new WeakMap<Song, string>();

function namesOf(song: Song): string {
  let text = namesInPlainText.get(song);
  if (text === undefined) {
    const names = [song.name, ...song.artists.map((artist) => artist.name), song.album?.name ?? ''];
    text = plainText(names.join('\n'));
    namesInPlainText.set(song, text);
  }
  return text;
}

/** The songs in which every typed word is somewhere in the title, the artists or the album. */
export function findSongs(songs: readonly (Song | null)[], typed: string): readonly Song[] {
  const words = plainText(typed).split(/\s+/);
  return songs.filter((song): song is Song => {
    if (!song) return false;
    const text = namesOf(song);
    return words.every((word) => text.includes(word));
  });
}

/** Where the parts start that have the songs from `start` up to `end`. */
export function partsOf(start: number, end: number, total: number): number[] {
  const last = Math.min(end, total);
  const offsets: number[] = [];
  const first = Math.floor(Math.max(0, start) / SONGS_PER_REQUEST) * SONGS_PER_REQUEST;
  for (let offset = first; offset < last; offset += SONGS_PER_REQUEST) offsets.push(offset);
  return offsets;
}

/** All `total` songs, `null` where the part is not loaded. */
export function joinParts(
  parts: ReadonlyMap<number, readonly Song[]>,
  total: number,
): (Song | null)[] {
  const songs = Array<Song | null>(total).fill(null);
  for (const [offset, part] of parts) {
    part.forEach((song, index) => {
      if (offset + index < total) songs[offset + index] = song;
    });
  }
  return songs;
}

/** Another one means that songs were added, removed or moved, so later parts may have changed. */
export function orderMark(first: ListPart<Song>): string {
  return `${first.total} ${first.items.map((song) => song.row_id ?? song.uri).join()}`;
}

export interface PartLoaderOptions {
  load: (offset: number, signal: AbortSignal) => Promise<ListPart<Song>>;
  onPart: (offset: number, songs: Song[]) => void;
  /** So many requests run side by side. */
  atOnce?: number;
  /** How long to wait after a request that failed. Longer after each one. */
  retryMs?: number;
}

export interface PartLoader {
  /** Loads parts that are neither loading nor waiting yet. */
  want: (offsets: readonly number[]) => void;
  stop: () => void;
}

/** It never gives up while the page is open: rows wait for their songs. */
const LONGEST_BREAK_MS = 30_000;

/** Loads parts of a long list a few at a time, and tries again when Spotify wants a break. */
export function createPartLoader({
  load,
  onPart,
  atOnce = 2,
  retryMs = 3000,
}: PartLoaderOptions): PartLoader {
  const controller = new AbortController();
  const pending = new Set<number>();
  const queue: { offset: number; tries: number }[] = [];
  let running = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const next = () => {
    while (timer === null && running < atOnce && queue.length > 0) {
      const { offset, tries } = queue.shift()!;
      running += 1;
      load(offset, controller.signal)
        .then((part) => {
          if (controller.signal.aborted) return;
          pending.delete(offset);
          onPart(offset, part.items);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          queue.unshift({ offset, tries: tries + 1 });
          // One break for all of them: they fail for the same reason.
          timer ??= setTimeout(() => {
            timer = null;
            next();
          }, Math.min(LONGEST_BREAK_MS, retryMs * (tries + 1)));
        })
        .finally(() => {
          running -= 1;
          if (!controller.signal.aborted) next();
        });
    }
  };

  return {
    want: (offsets) => {
      // The newest wish first: that is where the reader is now.
      const wanted = offsets.filter((offset) => !pending.has(offset));
      for (const offset of wanted) pending.add(offset);
      queue.unshift(...wanted.map((offset) => ({ offset, tries: 0 })));
      next();
    },
    stop: () => {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
      queue.length = 0;
    },
  };
}
