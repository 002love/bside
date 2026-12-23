const DAY_MS = 86_400_000;

export interface PeriodTotals {
  total_plays: number;
  imported_plays: number;
  first_played_ms: number | null;
}

/**
 * Change in plays against the period before, in percent. `doubled` covers both periods.
 * Null when there is no fair comparison: the recording doesn't reach back far enough, or some
 * plays are from the Spotify history, which counts skipped songs that bside leaves out.
 */
export function playsChange(
  current: PeriodTotals,
  doubled: PeriodTotals,
  days: number,
  now: number,
): number | null {
  if (doubled.imported_plays > 0) return null;
  const start = now - days * 2 * DAY_MS;
  const slack = Math.max(1, days * 0.1) * DAY_MS;
  if (doubled.first_played_ms == null || doubled.first_played_ms > start + slack) return null;
  const previous = doubled.total_plays - current.total_plays;
  if (previous <= 0) return null;
  return Math.round(((current.total_plays - previous) / previous) * 100);
}

export function describeChange(change: number, days: number): string {
  if (change === 0) return `the same as the ${days} days before`;
  return `${Math.abs(change)}% ${change > 0 ? 'more' : 'less'} than the ${days} days before`;
}
