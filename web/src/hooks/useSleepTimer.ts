import { useCallback, useEffect, useState } from 'react';
import { listenToServer } from '@/lib/appStream';
import { toPlaybackApiError, type PlaybackApiError } from '@/lib/playerApi';
import {
  cancelSleepTimer,
  getSleepTimerState,
  isSleepTimerState,
  setSleepTimerDuration,
  setSleepTimerEndOfTrack,
} from '@/lib/sleepTimerApi';
import type { SleepTimerMode, SleepTimerState } from '@/types/sleepTimer';

export interface UseSleepTimerResult {
  state: SleepTimerState | null;
  active: boolean;
  mode: SleepTimerMode | null;
  remainingMs: number | null;
  pending: boolean;
  error: PlaybackApiError | null;
  setDuration: (minutes: number) => Promise<SleepTimerState | null>;
  setEndOfTrack: () => Promise<SleepTimerState | null>;
  cancel: () => Promise<SleepTimerState | null>;
  clearError: () => void;
}

interface AnchoredState {
  state: SleepTimerState;
  receivedAtMs: number;
}

type StateListener = (next: SleepTimerState) => void;
const stateListeners = new Set<StateListener>();

function broadcastState(next: SleepTimerState) {
  for (const listener of stateListeners) {
    listener(next);
  }
}

export interface UseSleepTimerOptions {
  /** Fetch the current state immediately on mount (default true). Pass false for passive listeners. */
  fetchOnMount?: boolean;
}

function computeRemainingMs(
  anchored: AnchoredState | null,
  nowMs: number,
): number | null {
  if (!anchored) return null;
  const { state } = anchored;
  if (!state.active || state.mode !== 'duration') {
    return null;
  }
  if (state.remaining_ms != null) {
    const elapsed = Math.max(0, nowMs - anchored.receivedAtMs);
    return Math.max(0, state.remaining_ms - elapsed);
  }
  if (state.ends_at_ms != null) {
    return Math.max(0, state.ends_at_ms - nowMs);
  }
  return null;
}

export function useSleepTimer(
  enabled = true,
  options?: UseSleepTimerOptions,
): UseSleepTimerResult {
  const fetchOnMount = options?.fetchOnMount ?? true;
  const [anchored, setAnchored] = useState<AnchoredState | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<PlaybackApiError | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const applyState = useCallback((next: SleepTimerState) => {
    const now = Date.now();
    setAnchored({ state: next, receivedAtMs: now });
    setNowMs(now);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await getSleepTimerState();
      if (isSleepTimerState(next)) {
        broadcastState(next);
      }
    } catch {
      // Initial/background fetch failures will recover on SSE reconnect.
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    stateListeners.add(applyState);
    if (fetchOnMount) void refresh();
    const unlisten = listenToServer({
      onOpen: () => {
        if (fetchOnMount) void refresh();
      },
      on: {
        sleep_timer: (raw) => {
          try {
            const parsed: unknown = JSON.parse(raw);
            if (isSleepTimerState(parsed)) {
              broadcastState(parsed);
              setError(null);
            }
          } catch {
            // Ignore malformed SSE payload.
          }
        },
      },
    });
    return () => {
      stateListeners.delete(applyState);
      unlisten();
    };
  }, [enabled, fetchOnMount, refresh, applyState]);

  const state = anchored?.state ?? null;
  const shouldTick = Boolean(enabled && state?.active && state.mode === 'duration');

  useEffect(() => {
    if (!shouldTick) return;
    let id: number | null = null;

    const stop = () => {
      if (id != null) {
        window.clearInterval(id);
        id = null;
      }
    };
    const start = () => {
      if (id != null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      id = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stop();
          return;
        }
        setNowMs(Date.now());
      }, 1000);
    };

    setNowMs(Date.now());
    start();

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        setNowMs(Date.now());
        start();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [shouldTick]);

  const runAction = useCallback(
    async (action: () => Promise<SleepTimerState>): Promise<SleepTimerState | null> => {
      setPending(true);
      setError(null);
      try {
        const next = await action();
        broadcastState(next);
        return next;
      } catch (err) {
        setError(toPlaybackApiError(err));
        return null;
      } finally {
        setPending(false);
      }
    },
    [applyState],
  );

  const setDuration = useCallback(
    (minutes: number) => runAction(() => setSleepTimerDuration(minutes)),
    [runAction],
  );

  const setEndOfTrack = useCallback(
    () => runAction(() => setSleepTimerEndOfTrack()),
    [runAction],
  );

  const cancel = useCallback(
    () => runAction(() => cancelSleepTimer()),
    [runAction],
  );

  const clearError = useCallback(() => setError(null), []);

  const remainingMs = computeRemainingMs(anchored, nowMs);

  return {
    state,
    active: Boolean(state?.active),
    mode: state?.active ? state.mode : null,
    remainingMs,
    pending,
    error,
    setDuration,
    setEndOfTrack,
    cancel,
    clearError,
  };
}
