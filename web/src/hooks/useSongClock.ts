import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';

/** The position is true now, and not later when everything has been drawn. */
const anchorNow = (baseMs: number, isRunning: boolean) => ({
  baseMs,
  isRunning,
  anchoredAt: performance.now(),
});

/**
 * Where the song is right now. The player tells the position only now and then, and the listener
 * can move it in the settings if their speakers are late.
 */
export function useSongClock(
  positionMs: number,
  isRunning: boolean,
  trackUri?: string,
  anchorKey?: string | number,
): () => number {
  const { offsetMs } = useLyricsPrefs();
  const anchor = useMemo(
    () => anchorNow(positionMs, isRunning),
    // The same position again is a new one when the song starts over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [positionMs, isRunning, trackUri, anchorKey],
  );
  const anchorRef = useRef(anchor);
  useLayoutEffect(() => {
    anchorRef.current = anchor;
  }, [anchor]);

  return useCallback(() => {
    const anchor = anchorRef.current;
    const elapsed = anchor.isRunning ? Math.max(0, performance.now() - anchor.anchoredAt) : 0;
    return anchor.baseMs + elapsed + offsetMs;
  }, [offsetMs]);
}
