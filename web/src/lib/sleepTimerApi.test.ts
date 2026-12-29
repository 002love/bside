import { describe, expect, it } from 'vitest';
import {
  formatSleepTimerRemaining,
  isSleepTimerState,
} from '@/lib/sleepTimerApi';

describe('sleepTimerApi helpers', () => {
  it('formats remaining milliseconds cleanly with m:ss and h:mm:ss', () => {
    expect(formatSleepTimerRemaining(0)).toBe('0:00');
    expect(formatSleepTimerRemaining(-1000)).toBe('0:00');
    expect(formatSleepTimerRemaining(500)).toBe('0:01');
    expect(formatSleepTimerRemaining(61_000)).toBe('1:01');
    expect(formatSleepTimerRemaining(15 * 60_000)).toBe('15:00');
    expect(formatSleepTimerRemaining(3_600_000)).toBe('1:00:00');
    expect(formatSleepTimerRemaining(3_665_000)).toBe('1:01:05');
  });

  it('validates SleepTimerState payloads', () => {
    expect(
      isSleepTimerState({
        active: false,
        mode: null,
        ends_at_ms: null,
        remaining_ms: null,
        duration_ms: null,
        track_uri: null,
        track_name: null,
        updated_at_ms: 123,
      }),
    ).toBe(true);

    expect(
      isSleepTimerState({
        active: true,
        mode: 'duration',
        ends_at_ms: 1_000_000,
        remaining_ms: 60_000,
        duration_ms: 60_000,
        track_uri: null,
        track_name: null,
        updated_at_ms: 940_000,
      }),
    ).toBe(true);

    expect(isSleepTimerState(null)).toBe(false);
    expect(isSleepTimerState({ active: true, mode: 'bogus', updated_at_ms: 1 })).toBe(false);
  });
});
