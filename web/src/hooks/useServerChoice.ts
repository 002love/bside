import { useCallback, useEffect, useState } from 'react';
import { toPlaybackApiError } from '@/lib/playerApi';
import {
  connectToServer,
  disconnectFromServer,
  fetchServerChoice,
  type ServerChoice,
} from '@/lib/server';

export interface UseServerChoiceResult {
  /** Null until bside has answered. */
  choice: ServerChoice | null;
  /** `restarting` lasts until the app closes this window and opens a new one. */
  phase: 'idle' | 'busy' | 'restarting';
  problem: string | null;
  clearProblem: () => void;
  connect: (address: string) => Promise<void>;
  disconnect: () => Promise<void>;
}

/** Lets the desktop app show the bside of a server instead of its own. */
export function useServerChoice(): UseServerChoiceResult {
  const [choice, setChoice] = useState<ServerChoice | null>(null);
  const [phase, setPhase] = useState<UseServerChoiceResult['phase']>('idle');
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    fetchServerChoice().then(
      (next) => !gone && setChoice(next),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, []);

  const change = useCallback(async (request: Promise<ServerChoice>) => {
    setPhase('busy');
    setProblem(null);
    try {
      await request;
      setPhase('restarting');
    } catch (err) {
      const { status, message } = toPlaybackApiError(err);
      setProblem(status === 0 ? 'bside is not responding.' : message);
      setPhase('idle');
    }
  }, []);

  return {
    choice,
    phase,
    problem,
    clearProblem: useCallback(() => setProblem(null), []),
    connect: useCallback((address: string) => change(connectToServer(address)), [change]),
    disconnect: useCallback(() => change(disconnectFromServer()), [change]),
  };
}
