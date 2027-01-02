import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { INIT_REST_WATCHDOG_MS, isStreamConnecting, listenToServer } from '@/lib/appStream';
import {
  computeEstimatedHostPositionMs,
  getListenAlongState,
  isListenAlongState,
  normalizeSpotifyUserId,
  resyncListenAlong,
  startListenAlong,
  stopListenAlong,
  updateListenAlongSettings,
} from '@/lib/listenAlongApi';
import { PlaybackApiError, toPlaybackApiError } from '@/lib/playerApi';
import type {
  ListenAlongSettings,
  ListenAlongState,
  ListenAlongStatus,
  ListenAlongTarget,
  ResyncListenAlongPayload,
  StartListenAlongPayload,
  StopListenAlongPayload,
  UpdateListenAlongSettingsPayload,
} from '@/types/listenAlong';

const DEFAULT_TICK_MS = 500;
const DEFAULT_FALLBACK_POLL_MS = 10_000;

const DEFAULT_SETTINGS: ListenAlongSettings = {
  device_id: null,
  sync_pause: true,
  auto_resync: true,
  drift_threshold_ms: 5_000,
  latency_offset_ms: 500,
  auto_stop_on_manual_change: false,
};

export interface UseListenAlongOptions {
  tickMs?: number;
  fallbackPollMs?: number;
  enabled?: boolean;
}

export type StartListenAlongOptions = Omit<StartListenAlongPayload, 'user_uri'>;

export interface ListenAlongProgress {
  estimatedHostPositionMs: number | null;
  hostProgress: number | null;
}

export interface UseListenAlongStateResult {
  state: ListenAlongState | null;
  loading: boolean;
  active: boolean;
  status: ListenAlongStatus;
  target: ListenAlongTarget | null;
  settings: ListenAlongSettings;
  resolvedDeviceId: string | null;
  driftMs: number | null;
  diverged: boolean;
  syncCount: number;
  pendingAction: string | null;
  error: PlaybackApiError | null;
  isFollowing: (userUri: string) => boolean;
  refresh: () => Promise<ListenAlongState | null>;
  start: (
    userUri: string,
    options?: StartListenAlongOptions,
  ) => Promise<ListenAlongState | null>;
  stop: (options?: StopListenAlongPayload) => Promise<ListenAlongState | null>;
  toggle: (
    userUri: string,
    options?: StartListenAlongOptions,
  ) => Promise<ListenAlongState | null>;
  resync: (
    options?: ResyncListenAlongPayload,
  ) => Promise<ListenAlongState | null>;
  updateSettings: (
    patch: UpdateListenAlongSettingsPayload,
  ) => Promise<ListenAlongState | null>;
  clearError: () => void;
}

export interface UseListenAlongResult
  extends UseListenAlongStateResult,
    ListenAlongProgress {}

function useListenAlongProgressClock(
  state: ListenAlongState | null,
  tickMs: number,
  enabled: boolean,
): ListenAlongProgress {
  const [now, setNow] = useState<number>(() => Date.now());
  const target = state?.target ?? null;

  // Lightweight 500ms ticker ONLY while actively following a playing host
  const shouldTick = Boolean(enabled && state?.active && target?.playing);

  useEffect(() => {
    setNow(Date.now());
  }, [state]);

  useEffect(() => {
    if (!shouldTick) return;
    const intervalMs = Math.max(100, tickMs);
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
        setNow(Date.now());
      }, intervalMs);
    };

    setNow(Date.now());
    start();

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        setNow(Date.now());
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
  }, [shouldTick, tickMs]);

  return useMemo(() => {
    const estimatedHostPositionMs = computeEstimatedHostPositionMs(target, now);
    const hostProgress =
      estimatedHostPositionMs == null ||
      !target?.duration_ms ||
      target.duration_ms <= 0
        ? null
        : Math.min(1, Math.max(0, estimatedHostPositionMs / target.duration_ms));
    return { estimatedHostPositionMs, hostProgress };
  }, [target, now]);
}

