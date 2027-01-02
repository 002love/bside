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
  PlaybackApiError,
  addToQueue as apiAddToQueue,
  clearQueue as apiClearQueue,
  computeInterpolatedPositionMs,
  expectedEndMs,
  getNextRepeatMode,
  getNextShuffleMode,
  getPlayerState,
  getShuffleMode,
  isPlayerSnapshot,
  moveInQueue as apiMoveInQueue,
  pause as apiPause,
  play as apiPlay,
  queueAll as apiQueueAll,
  removeFromQueue as apiRemoveFromQueue,
  resume as apiResume,
  seekTo as apiSeekTo,
  setRepeat as apiSetRepeat,
  setShuffle as apiSetShuffle,
  setVolume as apiSetVolume,
  skipNext as apiSkipNext,
  skipPrevious as apiSkipPrevious,
  toPlaybackApiError,
  togglePlayback as apiTogglePlayback,
  transferPlayback as apiTransferPlayback,
} from '@/lib/playerApi';
import { CLOCK_CHECK_MS, measureClockAhead, toBrowserClock } from '@/lib/serverClock';
import type {
  MoveInQueuePayload,
  PlayCommandPayload,
  PlayerCommandResponse,
  PlayerContext,
  PlayerDevice,
  PlayerQueueItem,
  PlayerRestrictions,
  PlayerSnapshot,
  PlayerTrack,
  QueueAllResponse,
  RemoveFromQueuePayload,
  RepeatMode,
  ShuffleMode,
} from '@/types/player';

const DEFAULT_TICK_MS = 1000;
const DEFAULT_FALLBACK_POLL_MS = 10_000;

const EMPTY_DEVICES: PlayerDevice[] = [];
const EMPTY_QUEUE: PlayerQueueItem[] = [];

const DEFAULT_RESTRICTIONS: PlayerRestrictions = {
  can_pause: false,
  can_resume: false,
  can_seek: false,
  can_skip_next: false,
  can_skip_prev: false,
  can_toggle_shuffle: false,
  can_toggle_repeat_context: false,
  can_toggle_repeat_track: false,
  can_add_to_queue: false,
  can_transfer: false,
  can_dj_jump: false,
};

export interface UsePlayerOptions {
  tickMs?: number;
  fallbackPollMs?: number;
  enabled?: boolean;
}

export interface PlayerProgress {
  positionMs: number;
  durationMs: number;
  progress: number;
}

export interface UsePlayerStateResult {
  snapshot: PlayerSnapshot | null;
  loading: boolean;
  connected: boolean;
  isPlaying: boolean;
  isPaused: boolean;
  isBuffering: boolean;
  track: PlayerTrack | null;
  context: PlayerContext | null;
  devices: PlayerDevice[];
  activeDevice: PlayerDevice | null;
  queueNext: PlayerQueueItem[];
  restrictions: PlayerRestrictions;
  shuffleMode: ShuffleMode;
  repeatMode: RepeatMode;
  volumePercent: number | null;
  durationMs: number;
  pendingAction: string | null;
  error: PlaybackApiError | null;
  refresh: () => Promise<PlayerSnapshot | null>;
  play: (payload?: PlayCommandPayload) => Promise<PlayerCommandResponse | null>;
  pause: (deviceId?: string) => Promise<PlayerCommandResponse | null>;
  resume: (deviceId?: string) => Promise<PlayerCommandResponse | null>;
  togglePlay: (deviceId?: string) => Promise<PlayerCommandResponse | null>;
  next: (deviceId?: string) => Promise<PlayerCommandResponse | null>;
  previous: (deviceId?: string) => Promise<PlayerCommandResponse | null>;
  seek: (
    positionMs: number,
    deviceId?: string,
  ) => Promise<PlayerCommandResponse | null>;
  setVolume: (
    volumePercent: number,
    deviceId?: string,
  ) => Promise<PlayerCommandResponse | null>;
  setShuffle: (
    mode: ShuffleMode,
    deviceId?: string,
  ) => Promise<PlayerCommandResponse | null>;
  cycleShuffle: (deviceId?: string) => Promise<PlayerCommandResponse | null>;
  setRepeat: (
    mode: RepeatMode,
    deviceId?: string,
  ) => Promise<PlayerCommandResponse | null>;
  cycleRepeat: (deviceId?: string) => Promise<PlayerCommandResponse | null>;
  addToQueue: (
    trackUri: string,
    deviceId?: string,
  ) => Promise<PlayerCommandResponse | null>;
  /** Puts all songs of an album, a playlist or Liked Songs into the queue. */
  queueAll: (uri: string) => Promise<QueueAllResponse | null>;
  removeFromQueue: (song: RemoveFromQueuePayload) => Promise<PlayerCommandResponse | null>;
  clearQueue: () => Promise<PlayerCommandResponse | null>;
  moveInQueue: (move: MoveInQueuePayload) => Promise<PlayerCommandResponse | null>;
  transferDevice: (
    deviceId: string,
    play?: boolean,
  ) => Promise<PlayerCommandResponse | null>;
  clearError: () => void;
}

