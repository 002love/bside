import type { ListenRecord } from '@/types/api';

/**
 * Puts a newly loaded first page on top of the listens already shown. They are sorted again
 * because the list may start from an old copy, with a later page appended to it meanwhile.
 */
export function mergeFreshPage(
  shown: ListenRecord[],
  fresh: ListenRecord[],
  pageSize: number,
): ListenRecord[] {
  // Nothing past the first page yet, so what is missing from the new one is gone or moved down.
  if (shown.length <= pageSize) return fresh;
  const freshIds = new Set(fresh.map((r) => r.id));
  return [...fresh, ...shown.filter((r) => !freshIds.has(r.id))].sort(
    (a, b) => b.played_at_ms - a.played_at_ms || b.id - a.id,
  );
}
