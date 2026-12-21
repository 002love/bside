import { useMemo, useState } from 'react';

/** Keys that were there keep their place; new ones go to the end. */
export function keepOrder(previous: readonly string[], current: readonly string[]): string[] {
  const present = new Set(current);
  const known = new Set(previous);
  return [
    ...previous.filter((key) => present.has(key)),
    ...current.filter((key) => !known.has(key)),
  ];
}

/**
 * The same items without reshuffling. The live feed lists the latest change first, so cards
 * would trade places under the cursor every time somebody's next track starts.
 */
export function useStableOrder<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const [order, setOrder] = useState<string[]>([]);
  const next = keepOrder(order, items.map(keyOf));
  if (next.length !== order.length || next.some((key, i) => key !== order[i])) setOrder(next);

  return useMemo(() => {
    const byKey = new Map(items.map((item) => [keyOf(item), item]));
    return order.flatMap((key) => {
      const item = byKey.get(key);
      return item === undefined ? [] : [item];
    });
  }, [items, keyOf, order]);
}
