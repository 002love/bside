import { describe, expect, it } from 'vitest';
import { describeChange, playsChange } from './periodChange';

const DAY = 86_400_000;
const NOW = 1_000 * DAY;
const totals = (total_plays: number, daysAgo: number | null, imported_plays = 0) => ({
  total_plays,
  imported_plays,
  first_played_ms: daysAgo == null ? null : NOW - daysAgo * DAY,
});

describe('playsChange', () => {
  it('compares with the period before', () => {
    expect(playsChange(totals(120, 30), totals(220, 60), 30, NOW)).toBe(20);
    expect(playsChange(totals(50, 7), totals(150, 13.5), 7, NOW)).toBe(-50);
  });

  it('stays silent when the earlier period was only partly recorded', () => {
    expect(playsChange(totals(120, 30), totals(130, 40), 30, NOW)).toBeNull();
  });

  it('stays silent when some of the plays are from the Spotify history, which knows no skips', () => {
    expect(playsChange(totals(120, 30), totals(220, 60, 100), 30, NOW)).toBeNull();
  });

  it('stays silent without earlier plays', () => {
    expect(playsChange(totals(0, null), totals(0, null), 30, NOW)).toBeNull();
    expect(playsChange(totals(5, 1), totals(5, 60), 30, NOW)).toBeNull();
  });
});

describe('describeChange', () => {
  it('says it in words', () => {
    expect(describeChange(18, 30)).toBe('18% more than the 30 days before');
    expect(describeChange(-5, 7)).toBe('5% less than the 7 days before');
    expect(describeChange(0, 7)).toBe('the same as the 7 days before');
  });
});
