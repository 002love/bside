import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { listenToServer } from '@/lib/appStream';
import { firstLive, isLiveSnapshot, takeFirstLive } from '@/lib/firstLive';
import { reportIfLocked } from '@/lib/passwordApi';
import { useServerGone } from '@/lib/serverReach';
import { isSame, keepSame } from '@/lib/steady';
import type { LiveFriendItem, LiveSnapshot } from '@/types/api';

const FALLBACK_POLL_MS = 15_000;

export interface UseLiveFeedResult {
  snapshot: LiveSnapshot | null;
  loading: boolean;
  polling: boolean;
  now: number;
  pollNow: () => Promise<void>;
}

const friendKey = (friend: LiveFriendItem) => friend.user_uri;

/**
 * `next`, or the one before if nothing but its time is new. Friends whose song did not change stay
 * the same object, so that whoever shows them does not draw them again.
 */
export function steadySnapshot(prev: LiveSnapshot | null, next: LiveSnapshot): LiveSnapshot {
  if (!prev) return next;
  const friends = keepSame(prev.friends, next.friends, friendKey) as LiveFriendItem[];
  const isKnown = isSame(prev, { ...next, friends, updated_at_ms: prev.updated_at_ms });
  return isKnown ? prev : { ...next, friends };
}

export function useLiveFeed({
  onHistoryAdded,
}: {
  /** Past plays were added to the archive, so what is on screen is out of date. */
  onHistoryAdded?: () => void;
} = {}): UseLiveFeedResult {
  const onHistoryAddedRef = useRef(onHistoryAdded);
  useEffect(() => {
    onHistoryAddedRef.current = onHistoryAdded;
  });
  const [snapshot, setSnapshot] = useState(firstLive);
  const [loading, setLoading] = useState(snapshot === null);
  const [polling, setPolling] = useState(false);
  const fallbackTimerRef = useRef<number | null>(null);

  const latest = useRef(snapshot);

  const commitSnapshot = useCallback((next: LiveSnapshot) => {
    const steady = steadySnapshot(latest.current, next);
    if (steady === latest.current) return;
    latest.current = steady;
    setSnapshot(steady);
  }, []);

  const fetchSnapshot = useCallback(async () => {
    try {
      const res = await fetch('/api/live');
      if (!res.ok) {
        void reportIfLocked(res);
        return;
      }
      const data: unknown = await res.json();
      if (isLiveSnapshot(data)) {
        commitSnapshot(data);
      }
    } catch {
      // Keep previous snapshot or null if live endpoint is unreachable
    } finally {
      setLoading(false);
    }
  }, [commitSnapshot]);

  const pollNow = useCallback(async () => {
    setPolling(true);
    try {
      const res = await fetch('/api/live/refresh', { method: 'POST' });
      if (res.ok) {
        const text = await res.text();
        if (text) {
          try {
            const parsed: unknown = JSON.parse(text);
            if (isLiveSnapshot(parsed)) {
              commitSnapshot(parsed);
              return;
            }
          } catch {
            // Non-JSON acknowledgement; fall through to GET /api/live
          }
        }
      }
      await fetchSnapshot();
    } catch {
      await fetchSnapshot();
    } finally {
      setPolling(false);
    }
  }, [commitSnapshot, fetchSnapshot]);

  useEffect(() => {
    let active = true;
    let fallbackActive = false;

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
      }, FALLBACK_POLL_MS);
    };

    const clearFallback = () => {
      fallbackActive = false;
      stopFallbackTimer();
    };

    const startFallback = () => {
      fallbackActive = true;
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

    // Initial hydration
    const first = takeFirstLive();
    if (first) {
      void first.then((data) => {
        if (!active) return;
        if (!data) return void fetchSnapshot();
        commitSnapshot(data);
        setLoading(false);
      });
    } else void fetchSnapshot();

    const handleEventData = (raw: string) => {
      if (!active || !raw) return;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isLiveSnapshot(parsed)) {
          commitSnapshot(parsed);
          setLoading(false);
        }
      } catch {
        // Ignore malformed SSE keepalive/comments
      }
    };

    const stopListening = listenToServer({
      on: {
        snapshot: handleEventData,
        history_added: () => onHistoryAddedRef.current?.(),
      },
      onOpen: clearFallback,
      onLost: (isRefused) => {
        // Refused, not just interrupted: find out why now and not at the next poll.
        if (isRefused) void fetchSnapshot();
        startFallback();
      },
    });

    return () => {
      active = false;
      clearFallback();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      stopListening();
    };
  }, [commitSnapshot, fetchSnapshot]);

  // Who still plays is not known without bside.
  const isGone = useServerGone();
  const known = useMemo(
    () =>
      isGone && snapshot
        ? { ...snapshot, friends: snapshot.friends.map((friend) => ({ ...friend, playing: false })) }
        : snapshot,
    [isGone, snapshot],
  );

  const now = snapshot?.updated_at_ms ?? 0;

  return useMemo(
    () => ({ snapshot: known, loading, polling, now, pollNow }),
    [known, loading, polling, now, pollNow],
  );
}

