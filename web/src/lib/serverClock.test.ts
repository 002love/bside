import { afterEach, describe, expect, it, vi } from 'vitest';
import { clockAhead, measureClockAhead, toBrowserClock } from '@/lib/serverClock';
import type { PlayerSnapshot } from '@/types/player';

/** An answer of a server whose clock is `ahead`, after so long there and so long back. */
const answer = (askedAt: number, ahead: number, there: number, back: number) => ({
  askedAt,
  serverAt: askedAt + there + ahead,
  answeredAt: askedAt + there + back,
});

afterEach(() => vi.unstubAllGlobals());

describe('clockAhead', () => {
  it('believes the quickest answer', () => {
    const slow = answer(0, 700, 10, 400);
    const quick = answer(1_000, 700, 9, 11);
    expect(clockAhead([slow, quick, answer(2_000, 700, 300, 20)])).toBe(699);
    expect(clockAhead([answer(0, -12_000, 20, 20)])).toBe(-12_000);
  });

  it('leaves the time alone when the way there explains the difference', () => {
    expect(clockAhead([answer(0, 0, 40, 2)])).toBe(0);
    expect(clockAhead([answer(0, 1, 0, 0)])).toBe(0);
  });

  it('knows nothing without a good answer', () => {
    expect(clockAhead([])).toBeNull();
    expect(clockAhead([answer(0, 500, 1_000, 1_000)])).toBeNull();
    // The clock of the browser was set back in between.
    expect(clockAhead([{ askedAt: 5_000, serverAt: 5_000, answeredAt: 100 }])).toBeNull();
  });
});

describe('measureClockAhead', () => {
  it('skips clock requests on loopback hosts and returns 0', async () => {
    const fetchMock = vi.fn(async () => Response.json({ now_ms: Date.now() + 3_000 }));
    vi.stubGlobal('fetch', fetchMock);
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(await measureClockAhead(host)).toBe(0);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks a few times on remote hosts, and only once if there is nobody to ask', async () => {
    const fetchMock = vi.fn(async () => Response.json({ now_ms: Date.now() + 3_000 }));
    vi.stubGlobal('fetch', fetchMock);
    const ahead = await measureClockAhead('192.168.1.4');
    expect(Math.abs(ahead! - 3_000)).toBeLessThan(200);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(3);

    for (const refuse of [
      vi.fn(async () => new Response('', { status: 404 })),
      vi.fn(async () => Response.json({})),
      vi.fn(async () => Promise.reject(new Error('offline'))),
    ]) {
      vi.stubGlobal('fetch', refuse);
      expect(await measureClockAhead('bside.example.org')).toBeNull();
      expect(refuse).toHaveBeenCalledTimes(1);
    }
  });
});

describe('toBrowserClock', () => {
  it('moves the moments of a snapshot, but not one that is missing', () => {
    const snapshot = { position_timestamp_ms: 10_000, updated_at_ms: 0 } as PlayerSnapshot;
    expect(toBrowserClock(snapshot, 0)).toBe(snapshot);
    expect(toBrowserClock(snapshot, 400)).toMatchObject({ position_timestamp_ms: 9_600, updated_at_ms: 0 });
    expect(toBrowserClock(snapshot, -400).position_timestamp_ms).toBe(10_400);
  });
});
