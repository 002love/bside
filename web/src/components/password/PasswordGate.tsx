import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import { LockScreen } from '@/components/password/LockScreen';
import { PasswordContext } from '@/hooks/usePassword';
import {
  fetchPasswordStatus,
  NO_PASSWORD,
  onLocked,
  type PasswordStatus,
} from '@/lib/passwordApi';

/** Shows the app, or the lock screen while this browser still has to enter the password. */
export function PasswordGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<PasswordStatus | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await fetchPasswordStatus());
    } catch {
      // The app has its own ways to say that the server is gone, and has nothing to show anyway.
      setStatus((known) => known ?? NO_PASSWORD);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return onLocked(() => void refresh());
  }, [refresh]);

  const password = useMemo(() => (status ? { status, refresh } : null), [status, refresh]);
  if (!password) return null;
  if (!password.status.unlocked) {
    return (
      <MotionConfig reducedMotion="user">
        <LockScreen onUnlocked={refresh} />
      </MotionConfig>
    );
  }
  return <PasswordContext.Provider value={password}>{children}</PasswordContext.Provider>;
}