interface SharedClock {
  now: number;
  listeners: Set<() => void>;
  timer: number | null;
  onVisibility: (() => void) | null;
}

const sharedClocks = new Map<number, SharedClock>();

function getSharedClock(intervalMs: number): SharedClock {
  const key = Math.max(50, intervalMs);
  let clock = sharedClocks.get(key);
  if (!clock) {
    clock = { now: Date.now(), listeners: new Set(), timer: null, onVisibility: null };
    sharedClocks.set(key, clock);
  }
  return clock;
}

function tickClock(clock: SharedClock): void {
  clock.now = Date.now();
  clock.listeners.forEach((listener) => listener());
}

function startSharedClock(intervalMs: number, clock: SharedClock): void {
  if (clock.timer != null) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  clock.timer = window.setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      stopSharedClock(clock);
      return;
    }
    tickClock(clock);
  }, intervalMs);
}

function stopSharedClock(clock: SharedClock): void {
  if (clock.timer != null) {
    window.clearInterval(clock.timer);
    clock.timer = null;
  }
}

function subscribeSharedClock(intervalMs: number, listener: () => void): () => void {
  const key = Math.max(50, intervalMs);
  const clock = getSharedClock(key);
  if (clock.listeners.size === 0) {
    clock.now = Date.now();
    startSharedClock(key, clock);
    if (typeof document !== 'undefined') {
      const onVisibility = () => {
        if (document.visibilityState === 'hidden') {
          stopSharedClock(clock);
        } else {
          tickClock(clock);
          startSharedClock(key, clock);
        }
      };
      clock.onVisibility = onVisibility;
      document.addEventListener('visibilitychange', onVisibility);
    }
  }
  clock.listeners.add(listener);
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size === 0) {
      stopSharedClock(clock);
      if (clock.onVisibility && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', clock.onVisibility);
        clock.onVisibility = null;
      }
      sharedClocks.delete(key);
    }
  };
}

const NOOP_SUBSCRIBE = () => () => {};

/**
 * Shared ticking wall-clock for live progress bars. All callers sharing an interval coalesce into
 * a single timer that pauses automatically while the tab is hidden.
 */
export function useLiveClock(enabled: boolean, intervalMs = 1000): number {
  const key = Math.max(50, intervalMs);
  const [mountedAt] = useState(() => Date.now());
  const disabledNowRef = useRef(mountedAt);
  const subscribe = useCallback(
    (listener: () => void) => (enabled ? subscribeSharedClock(key, listener) : NOOP_SUBSCRIBE()),
    [enabled, key],
  );
  const getSnapshot = useCallback(() => {
    if (!enabled) return disabledNowRef.current;
    const clock = sharedClocks.get(key);
    if (clock && clock.listeners.size > 0) return clock.now;
    const now = Date.now();
    disabledNowRef.current = now;
    return now;
  }, [enabled, key]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
