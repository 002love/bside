import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  normalizedSpeed,
  readRenderPositionMs,
  useSongClock,
} from '@/hooks/useSongClock';
import { findActiveLyricIndex, lineCues, withBreaks } from '@/lib/lyrics';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import type { LyricLine, PlayerSnapshot, TrackLyrics } from '@/types/player';

export interface SungLine {
  isSynced: boolean;
  /** With an empty line wherever nobody sings for a while. */
  lines: LyricLine[];
  /** When each of them takes over from the one before it. */
  cues: Pick<LyricLine, 'start_time_ms'>[];
  /** -1 before the first line, and for lyrics without times. */
  activeIndex: number;
  /** Stable ref-backed song position reader for effects, timers, and animation frames. */
  getPositionMs: () => number;
  /** Pure render-phase song position reader derived directly from current render inputs. */
  getRenderPositionMs: () => number;
}

/** Finds the earliest cue timestamp strictly after `currentPosMs`, or `null` after the last cue. */
function nextCueTimeMs(
  cues: readonly Pick<LyricLine, 'start_time_ms'>[],
  activeIndex: number,
  currentPosMs: number,
): number | null {
  for (let i = Math.max(0, activeIndex + 1); i < cues.length; i += 1) {
    const start = cues[i]?.start_time_ms;
    if (start != null && start > currentPosMs) return start;
  }
  let earliest: number | null = null;
  for (let i = 0; i < cues.length; i += 1) {
    const start = cues[i]?.start_time_ms;
    if (start != null && start > currentPosMs && (earliest == null || start < earliest)) {
      earliest = start;
    }
  }
  return earliest;
}

/**
 * Tracks `isRunning: false -> true` transitions purely during render (committed in `useLayoutEffect`)
 * so resuming after a pause/cover/browse invalidates stale `ticked` state synchronously without
 * snapping backwards when pausing (`true -> false`).
 */
class ResumeEpoch {
  private committedRunning: boolean | null = null;
  private epoch = 0;

  peek(isRunning: boolean): number {
    return isRunning && this.committedRunning === false ? this.epoch + 1 : this.epoch;
  }

  commit(isRunning: boolean): void {
    if (isRunning && this.committedRunning === false) {
      this.epoch += 1;
    }
    this.committedRunning = isRunning;
  }
}

/** Follows the song through its lyrics. The player tells the position only now and then. */
export function useSungLine(
  lyrics: TrackLyrics | null,
  positionMs: number,
  isRunning: boolean,
  /** Another line is being sung. */
  onLine?: () => void,
  /** When the position was true. It also tells a restart or a seek to the same place apart. */
  positionAt?: number,
  /** Playback speed multiplier (default 1). */
  playbackSpeed = 1,
  /** Latest clock snapshot for >50ms drift recovery against `computeInterpolatedPositionMs`. */
  clockSnapshot: PlayerSnapshot | null = null,
): SungLine {
  const { offsetMs } = useLyricsPrefs();
  const speed = normalizedSpeed(playbackSpeed);
  const isSynced = lyrics?.sync_type === 'synced';
  const lines = useMemo(() => {
    const all = lyrics?.lines ?? [];
    return isSynced ? withBreaks(all) : all;
  }, [lyrics, isSynced]);
  const cues = useMemo(() => (isSynced ? lineCues(lines) : []), [lines, isSynced]);

  const getPositionMs = useSongClock(
    positionMs,
    isRunning,
    lyrics?.track_uri,
    positionAt,
    speed,
    clockSnapshot,
  );
  const getRenderPositionMs = useCallback(
    () =>
      readRenderPositionMs(
        positionMs,
        isRunning,
        positionAt,
        speed,
        offsetMs,
        clockSnapshot,
      ),
    [positionMs, isRunning, positionAt, speed, offsetMs, clockSnapshot],
  );

  const resumeTracker = useMemo(() => new ResumeEpoch(), []);
  const resumeEpoch = resumeTracker.peek(isRunning);
  useLayoutEffect(() => {
    resumeTracker.commit(isRunning);
  }, [resumeTracker, isRunning]);

  // The line at once, also for words that open long after the report.
  const reported = useMemo(
    () => findActiveLyricIndex(cues, getRenderPositionMs()),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `resumeEpoch` forces a fresh render-time read on resume
    [cues, getRenderPositionMs, resumeEpoch],
  );
  // Between two reports. It only counts for the report it was reckoned from.
  const [ticked, setTicked] = useState<{
    cues: SungLine['cues'];
    baseMs: number;
    positionAt: number | undefined;
    playbackSpeed: number;
    offsetMs: number;
    resumeEpoch: number;
    index: number;
  } | null>(null);
  const activeIndex =
    ticked &&
    ticked.cues === cues &&
    ticked.baseMs === positionMs &&
    ticked.positionAt === positionAt &&
    ticked.playbackSpeed === speed &&
    ticked.offsetMs === offsetMs &&
    ticked.resumeEpoch === resumeEpoch
      ? ticked.index
      : reported;

  const latestIndexRef = useRef(activeIndex);
  useLayoutEffect(() => {
    latestIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    if (!isRunning || cues.length === 0) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    const syncAndArm = () => {
      stop();
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const posMs = getPositionMs();
      const index = findActiveLyricIndex(cues, posMs);
      if (index !== latestIndexRef.current) {
        latestIndexRef.current = index;
        setTicked({
          cues,
          baseMs: positionMs,
          positionAt,
          playbackSpeed: speed,
          offsetMs,
          resumeEpoch,
          index,
        });
      }
      const nextMs = nextCueTimeMs(cues, index, posMs);
      if (nextMs == null) return;
      const delayMs = Math.max(1, Math.ceil((nextMs - posMs) / speed));
      timer = window.setTimeout(syncAndArm, delayMs);
    };

    syncAndArm();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else syncAndArm();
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
  }, [
    isRunning,
    cues,
    positionMs,
    positionAt,
    speed,
    offsetMs,
    resumeEpoch,
    clockSnapshot,
    getPositionMs,
  ]);

  const onLineRef = useRef(onLine);
  useEffect(() => {
    onLineRef.current = onLine;
  }, [onLine]);
  useEffect(() => {
    if (activeIndex >= 0) onLineRef.current?.();
  }, [activeIndex, cues]);

  return { isSynced, lines, cues, activeIndex, getPositionMs, getRenderPositionMs };
}
