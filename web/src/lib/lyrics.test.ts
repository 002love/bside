import { describe, expect, it } from 'vitest';
import type { LyricLine } from '@/types/player';
import { findActiveLyricIndex } from './lyrics';

const SYNCED_LINES: LyricLine[] = [
  { start_time_ms: 10_000, text: 'First line' },
  { start_time_ms: 15_000, text: 'Second line' },
  { start_time_ms: 20_000, text: '' },
  { start_time_ms: 28_000, text: 'Third line' },
];

describe('findActiveLyricIndex', () => {
  it.each([
    [9_500, 150, -1],
    [9_900, 150, 0], // the lead time highlights a line just before it starts
    [14_900, 150, 1],
    [20_000, 0, 2],
    [27_999, 0, 2],
    [999_000, 0, 3],
  ])('at %d ms with %d ms lead, line %d is active', (positionMs, leadMs, expected) => {
    expect(findActiveLyricIndex(SYNCED_LINES, positionMs, leadMs)).toBe(expected);
  });

  it('has no active line in unsynced lyrics', () => {
    const unsynced: LyricLine[] = [
      { start_time_ms: null, text: 'Line one' },
      { start_time_ms: null, text: 'Line two' },
    ];
    expect(findActiveLyricIndex(unsynced, 5_000)).toBe(-1);
  });
});
