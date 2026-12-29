import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { usePlayerContext } from '@/headless';

const PREVIOUS_RESTART_THRESHOLD_MS = 3_000;
const SEEK_STEP_MS = 5_000;
const SEEK_STEP_LARGE_MS = 15_000;

/**
 * Seek scrubbing and transport state shared by the player dock and the fullscreen view.
 * Each caller gets its own scrub state; attach `seekTrackRef` and `seekHandlers` to the
 * element that acts as the seek slider. `canMove` is false for those who may not seek in a Jam.
 */
export function usePlaybackTransport({
  canMove = true, circular = false,
}: { canMove?: boolean; circular?: boolean } = {}) {
  const player = usePlayerContext();
  const track = player.track;

  const seekTrackRef = useRef<HTMLDivElement>(null);
  // A scrub belongs to the track it started on; when the track changes it is dropped.
  const [scrub, setScrub] = useState<{ trackUri: string; ms: number } | null>(null);
  const scrubTrackUriRef = useRef<string | null>(null);
  const trackUri = track?.uri ?? null;
  const scrubMs = scrub && scrub.trackUri === trackUri ? scrub.ms : null;

  const canSeek = Boolean(
    canMove && track && player.durationMs > 0 && player.restrictions.can_seek,
  );
  const displayPositionMs = scrubMs ?? player.positionMs;
  const displayProgress =
    player.durationMs > 0 ? Math.min(1, Math.max(0, displayPositionMs / player.durationMs)) : 0;

  const positionFromPointer = useCallback(
    (clientX: number, clientY: number): number => {
      const el = seekTrackRef.current;
      if (!el || player.durationMs <= 0) return 0;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      if (circular) {
        const angle = Math.atan2(clientX - rect.left - rect.width / 2, rect.top + rect.height / 2 - clientY);
        return Math.round(((angle / (2 * Math.PI) + 1) % 1) * player.durationMs);
      }
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return Math.round(ratio * player.durationMs);
    },
    [player.durationMs, circular],
  );

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!canSeek || !trackUri || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      scrubTrackUriRef.current = trackUri;
      setScrub({ trackUri, ms: positionFromPointer(e.clientX, e.clientY) });
    },
    [canSeek, trackUri, positionFromPointer],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!trackUri || scrubTrackUriRef.current !== trackUri) return;
      setScrub({ trackUri, ms: positionFromPointer(e.clientX, e.clientY) });
    },
    [trackUri, positionFromPointer],
  );

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const wasScrubbing = trackUri !== null && scrubTrackUriRef.current === trackUri;
      scrubTrackUriRef.current = null;
      setScrub(null);
      if (!wasScrubbing || !canSeek) return;
      void player.seek(positionFromPointer(e.clientX, e.clientY));
    },
    [trackUri, player, positionFromPointer, canSeek],
  );

  const onPointerCancel = useCallback(() => {
    scrubTrackUriRef.current = null;
    setScrub(null);
  }, []);

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!canSeek) return;
      const step = e.shiftKey ? SEEK_STEP_LARGE_MS : SEEK_STEP_MS;
      let next: number | null = null;
      if (e.key === 'ArrowRight') next = Math.min(player.durationMs, player.positionMs + step);
      else if (e.key === 'ArrowLeft') next = Math.max(0, player.positionMs - step);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = player.durationMs;
      if (next != null) {
        e.preventDefault();
        void player.seek(next);
      }
    },
    [canSeek, player],
  );

  const handlePrevious = useCallback(() => {
    if (displayPositionMs >= PREVIOUS_RESTART_THRESHOLD_MS && canSeek) {
      void player.seek(0);
    } else {
      void player.previous();
    }
  }, [displayPositionMs, canSeek, player]);

  const isActivelyPlaying = player.isPlaying && !player.isPaused;
  const playToggleBusy =
    player.pendingAction === 'togglePlay' ||
    player.pendingAction === 'play' ||
    player.pendingAction === 'pause' ||
    player.pendingAction === 'resume';
  const canPlayPause = Boolean(track || player.activeDevice);

  return {
    player,
    canSeek,
    displayPositionMs,
    displayProgress,
    scrubbing: scrubMs != null,
    seekTrackRef,
    seekHandlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown },
    handlePrevious,
    isActivelyPlaying,
    playToggleBusy,
    canPlayPause,
  };
}
