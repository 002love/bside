import { describe, expect, it } from 'vitest';
import type { LyricLine, TrackLyrics } from '@/types/player';
import {
  findActiveLyricIndex,
  formatLyricsCredit,
  isInstrumentalLine,
} from './lyrics';

const SYNCED_LINES: LyricLine[] = [
  { start_time_ms: 10_000, text: 'First line' },
  { start_time_ms: 15_000, text: 'Second line' },
  { start_time_ms: 20_000, text: '' },
  { start_time_ms: 28_000, text: 'Third line' },
];

describe('findActiveLyricIndex', () => {
  it('returns -1 before the first line', () => {
    expect(findActiveLyricIndex(SYNCED_LINES, 0, 0)).toBe(-1);
    expect(findActiveLyricIndex(SYNCED_LINES, 9_500, 150)).toBe(-1);
  });

  it('applies lead time right before a line starts', () => {
    expect(findActiveLyricIndex(SYNCED_LINES, 9_900, 150)).toBe(0);
    expect(findActiveLyricIndex(SYNCED_LINES, 14_900, 150)).toBe(1);
  });

  it('advances into instrumental spacers and later lines', () => {
    expect(findActiveLyricIndex(SYNCED_LINES, 20_000, 0)).toBe(2);
    expect(findActiveLyricIndex(SYNCED_LINES, 28_500, 0)).toBe(3);
    expect(findActiveLyricIndex(SYNCED_LINES, 999_000, 0)).toBe(3);
  });

  it('returns -1 for unsynced lines', () => {
    const unsynced: LyricLine[] = [
      { start_time_ms: null, text: 'Line one' },
      { start_time_ms: null, text: 'Line two' },
    ];
    expect(findActiveLyricIndex(unsynced, 5_000)).toBe(-1);
  });
});

describe('isInstrumentalLine', () => {
  it('identifies blank and note-only lines as instrumental spacers', () => {
    expect(isInstrumentalLine({ text: '' })).toBe(true);
    expect(isInstrumentalLine({ text: '   ' })).toBe(true);
    expect(isInstrumentalLine({ text: '♪' })).toBe(true);
    expect(isInstrumentalLine({ text: '♫' })).toBe(true);
    expect(isInstrumentalLine({ text: 'Hello world' })).toBe(false);
  });
});

describe('formatLyricsCredit', () => {
  it('formats Spotify, LRCLIB, and demo credits cleanly', () => {
    const base: TrackLyrics = {
      track_uri: 'spotify:track:1',
      sync_type: 'synced',
      lines: [],
      cached: false,
    };

    expect(
      formatLyricsCredit({ ...base, source: 'spotify', provider: 'Musixmatch' }),
    ).toBe('Lyrics via Spotify · Musixmatch');
    expect(
      formatLyricsCredit({ ...base, source: 'spotify', provider: 'Spotify' }),
    ).toBe('Lyrics via Spotify');
    expect(
      formatLyricsCredit({ ...base, source: 'lrclib', provider: 'LRCLIB' }),
    ).toBe('Lyrics via LRCLIB');
    expect(
      formatLyricsCredit({ ...base, source: 'demo', provider: 'Demo lyrics' }),
    ).toBe('Demo lyrics');
    expect(formatLyricsCredit({ ...base, sync_type: 'none' })).toBeNull();
  });
});
