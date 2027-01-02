/**
 * Whether two values of an answer say the same. Makes nothing anew and stops at the first
 * difference, so that it can be asked with every answer of the server.
 */
export function isSame(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!isSame(a[index], b[index])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const one = a as Record<string, unknown>;
  const other = b as Record<string, unknown>;
  for (const key in one) {
    if (!(key in other) || !isSame(one[key], other[key])) return false;
  }
  for (const key in other) {
    if (!(key in one)) return false;
  }
  return true;
}

/**
 * `next`, with everything from `prev` that still says the same. Whoever shows a part of the list can
 * tell then that nothing about it is new.
 */
export function keepSame<T>(
  prev: readonly T[],
  next: readonly T[],
  keyOf: (item: T) => string,
): readonly T[] {
  if (isSame(prev, next)) return prev;
  // Only needed if somebody is in another place than before.
  let byKey: Map<string, T> | null = null;
  return next.map((item, index) => {
    const key = keyOf(item);
    let known = index < prev.length && keyOf(prev[index]) === key ? prev[index] : undefined;
    if (known === undefined) {
      byKey ??= new Map(prev.map((other) => [keyOf(other), other]));
      known = byKey.get(key);
    }
    return known !== undefined && isSame(known, item) ? known : item;
  });
}
