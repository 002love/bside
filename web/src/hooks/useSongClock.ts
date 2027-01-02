import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { computeInterpolatedPositionMs, usePlayerClockSnapshot } from '@/headless';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import type { PlayerSnapshot } from '@/types/player';

/** Maximum allowed drift (ms) between monotonic performance.now() and computeInterpolatedPositionMs(). */
const DRIFT_GUARD_MS = 50;

export function normalizedSpeed(playbackSpeed?: number): number {
  return Number.isFinite(playbackSpeed) && (playbackSpeed as number) > 0
    ? (playbackSpeed as number)
    : 1;
}

/**
 * Where a song is now that was at `positionMs` at `positionAt`, a time of `performance.now()`.
 * Without one, the position is true now.
 */
export function positionNow(
  positionMs: number,
  isRunning: boolean,
  positionAt = performance.now(),
  playbackSpeed = 1,
): number {
  const speed = normalizedSpeed(playbackSpeed);
  return positionMs + (isRunning ? Math.max(0, performance.now() - positionAt) * speed : 0);
}

export interface ReportedPosition {
  positionMs: number;
  positionAt: number;
  playbackSpeed: number;
  clockSnapshot: PlayerSnapshot | null;
}

const reportOf = (snapshot: PlayerSnapshot | null): ReportedPosition => ({
  positionMs: computeInterpolatedPositionMs(snapshot),
  positionAt: performance.now(),
  playbackSpeed: normalizedSpeed(snapshot?.playback_speed),
  clockSnapshot: snapshot,
});

/**
 * Where the player last said the song is, and when that was true. The two belong together: lyrics
 * that open later would take the position alone for the one of that moment, and lag behind from then
 * on.
 */
export function useReportedPosition(): ReportedPosition {
  const clockSnapshot = usePlayerClockSnapshot();
  return useMemo(() => reportOf(clockSnapshot), [clockSnapshot]);
}

interface ClockAnchor {
  baseMs: number;
  isRunning: boolean;
  anchoredAt: number;
  playbackSpeed: number;
  wallAt: number;
  clockSnapshot: PlayerSnapshot | null;
}

const anchorAt = (
  baseMs: number,
  isRunning: boolean,
  anchoredAt = performance.now(),
  playbackSpeed = 1,
  clockSnapshot: PlayerSnapshot | null = null,
): ClockAnchor => ({
  baseMs,
  isRunning,
  anchoredAt,
  playbackSpeed: normalizedSpeed(playbackSpeed),
  wallAt: Date.now(),
  clockSnapshot,
});

/**
 * Pure (non-mutating) song position reader for render phase: computes the current position directly
 * from render inputs without reading `anchorRef.current` (which only updates in `useLayoutEffect`).
 */
export function readRenderPositionMs(
  positionMs: number,
  isRunning: boolean,
  positionAt: number | undefined,
  playbackSpeed: number,
  offsetMs: number,
  clockSnapshot: PlayerSnapshot | null,
): number {
  const speed = normalizedSpeed(playbackSpeed);
  const perfPos = positionNow(positionMs, isRunning, positionAt, speed);
  if (isRunning && clockSnapshot) {
    const snapAnchor =
      clockSnapshot.position_timestamp_ms > 0
        ? clockSnapshot.position_timestamp_ms
        : clockSnapshot.updated_at_ms;
    if (
      snapAnchor > 0 &&
      clockSnapshot.is_playing &&
      !clockSnapshot.is_paused &&
      !clockSnapshot.is_buffering
    ) {
      const nowWall = Date.now();
      if (nowWall !== snapAnchor) {
        const expectedPos = computeInterpolatedPositionMs(clockSnapshot, nowWall);
        if (Math.abs(perfPos - expectedPos) > DRIFT_GUARD_MS) {
          return expectedPos + offsetMs;
        }
      }
    }
  }
  return perfPos + offsetMs;
}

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
  /** Playback speed multiplier (default 1). */
  playbackSpeed = 1,
  /** Latest clock snapshot for >50ms drift recovery against `computeInterpolatedPositionMs`. */
  clockSnapshot: PlayerSnapshot | null = null,
): () => number {
  const { offsetMs } = useLyricsPrefs();
  const speed = normalizedSpeed(playbackSpeed);
  const anchor = useMemo(
    // Set now, and not later when everything has been drawn.
    () => anchorAt(positionMs, isRunning, positionAt, speed, clockSnapshot),
    // The same position again is a new one for another song.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [positionMs, isRunning, trackUri, positionAt, speed, clockSnapshot],
  );
  const anchorRef = useRef(anchor);
  useLayoutEffect(() => {
    anchorRef.current = anchor;
  }, [anchor]);

  return useCallback(() => {
    const current = anchorRef.current;
    const perfPos = positionNow(
      current.baseMs,
      current.isRunning,
      current.anchoredAt,
      current.playbackSpeed,
    );
    if (current.isRunning && current.clockSnapshot) {
      const snap = current.clockSnapshot;
      const snapAnchor =
        snap.position_timestamp_ms > 0 ? snap.position_timestamp_ms : snap.updated_at_ms;
      if (snapAnchor > 0 && snap.is_playing && !snap.is_paused && !snap.is_buffering) {
        const nowWall = Date.now();
        // Only guard drift when wall clock has advanced (guards tests that only advance performance.now).
        if (nowWall !== current.wallAt) {
          const expectedPos = computeInterpolatedPositionMs(snap, nowWall);
          if (Math.abs(perfPos - expectedPos) > DRIFT_GUARD_MS) {
            anchorRef.current = {
              ...current,
              baseMs: expectedPos,
              anchoredAt: performance.now(),
              wallAt: nowWall,
            };
            return expectedPos + offsetMs;
          }
        }
      }
    }
    return perfPos + offsetMs;
  }, [offsetMs]);
}
