import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { findActiveLyricIndex, lineCues, withBreaks } from '@/lib/lyrics';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import type { LyricLine, TrackLyrics } from '@/types/player';

const TICK_MS = 60;

export interface SungLine {
  isSynced: boolean;
  /** With an empty line wherever nobody sings for a while. */
  lines: LyricLine[];
  /** When each of them takes over from the one before it. */
  cues: Pick<LyricLine, 'start_time_ms'>[];
  /** -1 before the first line, and for lyrics without times. */
  activeIndex: number;
  /** Where the song is right now, moved by the timing the listener has set. */
  getPositionMs: () => number;
}

/** Follows the song through its lyrics. The player tells the position only now and then. */
export function useSungLine(
  lyrics: TrackLyrics | null,
  positionMs: number,
  isRunning: boolean,
  /** Another line is being sung. */
  onLine?: () => void,
): SungLine {
  const { offsetMs } = useLyricsPrefs();
  const isSynced = lyrics?.sync_type === 'synced';
  const lines = useMemo(() => {
    const all = lyrics?.lines ?? [];
    return isSynced ? withBreaks(all) : all;
  }, [lyrics, isSynced]);
  const cues = useMemo(() => (isSynced ? lineCues(lines) : []), [lines, isSynced]);

  const anchorRef = useRef({ baseMs: positionMs, anchoredAt: 0, isRunning });
  useLayoutEffect(() => {
    anchorRef.current = { baseMs: positionMs, anchoredAt: performance.now(), isRunning };
  }, [positionMs, isRunning]);

  const getPositionMs = useCallback(() => {
    const anchor = anchorRef.current;
    const elapsed =
      anchor.isRunning && anchor.anchoredAt > 0
        ? Math.max(0, performance.now() - anchor.anchoredAt)
        : 0;
    return anchor.baseMs + elapsed + offsetMs;
  }, [offsetMs]);

  const reported = useMemo(
    () => findActiveLyricIndex(cues, positionMs, offsetMs),
    [cues, positionMs, offsetMs],
  );
  // Between two reports. It only counts for the report it was reckoned from.
  const [ticked, setTicked] = useState<{
    cues: SungLine['cues'];
    baseMs: number;
    offsetMs: number;
    index: number;
  } | null>(null);
  const activeIndex =
    ticked && ticked.cues === cues && ticked.baseMs === positionMs && ticked.offsetMs === offsetMs
      ? ticked.index
      : reported;

  useEffect(() => {
    if (!isRunning || cues.length === 0) return;
    const timer = window.setInterval(() => {
      const { baseMs } = anchorRef.current;
      const index = findActiveLyricIndex(cues, getPositionMs());
      setTicked((prev) =>
        prev &&
        prev.cues === cues &&
        prev.baseMs === baseMs &&
        prev.offsetMs === offsetMs &&
        prev.index === index
          ? prev
          : { cues, baseMs, offsetMs, index },
      );
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [isRunning, cues, offsetMs, getPositionMs]);

  const onLineRef = useRef(onLine);
  useEffect(() => {
    onLineRef.current = onLine;
  }, [onLine]);
  useEffect(() => {
    if (activeIndex >= 0) onLineRef.current?.();
  }, [activeIndex, cues]);

  return { isSynced, lines, cues, activeIndex, getPositionMs };
}
