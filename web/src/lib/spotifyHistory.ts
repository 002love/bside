/** Shown where a recorded play names its playlist or album: the history knows neither. */
export const SPOTIFY_HISTORY_LABEL = 'Spotify history';

/** How many of the plays bside did not record itself, or null when it recorded all of them. */
export function spotifyHistoryShare(stats: {
  total_plays: number;
  imported_plays: number;
}): string | null {
  const { total_plays: total, imported_plays: imported } = stats;
  if (imported === 0) return null;
  if (total === 1) return 'from your Spotify history';
  if (imported >= total) return 'all from your Spotify history';
  return `${imported.toLocaleString()} of them from your Spotify history`;
}