export interface UsePlayerResult extends UsePlayerStateResult, PlayerProgress {}

function usePlayerProgressClock(
  snapshot: PlayerSnapshot | null,
  tickMs: number,
  enabled: boolean,
): PlayerProgress {
  const [now, setNow] = useState<number>(() => Date.now());

  // Smooth progress ticker ONLY while actively playing (never while paused, buffering, or idle)
  const shouldTick = Boolean(
    enabled &&
      snapshot?.is_playing &&
      !snapshot.is_paused &&
      !snapshot.is_buffering,
  );

  useEffect(() => {
    setNow(Date.now());
  }, [snapshot]);

  useEffect(() => {
    if (!shouldTick) return;
    const intervalMs = Math.max(50, tickMs);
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
    const playedMs = computeInterpolatedPositionMs(snapshot, now);
    const durationMs = expectedEndMs(snapshot, playedMs);
    const positionMs = durationMs > 0 ? Math.min(playedMs, durationMs) : playedMs;
    const progress =
      durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;
    return { positionMs, durationMs, progress };
  }, [snapshot, now]);
}

interface ClockSnapshotSource {
  getSnapshot: () => PlayerSnapshot | null;
  subscribe: (listener: () => void) => () => void;
}

export type PlayerCommands = Pick<
  UsePlayerStateResult,
  | 'refresh'
  | 'play'
  | 'pause'
  | 'resume'
  | 'togglePlay'
  | 'next'
  | 'previous'
  | 'seek'
  | 'setVolume'
  | 'setShuffle'
  | 'cycleShuffle'
  | 'setRepeat'
  | 'cycleRepeat'
  | 'addToQueue'
  | 'queueAll'
  | 'removeFromQueue'
  | 'clearQueue'
  | 'moveInQueue'
  | 'transferDevice'
  | 'clearError'
>;

export interface PlayerStore {
  getSnapshot: () => PlayerSnapshot | null;
  subscribe: (listener: () => void) => () => void;
  commands: PlayerCommands;
}

function withVolume(device: PlayerDevice, percent: number): PlayerDevice {
  return { ...device, volume_percent: percent, volume_raw: Math.round(percent * 65535 / 100) };
}

/**
 * Exclude volatile position/timestamp fields so periodic position heartbeats
 * do not replace PlayerStateContext or re-render state-only subscribers.
 */
function serializeStructuralSnapshot(s: PlayerSnapshot): string {
  return JSON.stringify({
    ...s,
    position_ms: 0,
    position_timestamp_ms: 0,
    updated_at_ms: 0,
  });
}

function serializeClockSnapshot(s: PlayerSnapshot): string {
  const anchor = s.position_timestamp_ms > 0 ? s.position_timestamp_ms : s.updated_at_ms;
  return `${s.connected ? 1 : 0}|${s.is_playing ? 1 : 0}|${s.is_paused ? 1 : 0}|${s.is_buffering ? 1 : 0}|${s.playback_speed}|${s.position_ms}|${anchor}|${s.duration_ms}|${s.plays_until_ms ?? ''}|${s.track?.uri ?? ''}|${s.track?.duration_ms ?? ''}`;
}

function removedQueueKey(queueId: string, trackUri: string): string {
  return `${queueId}\0${trackUri}`;
}

function withoutRemovedQueueItems(
  snapshot: PlayerSnapshot,
  removed: ReadonlyMap<string, { queueId: string; trackUri: string }>,
): PlayerSnapshot {
  if (removed.size === 0) return snapshot;
  const queued = Math.min(snapshot.queued ?? 0, snapshot.queue_next.length);
  if (queued === 0) return snapshot;
  let dropped = 0;
  const nextQueue: PlayerQueueItem[] = [];
  for (let i = 0; i < snapshot.queue_next.length; i += 1) {
    const item = snapshot.queue_next[i];
    if (item.queue_id && removed.has(removedQueueKey(item.queue_id, item.uri))) {
      dropped += 1;
      continue;
    }
    nextQueue.push(item);
  }
  if (dropped === 0) return snapshot;
  return {
    ...snapshot,
    queue_next: nextQueue,
    queued: Math.max(0, (snapshot.queued ?? 0) - dropped),
  };
}

