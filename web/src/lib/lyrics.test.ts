import { describe, expect, it } from 'vitest';
import type { LyricLine } from '@/types/player';
import {
  breakProgress,
  countSungSyllables,
  findActiveLyricIndex,
  heroScale,
  isInstrumentalLine,
  lineCues,
  withBreaks,
} from './lyrics';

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

describe('withBreaks', () => {
  const starts = (lines: LyricLine[]) => lines.map((l) => [l.start_time_ms, l.text]);

  it('adds a break before a late first line, but not before an early one', () => {
    expect(starts(withBreaks(SYNCED_LINES))[0]).toEqual([0, '']);
    const early = [{ start_time_ms: 2_000, text: 'Straight in' }];
    expect(withBreaks(early)).toBe(early);
  });

  it('adds a break where a line ends long before the next one', () => {
    const lines: LyricLine[] = [
      { start_time_ms: 1_000, end_time_ms: 4_000, text: 'Before the solo' },
      { start_time_ms: 30_000, end_time_ms: 32_000, text: 'After it' },
      { start_time_ms: 33_000, text: 'And on' },
    ];
    expect(starts(withBreaks(lines))).toEqual([
      [1_000, 'Before the solo'],
      [4_000, ''],
      [30_000, 'After it'],
      [33_000, 'And on'],
    ]);
  });

  it('takes the end of the last syllable if the line has no end of its own', () => {
    const lines: LyricLine[] = [
      {
        start_time_ms: 1_000,
        text: 'Go',
        syllables: [{ start_time_ms: 1_000, end_time_ms: 1_800, text: 'Go' }],
      },
      { start_time_ms: 20_000, text: 'Again' },
    ];
    expect(starts(withBreaks(lines))[1]).toEqual([1_800, '']);
  });

  it('does not double a break that is there already', () => {
    const lines: LyricLine[] = [
      { start_time_ms: 1_000, end_time_ms: 2_000, text: 'One' },
      { start_time_ms: 8_000, text: '♪' },
      { start_time_ms: 30_000, text: 'Two' },
    ];
    expect(withBreaks(lines).filter(isInstrumentalLine)).toHaveLength(1);
  });

  it('leaves unsynced lyrics alone', () => {
    const unsynced = [{ start_time_ms: null, text: 'Line' }];
    expect(withBreaks(unsynced)).toBe(unsynced);
  });
});

describe('lineCues', () => {
  const cues = (lines: LyricLine[]) => lineCues(lines).map((cue) => cue.start_time_ms);

  it('shows a line shortly before it is sung', () => {
    expect(cues([{ start_time_ms: 10_000, text: 'One' }, { start_time_ms: 14_000, text: 'Two' }])).toEqual([
      9_720, 13_720,
    ]);
  });

  it('does not take a line away while its last word is still being sung', () => {
    const word = (start: number, end: number) => [
      { start_time_ms: start, end_time_ms: end, text: 'word' },
    ];
    const lines: LyricLine[] = [
      { start_time_ms: 1_000, text: 'word', syllables: word(1_000, 3_950) },
      { start_time_ms: 4_000, text: 'word', syllables: word(4_000, 6_800) },
      { start_time_ms: 7_000, text: 'word', syllables: word(7_000, 9_000) },
    ];
    // Only as early as its words fill, then as early as the line before allows.
    expect(cues(lines).slice(1)).toEqual([3_890, 6_800]);
  });

  it('begins a break when the line before it is over, not sooner', () => {
    expect(cues([{ start_time_ms: 0, text: '' }, { start_time_ms: 9_000, text: 'One' }])).toEqual([
      0, 8_720,
    ]);
  });

  it('knows no time for lines without one', () => {
    expect(cues([{ start_time_ms: null, text: 'Line' }])).toEqual([null]);
  });
});

describe('breakProgress', () => {
  it.each([
    [0, 0],
    [15_000, 0.5],
    [30_000, 1],
    [99_000, 1],
  ])('at %d ms of a 30 s break it is %d', (positionMs, expected) => {
    expect(breakProgress(0, 30_000, positionMs)).toBe(expected);
  });

  it('is empty when nobody knows where the break ends', () => {
    expect(breakProgress(10_000, null, 20_000)).toBe(0);
  });
});

describe('countSungSyllables', () => {
  const syllables = [
    { start_time_ms: 1_000, text: 'Mid' },
    { start_time_ms: 1_400, text: 'night ' },
    { start_time_ms: 1_900, text: 'sun' },
  ];

  it.each([
    [900, 0],
    [1_000, 1],
    [1_500, 2],
    [9_000, 3],
  ])('at %d ms %d of them have begun', (positionMs, expected) => {
    expect(countSungSyllables(syllables, positionMs)).toBe(expected);
  });
});

describe('heroScale', () => {
  it('gives short lines more room than long ones', () => {
    const lines = ['I know', 'Static fades into a groove', 'Hold the rhythm while the midnight turns', 'x'.repeat(60), 'x'.repeat(120)];
    const scales = lines.map(heroScale);
    expect(scales).toEqual([...scales].sort((a, b) => b - a));
    expect(new Set(scales).size).toBe(scales.length);
  });

  it('knows that letters of some scripts are twice as wide', () => {
    expect(heroScale('夜の街を歩いていく君と二人で')).toBe(heroScale('x'.repeat(28)));
  });
});
