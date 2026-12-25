import { useCallback, useState } from 'react';
import { keepAppLook, useIsLookChosen } from '@/lib/appLook';

/**
 * Whether to show the `LookQuestion`: once on a device where nobody has chosen a look, which is
 * everybody who had bside before there were two. `canAsk` is false while something else is going on.
 */
export function useLookQuestion(canAsk: boolean): { isAsking: boolean; close: () => void } {
  const isChosen = useIsLookChosen();
  const [isAsking, setIsAsking] = useState(false);
  // Picking a look already changes it, so the question stays until somebody goes on.
  if (canAsk && !isChosen && !isAsking) setIsAsking(true);
  const close = useCallback(() => {
    keepAppLook();
    setIsAsking(false);
  }, []);
  return { isAsking, close };
}
