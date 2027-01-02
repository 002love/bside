import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { INIT_REST_WATCHDOG_MS, isStreamConnecting, listenToServer } from '@/lib/appStream';
import {
  addSong,
  clearQueue,
  getJam,
  isJamState,
  joinJam,
  leaveJam,
  moveSong,
  playQueueItem,
  rejoinJam,
  removePerson,
  removeSong,
  setEveryoneControls,
  setPreferredProtocol,
  startJam,
  type JamMoveSongPayload,
  type JamPlayQueueItemPayload,
  type JamRemoveSongPayload,
  type JoinJamOptions,
  type StartJamOptions,
} from '@/lib/jamApi';
import { PartyApiError } from '@/lib/partyApi';
import type { JamProtocol, JamState } from '@/types/jam';

/** While the stream is down. */
const POLL_MS = 6_000;

type AddedSong = Parameters<typeof addSong>[0];

export interface UseJamResult {
  /** `null` until bside has answered for the first time. */
  state: JamState | null;
  isOn: boolean;
  /** What was asked for and is not answered yet. */
  pending: string | null;
  error: string | null;
  /** Which action produced `error` (e.g. `'start'`, `'join'`), or `null` when there is no error. */
  errorAction: string | null;
  /** HTTP status code of the last error, when available (e.g. `409` for an active Jam conflict). */
  errorStatus: number | null;
  clearError: () => void;
  /** All of these resolve to whether it worked. */
  start: (options?: StartJamOptions) => Promise<boolean>;
  join: (link: string, options?: JoinJamOptions) => Promise<boolean>;
  leave: () => Promise<boolean>;
  rejoin: () => Promise<boolean>;
  setEveryoneControls: (everyone: boolean) => Promise<boolean>;
  setPreferredProtocol: (protocol: JamProtocol) => Promise<boolean>;
  removePerson: (guestId: string) => Promise<boolean>;
  addSong: (song: AddedSong) => Promise<boolean>;
  playQueueItem: (item: JamPlayQueueItemPayload) => Promise<boolean>;
  moveSong: (move: JamMoveSongPayload) => Promise<boolean>;
  removeSong: (song: JamRemoveSongPayload) => Promise<boolean>;
  clearQueue: () => Promise<boolean>;
}

