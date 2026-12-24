import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  JAM_STREAM_URL,
  addSong,
  getJam,
  isJamState,
  joinJam,
  leaveJam,
  moveSong,
  rejoinJam,
  removePerson,
  removeSong,
  setEveryoneControls,
  startJam,
} from '@/lib/jamApi';
import { PartyApiError } from '@/lib/partyApi';
import type { JamState } from '@/types/jam';

/** While the stream is down. */
const POLL_MS = 6_000;
/** While there is no Jam. */
const IDLE_POLL_MS = 12_000;

type AddedSong = Parameters<typeof addSong>[0];

export interface UseJamResult {
  /** `null` until bside has answered for the first time. */
  state: JamState | null;
  isOn: boolean;
  /** What was asked for and is not answered yet. */
  pending: string | null;
  error: string | null;
  clearError: () => void;
  /** All of these resolve to whether it worked. */
  start: () => Promise<boolean>;
  join: (link: string) => Promise<boolean>;
  leave: () => Promise<boolean>;
  rejoin: () => Promise<boolean>;
  setEveryoneControls: (everyone: boolean) => Promise<boolean>;
  removePerson: (guestId: string) => Promise<boolean>;
  addSong: (song: AddedSong) => Promise<boolean>;
  moveSong: (id: number, before: number | null) => Promise<boolean>;
  removeSong: (id: number) => Promise<boolean>;
}

/** The Jam this bside is in, kept up to date for as long as the component is there. */
export function useJam(): UseJamResult {
  const [state, setState] = useState<JamState | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Counts what the stream has sent, which is always newer than an answer still under way. */
  const streamedRef = useRef(0);
  const askedRef = useRef(0);
  const stateJsonRef = useRef<string | null>(null);

  const commitState = useCallback((next: JamState) => {
    const serialized = JSON.stringify(next);
    if (serialized === stateJsonRef.current) return;
    stateJsonRef.current = serialized;
    setState(next);
  }, []);

  const isOn = state !== null && state.role !== 'none';

  // A browser has only a few connections for each server, so there is no stream without a Jam.
  // Looking now and then is enough to notice one that was started in another window.
  useEffect(() => {
    let isDone = false;
    const look = async () => {
      if (document.hidden) return;
      const streamedBefore = streamedRef.current;
      const askedBefore = askedRef.current;
      const next = await getJam().catch(() => null);
      const isNews = streamedRef.current === streamedBefore && askedRef.current === askedBefore;
      if (!isDone && next && isJamState(next) && isNews) commitState(next);
    };
    let timer: number | undefined;
    const lookRegularly = (everyMs: number) => {
      timer ??= window.setInterval(() => void look(), everyMs);
    };
    const stopLooking = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const handleVisibility = () => void look();
    document.addEventListener('visibilitychange', handleVisibility);

    void look();
    let source: EventSource | undefined;
    if (isOn) {
      source = new EventSource(JAM_STREAM_URL);
      source.onopen = stopLooking;
      source.onerror = () => lookRegularly(POLL_MS);
      source.addEventListener('jam', (event) => {
        const next: unknown = JSON.parse((event as MessageEvent<string>).data);
        if (!isJamState(next)) return;
        streamedRef.current += 1;
        commitState(next);
      });
    } else {
      lookRegularly(IDLE_POLL_MS);
    }
    return () => {
      isDone = true;
      stopLooking();
      document.removeEventListener('visibilitychange', handleVisibility);
      source?.close();
    };
  }, [isOn, commitState]);

  const run = useCallback(async (name: string, ask: () => Promise<JamState>) => {
    const asked = ++askedRef.current;
    const streamedBefore = streamedRef.current;
    setPending(name);
    setError(null);
    try {
      const next = await ask();
      if (streamedRef.current === streamedBefore) commitState(next);
      return true;
    } catch (err) {
      setError(err instanceof PartyApiError ? err.message : 'That did not work. Try again.');
      return false;
    } finally {
      if (askedRef.current === asked) setPending(null);
    }
  }, [commitState]);

  const actions = useMemo(
    () => ({
      clearError: () => setError(null),
      start: () => run('start', startJam),
      join: (link: string) => run('join', () => joinJam(link)),
      leave: () => run('leave', leaveJam),
      rejoin: () => run('rejoin', rejoinJam),
      setEveryoneControls: (everyone: boolean) =>
        run('settings', () => setEveryoneControls(everyone)),
      removePerson: (guestId: string) => run('person', () => removePerson(guestId)),
      addSong: (song: AddedSong) => run('add', () => addSong(song)),
      moveSong: (id: number, before: number | null) => run('move', () => moveSong(id, before)),
      removeSong: (id: number) => run('remove', () => removeSong(id)),
    }),
    [run],
  );

  return useMemo(
    () => ({ state, isOn, pending, error, ...actions }),
    [state, isOn, pending, error, actions],
  );
}