function withoutManualQueue(snapshot: PlayerSnapshot): PlayerSnapshot {
  const queued = Math.min(snapshot.queued ?? 0, snapshot.queue_next.length);
  if (queued === 0 && (snapshot.queued ?? 0) === 0) return snapshot;
  return {
    ...snapshot,
    queue_next: snapshot.queue_next.filter((item, index) => !(item.is_queued ?? index < queued)),
    queued: 0,
  };
}

function usePlayerCore(options: UsePlayerOptions = {}): {
  state: UsePlayerStateResult;
  clockSource: ClockSnapshotSource;
  store: PlayerStore;
} {
  const fallbackPollMs = options.fallbackPollMs ?? DEFAULT_FALLBACK_POLL_MS;
  const enabled = options.enabled ?? true;

  const [snapshot, setSnapshot] = useState<PlayerSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<PlaybackApiError | null>(null);

  const fallbackTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const snapshotRef = useRef<PlayerSnapshot | null>(null);
  const structuralSnapshotRef = useRef<PlayerSnapshot | null>(null);
  const structuralListenersRef = useRef(new Set<() => void>());
  const clockSnapshotRef = useRef<PlayerSnapshot | null>(null);
  const clockListenersRef = useRef(new Set<() => void>());
  const lastStructuralKeyRef = useRef<string | null>(null);
  const lastClockKeyRef = useRef<string | null>(null);
  const actionSeqRef = useRef(0);
  const streamedSeqRef = useRef(0);
  const lastServerUpdatedAtMsRef = useRef(0);
  const clockAheadRef = useRef(0);
  const optimisticSeekRef = useRef<{
    targetMs: number;
    setAtMs: number;
    expiresAtMs: number;
    trackUri: string | null;
  } | null>(null);
  const volumeWrites = useRef(new Map<string, Promise<PlayerCommandResponse | null>>());
  const volumeGuards = useRef(new Map<string, {
    targetPercent: number;
    expiresAtMs: number;
    timer?: number;
  }>());
  const outputSeqRef = useRef(0);
  const optimisticRemovedRef = useRef<
    Map<string, { queueId: string; trackUri: string; expiresAtMs: number; inFlight: number }>
  >(new Map());
  const optimisticClearRef = useRef<{
    expiresAtMs: number;
    inFlight: number;
  } | null>(null);

  const clockSource = useMemo<ClockSnapshotSource>(
    () => ({
      getSnapshot: () => clockSnapshotRef.current,
      subscribe: (listener) => {
        clockListenersRef.current.add(listener);
        return () => {
          clockListenersRef.current.delete(listener);
        };
      },
    }),
    [],
  );

  const commitSnapshot = useCallback((next: PlayerSnapshot) => {
    snapshotRef.current = next;

    const clockKey = serializeClockSnapshot(next);
    if (clockKey !== lastClockKeyRef.current) {
      lastClockKeyRef.current = clockKey;
      clockSnapshotRef.current = next;
      clockListenersRef.current.forEach((listener) => listener());
    }

    const structuralKey = serializeStructuralSnapshot(next);
    if (structuralKey !== lastStructuralKeyRef.current) {
      lastStructuralKeyRef.current = structuralKey;
      structuralSnapshotRef.current = next;
      structuralListenersRef.current.forEach((listener) => listener());
      setSnapshot(next);
    }
  }, []);

  useEffect(() => {
    const guards = volumeGuards.current;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const guard of guards.values()) window.clearTimeout(guard.timer);
      guards.clear();
    };
  }, []);

  const applySnapshot = useCallback((rawNext: PlayerSnapshot) => {
    if (!mountedRef.current) return;
    if (!rawNext.connected || rawNext.updated_at_ms > lastServerUpdatedAtMsRef.current) {
      lastServerUpdatedAtMsRef.current = rawNext.updated_at_ms;
    }
    const nowMs = Date.now();
    let next = toBrowserClock(rawNext, clockAheadRef.current);

    if (snapshotRef.current?.active_device_id !== next.active_device_id || !next.connected) {
      outputSeqRef.current++;
      optimisticSeekRef.current = null;
      optimisticRemovedRef.current.clear();
      optimisticClearRef.current = null;
    }
    const seekGuard = optimisticSeekRef.current;
    if (seekGuard) {
      if (nowMs >= seekGuard.expiresAtMs || next.track?.uri !== seekGuard.trackUri) {
        optimisticSeekRef.current = null;
      } else {
        const speed =
          Number.isFinite(next.playback_speed) && next.playback_speed > 0
            ? next.playback_speed
            : 1;
        const expectedPos =
          next.is_playing && !next.is_paused && !next.is_buffering
            ? seekGuard.targetMs + Math.max(0, nowMs - seekGuard.setAtMs) * speed
            : seekGuard.targetMs;
        const incomingPos = computeInterpolatedPositionMs(next, nowMs);
        if (Math.abs(incomingPos - expectedPos) <= 2_500) {
          optimisticSeekRef.current = null;
        } else {
          next = {
            ...next,
            position_ms: seekGuard.targetMs,
            position_timestamp_ms: seekGuard.setAtMs,
          };
        }
      }
    }

    // The command response and its SSE echo are optimistic too. Neither
    // confirms the hardware level. Reconcile once the write has settled.
    if (volumeGuards.current.size) {
      next = {
        ...next,
        devices: next.devices.map((d) => {
          const guard = volumeGuards.current.get(d.id);
          if (!guard || nowMs >= guard.expiresAtMs || !d.supports_volume) return d;
          return withVolume(d, guard.targetPercent);
        }),
      };
    }

    const clearGuard = optimisticClearRef.current;
    if (clearGuard) {
      if (
        clearGuard.inFlight === 0 &&
        (nowMs >= clearGuard.expiresAtMs || (next.queued ?? 0) === 0)
      ) {
        optimisticClearRef.current = null;
      } else {
        next = withoutManualQueue(next);
      }
    }

    const removedGuard = optimisticRemovedRef.current;
    if (removedGuard.size > 0) {
      const present = new Set<string>();
      for (const item of next.queue_next) {
        if (item.queue_id) present.add(removedQueueKey(item.queue_id, item.uri));
      }
      for (const [key, entry] of removedGuard) {
        if (entry.inFlight === 0 && (nowMs >= entry.expiresAtMs || !present.has(key))) {
          removedGuard.delete(key);
        }
      }
      next = withoutRemovedQueueItems(next, removedGuard);
    }

    commitSnapshot(next);
    setLoading(false);
  }, [commitSnapshot]);

  const fetchSnapshot = useCallback(async (): Promise<PlayerSnapshot | null> => {
    const streamedBefore = streamedSeqRef.current;
    try {
      const data = await getPlayerState();
      if (isPlayerSnapshot(data)) {
        if (streamedSeqRef.current === streamedBefore && (!data.connected || data.updated_at_ms >= lastServerUpdatedAtMsRef.current)) {
          applySnapshot(data);
        }
        return data;
      }
      return null;
    } catch {
      // Keep previous snapshot when player endpoint is temporarily unreachable
      return null;
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [applySnapshot]);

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
        void fetchSnapshot();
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
        void fetchSnapshot().then((res) => {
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
        void fetchSnapshot();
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
        if (isPlayerSnapshot(parsed)) {
          hasInitial = true;
          clearInitWatchdog();
          streamedSeqRef.current += 1;
          applySnapshot(parsed);
        }
      } catch {
        // Ignore malformed SSE keepalive/comments
      }
    };

    const stopListening = listenToServer({
      on: { player: handleEventData },
      onOpen: clearFallback,
      onLost: startFallback,
    });

    if (!hasInitial) {
      if (isStreamConnecting()) {
        initWatchdog = window.setTimeout(() => {
          initWatchdog = null;
          if (active && !hasInitial) {
            void fetchSnapshot().then((res) => {
              if (res) hasInitial = true;
            });
          }
        }, INIT_REST_WATCHDOG_MS);
      } else if (!fallbackActive) {
        void fetchSnapshot().then((res) => {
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
  }, [applySnapshot, enabled, fallbackPollMs, fetchSnapshot]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let checkedAt = 0;
    const check = async () => {
      if (document.visibilityState === 'hidden' || Date.now() - checkedAt < CLOCK_CHECK_MS) return;
      checkedAt = Date.now();
      const aheadMs = await measureClockAhead();
      if (!active || aheadMs === null || aheadMs === clockAheadRef.current) return;
      clockAheadRef.current = aheadMs;
      void fetchSnapshot();
    };
    void check();
    const id = window.setInterval(() => void check(), CLOCK_CHECK_MS);
    const onVisible = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, fetchSnapshot]);

  const runCommand = useCallback(
    async <T extends { player: PlayerSnapshot }>(
      actionName: string,
      executor: () => Promise<T>,
      requested?: PlayCommandPayload,
    ): Promise<T | null> => {
      const seq = ++actionSeqRef.current;
      const streamedBefore = streamedSeqRef.current;
      setPendingAction(actionName);
      setError(null);

      try {
        const res = await executor();
        if (
          actionSeqRef.current === seq &&
          streamedSeqRef.current === streamedBefore &&
          isPlayerSnapshot(res.player) &&
          res.player.updated_at_ms >= lastServerUpdatedAtMsRef.current
        ) {
          applySnapshot(res.player);
        }
        return res;
      } catch (err) {
        const apiError = toPlaybackApiError(err);
        if (mountedRef.current && actionSeqRef.current === seq) {
          if (
            apiError.code === 'no_active_device' &&
            requested &&
            !requested.device_id &&
            !requested.initially_paused &&
            (requested.track_uri || requested.context_uri)
          ) {
            apiError.playRequest = requested;
          }
          setError(apiError);
        }
        return null;
      } finally {
        if (mountedRef.current && actionSeqRef.current === seq) {
          setPendingAction(null);
        }
      }
    },
    [applySnapshot],
  );

  const refresh = useCallback(async (): Promise<PlayerSnapshot | null> => {
    const seq = ++actionSeqRef.current;
    const streamedBefore = streamedSeqRef.current;
    setPendingAction('refresh');
    setError(null);
    try {
      const data = await getPlayerState();
      if (isPlayerSnapshot(data)) {
        if (streamedSeqRef.current === streamedBefore && (!data.connected || data.updated_at_ms >= lastServerUpdatedAtMsRef.current)) {
          applySnapshot(data);
        }
        return data;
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
  }, [applySnapshot]);

  const play = useCallback(
    (payload?: PlayCommandPayload) =>
      runCommand('play', () => apiPlay(payload), payload),
    [runCommand],
  );

  const pause = useCallback(
    (deviceId?: string) =>
      runCommand('pause', () =>
        apiPause(deviceId ? { device_id: deviceId } : undefined),
      ),
    [runCommand],
  );

  const resume = useCallback(
    (deviceId?: string) =>
      runCommand('resume', () =>
        apiResume(deviceId ? { device_id: deviceId } : undefined),
      ),
    [runCommand],
  );

  const togglePlay = useCallback(
    (deviceId?: string) =>
      runCommand('togglePlay', () =>
        apiTogglePlayback(deviceId ? { device_id: deviceId } : undefined),
      ),
    [runCommand],
  );

  const next = useCallback(
    (deviceId?: string) =>
      runCommand('next', () =>
        apiSkipNext(deviceId ? { device_id: deviceId } : undefined),
      ),
    [runCommand],
  );

  const previous = useCallback(
    (deviceId?: string) =>
      runCommand('previous', () =>
        apiSkipPrevious(deviceId ? { device_id: deviceId } : undefined),
      ),
    [runCommand],
  );

  const seek = useCallback(
    (positionMs: number, deviceId?: string) => {
      const targetMs = Math.max(0, Math.round(positionMs));
      const nowMs = Date.now();
      const prev = snapshotRef.current;
      const clampedMs =
        prev && prev.duration_ms > 0 ? Math.min(targetMs, prev.duration_ms) : targetMs;

      const guard = {
        targetMs: clampedMs,
        setAtMs: nowMs,
        expiresAtMs: nowMs + 2_200,
        trackUri: prev?.track?.uri ?? null,
      };
      optimisticSeekRef.current = guard;
      if (prev) {
        const optimistic: PlayerSnapshot = {
          ...prev,
          position_ms: clampedMs,
          position_timestamp_ms: nowMs,
        };
        commitSnapshot(optimistic);
      }

      return runCommand('seek', () =>
        apiSeekTo({
          position_ms: clampedMs,
          ...(deviceId ? { device_id: deviceId } : {}),
        }),
      ).then((res) => {
        if (!res && optimisticSeekRef.current === guard) {
          optimisticSeekRef.current = null;
          void fetchSnapshot();
        }
        return res;
      });
    },
    [commitSnapshot, runCommand, fetchSnapshot],
  );

  const setVolume = useCallback(
    (volumePercent: number, deviceId?: string) => {
      const prev = snapshotRef.current;
      const targetId = deviceId ?? prev?.active_device_id ?? prev?.devices.find((d) => d.is_active)?.id;
      if (!targetId || !Number.isFinite(volumePercent) || volumePercent < 0 || volumePercent > 100) {
        return Promise.resolve(null);
      }
      const targetPercent = Math.round(volumePercent);
      const guards = volumeGuards.current;
      const writes = volumeWrites.current;
      window.clearTimeout(guards.get(targetId)?.timer);
      const guard = { targetPercent, expiresAtMs: Infinity, timer: undefined as number | undefined };
      guards.set(targetId, guard);
      if (prev) {
        commitSnapshot({
          ...prev,
          devices: prev.devices.map((d) => d.id === targetId ? withVolume(d, targetPercent) : d),
        });
      }

      // Keep at most one in-flight write per device. Skip intermediate
      // slider positions superseded while the network was busy.
      const prior = writes.get(targetId);
      const write = async () => {
        if (prior) await prior;
        if (guards.get(targetId) !== guard) return null;
        const res = await runCommand('setVolume', () =>
          apiSetVolume({ volume_percent: targetPercent, device_id: targetId }),
        );
        if (guards.get(targetId) === guard) {
          writes.delete(targetId);
          if (!res) {
            guards.delete(targetId);
            void fetchSnapshot();
          } else {
            guard.expiresAtMs = Date.now() + 2_200;
            guard.timer = window.setTimeout(() => {
              if (guards.get(targetId) !== guard) return;
              guards.delete(targetId);
              void fetchSnapshot();
            }, 2_200);
          }
        }
        return res;
      };
      const pending = write();
      writes.set(targetId, pending);
      return pending;
    },
    [commitSnapshot, runCommand, fetchSnapshot],
  );

  const setShuffle = useCallback(
    (mode: ShuffleMode, deviceId?: string) =>
      runCommand('setShuffle', () =>
        apiSetShuffle({
          enabled: mode !== 'off',
          smart: mode === 'smart',
          ...(deviceId ? { device_id: deviceId } : {}),
        }),
      ),
    [runCommand],
  );

  const cycleShuffle = useCallback(
    (deviceId?: string) => {
      const current = snapshotRef.current;
      const hasSmartShuffle = current?.restrictions.can_smart_shuffle ?? false;
      return setShuffle(getNextShuffleMode(getShuffleMode(current), hasSmartShuffle), deviceId);
    },
    [setShuffle],
  );

  const setRepeat = useCallback(
    (mode: RepeatMode, deviceId?: string) =>
      runCommand('setRepeat', () =>
        apiSetRepeat({
          mode,
          ...(deviceId ? { device_id: deviceId } : {}),
        }),
      ),
    [runCommand],
  );

  const cycleRepeat = useCallback(
    (deviceId?: string) => {
      const current = snapshotRef.current?.repeat_mode ?? 'off';
      return setRepeat(getNextRepeatMode(current), deviceId);
    },
    [setRepeat],
  );

  const addToQueue = useCallback(
    (trackUri: string, deviceId?: string) => {
      optimisticClearRef.current = null;
      return runCommand('addToQueue', () =>
        apiAddToQueue({
          track_uri: trackUri,
          ...(deviceId ? { device_id: deviceId } : {}),
        }),
      );
    },
    [runCommand],
  );

  const queueAll = useCallback(
    (uri: string) => {
      optimisticClearRef.current = null;
      return runCommand('queueAll', () => apiQueueAll(uri));
    },
    [runCommand],
  );

  const removeFromQueue = useCallback(
    (song: RemoveFromQueuePayload) => {
      const nowMs = Date.now();
      const key = removedQueueKey(song.queue_id, song.track_uri);
      const existing = optimisticRemovedRef.current.get(key);
      optimisticRemovedRef.current.set(key, {
        queueId: song.queue_id,
        trackUri: song.track_uri,
        expiresAtMs: nowMs + 10_000,
        inFlight: (existing?.inFlight ?? 0) + 1,
      });
      const prev = snapshotRef.current;
      if (prev) {
        const optimistic = withoutRemovedQueueItems(prev, optimisticRemovedRef.current);
        if (optimistic !== prev) {
          commitSnapshot(optimistic);
        }
      }

      const output = outputSeqRef.current;
      return runCommand('removeFromQueue', () => apiRemoveFromQueue(song)).then((res) => {
        if (output !== outputSeqRef.current) return res;
        const entry = optimisticRemovedRef.current.get(key);
        if (entry) {
          const nextInFlight = Math.max(0, entry.inFlight - 1);
          if (!res) {
            if (nextInFlight === 0) {
              optimisticRemovedRef.current.delete(key);
            } else {
              entry.inFlight = nextInFlight;
            }
            void fetchSnapshot();
          } else {
            entry.inFlight = nextInFlight;
            entry.expiresAtMs = Date.now() + 3_000;
          }
        }
        return res;
      });
    },
    [commitSnapshot, runCommand, fetchSnapshot],
  );

  const clearQueue = useCallback(() => {
    const nowMs = Date.now();
    const existing = optimisticClearRef.current;
    optimisticClearRef.current = {
      expiresAtMs: nowMs + 10_000,
      inFlight: (existing?.inFlight ?? 0) + 1,
    };
    const prev = snapshotRef.current;
    if (prev) {
      const optimistic = withoutManualQueue(prev);
      if (optimistic !== prev) {
        commitSnapshot(optimistic);
      }
    }

    const output = outputSeqRef.current;
    return runCommand('clearQueue', () => apiClearQueue()).then((res) => {
      if (output !== outputSeqRef.current) return res;
      const entry = optimisticClearRef.current;
      if (entry) {
        const nextInFlight = Math.max(0, entry.inFlight - 1);
        if (!res) {
          if (nextInFlight === 0) {
            optimisticClearRef.current = null;
          } else {
            entry.inFlight = nextInFlight;
          }
          void fetchSnapshot();
        } else {
          entry.inFlight = nextInFlight;
          entry.expiresAtMs = Date.now() + 3_000;
        }
      }
      return res;
    });
  }, [commitSnapshot, runCommand, fetchSnapshot]);

  const moveInQueue = useCallback(
    (move: MoveInQueuePayload) => {
      optimisticClearRef.current = null;
      return runCommand('moveInQueue', () => apiMoveInQueue(move));
    },
    [runCommand],
  );

  const transferDevice = useCallback(
    (deviceId: string, playOnTransfer?: boolean) =>
      runCommand('transferDevice', () =>
        apiTransferPlayback({
          device_id: deviceId,
          ...(playOnTransfer !== undefined ? { play: playOnTransfer } : {}),
        }),
      ),
    [runCommand],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const devices = snapshot?.devices ?? EMPTY_DEVICES;
  const activeDevice = useMemo(() => {
    if (!snapshot) return null;
    if (snapshot.active_device_id) {
      const matched = snapshot.devices.find(
        (device) => device.id === snapshot.active_device_id,
      );
      if (matched) return matched;
    }
    return snapshot.devices.find((device) => device.is_active) ?? null;
  }, [snapshot]);

  const durationMs =
    snapshot && snapshot.duration_ms > 0
      ? snapshot.duration_ms
      : snapshot?.track?.duration_ms ?? 0;

  const state = useMemo<UsePlayerStateResult>(
    () => ({
      snapshot,
      loading,
      connected: snapshot?.connected ?? false,
      isPlaying: snapshot?.is_playing ?? false,
      isPaused: snapshot?.is_paused ?? false,
      isBuffering: snapshot?.is_buffering ?? false,
      track: snapshot?.track ?? null,
      context: snapshot?.context ?? null,
      devices,
      activeDevice,
      queueNext: snapshot?.queue_next ?? EMPTY_QUEUE,
      restrictions: snapshot?.restrictions ?? DEFAULT_RESTRICTIONS,
      shuffleMode: getShuffleMode(snapshot),
      repeatMode: snapshot?.repeat_mode ?? 'off',
      volumePercent: activeDevice ? activeDevice.volume_percent : null,
      durationMs,
      pendingAction,
      error,
      refresh,
      play,
      pause,
      resume,
      togglePlay,
      next,
      previous,
      seek,
      setVolume,
      setShuffle,
      cycleShuffle,
      setRepeat,
      cycleRepeat,
      addToQueue,
      queueAll,
      removeFromQueue,
      clearQueue,
      moveInQueue,
      transferDevice,
      clearError,
    }),
    [
      snapshot,
      loading,
      devices,
      activeDevice,
      durationMs,
      pendingAction,
      error,
      refresh,
      play,
      pause,
      resume,
      togglePlay,
      next,
      previous,
      seek,
      setVolume,
      setShuffle,
      cycleShuffle,
      setRepeat,
      cycleRepeat,
      addToQueue,
      queueAll,
      removeFromQueue,
      clearQueue,
      moveInQueue,
      transferDevice,
      clearError,
    ],
  );

  const commands = useMemo<PlayerCommands>(
    () => ({
      refresh,
      play,
      pause,
      resume,
      togglePlay,
      next,
      previous,
      seek,
      setVolume,
      setShuffle,
      cycleShuffle,
      setRepeat,
      cycleRepeat,
      addToQueue,
      queueAll,
      removeFromQueue,
      clearQueue,
      moveInQueue,
      transferDevice,
      clearError,
    }),
    [
      refresh,
      play,
      pause,
      resume,
      togglePlay,
      next,
      previous,
      seek,
      setVolume,
      setShuffle,
      cycleShuffle,
      setRepeat,
      cycleRepeat,
      addToQueue,
      queueAll,
      removeFromQueue,
      clearQueue,
      moveInQueue,
      transferDevice,
      clearError,
    ],
  );

  const store = useMemo<PlayerStore>(
    () => ({
      getSnapshot: () => structuralSnapshotRef.current,
      subscribe: (listener) => {
        structuralListenersRef.current.add(listener);
        return () => {
          structuralListenersRef.current.delete(listener);
        };
      },
      commands,
    }),
    [commands],
  );

  return { state, clockSource, store };
}

export function usePlayer(options: UsePlayerOptions = {}): UsePlayerResult {
  const tickMs = options.tickMs ?? DEFAULT_TICK_MS;
  const enabled = options.enabled ?? true;
  const { state, clockSource } = usePlayerCore(options);
  const clockSnapshot = useSyncExternalStore(
    clockSource.subscribe,
    clockSource.getSnapshot,
    clockSource.getSnapshot,
  );
  const clock = usePlayerProgressClock(clockSnapshot, tickMs, enabled);

  return useMemo(
    () => ({
      ...state,
      ...clock,
    }),
    [state, clock],
  );
}

const PlayerStateContext = createContext<UsePlayerStateResult | null>(null);
const PlayerStoreContext = createContext<PlayerStore | null>(null);
const PlayerClockSourceContext = createContext<ClockSnapshotSource | null>(null);
const PlayerClockContext = createContext<PlayerProgress | null>(null);

function PlayerClockProvider({
  clockSource,
  tickMs,
  enabled,
  children,
}: {
  clockSource: ClockSnapshotSource;
  tickMs: number;
  enabled: boolean;
  children: ReactNode;
}) {
  const snapshot = useSyncExternalStore(
    clockSource.subscribe,
    clockSource.getSnapshot,
    clockSource.getSnapshot,
  );
  const progress = usePlayerProgressClock(snapshot, tickMs, enabled);
  return createElement(PlayerClockContext.Provider, { value: progress }, children);
}

export interface PlayerProviderProps {
  children: ReactNode;
  options?: UsePlayerOptions;
}

export function PlayerProvider({ children, options }: PlayerProviderProps) {
  const tickMs = options?.tickMs ?? DEFAULT_TICK_MS;
  const enabled = options?.enabled ?? true;
  const { state, clockSource, store } = usePlayerCore(options);

  return createElement(
    PlayerStoreContext.Provider,
    { value: store },
    createElement(
      PlayerStateContext.Provider,
      { value: state },
      createElement(
        PlayerClockSourceContext.Provider,
        { value: clockSource },
        createElement(
          PlayerClockProvider,
          {
            clockSource,
            tickMs,
            enabled,
            children,
          },
        ),
      ),
    ),
  );
}

/**
 * Internal external store for focused playback selectors (e.g. per-row `PlayableCover` or tile).
 * Returns null outside `PlayerProvider`.
 */
export function useOptionalPlayerStore(): PlayerStore | null {
  return useContext(PlayerStoreContext);
}

/**
 * Subscribe to player state & commands WITHOUT re-rendering on the 250ms playback progress tick.
 * Prefer this everywhere that doesn't display a live seekbar or synced lyrics.
 */
export function usePlayerState(): UsePlayerStateResult {
  const ctx = useContext(PlayerStateContext);
  if (!ctx) {
    throw new Error('usePlayerState must be used within a PlayerProvider');
  }
  return ctx;
}

/**
 * Subscribe to the latest playback clock anchor snapshot WITHOUT re-rendering on the 250ms timer.
 * Updates whenever an optimistic command or server update changes position, timestamp, playback
 * state, speed, duration, or track — ideal for rAF-driven views like synced lyrics and MoodStage.
 */
export function usePlayerClockSnapshot(): PlayerSnapshot | null {
  const source = useContext(PlayerClockSourceContext);
  if (!source) {
    throw new Error('usePlayerClockSnapshot must be used within a PlayerProvider');
  }
  return useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
    source.getSnapshot,
  );
}

/**
 * Says where the song is at the moment it is called. For whoever only needs that now and then: it
 * NEVER re-renders, and is exact, which the `snapshot` of `usePlayerState` is not.
 */
export function usePlayerPositionNow(): () => number {
  const source = useContext(PlayerClockSourceContext);
  if (!source) {
    throw new Error('usePlayerPositionNow must be used within a PlayerProvider');
  }
  return useCallback(() => computeInterpolatedPositionMs(source.getSnapshot()), [source]);
}

/**
 * Subscribe ONLY to the interpolated playback clock (`positionMs`, `durationMs`, `progress`).
 */
export function usePlayerProgress(): PlayerProgress {
  const ctx = useContext(PlayerClockContext);
  if (!ctx) {
    throw new Error('usePlayerProgress must be used within a PlayerProvider');
  }
  return ctx;
}

export function usePlayerContext(): UsePlayerResult {
  const state = usePlayerState();
  const clock = usePlayerProgress();
  return useMemo(
    () => ({
      ...state,
      ...clock,
    }),
    [state, clock],
  );
}