/** The Jam this bside is in, kept up to date for as long as the component is there. */
export function useJam(): UseJamResult {
  const [state, setState] = useState<JamState | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorAction, setErrorAction] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  /** Counts what the stream has sent, which is always newer than an answer still under way. */
  const streamedRef = useRef(0);
  const askedRef = useRef(0);
  const stateJsonRef = useRef<string | null>(null);
  const lastPositionRef = useRef<{ positionMs: number; timestampMs: number } | null>(null);

  const commitState = useCallback((next: JamState) => {
    const serialized = JSON.stringify({
      ...next,
      position_ms: 0,
      position_timestamp_ms: 0,
      drift_ms: next.drift_ms == null ? null : Math.round(next.drift_ms / 200),
    });
    const prevPos = lastPositionRef.current;
    let positionJumped = prevPos === null;
    if (!positionJumped && prevPos) {
      const expectedMs = next.is_playing
        ? prevPos.positionMs + Math.max(0, next.position_timestamp_ms - prevPos.timestampMs)
        : prevPos.positionMs;
      positionJumped = Math.abs(next.position_ms - expectedMs) > 1_500;
    }
    if (serialized === stateJsonRef.current && !positionJumped) return;
    stateJsonRef.current = serialized;
    lastPositionRef.current = {
      positionMs: next.position_ms,
      timestampMs: next.position_timestamp_ms,
    };
    setState(next);
  }, []);

  const isOn = state !== null && state.role !== 'none';

  useEffect(() => {
    let isDone = false;
    let looks = 0;
    let latestLook = 0;
    let hasInitial = false;
    let fallbackActive = false;
    let initWatchdog: number | undefined;
    let timer: number | undefined;

    const clearInitWatchdog = () => {
      window.clearTimeout(initWatchdog);
      initWatchdog = undefined;
    };

    const look = async () => {
      if (document.hidden || document.visibilityState === 'hidden') return;
      const thisLook = ++looks;
      const streamedBefore = streamedRef.current;
      const askedBefore = askedRef.current;
      const next = await getJam().catch(() => null);
      const isNews = streamedRef.current === streamedBefore && askedRef.current === askedBefore;
      // On a slow connection an earlier answer can arrive after a later one.
      if (isDone || !next || !isJamState(next) || !isNews || thisLook < latestLook) return;
      latestLook = thisLook;
      hasInitial = true;
      clearInitWatchdog();
      commitState(next);
    };

    const stopTimer = () => {
      window.clearInterval(timer);
      timer = undefined;
    };

    const startTimer = () => {
      if (isDone || !fallbackActive || timer !== undefined) return;
      if (document.hidden || document.visibilityState === 'hidden') return;
      timer = window.setInterval(() => {
        if (document.hidden || document.visibilityState === 'hidden') {
          stopTimer();
          return;
        }
        void look();
      }, POLL_MS);
    };

    const stopLooking = () => {
      fallbackActive = false;
      stopTimer();
    };

    const handleVisibility = () => {
      if (document.hidden || document.visibilityState === 'hidden') {
        stopTimer();
      } else {
        void look();
        if (fallbackActive) startTimer();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const stopListening = listenToServer({
      on: {
        jam: (data) => {
          if (isDone || !data) return;
          try {
            const next: unknown = JSON.parse(data);
            if (!isJamState(next)) return;
            hasInitial = true;
            clearInitWatchdog();
            streamedRef.current += 1;
            commitState(next);
          } catch {
            // Ignore malformed SSE keepalives/frames.
          }
        },
      },
      onOpen: stopLooking,
      onLost: () => {
        fallbackActive = true;
        if (!hasInitial) {
          clearInitWatchdog();
          void look();
        }
        startTimer();
      },
    });

    if (!hasInitial) {
      if (isStreamConnecting()) {
        initWatchdog = window.setTimeout(() => {
          initWatchdog = undefined;
          if (!isDone && !hasInitial) void look();
        }, INIT_REST_WATCHDOG_MS);
      } else if (!fallbackActive) {
        void look();
      }
    }

    return () => {
      isDone = true;
      clearInitWatchdog();
      stopLooking();
      document.removeEventListener('visibilitychange', handleVisibility);
      stopListening();
    };
  }, [commitState]);

  const run = useCallback(async (name: string, ask: () => Promise<JamState>) => {
    const asked = ++askedRef.current;
    const streamedBefore = streamedRef.current;
    setPending(name);
    setError(null);
    setErrorAction(null);
    setErrorStatus(null);
    try {
      const next = await ask();
      if (askedRef.current === asked && streamedRef.current === streamedBefore) commitState(next);
      return true;
    } catch (err) {
      if (askedRef.current !== asked) return false;
      setError(err instanceof PartyApiError ? err.message : 'That did not work. Try again.');
      setErrorAction(name);
      setErrorStatus(err instanceof PartyApiError ? err.status : null);
      return false;
    } finally {
      if (askedRef.current === asked) setPending(null);
    }
  }, [commitState]);

  const actions = useMemo(
    () => ({
      clearError: () => {
        setError(null);
        setErrorAction(null);
        setErrorStatus(null);
      },
      start: (options?: StartJamOptions) => run('start', () => startJam(options)),
      join: (link: string, options?: JoinJamOptions) => run('join', () => joinJam(link, options)),
      leave: () => run('leave', leaveJam),
      rejoin: () => run('rejoin', rejoinJam),
      setEveryoneControls: (everyone: boolean) =>
        run('settings', () => setEveryoneControls(everyone)),
      setPreferredProtocol: (protocol: JamProtocol) =>
        run('settings', () => setPreferredProtocol(protocol)),
      removePerson: (guestId: string) => run('person', () => removePerson(guestId)),
      addSong: (song: AddedSong) => run('add', () => addSong(song)),
      playQueueItem: (item: JamPlayQueueItemPayload) => run('play', () => playQueueItem(item)),
      moveSong: (move: JamMoveSongPayload) => run('move', () => moveSong(move)),
      removeSong: (song: JamRemoveSongPayload) => run('remove', () => removeSong(song)),
      clearQueue: () => run('clear', clearQueue),
    }),
    [run],
  );

  return useMemo(
    () => ({ state, isOn, pending, error, errorAction, errorStatus, ...actions }),
    [state, isOn, pending, error, errorAction, errorStatus, actions],
  );
}
