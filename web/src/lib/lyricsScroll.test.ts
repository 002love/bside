import { describe, expect, it } from 'vitest';
import { maxScrollTop, scrollTopFor, shareAt, sungShare, type TextSize } from './lyricsScroll';

const SONG_MS = 200_000;
/** The first line begins at 18 s, the last one at 188 s. */
const BEGIN_MS = 18_000;
const END_MS = 188_000;

/** A note above the words, and room to breathe below them. */
const TEXT: TextSize = { wordsTop: 60, wordsBottom: 1860, contentHeight: 2000, roomHeight: 600 };
const READING_PLACE = 600 * 0.47;

const scrollTopAt = (positionMs: number, size = TEXT) =>
  scrollTopFor(sungShare(positionMs, SONG_MS), size);

describe('sungShare', () => {
  it('waits for the words to begin, and is through when the last ones come', () => {
    expect(sungShare(0, SONG_MS)).toBe(0);
    expect(sungShare(BEGIN_MS, SONG_MS)).toBe(0);
    expect(sungShare((BEGIN_MS + END_MS) / 2, SONG_MS)).toBeCloseTo(0.5);
    expect(sungShare(END_MS, SONG_MS)).toBe(1);
    expect(sungShare(SONG_MS * 2, SONG_MS)).toBe(1);
  });

  it('does not wait longer than half a minute in a long track', () => {
    const longMs = 20 * 60_000;
    expect(sungShare(30_000, longMs)).toBe(0);
    expect(sungShare(35_000, longMs)).toBeGreaterThan(0);
  });

  it('spreads the rest of the words over the rest of the singing once it was corrected', () => {
    const corrected = { positionMs: 88_000, share: 0.2 };
    expect(sungShare(88_000, SONG_MS, corrected)).toBe(0.2);
    expect(sungShare(138_000, SONG_MS, corrected)).toBeCloseTo(0.6);
    expect(sungShare(END_MS, SONG_MS, corrected)).toBe(1);
  });

  it('still waits for the words if they were read ahead during the intro', () => {
    const corrected = { positionMs: 5_000, share: 0.3 };
    expect(sungShare(BEGIN_MS, SONG_MS, corrected)).toBe(0.3);
    expect(sungShare(BEGIN_MS + 1_000, SONG_MS, corrected)).toBeGreaterThan(0.3);
  });

  it('stays where it was put after the last words', () => {
    const corrected = { positionMs: 195_000, share: 0.4 };
    expect(sungShare(199_000, SONG_MS, corrected)).toBe(0.4);
  });
});

describe('scrollTopFor', () => {
  it('stands still until the words have come down to the reading place', () => {
    expect(scrollTopAt(0)).toBe(0);
    expect(scrollTopAt(BEGIN_MS + 5_000)).toBe(0);
    expect(scrollTopAt(60_000)).toBeGreaterThan(0);
  });

  it('keeps the words being sung a little above the middle of the room', () => {
    // Halfway through 1800 px of words that begin 60 px below the top.
    expect(scrollTopAt((BEGIN_MS + END_MS) / 2)).toBeCloseTo(60 + 900 - READING_PLACE);
  });

  it('ends at the bottom and never goes past it', () => {
    expect(maxScrollTop(TEXT)).toBe(1400);
    expect(scrollTopAt(END_MS)).toBe(1400);
    expect(scrollTopAt(SONG_MS)).toBe(1400);
  });

  it('does not move text that fits in the room', () => {
    const short = { wordsTop: 60, wordsBottom: 400, contentHeight: 540, roomHeight: 600 };
    for (const positionMs of [0, 100_000, SONG_MS]) expect(scrollTopAt(positionMs, short)).toBe(0);
  });
});

describe('shareAt', () => {
  it('finds the words at the reading place, so that text which was scrolled goes on from there', () => {
    const share = shareAt(700, TEXT, 0.1);
    expect(scrollTopFor(share, TEXT)).toBeCloseTo(700);
  });

  it('keeps the guess at the top and the bottom while its words are in the room', () => {
    expect(shareAt(0, TEXT, 0.05)).toBe(0.05);
    expect(shareAt(1400, TEXT, 0.97)).toBe(0.97);
  });

  it('takes the reading place at the top and the bottom if the guess is somewhere else', () => {
    expect(shareAt(0, TEXT, 0.8)).toBeCloseTo((READING_PLACE - 60) / 1800);
    expect(shareAt(1400, TEXT, 0.2)).toBeCloseTo((1400 + READING_PLACE - 60) / 1800);
  });
});
