import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listenToServer } from '@/lib/appStream';
import { reportIfLocked } from '@/lib/passwordApi';
import { useServerGone } from '@/lib/serverReach';
import type { LiveSnapshot } from '@/types/api';

const FALLBACK_POLL_MS = 15_000;

export interface UseLiveFeedResult {
  snapshot: LiveSnapshot | null;
  loading: boolean;
  polling: boolean;
  now: number;
  pollNow: () => Promise<void>;
}

function isLiveSnapshot(value: unknown): value is LiveSnapshot {
  return (
    typeof value === 'object' &&
    value !== null &&
    'friends' in value &&
    Array.isArray((value as LiveSnapshot).friends) &&
    'status' in value
  );
}

function serializeStructuralLiveSnapshot(snapshot: LiveSnapshot): string {
  return JSON.stringify({
    ...snapshot,
    updated_at_ms: null,
  });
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
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [polling, setPolling] = useState(false);
  const fallbackTimerRef = useRef<number | null>(null);
  const snapshotJsonRef = useRef<string | null>(null);

  const commitSnapshot = useCallback((next: LiveSnapshot) => {
    const serialized = serializeStructuralLiveSnapshot(next);
    if (serialized === snapshotJsonRef.current) return;
    snapshotJsonRef.current = serialized;
    setSnapshot(next);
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

    const clearFallback = () => {
      if (fallbackTimerRef.current != null) {
        window.clearInterval(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
    };

    const startFallback = () => {
      if (!active || fallbackTimerRef.current != null) return;
      fallbackTimerRef.current = window.setInterval(() => {
        if (active) void fetchSnapshot();
      }, FALLBACK_POLL_MS);
    };

    // Initial hydration
    void fetchSnapshot();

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

/**
 * Local ticking wall-clock for live progress bars. Kept out of `useLiveFeed` so
 * mounting `useLiveFeed` at the app root never re-renders inactive/non-live views every second.
 */
export function useLiveClock(enabled: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [enabled, intervalMs]);

  return now;
}
