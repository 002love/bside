import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { computeInterpolatedPositionMs, usePlayerClockSnapshot } from '@/headless';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import type { PlayerSnapshot } from '@/types/player';

/**
 * Where a song is now that was at `positionMs` at `positionAt`, a time of `performance.now()`.
 * Without one, the position is true now.
 */
export function positionNow(
  positionMs: number,
  isRunning: boolean,
  positionAt = performance.now(),
): number {
  return positionMs + (isRunning ? Math.max(0, performance.now() - positionAt) : 0);
}

const reportOf = (snapshot: PlayerSnapshot | null) => ({
  positionMs: computeInterpolatedPositionMs(snapshot),
  positionAt: performance.now(),
});

/**
 * Where the player last said the song is, and when that was true. The two belong together: lyrics
 * that open later would take the position alone for the one of that moment, and lag behind from then
 * on.
 */
export function useReportedPosition(): { positionMs: number; positionAt: number } {
  const clockSnapshot = usePlayerClockSnapshot();
  return useMemo(() => reportOf(clockSnapshot), [clockSnapshot]);
}

const anchorAt = (baseMs: number, isRunning: boolean, anchoredAt = performance.now()) => ({
  baseMs,
  isRunning,
  anchoredAt,
});

/**
 * Where the song is right now. The player tells the position only now and then, and the listener
 * can move it in the settings if their speakers are late.
 */
export function useSongClock(
  positionMs: number,
  isRunning: boolean,
  trackUri?: string,
  /** When the position was true. Leave it out for one that is true as it comes. */
  positionAt?: number,
): () => number {
  const { offsetMs } = useLyricsPrefs();
  const anchor = useMemo(
    // Set now, and not later when everything has been drawn.
    () => anchorAt(positionMs, isRunning, positionAt),
    // The same position again is a new one for another song.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [positionMs, isRunning, trackUri, positionAt],
  );
  const anchorRef = useRef(anchor);
  useLayoutEffect(() => {
    anchorRef.current = anchor;
  }, [anchor]);

  return useCallback(() => {
    const { baseMs, isRunning, anchoredAt } = anchorRef.current;
    return positionNow(baseMs, isRunning, anchoredAt) + offsetMs;
  }, [offsetMs]);
}
