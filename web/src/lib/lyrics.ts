import type { LyricLine, LyricSyllable, TrackLyrics } from '@/types/player';

/** A line comes this much before it is sung: the eye needs time to get there. */
const LINE_LEAD_MS = 280;
/** Words fill closer to the voice, or they seem to run ahead of it. */
export const WORD_LEAD_MS = 110;
/** Shorter gaps than this are a breath, not a break. */
const MIN_BREAK_MS = 5_000;

type LineCue = Pick<LyricLine, 'start_time_ms'>;

/**
 * Returns the index of the active synced lyric line for `positionMs`, or `-1` before the
 * first timestamped line (or when lines carry no timestamps).
 */
export function findActiveLyricIndex(
  lines: readonly LineCue[],
  positionMs: number,
  leadMs = 0,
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

function linearActiveLyricIndex(lines: readonly LineCue[], targetMs: number): number {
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

function lineEndMs(line: LyricLine): number | null {
  return line.end_time_ms ?? line.syllables?.at(-1)?.end_time_ms ?? null;
}

/**
 * Adds an empty line wherever nobody sings for a while, so that a solo does not leave the last
 * line lit up and an intro shows how long it still takes. Returns the same array if there is
 * nothing to add.
 */
export function withBreaks(lines: LyricLine[]): LyricLine[] {
  const firstStartMs = lines[0]?.start_time_ms;
  if (firstStartMs == null) return lines;

  const out: LyricLine[] = [];
  if (firstStartMs >= MIN_BREAK_MS && !isInstrumentalLine(lines[0])) {
    out.push({ start_time_ms: 0, text: '' });
  }
  lines.forEach((line, index) => {
    out.push(line);
    const next = lines[index + 1];
    const endMs = lineEndMs(line);
    if (
      endMs != null &&
      next?.start_time_ms != null &&
      next.start_time_ms - endMs >= MIN_BREAK_MS &&
      !isInstrumentalLine(line) &&
      !isInstrumentalLine(next)
    ) {
      out.push({ start_time_ms: endMs, text: '' });
    }
  });
  return out.length === lines.length ? lines : out;
}

/**
 * When each line takes over from the one before it. A little early, unless that would cut off a
 * word that is still being sung.
 */
export function lineCues(lines: readonly LyricLine[]): LineCue[] {
  return lines.map((line, index) => {
    const startMs = line.start_time_ms;
    if (startMs == null || isInstrumentalLine(line)) return { start_time_ms: startMs };
    const before = lines[index - 1];
    const sungUntilMs = before?.syllables?.length ? lineEndMs(before) : null;
    const leadMs =
      sungUntilMs == null
        ? LINE_LEAD_MS
        : Math.min(LINE_LEAD_MS, Math.max(WORD_LEAD_MS, startMs - sungUntilMs));
    return { start_time_ms: Math.max(0, startMs - leadMs) };
  });
}

/** How much of a break is over, from 0 to 1. */
export function breakProgress(startMs: number, endMs: number | null, positionMs: number): number {
  if (endMs == null || endMs <= startMs) return 0;
  return Math.min(1, Math.max(0, (positionMs - startMs) / (endMs - startMs)));
}

export function countSungSyllables(
  syllables: readonly LyricSyllable[],
  positionMs: number,
): number {
  const next = syllables.findIndex((syllable) => syllable.start_time_ms > positionMs);
  return next === -1 ? syllables.length : next;
}

const WIDE_LETTERS = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/g;

/** How large a line may be when it stands alone: a few words more than a whole sentence. */
export function heroScale(text: string): number {
  const width = text.length + (text.match(WIDE_LETTERS)?.length ?? 0);
  if (width > 75) return 0.56;
  if (width > 52) return 0.68;
  if (width > 34) return 0.88;
  return width > 22 ? 1 : 1.18;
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
