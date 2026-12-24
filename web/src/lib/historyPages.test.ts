import { describe, expect, it, vi } from 'vitest';
import type { ListenRecord } from '@/types/api';
import { appendHistoryPage, groupHistoryDays, mergeFreshPage, mergeHistoryRefresh } from './historyPages';

/** Listens played at the given times; a later one has a higher id. */
const listens = (...times: number[]) =>
  times.map((t) => ({ id: t, played_at_ms: t }) as ListenRecord);
const times = (records: ListenRecord[]) => records.map((r) => r.played_at_ms);

describe('mergeFreshPage', () => {
  it('replaces the only page shown', () => {
    expect(times(mergeFreshPage(listens(3, 2), listens(5, 4), 2))).toEqual([5, 4]);
  });

  it('keeps later pages and lists nothing twice', () => {
    expect(times(mergeFreshPage(listens(4, 3, 2, 1), listens(5, 4), 2))).toEqual([5, 4, 3, 2, 1]);
  });

  it('stays in order when an old copy and a later page were shown first', () => {
    // An old first page (3, 2) with the second page of the current list (6, 5) appended to it.
    expect(times(mergeFreshPage(listens(3, 2, 6, 5), listens(8, 7), 2))).toEqual([8, 7, 6, 5, 3, 2]);
  });
});

describe('mergeHistoryRefresh', () => {
  it('reopens exhausted history after an import and lets displaced rows appear again', () => {
    const items = listens(...Array.from({ length: 100 }, (_, i) => 300 - i * 2));
    const seen = new Set(items.map((item) => item.id));
    const first = items.slice(0, 50);
    const next = mergeHistoryRefresh({ items, seen, offset: 50, firstPageTotal: 100 }, {
      items: first, total: 300, limit: 50, offset: 0, has_more: true,
    });
    expect(next).toEqual({ items: first, total: 300, offset: 0, hasMore: true });
    expect(seen).toEqual(new Set(times(first)));
    expect(times(appendHistoryPage(next.items, listens(201, 200, 199), seen)).slice(-3))
      .toEqual([201, 200, 199]);
  });

  it('keeps later pages for prepends but resets if the total also grew below page one', () => {
    const items = listens(4, 3, 2, 1);
    const refresh = (total: number) => mergeHistoryRefresh(
      { items, seen: new Set(times(items)), firstPageTotal: 4, offset: 2 },
      { items: listens(5, 4), total, limit: 2, offset: 0, has_more: true },
    );
    expect(refresh(5)).toEqual({ items: listens(5, 4, 3, 2, 1), total: 5, offset: 2, hasMore: false });
    expect(refresh(6)).toEqual({ items: listens(5, 4), total: 6, offset: 0, hasMore: true });
  });
});

describe('incremental history pages', () => {
  it('checks only incoming IDs and skips duplicates within and across pages', () => {
    const shown = listens(6, 5, 4);
    const seen = new Set([6, 5, 4]);
    const oldId = vi.fn(() => 6);
    Object.defineProperty(shown[0], 'id', { get: oldId });
    const next = appendHistoryPage(shown, listens(4, 3, 3, 2), seen);
    expect(oldId).not.toHaveBeenCalled();
    expect(times(next)).toEqual([6, 5, 4, 3, 2]);
    expect(appendHistoryPage(next, listens(3, 2), seen)).toBe(next);
    expect(seen).toEqual(new Set([6, 5, 4, 3, 2]));
  });

  it('merges interleaved pages by time and descending ID without sorting ordered inputs', () => {
    const shown = listens(8, 6, 4, 2);
    shown[1].played_at_ms = 8;
    const seen = new Set([8, 6, 4, 2]);
    const fresh = listens(9, 7, 4);
    fresh[1].played_at_ms = 8;
    const sort = vi.spyOn(Array.prototype, 'sort');
    const next = mergeFreshPage(shown, fresh, 3, seen);
    const merged = appendHistoryPage(next, listens(5, 3, 1), seen);
    expect(sort).not.toHaveBeenCalled();
    sort.mockRestore();
    expect(merged.map((r) => r.id)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(merged[5]).toBe(fresh[2]);
    expect(seen.size).toBe(9);
  });

  it('resets membership on replacement so displaced records can reappear on later pages', () => {
    const seen = new Set([2, 1]);
    const next = mergeFreshPage(listens(2, 1), listens(4, 3), 2, seen);
    expect(seen).toEqual(new Set([4, 3]));
    expect(times(appendHistoryPage(next, listens(2, 1), seen))).toEqual([4, 3, 2, 1]);
  });
});

describe('groupHistoryDays', () => {
  it('labels local midnight and year boundaries and updates relative dates', () => {
    const today = new Date(2026, 0, 1, 0, 5);
    const items = listens(+today, +new Date(2025, 11, 31, 23, 55), +new Date(2025, 11, 30));
    const groups = groupHistoryDays(items, today);
    expect(groups.map((g) => g.key)).toEqual([20260101, 20251231, 20251230]);
    expect(groups.slice(0, 2).map((g) => g.label)).toEqual(['Today', 'Yesterday']);
    expect(groups[2].label).toContain('2025');
    const next = groupHistoryDays(items, new Date(2026, 0, 2));
    expect(next[0].label).toBe('Yesterday');
    expect(next[1].label).toContain('2025');
  });

  it('formats each distinct historical day once across many listens and repeated passes', () => {
    const start = +new Date(2026, 3, 6, 12);
    const items = Array.from({ length: 5000 }, (_, i) =>
      ({ id: i, played_at_ms: start - i * 1000 }) as ListenRecord,
    );
    items.push(...listens(+new Date(2026, 3, 5)));
    // Intl exposes format through a getter, although TypeScript declares it as a method.
    const prototype: { readonly format: unknown } = Intl.DateTimeFormat.prototype;
    const format = vi.spyOn(prototype, 'format', 'get');
    const today = new Date(2026, 4, 1);
    const groups = groupHistoryDays(items, today);
    groupHistoryDays(items, today);
    expect(format).toHaveBeenCalledTimes(2);
    expect(groups.map((group) => group.items.length)).toEqual([5000, 1]);
    expect(groups[0].label).not.toContain('2026');
  });
});
