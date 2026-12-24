import { useCallback, useLayoutEffect, useRef } from 'react';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';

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
  const anchorRef = useRef({ baseMs: positionMs, anchoredAt: 0, isRunning: false });
  useLayoutEffect(() => {
    anchorRef.current = { baseMs: positionMs, anchoredAt: performance.now(), isRunning };
  }, [positionMs, isRunning, trackUri, anchorKey]);

  return useCallback(() => {
    const anchor = anchorRef.current;
    const elapsed = anchor.isRunning ? Math.max(0, performance.now() - anchor.anchoredAt) : 0;
    return anchor.baseMs + elapsed + offsetMs;
  }, [offsetMs]);
}
