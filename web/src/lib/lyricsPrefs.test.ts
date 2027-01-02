// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LYRICS_PREFS,
  LYRICS_SIZES,
  describeTiming,
  getLyricsPrefs,
  parseLyricsPrefs,
  stepSize,
  stepTiming,
  subscribeLyricsPrefs,
  updateLyricsPrefs,
} from './lyricsPrefs';

beforeEach(() => {
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
  window.localStorage.clear();
});

describe('parseLyricsPrefs', () => {
  it('falls back to the default for everything it does not know', () => {
    expect(parseLyricsPrefs(null)).toEqual(DEFAULT_LYRICS_PREFS);
    expect(parseLyricsPrefs('not json')).toEqual(DEFAULT_LYRICS_PREFS);
    expect(parseLyricsPrefs('[]')).toEqual(DEFAULT_LYRICS_PREFS);
    expect(
      parseLyricsPrefs(JSON.stringify({ layout: 'sideways', size: 7, align: 'center', offsetMs: 'x' })),
    ).toEqual({ ...DEFAULT_LYRICS_PREFS, align: 'center' });
  });

  it('knows both looks and all backgrounds', () => {
    expect(parseLyricsPrefs('{"look":"record","background":"black"}')).toEqual({
      ...DEFAULT_LYRICS_PREFS,
      look: 'record',
      background: 'black',
    });
    expect(parseLyricsPrefs('{"look":"cassette","background":"plaid"}')).toEqual(DEFAULT_LYRICS_PREFS);
  });

  it('remembers what was chosen for the motion', () => {
    for (const moves of ['full', 'calm', 'off'] as const) {
      updateLyricsPrefs({ look: 'record', moves });
      expect(parseLyricsPrefs(window.localStorage.getItem('bside:lyrics'))).toMatchObject({
        look: 'record',
        moves,
      });
    }
    expect(parseLyricsPrefs('{"moves":"unknown"}').moves).toBeNull();
  });

  it('takes over what was chosen before, but not a full that nobody may have chosen', () => {
    expect(parseLyricsPrefs('{"mood":"calm"}').moves).toBe('calm');
    expect(parseLyricsPrefs('{"mood":"off"}').moves).toBe('off');
    expect(parseLyricsPrefs('{"mood":"full"}').moves).toBeNull();
    // Written by this version, next to nothing of the old one.
    expect(parseLyricsPrefs('{"mood":"full","moves":"full"}').moves).toBe('full');
  });

  it('keeps the timing within what can be set', () => {
    expect(parseLyricsPrefs('{"offsetMs":99999}').offsetMs).toBe(5_000);
    expect(parseLyricsPrefs('{"offsetMs":-99999}').offsetMs).toBe(-5_000);
  });
});

describe('updateLyricsPrefs', () => {
  it('tells everyone who listens and is still there next time', () => {
    const heard = vi.fn();
    const stop = subscribeLyricsPrefs(heard);
    updateLyricsPrefs({ layout: 'text' });
    stop();
    updateLyricsPrefs({ align: 'center' });

    expect(heard).toHaveBeenCalledTimes(1);
    expect(getLyricsPrefs()).toEqual({ ...DEFAULT_LYRICS_PREFS, layout: 'text', align: 'center' });
    expect(parseLyricsPrefs(window.localStorage.getItem('bside:lyrics'))).toEqual(getLyricsPrefs());
  });

  it('ignores no-op patches without notifying listeners', () => {
    const heard = vi.fn();
    const stop = subscribeLyricsPrefs(heard);
    updateLyricsPrefs({ look: 'record' });
    updateLyricsPrefs({ look: 'record' });
    stop();

    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('steps', () => {
  it('stops at the smallest and the largest size', () => {
    expect(stepSize(1, 1)).toBeGreaterThan(1);
    expect(stepSize(1, -1)).toBeLessThan(1);
    expect(stepSize(LYRICS_SIZES[0], -1)).toBe(LYRICS_SIZES[0]);
    expect(stepSize(LYRICS_SIZES.at(-1)!, 1)).toBe(LYRICS_SIZES.at(-1));
  });

  it('moves the timing by a tenth of a second', () => {
    expect(stepTiming(0, 1)).toBe(100);
    expect(stepTiming(-100, 1)).toBe(0);
    expect(stepTiming(5_000, 1)).toBe(5_000);
  });

  it('says which way the text is moved', () => {
    expect(describeTiming(0)).toBe('On time');
    expect(describeTiming(300)).toBe('0.3 s earlier');
    expect(describeTiming(-1_200)).toBe('1.2 s later');
  });
});
