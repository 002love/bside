import { describe, expect, it } from 'vitest';
import type { ListenRecord } from '@/types/api';
import { mergeFreshPage } from './historyPages';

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
