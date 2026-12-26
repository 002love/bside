import { plainText } from '@/lib/plainText';
import type { DjTurn } from '@/types/dj';
import type { Song } from '@/types/library';

/** What of a turn the DJ says. */
export type Said = 'says' | 'announces' | 'closes';

const idOf = (uri: string) => uri.slice(uri.lastIndexOf(':') + 1);

/**
 * Which of its sentences the DJ says in a clip. The address of a clip ends like that of the song it
 * is about, and in zeros if it is about none.
 */
export function saidIn(clipUri: string, turn: DjTurn): Said | null {
  const { songs, announces = null, closes = null } = turn;
  const clip = idOf(clipUri);
  const isAbout = (song: Song | undefined) => song !== undefined && idOf(song.uri) === clip;
  if (closes !== null && isAbout(songs.at(-1))) return 'closes';
  if (announces !== null && isAbout(songs[0])) return 'announces';
  return turn.says !== null && (/^0+$/.test(clip) || isAbout(songs[0])) ? 'says' : null;
}

export const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** How long the DJ takes: for a letter, between words, and where it takes a breath. */
const LETTER_MS = 42;
const WORD_MS = 50;
const COMMA_MS = 120;
const SENTENCE_MS = 280;
/** A clip is quiet for a moment before the first word and after the last one. */
const QUIET_MS = 300;
/** No voice is so much slower or faster than that. The rest of such a clip has no words. */
const SLOWEST = 1.6;
const FASTEST = 0.5;

const breath = (word: string) =>
  /[.!?…]["'”’)]*$/.test(word) ? SENTENCE_MS : /[,;:–—-]$/.test(word) ? COMMA_MS : 0;

/**
 * When each word begins in a clip of that length, in milliseconds. Spotify does not say, so this is
 * how long the words would take, stretched to the clip. 0 is a length that nobody knows.
 */
export function wordStarts(words: readonly string[], clipMs: number): number[] {
  let at = 0;
  const starts = words.map((word) => {
    const start = at;
    at += WORD_MS + word.length * LETTER_MS + breath(word);
    return start;
  });
  const spoken = at - breath(words.at(-1) ?? '');
  const pace = (clipMs - QUIET_MS) / spoken;
  const stretch = clipMs > 0 ? Math.min(SLOWEST, Math.max(FASTEST, pace)) : 1;
  return starts.map((start) => Math.round(start * stretch + QUIET_MS / 2));
}

/** What is left of a spoken or written word for comparing: `“Drake’s,` is `drake`. */
const bare = (word: string) =>
  word === '&'
    ? 'and'
    : plainText(word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/['’]s$/i, ''));
const startsBig = (word: string) => /^[^\p{L}\p{N}]*\p{Lu}/u.test(word);
/** `Kill Bill (Remastered) - Live` is just called `Kill Bill`. */
const titleOf = (name: string) => name.replace(/\s+[([].*$|\s+-\s.*$/, '');
/** Titles that short are more often just a word. */
const SHORTEST_TITLE = 4;

/** Which of the words is where the DJ first names a song, or somebody who made it. -1 if it does not. */
export function namedAt(words: readonly string[], song: Song): number {
  const title = titleOf(song.name);
  const names = song.artists.map((artist) => artist.name);
  if (title.length >= SHORTEST_TITLE) names.push(title);
  const heard = words.map(bare);
  const places = names.flatMap((name) => {
    const written = wordsOf(name);
    const wanted = written.map(bare);
    if (wanted.every((word) => word === '')) return [];
    const place = heard.findIndex(
      (_, start) =>
        wanted.every((word, index) => heard[start + index] === word) &&
        // "Stay" is a song, "stay" is not.
        (startsBig(words[start]) || !startsBig(written[0])),
    );
    return place < 0 ? [] : [place];
  });
  return places.length > 0 ? Math.min(...places) : -1;
}
