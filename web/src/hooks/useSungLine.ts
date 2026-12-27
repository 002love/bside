import { useEffect, useMemo, useRef, useState } from 'react';
import { useSongClock } from '@/hooks/useSongClock';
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
  /** Changes whenever the playback clock re-anchors (e.g. restart/seek to the same positionMs). */
  anchorKey?: string | number,
): SungLine {
  const { offsetMs } = useLyricsPrefs();
  const isSynced = lyrics?.sync_type === 'synced';
  const lines = useMemo(() => {
    const all = lyrics?.lines ?? [];
    return isSynced ? withBreaks(all) : all;
  }, [lyrics, isSynced]);
  const cues = useMemo(() => (isSynced ? lineCues(lines) : []), [lines, isSynced]);

  const getPositionMs = useSongClock(positionMs, isRunning, lyrics?.track_uri, anchorKey);
  const reportedRef = useRef({ baseMs: positionMs, anchorKey });
  useEffect(() => {
    reportedRef.current = { baseMs: positionMs, anchorKey };
  }, [positionMs, anchorKey]);

  const reported = useMemo(
    () => findActiveLyricIndex(cues, positionMs, offsetMs),
    [cues, positionMs, offsetMs],
  );
  // Between two reports. It only counts for the report it was reckoned from.
  const [ticked, setTicked] = useState<{
    cues: SungLine['cues'];
    baseMs: number;
    anchorKey: string | number | undefined;
    offsetMs: number;
    index: number;
  } | null>(null);
  const activeIndex =
    ticked &&
    ticked.cues === cues &&
    ticked.baseMs === positionMs &&
    ticked.anchorKey === anchorKey &&
    ticked.offsetMs === offsetMs
      ? ticked.index
      : reported;

  useEffect(() => {
    if (!isRunning || cues.length === 0) return;
    let timer: number | null = null;
    const tick = () => {
      const { baseMs, anchorKey: currentAnchorKey } = reportedRef.current;
      const index = findActiveLyricIndex(cues, getPositionMs());
      setTicked((prev) =>
        prev &&
        prev.cues === cues &&
        prev.baseMs === baseMs &&
        prev.anchorKey === currentAnchorKey &&
        prev.offsetMs === offsetMs &&
        prev.index === index
          ? prev
          : { cues, baseMs, anchorKey: currentAnchorKey, offsetMs, index },
      );
    };
    const stop = () => {
      if (timer != null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      if (timer != null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stop();
          return;
        }
        tick();
      }, TICK_MS);
    };
    start();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else {
        tick();
        start();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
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
