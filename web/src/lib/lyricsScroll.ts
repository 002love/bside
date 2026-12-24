/**
 * When the words of a song usually begin and end, as a share of its length. The middle of 21
 * well-known songs with times: the first line comes at 9 %, the last one at 94 %.
 */
const FIRST_WORDS = 0.09;
const LAST_WORDS = 0.94;
/** A track of ten minutes does not have an intro three times as long. */
const MAX_INTRO_MS = 30_000;
/** A little above the middle, because the room fades out further at the bottom than at the top. */
const READING_RATIO = 0.47;
/** Text that somebody has scrolled is left alone for this long after they last touched it. */
export const RETURN_AFTER_MS = 4_000;

/** Heights in pixels, the first three seen from the upper edge of the text. */
export interface TextSize {
  wordsTop: number;
  wordsBottom: number;
  contentHeight: number;
  roomHeight: number;
}

/** How far into the words the song was at a time, from 0 to 1. */
export interface SungPlace {
  positionMs: number;
  share: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function maxScrollTop({ contentHeight, roomHeight }: TextSize): number {
  return Math.max(0, contentHeight - roomHeight);
}

/**
 * How much of the words is over, from 0 to 1. A guess, because the lyrics do not say. From where
 * the reader has corrected it, the rest of the words is spread over the rest of the singing.
 */
export function sungShare(
  positionMs: number,
  durationMs: number,
  corrected: SungPlace | null = null,
): number {
  const beginMs = Math.min(durationMs * FIRST_WORDS, MAX_INTRO_MS);
  const endMs = durationMs * LAST_WORDS;
  const fromMs = Math.max(beginMs, corrected?.positionMs ?? 0);
  const from = corrected?.share ?? 0;
  if (positionMs <= fromMs || endMs <= fromMs) return from;
  return from + (1 - from) * Math.min(1, (positionMs - fromMs) / (endMs - fromMs));
}

/** Where to scroll to, so that this place in the words is at its reading place. */
export function scrollTopFor(share: number, size: TextSize): number {
  const place = size.wordsTop + share * (size.wordsBottom - size.wordsTop);
  return clamp(place - size.roomHeight * READING_RATIO, 0, maxScrollTop(size));
}

/**
 * The other way round, for text that somebody has scrolled. At the top and at the bottom, where it
 * goes no further, `guess` still holds as long as its words are in the room.
 */
export function shareAt(scrollTop: number, size: TextSize, guess: number): number {
  const height = size.wordsBottom - size.wordsTop;
  if (height <= 0) return guess;
  const place = scrollTop + size.roomHeight * READING_RATIO - size.wordsTop;
  const share = clamp(place / height, 0, 1);
  if (scrollTop <= 0) return Math.min(guess, share);
  if (scrollTop >= maxScrollTop(size) - 1) return Math.max(guess, share);
  return share;
}
