import { useMemo, useState } from 'react';
import { isSame, keepSame } from '@/lib/steady';

/** What was given before, as long as `next` says the same. For what answers of the server turn into. */
export function useSteady<T>(next: T): T {
  const [kept, setKept] = useState<{ value: T }>({ value: next });
  const isKnown = useMemo(() => isSame(kept.value, next), [kept, next]);
  if (!isKnown) setKept({ value: next });
  return isKnown ? kept.value : next;
}

/**
 * The same for a list, where everybody in it who did not change is kept as well. `keyOf` has to be
 * the same function each time.
 */
export function useSteadyList<T>(next: readonly T[], keyOf: (item: T) => string): readonly T[] {
  const [kept, setKept] = useState(next);
  const steady = useMemo(() => keepSame(kept, next, keyOf), [kept, next, keyOf]);
  if (steady !== kept) setKept(steady);
  return steady;
}
