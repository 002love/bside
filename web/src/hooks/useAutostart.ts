import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchAutostart, saveAutostart, type AutostartStatus } from '@/lib/autostartApi';

export interface UseAutostartResult {
  /** Null until bside has answered. */
  status: AutostartStatus | null;
  /** Applies at once; resolves `false` (and rolls back) when it did not work. */
  change: (enabled: boolean) => Promise<boolean>;
}

/** Whether the desktop app starts together with the computer. */
export function useAutostart(): UseAutostartResult {
  const [status, setStatus] = useState<AutostartStatus | null>(null);
  // Only the answer to the last question counts.
  const asked = useRef(0);

  // The menu of the tray icon and the system can change it too, outside of this window.
  useEffect(() => {
    const look = () => {
      const question = ++asked.current;
      fetchAutostart().then(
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

  const change = useCallback(async (enabled: boolean) => {
    const question = ++asked.current;
    setStatus({ available: true, enabled });
    try {
      const next = await saveAutostart(enabled);
      if (question === asked.current) setStatus(next);
      return next.enabled === enabled;
    } catch {
      if (question === asked.current) setStatus({ available: true, enabled: !enabled });
      return false;
    }
  }, []);

  return { status, change };
}
