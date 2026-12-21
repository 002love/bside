import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PARTY_HOST_STREAM_URL,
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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchState = useCallback(async () => {
    try {
      const next = await getPartyHostState();
      if (mountedRef.current && isPartyHostState(next)) {
        setState(next);
      }
      return next;
    } catch {
      return null;
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }

    let active = true;
    let source: EventSource | null = null;
    let pollTimer: number | null = null;

    const clearPoll = () => {
      if (pollTimer != null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPoll = () => {
      if (!active || pollTimer != null) return;
      pollTimer = window.setInterval(() => {
        if (active) void fetchState();
      }, 6_000);
    };

    void fetchState();

    const handleRaw = (raw: string) => {
      if (!active || !raw) return;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isPartyHostState(parsed)) {
          setState(parsed);
          setLoading(false);
        }
      } catch {
        // Ignore SSE comments/keepalives
      }
    };

    if (typeof EventSource !== 'undefined') {
      try {
        source = new EventSource(PARTY_HOST_STREAM_URL);
        source.onopen = () => clearPoll();
        source.onmessage = (e) => handleRaw(e.data);
        source.addEventListener('party', (e) => handleRaw((e as MessageEvent<string>).data));
        source.onerror = () => {
          if (!active) return;
          if (source && source.readyState === EventSource.CLOSED) {
            source.close();
            source = null;
          }
          startPoll();
        };
      } catch {
        startPoll();
      }
    } else {
      startPoll();
    }

    return () => {
      active = false;
      clearPoll();
      source?.close();
    };
  }, [enabled, fetchState]);

  const runAction = useCallback(
    async (
      name: string,
      fn: () => Promise<PartyHostState>,
    ): Promise<PartyHostState | null> => {
      const seq = ++seqRef.current;
      setPendingAction(name);
      setError(null);
      try {
        const next = await fn();
        if (mountedRef.current && isPartyHostState(next)) {
          setState(next);
        }
        return next;
      } catch (err) {
        if (mountedRef.current) {
          setError(
            err instanceof PartyApiError
              ? err
              : new PartyApiError(
                  err instanceof Error ? err.message : 'Request failed',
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
    [],
  );

  return {
    state,
    loading,
    pendingAction,
    error,
    clearError: useCallback(() => setError(null), []),
    refresh: fetchState,
    start: useCallback(
      (payload?: StartPartyPayload) => runAction('start', () => apiStartParty(payload)),
      [runAction],
    ),
    stop: useCallback(() => runAction('stop', () => apiStopParty()), [runAction]),
    pause: useCallback(() => runAction('pause', () => apiPauseParty()), [runAction]),
    resume: useCallback(() => runAction('resume', () => apiResumeParty()), [runAction]),
    regenerateCode: useCallback(
      () => runAction('regenerate', () => apiRegenerateCode()),
      [runAction],
    ),
    updateSettings: useCallback(
      (payload: UpdatePartySettingsPayload) =>
        runAction('settings', () => apiUpdateSettings(payload)),
      [runAction],
    ),
    blockGuest: useCallback(
      (guestId: string) => runAction(`block:${guestId}`, () => apiBlockGuest(guestId)),
      [runAction],
    ),
    unblockGuest: useCallback(
      (guestId: string) => runAction(`unblock:${guestId}`, () => apiUnblockGuest(guestId)),
      [runAction],
    ),
    dismissRequest: useCallback(
      (id: number) => runAction(`dismiss:${id}`, () => apiDismissRequest(id)),
      [runAction],
    ),
  };
}
