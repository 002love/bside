import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { reportIfLocked } from '@/lib/passwordApi';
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
  const [now, setNow] = useState(() => Date.now());
  const fallbackTimerRef = useRef<number | null>(null);
  const snapshotJsonRef = useRef<string | null>(null);

  const commitSnapshot = useCallback((next: LiveSnapshot, rawJson?: string) => {
    const serialized = rawJson ?? JSON.stringify(next);
    if (serialized === snapshotJsonRef.current) return;
    snapshotJsonRef.current = serialized;
    setSnapshot(next);
    setNow(Date.now());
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
    let source: EventSource | null = null;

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

    if (typeof EventSource !== 'undefined') {
      try {
        source = new EventSource('/api/live/stream');

        source.onopen = () => {
          clearFallback();
        };

        source.onmessage = (event) => {
          handleEventData(event.data);
        };

        source.addEventListener('snapshot', (event) => {
          handleEventData((event as MessageEvent<string>).data);
        });

        source.addEventListener('live', (event) => {
          handleEventData((event as MessageEvent<string>).data);
        });

        source.addEventListener('history_added', () => onHistoryAddedRef.current?.());

        source.onerror = () => {
          if (!active) return;
          if (source && source.readyState === EventSource.CLOSED) {
            source.close();
            source = null;
            // Refused, not just interrupted: find out why now and not at the next poll.
            void fetchSnapshot();
          }
          startFallback();
        };
      } catch {
        startFallback();
      }
    } else {
      startFallback();
    }

    return () => {
      active = false;
      clearFallback();
      if (source) {
        source.close();
      }
    };
  }, [commitSnapshot, fetchSnapshot]);

  return useMemo(
    () => ({ snapshot, loading, polling, now, pollNow }),
    [snapshot, loading, polling, now, pollNow],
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
