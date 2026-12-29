import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchHotkeys,
  saveHotkeys,
  setHotkeysRecording,
  type HotkeyBindings,
  type HotkeysStatus,
} from '@/lib/hotkeysApi';

export interface SaveHotkeysResult {
  ok: boolean;
  error?: string;
}

export interface UseHotkeysResult {
  /** Null until bside has answered. */
  status: HotkeysStatus | null;
  /** Saves and re-registers all bindings; returns error text on validation/conflict failure. */
  save: (bindings: HotkeyBindings) => Promise<SaveHotkeysResult>;
  /** Pauses OS global shortcuts while a recorder is listening for keys. */
  setRecording: (active: boolean) => Promise<void>;
}

export function useHotkeys(): UseHotkeysResult {
  const [status, setStatus] = useState<HotkeysStatus | null>(null);
  const asked = useRef(0);

  useEffect(() => {
    const look = () => {
      const question = ++asked.current;
      fetchHotkeys().then(
        (next) => question === asked.current && setStatus(next),
        () => undefined,
      );
    };
    look();
    window.addEventListener('focus', look);
    return () => {
      asked.current += 1;
      window.removeEventListener('focus', look);
    };
  }, []);

  const save = useCallback(async (bindings: HotkeyBindings): Promise<SaveHotkeysResult> => {
    const question = ++asked.current;
    try {
      const next = await saveHotkeys(bindings);
      if (question === asked.current) setStatus(next);
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not save shortcut.';
      return { ok: false, error: message };
    }
  }, []);

  const setRecording = useCallback(async (active: boolean): Promise<void> => {
    try {
      const next = await setHotkeysRecording(active);
      setStatus(next);
    } catch {
      // Best-effort pause/resume; never block the UI.
    }
  }, []);

  return { status, save, setRecording };
}
