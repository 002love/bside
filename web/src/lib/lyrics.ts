import type { LyricLine, TrackLyrics } from '@/types/player';

/** Slight anticipation lead so the active line highlights right as the vocal enters. */
export const LYRIC_LEAD_MS = 150;

/**
 * Returns the index of the active synced lyric line for `positionMs`, or `-1` before the
 * first timestamped line (or when lines carry no timestamps).
 */
export function findActiveLyricIndex(
  lines: readonly LyricLine[],
  positionMs: number,
  leadMs: number = LYRIC_LEAD_MS,
): number {
  if (lines.length === 0 || !Number.isFinite(positionMs)) return -1;

  const target = positionMs + leadMs;
  let lo = 0;
  let hi = lines.length - 1;
  let active = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const start = lines[mid]?.start_time_ms;
    if (start == null) {
      // Unsynced or sparse line: fall back to a linear scan.
      return linearActiveLyricIndex(lines, target);
    }
    if (start <= target) {
      active = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return active;
}

function linearActiveLyricIndex(lines: readonly LyricLine[], targetMs: number): number {
  let active = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const start = lines[i]?.start_time_ms;
    if (start != null && start <= targetMs) {
      active = i;
    }
  }
  return active;
}

/** True when a synced line is an instrumental pause spacer (`""` or `"♪"`). */
export function isInstrumentalLine(line: Pick<LyricLine, 'text'>): boolean {
  const trimmed = line.text.trim();
  return trimmed.length === 0 || trimmed === '♪' || trimmed === '♫';
}

/** Concise source attribution displayed at the end of a lyrics sheet. */
export function formatLyricsCredit(lyrics: TrackLyrics | null): string | null {
  if (!lyrics || lyrics.sync_type === 'none') return null;

  const provider = lyrics.provider?.trim();
  if (lyrics.source === 'demo') {
    return provider || 'Demo lyrics';
  }
  if (lyrics.source === 'spotify') {
    if (provider && provider.toLowerCase() !== 'spotify') {
      return `Lyrics via Spotify · ${provider}`;
    }
    return 'Lyrics via Spotify';
  }
  if (lyrics.source === 'lrclib') {
    return 'Lyrics via LRCLIB';
  }
  return provider ? `Lyrics via ${provider}` : null;
}
