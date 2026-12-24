import type { ListenRecord, PaginatedHistoryResponse } from '@/types/api';

const dayOptions = { weekday: 'short', month: 'short', day: 'numeric' } as const;
const shortDay = new Intl.DateTimeFormat(undefined, dayOptions);
const fullDay = new Intl.DateTimeFormat(undefined, { ...dayOptions, year: 'numeric' });
const dayLabels = new Map<number, string>();
let labelYear: number | undefined;

function dayKey(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

interface DayGroup {
  key: number;
  label: string;
  items: ListenRecord[];
}

export function groupHistoryDays(items: ListenRecord[], today = new Date()): DayGroup[] {
  const year = today.getFullYear();
  if (labelYear !== year) {
    dayLabels.clear();
    labelYear = year;
  }
  const todayKey = dayKey(today);
  const yesterdayKey = dayKey(new Date(year, today.getMonth(), today.getDate() - 1));
  const groups = new Map<number, DayGroup>();
  let group: DayGroup | undefined;
  let start = 0;
  let end = 0;
  for (const item of items) {
    const ms = item.played_at_ms;
    // Most adjacent listens share a day. Local midnight boundaries also handle DST.
    if (!group || ms < start || ms >= end) {
      const date = new Date(ms);
      const key = dayKey(date);
      group = groups.get(key);
      if (!group) {
        let label = key === todayKey ? 'Today' : key === yesterdayKey ? 'Yesterday' : dayLabels.get(key);
        if (!label) {
          label = (date.getFullYear() === year ? shortDay : fullDay).format(date);
          dayLabels.set(key, label);
        }
        group = { key, label, items: [] };
        groups.set(key, group);
      }
      start = date.setHours(0, 0, 0, 0);
      end = date.setDate(date.getDate() + 1);
    }
    group.items.push(item);
  }
  return Array.from(groups.values());
}

function compare(a: ListenRecord, b: ListenRecord): number {
  return b.played_at_ms - a.played_at_ms || b.id - a.id;
}

function ordered(records: ListenRecord[]): ListenRecord[] {
  for (let i = 1; i < records.length; i++) {
    if (compare(records[i - 1], records[i]) > 0) return records.slice().sort(compare);
  }
  return records;
}

function mergeOrdered(left: ListenRecord[], right: ListenRecord[]): ListenRecord[] {
  const result: ListenRecord[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    result.push(compare(left[i], right[j]) <= 0 ? left[i++] : right[j++]);
  }
  while (i < left.length) result.push(left[i++]);
  while (j < right.length) result.push(right[j++]);
  return result;
}

/** Pass the list's ID set to check only incoming rows. Mutates that set, never the input pages. */
export function appendHistoryPage(
  shown: ListenRecord[],
  page: ListenRecord[],
  seen = new Set(shown.map((item) => item.id)),
): ListenRecord[] {
  const added: ListenRecord[] = [];
  for (const item of page) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    added.push(item);
  }
  if (!added.length) return shown;
  const next = ordered(added);
  if (!shown.length || compare(shown[shown.length - 1], next[0]) <= 0) return shown.concat(next);
  // A later page fetched while the cached first page was stale can overlap its time range.
  return mergeOrdered(shown, next);
}

/** Refresh existing IDs with the new records and retain any later pages in chronological order. */
export function mergeFreshPage(
  shown: ListenRecord[],
  fresh: ListenRecord[],
  pageSize: number,
  seen?: Set<number>,
): ListenRecord[] {
  if (shown.length <= pageSize) {
    seen?.clear();
    for (const item of fresh) seen?.add(item.id);
    return fresh;
  }
  const freshIds = new Set<number>();
  for (const item of fresh) {
    freshIds.add(item.id);
    seen?.add(item.id);
  }
  const kept = shown.filter((item) => !freshIds.has(item.id));
  return mergeOrdered(ordered(fresh), ordered(kept));
}

/** Growth outside the refreshed page invalidates the offsets of all retained pages. */
export function mergeHistoryRefresh(
  prev: { items: ListenRecord[]; seen: Set<number>; firstPageTotal: number; offset: number },
  page: PaginatedHistoryResponse,
) {
  let keepLaterPages = prev.items.length > page.limit;
  if (keepLaterPages && page.total > prev.firstPageTotal) {
    let added = 0;
    for (const item of page.items) {
      if (!prev.seen.has(item.id)) added++;
    }
    keepLaterPages = page.total <= prev.firstPageTotal + added;
  }
  const items = mergeFreshPage(keepLaterPages ? prev.items : [], page.items, page.limit, prev.seen);
  return {
    items,
    total: page.total,
    offset: keepLaterPages ? prev.offset : page.offset,
    hasMore: items.length < page.total,
  };
}
