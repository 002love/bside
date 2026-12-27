import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import { LockScreen } from '@/components/password/LockScreen';
import { PasswordContext } from '@/hooks/usePassword';
import { askFirstLive } from '@/lib/firstLive';
import { forgetKept, readKept, restoreKept } from '@/lib/keptAnswers';
import {
  fetchPasswordStatus,
  NO_PASSWORD,
  onLocked,
  type PasswordStatus,
} from '@/lib/passwordApi';

/** Longer than this nobody waits for a page that is drawn at once. */
const BEGIN_WITHIN_MS = 80;

/** Puts back what was open before the app is drawn, if the server says who that is soon enough. */
async function beginWithKept(): Promise<void> {
  const known = Promise.all([askFirstLive(), readKept()]).then(([live]) => {
    const account = live?.status === 'unauthenticated' ? null : live?.account_profile?.user_uri;
    if (account) restoreKept(account);
  });
  await Promise.race([known, new Promise((done) => window.setTimeout(done, BEGIN_WITHIN_MS))]);
}

/** Shows the app, or the lock screen while this browser still has to enter the password. */
export function PasswordGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<PasswordStatus | null>(null);
  const isOpen = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchPasswordStatus();
      if (!next.unlocked) void forgetKept();
      else if (!isOpen.current) await beginWithKept();
      isOpen.current = next.unlocked;
      setStatus(next);
    } catch {
      // The app has its own ways to say that the server is gone, and has nothing to show anyway.
      setStatus((known) => known ?? NO_PASSWORD);
    }
  }, []);

  useEffect(() => {
    void askFirstLive();
    void readKept();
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
