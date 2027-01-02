import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { usePlayerPositionNow, usePlayerProgress, usePlayerState } from '@/headless';

const PREVIOUS_RESTART_THRESHOLD_MS = 3_000;
const SEEK_STEP_MS = 5_000;
const SEEK_STEP_LARGE_MS = 15_000;

interface Scrub {
  trackUri: string;
  ms: number;
}

/** Where the seek bar is being dragged to. Kept outside of React, so only who shows it is drawn. */
function createScrub() {
  let scrub: Scrub | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => scrub,
    set: (next: Scrub | null) => {
      if (next?.ms === scrub?.ms && next?.trackUri === scrub?.trackUri) return;
      scrub = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** What the parts that follow the song need. It stays the same from one second to the next. */
export interface Seeking {
  trackUri: string | null;
  canSeek: boolean;
  seek: (positionMs: number) => unknown;
  scrub: ReturnType<typeof createScrub>;
}

/** A scrub belongs to the track it started on; when the track changes it is dropped. */
const scrubbedMs = (scrub: Scrub | null, trackUri: string | null): number | null =>
  scrub && scrub.trackUri === trackUri ? scrub.ms : null;

/**
 * Transport state of the mini player. It does NOT draw again with every second of the song: who
 * shows the position asks `useTransportPosition` for it, and the slider `useSeekSlider`. `canMove`
 * is false for those who may not seek in a Jam.
 */
export function usePlaybackTransport({ canMove = true }: { canMove?: boolean } = {}) {
  const player = usePlayerState();
  const positionNow = usePlayerPositionNow();
  const [scrub] = useState(createScrub);
  const { track, seek, previous } = player;
  const trackUri = track?.uri ?? null;

  const canSeek = Boolean(
    canMove && track && player.durationMs > 0 && player.restrictions.can_seek,
  );
  const seeking = useMemo<Seeking>(
    () => ({ trackUri, canSeek, seek: (positionMs) => seek(positionMs), scrub }),
    [trackUri, canSeek, seek, scrub],
  );

  const handlePrevious = useCallback(() => {
    const positionMs = scrubbedMs(scrub.get(), trackUri) ?? positionNow();
    if (positionMs >= PREVIOUS_RESTART_THRESHOLD_MS && canSeek) void seek(0);
    else void previous();
  }, [scrub, trackUri, positionNow, canSeek, seek, previous]);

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
    seeking,
    handlePrevious,
    isActivelyPlaying,
    playToggleBusy,
    canPlayPause,
  };
}

/** Where the song is, or where it is being dragged to. Draws again every second. */
export function useTransportPosition({ trackUri, scrub }: Seeking) {
  const { positionMs: playedMs, durationMs } = usePlayerProgress();
  const scrubMs = scrubbedMs(useSyncExternalStore(scrub.subscribe, scrub.get, scrub.get), trackUri);
  const positionMs = scrubMs ?? playedMs;
  const progress = durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;
  return { positionMs, durationMs, progress, playedMs };
}

/**
 * Seeking with the mouse and the keys. Attach the handlers to the element that acts as the slider.
 * With `circular` the song goes around it, clockwise from twelve.
 */
export function useSeekSlider(seeking: Seeking, circular = false) {
  const { trackUri, canSeek, seek, scrub } = seeking;
  const position = useTransportPosition(seeking);
  const { durationMs, playedMs } = position;
  // Measured once per drag: it cannot move under the pointer, and asking on every move costs a layout.
  const drag = useRef<{ trackUri: string; rect: DOMRect } | null>(null);
  // Nobody will let go of a slider that is gone.
  useEffect(
    () => () => {
      drag.current = null;
      scrub.set(null);
    },
    [scrub],
  );

  const positionFromPointer = useCallback(
    (rect: DOMRect, clientX: number, clientY: number): number => {
      if (durationMs <= 0 || rect.width <= 0) return 0;
      if (circular) {
        const angle = Math.atan2(
          clientX - rect.left - rect.width / 2,
          rect.top + rect.height / 2 - clientY,
        );
        return Math.round(((angle / (2 * Math.PI) + 1) % 1) * durationMs);
      }
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return Math.round(ratio * durationMs);
    },
    [durationMs, circular],
  );

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!canSeek || !trackUri || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const rect = e.currentTarget.getBoundingClientRect();
      drag.current = { trackUri, rect };
      scrub.set({ trackUri, ms: positionFromPointer(rect, e.clientX, e.clientY) });
    },
    [canSeek, trackUri, scrub, positionFromPointer],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!trackUri || drag.current?.trackUri !== trackUri) return;
      scrub.set({ trackUri, ms: positionFromPointer(drag.current.rect, e.clientX, e.clientY) });
    },
    [trackUri, scrub, positionFromPointer],
  );

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const dragged = drag.current;
      drag.current = null;
      scrub.set(null);
      if (!dragged || dragged.trackUri !== trackUri || !canSeek) return;
      void seek(positionFromPointer(dragged.rect, e.clientX, e.clientY));
    },
    [trackUri, canSeek, seek, scrub, positionFromPointer],
  );

  const onPointerCancel = useCallback(() => {
    drag.current = null;
    scrub.set(null);
  }, [scrub]);

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!canSeek) return;
      const step = e.shiftKey ? SEEK_STEP_LARGE_MS : SEEK_STEP_MS;
      let next: number | null = null;
      if (e.key === 'ArrowRight') next = Math.min(durationMs, playedMs + step);
      else if (e.key === 'ArrowLeft') next = Math.max(0, playedMs - step);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = durationMs;
      if (next != null) {
        e.preventDefault();
        void seek(next);
      }
    },
    [canSeek, durationMs, playedMs, seek],
  );

  return {
    position,
    seekHandlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown },
  };
}