function useListenAlongCore(
  options: UseListenAlongOptions = {},
): UseListenAlongStateResult {
  const fallbackPollMs = options.fallbackPollMs ?? DEFAULT_FALLBACK_POLL_MS;
  const enabled = options.enabled ?? true;

  const [state, setState] = useState<ListenAlongState | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<PlaybackApiError | null>(null);

  const fallbackTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const stateRef = useRef<ListenAlongState | null>(null);
  const lastStateJsonRef = useRef<string | null>(null);
  const actionSeqRef = useRef(0);

  stateRef.current = state;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyState = useCallback((next: ListenAlongState) => {
    if (!mountedRef.current) return;
    const serialized = JSON.stringify({
      ...next,
      updated_at_ms: 0,
      drift_ms: next.drift_ms == null ? null : Math.round(next.drift_ms / 100),
    });
    if (serialized === lastStateJsonRef.current) {
      setLoading(false);
      return;
    }
    lastStateJsonRef.current = serialized;
    stateRef.current = next;
    setState(next);
    setLoading(false);
  }, []);

  const fetchState = useCallback(async (): Promise<ListenAlongState | null> => {
    try {
      const data = await getListenAlongState();
      if (isListenAlongState(data)) {
        applyState(data);
        return data;
      }
      return null;
    } catch {
      // Keep previous state when listen-along endpoint is temporarily unreachable
      return null;
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [applyState]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }

    let active = true;
    let hasInitial = false;
    let fallbackActive = false;
    let initWatchdog: number | null = null;

    const clearInitWatchdog = () => {
      if (initWatchdog != null) {
        window.clearTimeout(initWatchdog);
        initWatchdog = null;
      }
    };

    const stopFallbackTimer = () => {
      if (fallbackTimerRef.current != null) {
        window.clearInterval(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
    };

    const startFallbackTimer = () => {
      if (!active || !fallbackActive || fallbackTimerRef.current != null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      fallbackTimerRef.current = window.setInterval(() => {
        if (!active) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stopFallbackTimer();
          return;
        }
        void fetchState();
      }, fallbackPollMs);
    };

    const clearFallback = () => {
      fallbackActive = false;
      stopFallbackTimer();
    };

    const startFallback = () => {
      fallbackActive = true;
      if (!hasInitial) {
        clearInitWatchdog();
        void fetchState().then((res) => {
          if (res) hasInitial = true;
        });
      }
      startFallbackTimer();
    };

    const handleVisibility = () => {
      if (!active) return;
      if (document.visibilityState === 'hidden') {
        stopFallbackTimer();
      } else if (fallbackActive) {
        void fetchState();
        startFallbackTimer();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    const handleEventData = (raw: string) => {
      if (!active || !raw) return;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isListenAlongState(parsed)) {
          hasInitial = true;
          clearInitWatchdog();
          applyState(parsed);
        }
      } catch {
        // Ignore malformed SSE keepalive/comments
      }
    };

    const stopListening = listenToServer({
      on: { listen_along: handleEventData },
      onOpen: clearFallback,
      onLost: startFallback,
    });

    if (!hasInitial) {
      if (isStreamConnecting()) {
        initWatchdog = window.setTimeout(() => {
          initWatchdog = null;
          if (active && !hasInitial) {
            void fetchState().then((res) => {
              if (res) hasInitial = true;
            });
          }
        }, INIT_REST_WATCHDOG_MS);
      } else if (!fallbackActive) {
        void fetchState().then((res) => {
          if (res) hasInitial = true;
        });
      }
    }

    return () => {
      active = false;
      clearInitWatchdog();
      clearFallback();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      stopListening();
    };
  }, [applyState, enabled, fallbackPollMs, fetchState]);

  const runAction = useCallback(
    async (
      actionName: string,
      executor: () => Promise<ListenAlongState>,
    ): Promise<ListenAlongState | null> => {
      const seq = ++actionSeqRef.current;
      setPendingAction(actionName);
      setError(null);

      try {
        const next = await executor();
        if (isListenAlongState(next)) {
          applyState(next);
          return next;
        }
        return null;
      } catch (err) {
        const apiError = toPlaybackApiError(err);
        if (mountedRef.current) {
          setError(apiError);
        }
        return null;
      } finally {
        if (mountedRef.current && actionSeqRef.current === seq) {
          setPendingAction(null);
        }
      }
    },
    [applyState],
  );

  const isFollowing = useCallback((userUri: string): boolean => {
    const current = stateRef.current;
    if (!current?.active || !current.target?.user_uri) return false;
    const candidateId = normalizeSpotifyUserId(userUri);
    const targetId = normalizeSpotifyUserId(current.target.user_uri);
    return candidateId !== '' && candidateId === targetId;
  }, []);

  const refresh = useCallback(
    () => runAction('refresh', () => getListenAlongState()),
    [runAction],
  );

  const start = useCallback(
    (userUri: string, startOptions?: StartListenAlongOptions) =>
      runAction('start', () =>
        startListenAlong({
          user_uri: userUri,
          ...startOptions,
        }),
      ),
    [runAction],
  );

  const stop = useCallback(
    (stopOptions?: StopListenAlongPayload) =>
      runAction('stop', () => stopListenAlong(stopOptions)),
    [runAction],
  );

  const toggle = useCallback(
    (userUri: string, startOptions?: StartListenAlongOptions) => {
      if (isFollowing(userUri)) {
        return stop();
      }
      return start(userUri, startOptions);
    },
    [isFollowing, start, stop],
  );

  const resync = useCallback(
    (resyncOptions?: ResyncListenAlongPayload) =>
      runAction('resync', () => resyncListenAlong(resyncOptions)),
    [runAction],
  );

  const updateSettings = useCallback(
    (patch: UpdateListenAlongSettingsPayload) =>
      runAction('updateSettings', () => updateListenAlongSettings(patch)),
    [runAction],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const target = state?.target ?? null;

  return useMemo<UseListenAlongStateResult>(
    () => ({
      state,
      loading,
      active: state?.active ?? false,
      status: state?.status ?? 'idle',
      target,
      settings: state?.settings ?? DEFAULT_SETTINGS,
      resolvedDeviceId: state?.resolved_device_id ?? null,
      driftMs: state?.drift_ms ?? null,
      diverged: state?.diverged ?? false,
      syncCount: state?.sync_count ?? 0,
      pendingAction,
      error,
      isFollowing,
      refresh,
      start,
      stop,
      toggle,
      resync,
      updateSettings,
      clearError,
    }),
    [
      state,
      loading,
      target,
      pendingAction,
      error,
      isFollowing,
      refresh,
      start,
      stop,
      toggle,
      resync,
      updateSettings,
      clearError,
    ],
  );
}

export function useListenAlong(
  options: UseListenAlongOptions = {},
): UseListenAlongResult {
  const tickMs = options.tickMs ?? DEFAULT_TICK_MS;
  const enabled = options.enabled ?? true;
  const core = useListenAlongCore(options);
  const progress = useListenAlongProgressClock(core.state, tickMs, enabled);

  return useMemo(
    () => ({
      ...core,
      ...progress,
    }),
    [core, progress],
  );
}

interface ListenAlongClockStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ListenAlongProgress;
}

function computeListenAlongProgress(
  state: ListenAlongState | null,
  now: number,
): ListenAlongProgress {
  const target = state?.target ?? null;
  const estimatedHostPositionMs = computeEstimatedHostPositionMs(target, now);
  const hostProgress =
    estimatedHostPositionMs == null ||
    !target?.duration_ms ||
    target.duration_ms <= 0
      ? null
      : Math.min(1, Math.max(0, estimatedHostPositionMs / target.duration_ms));
  return { estimatedHostPositionMs, hostProgress };
}

const ListenAlongStateContext = createContext<UseListenAlongStateResult | null>(null);
const ListenAlongClockStoreContext = createContext<ListenAlongClockStore | null>(null);

export interface ListenAlongProviderProps {
  children: ReactNode;
  options?: UseListenAlongOptions;
}

export function ListenAlongProvider({
  children,
  options,
}: ListenAlongProviderProps) {
  const tickMs = Math.max(100, options?.tickMs ?? DEFAULT_TICK_MS);
  const enabled = options?.enabled ?? true;
  const core = useListenAlongCore(options);

  const stateRef = useRef<ListenAlongState | null>(core.state);
  const configRef = useRef({ tickMs, enabled });
  configRef.current = { tickMs, enabled };
  const listenersRef = useRef(new Set<() => void>());
  const timerRef = useRef<number | null>(null);
  const visListenerRef = useRef<(() => void) | null>(null);
  const [firstProgress] = useState(() => computeListenAlongProgress(core.state, Date.now()));
  const snapshotRef = useRef<ListenAlongProgress>(firstProgress);

  const stopTimer = useCallback(() => {
    if (timerRef.current != null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const emitProgress = useCallback(() => {
    const next = computeListenAlongProgress(stateRef.current, Date.now());
    const prev = snapshotRef.current;
    if (
      prev.estimatedHostPositionMs === next.estimatedHostPositionMs &&
      prev.hostProgress === next.hostProgress
    ) {
      return;
    }
    snapshotRef.current = next;
    listenersRef.current.forEach((listener) => listener());
  }, []);

  const syncTimer = useCallback(() => {
    const current = stateRef.current;
    const { tickMs: ms, enabled: isEnabled } = configRef.current;
    const shouldTick = Boolean(
      listenersRef.current.size > 0 &&
        isEnabled &&
        current?.active &&
        current.target?.playing &&
        (typeof document === 'undefined' || document.visibilityState !== 'hidden'),
    );
    if (!shouldTick) {
      stopTimer();
      return;
    }
    if (timerRef.current == null) {
      timerRef.current = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stopTimer();
          return;
        }
        emitProgress();
      }, ms);
    }
  }, [emitProgress, stopTimer]);

  // Keep snapshot & timer in sync when listen-along state/options change.
  stateRef.current = core.state;
  useEffect(() => {
    emitProgress();
    stopTimer();
    syncTimer();
  }, [core.state, tickMs, enabled, emitProgress, stopTimer, syncTimer]);

  useEffect(() => {
    return () => {
      stopTimer();
      if (visListenerRef.current && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', visListenerRef.current);
        visListenerRef.current = null;
      }
    };
  }, [stopTimer]);

  const clockStore = useMemo<ListenAlongClockStore>(
    () => ({
      subscribe: (listener) => {
        const wasEmpty = listenersRef.current.size === 0;
        listenersRef.current.add(listener);
        if (wasEmpty) {
          snapshotRef.current = computeListenAlongProgress(stateRef.current, Date.now());
          if (typeof document !== 'undefined') {
            const onVisibility = () => {
              if (document.visibilityState === 'hidden') {
                stopTimer();
              } else {
                emitProgress();
                syncTimer();
              }
            };
            visListenerRef.current = onVisibility;
            document.addEventListener('visibilitychange', onVisibility);
          }
        }
        syncTimer();
        return () => {
          listenersRef.current.delete(listener);
          if (listenersRef.current.size === 0) {
            stopTimer();
            if (visListenerRef.current && typeof document !== 'undefined') {
              document.removeEventListener('visibilitychange', visListenerRef.current);
              visListenerRef.current = null;
            }
          }
        };
      },
      getSnapshot: () => snapshotRef.current,
    }),
    [emitProgress, stopTimer, syncTimer],
  );

  return createElement(
    ListenAlongStateContext.Provider,
    { value: core },
    createElement(ListenAlongClockStoreContext.Provider, { value: clockStore }, children),
  );
}

/**
 * Subscribe to listen-along state & actions WITHOUT re-rendering on the 500ms host-clock tick.
 */
export function useListenAlongState(): UseListenAlongStateResult {
  const ctx = useContext(ListenAlongStateContext);
  if (!ctx) {
    throw new Error(
      'useListenAlongState must be used within a ListenAlongProvider',
    );
  }
  return ctx;
}

/**
 * Subscribe ONLY to the ticking host progress (`estimatedHostPositionMs`, `hostProgress`).
 * The underlying timer only runs while at least one consumer is mounted and the tab is visible.
 */
export function useListenAlongProgress(): ListenAlongProgress {
  const store = useContext(ListenAlongClockStoreContext);
  if (!store) {
    throw new Error(
      'useListenAlongProgress must be used within a ListenAlongProvider',
    );
  }
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export function useListenAlongContext(): UseListenAlongResult {
  const core = useListenAlongState();
  const progress = useListenAlongProgress();
  return useMemo(
    () => ({
      ...core,
      ...progress,
    }),
    [core, progress],
  );
}
