import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { MotionConfig } from 'motion/react';
import { PasswordContext } from '@/hooks/usePassword';
import { askFirstLive } from '@/lib/firstLive';
import { whenIdle } from '@/lib/idle';
import { forgetKept, readKept, restoreKept } from '@/lib/keptAnswers';
import { createPart } from '@/lib/part';
import {
  fetchPasswordStatus,
  NO_PASSWORD,
  onLocked,
  type PasswordStatus,
} from '@/lib/passwordApi';

/** Most people never see it: they have no password, or entered it long ago. */
const lockScreen = createPart(() =>
  import('@/components/password/LockScreen').then((m) => m.LockScreen),
);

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

  const isLocked = status !== null && !status.unlocked;
  const LockScreen = lockScreen.use(isLocked);
  const canLock = status?.enabled === true;
  useEffect(() => {
    if (canLock) return whenIdle(lockScreen.preload);
  }, [canLock]);

  const password = useMemo(() => (status ? { status, refresh } : null), [status, refresh]);
  if (!password) return null;
  if (isLocked) {
    return (
      <MotionConfig reducedMotion="user">
        {LockScreen && createElement(LockScreen, { onUnlocked: refresh })}
      </MotionConfig>
    );
  }
  return <PasswordContext.Provider value={password}>{children}</PasswordContext.Provider>;
}
