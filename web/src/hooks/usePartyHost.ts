import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { INIT_REST_WATCHDOG_MS, isStreamConnecting, listenToServer } from '@/lib/appStream';
import { wordsOf } from '@/lib/noAnswer';
import {
  PartyApiError,
  blockPartyGuest as apiBlockGuest,
  dismissPartyRequest as apiDismissRequest,
  getPartyHostState,
  isPartyHostState,
  pauseParty as apiPauseParty,
  regeneratePartyCode as apiRegenerateCode,
  resumeParty as apiResumeParty,
  startParty as apiStartParty,
  stopParty as apiStopParty,
  unblockPartyGuest as apiUnblockGuest,
  updatePartySettings as apiUpdateSettings,
} from '@/lib/partyApi';
import type {
  PartyHostState,
  StartPartyPayload,
  UpdatePartySettingsPayload,
} from '@/types/party';

export interface UsePartyHostResult {
  state: PartyHostState | null;
  loading: boolean;
  pendingAction: string | null;
  error: PartyApiError | null;
  clearError: () => void;
  refresh: () => Promise<PartyHostState | null>;
  start: (payload?: StartPartyPayload) => Promise<PartyHostState | null>;
  stop: () => Promise<PartyHostState | null>;
  pause: () => Promise<PartyHostState | null>;
  resume: () => Promise<PartyHostState | null>;
  regenerateCode: () => Promise<PartyHostState | null>;
  updateSettings: (payload: UpdatePartySettingsPayload) => Promise<PartyHostState | null>;
  blockGuest: (guestId: string) => Promise<PartyHostState | null>;
  unblockGuest: (guestId: string) => Promise<PartyHostState | null>;
  dismissRequest: (id: number) => Promise<PartyHostState | null>;
}

export function usePartyHost(enabled = true): UsePartyHostResult {
  const [state, setState] = useState<PartyHostState | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<PartyApiError | null>(null);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  /** Counts the states the stream has sent, which come in the order they happened. */
  const streamedRef = useRef(0);
  const stateJsonRef = useRef<string | null>(null);

  const commitState = useCallback((next: PartyHostState) => {
    const serialized = JSON.stringify({
      ...next,
      updated_at_ms: 0,
    });
    if (serialized === stateJsonRef.current) return;
    stateJsonRef.current = serialized;
    setState(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Shows an answer, unless the stream has sent something newer while it was on its way. */
  const showAnswer = useCallback(
    (next: PartyHostState, streamedBefore: number) => {
      if (
        mountedRef.current &&
        streamedRef.current === streamedBefore &&
        isPartyHostState(next)
      ) {
        commitState(next);
      }
    },
    [commitState],
  );

  const fetchState = useCallback(async () => {
    const streamedBefore = streamedRef.current;
    try {
      const next = await getPartyHostState();
      showAnswer(next, streamedBefore);
      return next;
    } catch {
      return null;
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [showAnswer]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }

    let active = true;
    let hasInitial = false;
    let fallbackActive = false;
    let initWatchdog: number | null = null;
    let pollTimer: number | null = null;

    const clearInitWatchdog = () => {
      if (initWatchdog != null) {
        window.clearTimeout(initWatchdog);
        initWatchdog = null;
      }
    };

    const stopPollTimer = () => {
      if (pollTimer != null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPollTimer = () => {
      if (!active || !fallbackActive || pollTimer != null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pollTimer = window.setInterval(() => {
        if (!active) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stopPollTimer();
          return;
        }
        void fetchState();
      }, 6_000);
    };

    const clearPoll = () => {
      fallbackActive = false;
      stopPollTimer();
    };

    const startPoll = () => {
      fallbackActive = true;
      if (!hasInitial) {
        clearInitWatchdog();
        void fetchState().then((res) => {
          if (res) hasInitial = true;
        });
      }
      startPollTimer();
    };

    const handleVisibility = () => {
      if (!active) return;
      if (document.visibilityState === 'hidden') {
        stopPollTimer();
      } else if (fallbackActive) {
        void fetchState();
        startPollTimer();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    const handleRaw = (raw: string) => {
      if (!active || !raw) return;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isPartyHostState(parsed)) {
          hasInitial = true;
          clearInitWatchdog();
          streamedRef.current += 1;
          commitState(parsed);
          setLoading(false);
        }
      } catch {
        // Ignore SSE comments/keepalives
      }
    };

    const stopListening = listenToServer({
      on: { party: handleRaw },
      onOpen: clearPoll,
      onLost: startPoll,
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
      clearPoll();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      stopListening();
    };
  }, [enabled, fetchState, commitState]);

  const runAction = useCallback(
    async (
      name: string,
      fn: () => Promise<PartyHostState>,
    ): Promise<PartyHostState | null> => {
      const seq = ++seqRef.current;
      const streamedBefore = streamedRef.current;
      setPendingAction(name);
      setError(null);
      try {
        const next = await fn();
        showAnswer(next, streamedBefore);
        return next;
      } catch (err) {
        if (mountedRef.current) {
          setError(
            err instanceof PartyApiError
              ? err
              : new PartyApiError(
                  wordsOf(err, 'Request failed'),
                  'unknown',
                ),
          );
        }
        return null;
      } finally {
        if (mountedRef.current && seqRef.current === seq) {
          setPendingAction(null);
        }
      }
    },
    [showAnswer],
  );

  const clearError = useCallback(() => setError(null), []);
  const start = useCallback(
    (payload?: StartPartyPayload) => runAction('start', () => apiStartParty(payload)),
    [runAction],
  );
  const stop = useCallback(() => runAction('stop', () => apiStopParty()), [runAction]);
  const pause = useCallback(() => runAction('pause', () => apiPauseParty()), [runAction]);
  const resume = useCallback(() => runAction('resume', () => apiResumeParty()), [runAction]);
  const regenerateCode = useCallback(
    () => runAction('regenerate', () => apiRegenerateCode()),
    [runAction],
  );
  const updateSettings = useCallback(
    (payload: UpdatePartySettingsPayload) =>
      runAction('settings', () => apiUpdateSettings(payload)),
    [runAction],
  );
  const blockGuest = useCallback(
    (guestId: string) => runAction(`block:${guestId}`, () => apiBlockGuest(guestId)),
    [runAction],
  );
  const unblockGuest = useCallback(
    (guestId: string) => runAction(`unblock:${guestId}`, () => apiUnblockGuest(guestId)),
    [runAction],
  );
  const dismissRequest = useCallback(
    (id: number) => runAction(`dismiss:${id}`, () => apiDismissRequest(id)),
    [runAction],
  );

  return useMemo(
    () => ({
      state,
      loading,
      pendingAction,
      error,
      clearError,
      refresh: fetchState,
      start,
      stop,
      pause,
      resume,
      regenerateCode,
      updateSettings,
      blockGuest,
      unblockGuest,
      dismissRequest,
    }),
    [
      state,
      loading,
      pendingAction,
      error,
      clearError,
      fetchState,
      start,
      stop,
      pause,
      resume,
      regenerateCode,
      updateSettings,
      blockGuest,
      unblockGuest,
      dismissRequest,
    ],
  );
}
