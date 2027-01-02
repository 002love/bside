import { useMemo, useState } from 'react';
import { keepSame } from '@/lib/steady';

/**
 * A list, with everything in it that did not change since it was drawn last. `keyOf` has to be the
 * same function each time.
 */
export function useSteadyList<T>(next: readonly T[], keyOf: (item: T) => string): readonly T[] {
  const [kept, setKept] = useState(next);
  const steady = useMemo(() => keepSame(kept, next, keyOf), [kept, next, keyOf]);
  if (steady !== kept) setKept(steady);
  return steady;
}
