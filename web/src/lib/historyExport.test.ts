import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWholeHistory, historyCsv } from '@/lib/historyExport';
import type { ListenRecord } from '@/types/api';

const listen = (id: number) =>
  ({
    id,
    played_at_ms: 1_000 * id,
    played_at_local: '2026-12-25 12:00',
    track_uri: `spotify:track:t${id}`,
    track_name: `Song, ${id}`,
    artist_name: 'Clairo',
    user_name: 'robin',
    duration_ms: 60_000,
  }) as ListenRecord;

afterEach(() => vi.unstubAllGlobals());

describe('the export of the history', () => {
  it('has every listen of the selection, each of them once', async () => {
    // One song ended between the two answers and moved the others down.
    const pages = [
      { items: [listen(4), listen(3)], total: 4, limit: 2, offset: 0, has_more: true },
      { items: [listen(3), listen(2), listen(1)], total: 5, limit: 2, offset: 2, has_more: false },
    ];
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        asked.push(url);
        return new Response(JSON.stringify(pages[asked.length - 1]));
      }),
    );
    const selection = { users: 'spotify:user:robin', days: 30, query: 'song', kind: 'skipped' } as const;
    const listens = await fetchWholeHistory(selection, new AbortController().signal);
    expect(listens.map((item) => item.id)).toEqual([4, 3, 2, 1]);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain('kind=skipped');
    expect(asked[0]).toContain('q=song');
    expect(asked[1]).toContain('offset=1000');

    const lines = historyCsv(listens).split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toContain('"Song, 4"');
  });

  it('exports explicit skipped booleans on imported listens and leaves unknown skip blank', () => {
    const importedNotSkipped = {
      ...listen(1),
      track_name: 'Track One',
      imported: true,
      was_skipped: false,
      listened_ms: 180_000,
    } as ListenRecord;
    const importedSkipped = {
      ...listen(2),
      track_name: 'Track Two',
      imported: true,
      was_skipped: true,
      listened_ms: 35_000,
    } as ListenRecord;
    const importedUnknown = {
      ...listen(3),
      track_name: 'Track Three',
      imported: true,
      was_skipped: null,
      listened_ms: 90_000,
    } as ListenRecord;

    const lines = historyCsv([importedNotSkipped, importedSkipped, importedUnknown]).split('\n');
    const skippedCol = lines[0].split(',').indexOf('Skipped');
    expect(skippedCol).toBe(7);
    expect(lines[1].split(',')[skippedCol]).toBe('No');
    expect(lines[2].split(',')[skippedCol]).toBe('Yes');
    expect(lines[3].split(',')[skippedCol]).toBe('');
  });
});
