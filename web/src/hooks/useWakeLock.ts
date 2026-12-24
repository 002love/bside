import { useEffect } from 'react';

/** Keeps the screen on while `active`, where the browser can. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let isOver = false;

    const hold = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock
        .request('screen')
        .then((sentinel) => {
          if (isOver) return void sentinel.release();
          lock = sentinel;
        })
        .catch(() => {
          // Refused, for example on low battery: the screen goes off as it always did.
        });
    };

    hold();
    // The browser lets go of it whenever the window is hidden.
    document.addEventListener('visibilitychange', hold);
    return () => {
      isOver = true;
      document.removeEventListener('visibilitychange', hold);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}
