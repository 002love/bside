import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RESOURCE_CACHE_LIMIT,
  RESOURCE_TEXT_LIMIT,
  cachedResource,
  clearResourceCache,
  invalidateResourceCache,
  isResourceFresh,
  knownAnswers,
  loadResource,
  prefetchResource,
  putResource,
  restoreAnswers,
} from './resourceCache';

const isNumber = (value: unknown): value is number => typeof value === 'number';

let answers: ((body: unknown, ok?: boolean) => void)[];
let signals: (AbortSignal | undefined)[];

beforeEach(() => {
  answers = [];
  signals = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((resolve) => {
          signals.push(init?.signal ?? undefined);
          answers.push((body, ok = true) =>
            resolve({
              ok,
              status: ok ? 200 : 500,
              text: async () => JSON.stringify(body),
              json: async () => body,
            }),
          );
        }),
    ),
  );
});

afterEach(() => {
  clearResourceCache();
  vi.unstubAllGlobals();
});

async function load(url: string, value: unknown, ok = true) {
  const result = loadResource(url, isNumber);
  answers.at(-1)!(value, ok);
  return result;
}

describe('resourceCache', () => {
  it('keeps the latest answer of each URL', async () => {
    expect(cachedResource('/a', isNumber)).toBeNull();
    await load('/a', 1);
    await load('/a', 2);
    expect(cachedResource('/a', isNumber)).toBe(2);
    expect(cachedResource('/b', isNumber)).toBeNull();
  });

  it('does not let an error or a malformed answer replace a good one', async () => {
    await load('/a', 1);
    await expect(load('/a', 2, false)).rejects.toThrow('HTTP 500');
    await expect(load('/a', 'nope')).rejects.toThrow('Unexpected response');
    expect(cachedResource('/a', isNumber)).toBe(1);
  });

  it('shares a prefetch with the page that opens while it runs', async () => {
    const prefetch = prefetchResource('/a', isNumber);
    const page = loadResource('/a', isNumber);
    expect(fetch).toHaveBeenCalledTimes(1);
    answers[0](7);
    expect(await prefetch).toBe(7);
    expect(await page).toBe(7);

    expect(await prefetchResource('/a', isNumber)).toBe(7);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent loadResource calls for the same URL', async () => {
    const first = loadResource('/a', isNumber);
    const second = loadResource('/a', isNumber);
    expect(fetch).toHaveBeenCalledTimes(1);
    answers[0](42);
    expect(await Promise.all([first, second])).toEqual([42, 42]);
  });

  it('serves fresh cached data immediately when staleTimeMs is set', async () => {
    await load('/a', 10);
    expect(isResourceFresh('/a', 30_000)).toBe(true);
    const value = await loadResource('/a', isNumber, undefined, { staleTimeMs: 30_000 });
    expect(value).toBe(10);
    expect(fetch).toHaveBeenCalledTimes(1);

    invalidateResourceCache('/a');
    expect(isResourceFresh('/a', 30_000)).toBe(false);
    expect(cachedResource('/a', isNumber)).toBe(10);
  });

  it('detaches in-flight fetches on invalidateResourceCache so stale responses never win', async () => {
    const stalePrefetch = prefetchResource('/a', isNumber);
    expect(fetch).toHaveBeenCalledTimes(1);

    invalidateResourceCache('/a');
    // Whoever waits for it still gets an answer instead of a failure.
    expect(signals[0]?.aborted).toBe(false);

    const freshLoad = loadResource('/a', isNumber);
    expect(fetch).toHaveBeenCalledTimes(2);

    // Even if the invalidated in-flight response resolves after the fresh request started,
    // it must not overwrite or mark the cache fresh.
    answers[0](1);
    answers[1](2);
    expect(await stalePrefetch).toBe(1);
    expect(await freshLoad).toBe(2);
    expect(cachedResource('/a', isNumber)).toBe(2);
  });

  it('aborts the underlying fetch only when every subscriber cancels', async () => {
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = loadResource('/a', isNumber, ac1.signal);
    const p2 = loadResource('/a', isNumber, ac2.signal);
    expect(fetch).toHaveBeenCalledTimes(1);

    ac1.abort();
    await expect(p1).rejects.toThrow(/aborted/i);
    expect(signals[0]?.aborted).toBe(false);

    ac2.abort();
    await expect(p2).rejects.toThrow(/aborted/i);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('asks again after a failed prefetch', async () => {
    const prefetch = prefetchResource('/a', isNumber);
    answers[0](null, false);
    expect(await prefetch).toBeNull();
    await load('/a', 3);
    expect(cachedResource('/a', isNumber)).toBe(3);
  });

  it('does not keep answers to requests from before it was cleared', async () => {
    const page = loadResource('/a', isNumber);
    const prefetch = prefetchResource('/b', isNumber);
    clearResourceCache();
    answers[0](1);
    answers[1](1);
    await Promise.all([page, prefetch]);
    expect(cachedResource('/a', isNumber)).toBeNull();
    expect(cachedResource('/b', isNumber)).toBeNull();
  });

  it('drops the entry that was loaded longest ago when it is full', async () => {
    for (let i = 0; i <= RESOURCE_CACHE_LIMIT; i += 1) await load(`/${i}`, i);
    expect(cachedResource('/0', isNumber)).toBeNull();
    expect(cachedResource('/1', isNumber)).toBe(1);
  });

  it('keeps the text only of the newest answers, and the answers themselves all the same', async () => {
    const isText = (value: unknown): value is string => typeof value === 'string';
    const long = (letter: string) => letter.repeat(RESOURCE_TEXT_LIMIT / 4);
    const loadText = (url: string, value: string) => {
      const result = loadResource(url, isText);
      answers.at(-1)!(value);
      return result;
    };
    // Nobody has looked at it yet, so the text is all there is of it.
    const restored = restoreAnswers([{ url: '/unread', text: JSON.stringify('kept') }]);
    const unreadId = restored.get('/unread');
    expect(unreadId).toBeTypeOf('number');
    await loadText('/a', long('a'));
    const aId = knownAnswers().find(({ url }) => url === '/a')!.id;
    for (const letter of 'bcdef') await loadText(`/${letter}`, long(letter));

    const known = knownAnswers();
    const stringify = vi.spyOn(JSON, 'stringify');
    const withText = known.filter(({ text }) => {
      const before = stringify.mock.calls.length;
      text();
      return stringify.mock.calls.length === before;
    });
    stringify.mockRestore();
    expect(withText.map(({ url }) => url)).toEqual(['/f', '/e', '/d', '/unread']);
    expect(known.find(({ url }) => url === '/a')!.id).toBe(aId);
    expect(cachedResource('/a', isText)).toBe(long('a'));
    expect(known.find(({ url }) => url === '/a')!.text()).toBe(JSON.stringify(long('a')));
    expect(cachedResource('/unread', isText)).toBe('kept');
    // Reading the restored entry lets trimTexts drop its raw text without changing its id.
    await loadText('/g', long('g'));
    expect(knownAnswers().find(({ url }) => url === '/unread')!.id).toBe(unreadId);
  });

  it('keeps the same answer id across unchanged refreshes and changes it on updates', async () => {
    const isPayload = (value: unknown): value is { name: string } =>
      typeof value === 'object' && value !== null && 'name' in value;

    const restored = restoreAnswers([{ url: '/restored', text: JSON.stringify({ name: 'Discovery' }) }]);
    const restoredId = restored.get('/restored');
    const refreshRestored = loadResource('/restored', isPayload);
    answers.at(-1)!({ name: 'Discovery' });
    const restoredValue = await refreshRestored;
    expect(knownAnswers().find(({ url }) => url === '/restored')!.id).toBe(restoredId);
    expect(cachedResource('/restored', isPayload)).toBe(restoredValue);

    const firstReq = loadResource('/live', isPayload);
    answers.at(-1)!({ name: 'one' });
    const first = await firstReq;
    const liveId = knownAnswers().find(({ url }) => url === '/live')!.id;

    const sameReq = loadResource('/live', isPayload);
    answers.at(-1)!({ name: 'one' });
    expect(await sameReq).toBe(first);
    expect(knownAnswers().find(({ url }) => url === '/live')!.id).toBe(liveId);

    const nextReq = loadResource('/live', isPayload);
    answers.at(-1)!({ name: 'two' });
    await nextReq;
    const nextId = knownAnswers().find(({ url }) => url === '/live')!.id;
    expect(nextId).not.toBe(liveId);

    putResource('/live', { name: 'three' });
    expect(knownAnswers().find(({ url }) => url === '/live')!.id).not.toBe(nextId);
  });

  it('preserves cached object identity and skips JSON.parse when refresh returns identical JSON text', async () => {
    const isPayload = (value: unknown): value is { total: number; items: string[] } =>
      typeof value === 'object' && value !== null && typeof (value as { total?: unknown }).total === 'number';

    const parseSpy = vi.spyOn(JSON, 'parse');

    const firstReq = loadResource('/poll', isPayload);
    answers.at(-1)!({ total: 3, items: ['a', 'b'] });
    const first = await firstReq;
    expect(parseSpy).toHaveBeenCalledTimes(1);

    invalidateResourceCache('/poll');
    expect(isResourceFresh('/poll', 30_000)).toBe(false);

    // Background refresh returns identical JSON payload: preserve reference without re-parsing.
    const secondReq = loadResource('/poll', isPayload);
    answers.at(-1)!({ total: 3, items: ['a', 'b'] });
    const second = await secondReq;
    expect(second).toBe(first);
    expect(cachedResource('/poll', isPayload)).toBe(first);
    expect(isResourceFresh('/poll', 30_000)).toBe(true);
    expect(parseSpy).toHaveBeenCalledTimes(1);

    // When payload text changes, parse and store the new object reference.
    const thirdReq = loadResource('/poll', isPayload);
    answers.at(-1)!({ total: 4, items: ['a', 'b', 'c'] });
    const third = await thirdReq;
    expect(third).not.toBe(first);
    expect(third).toEqual({ total: 4, items: ['a', 'b', 'c'] });
    expect(cachedResource('/poll', isPayload)).toBe(third);
    expect(parseSpy).toHaveBeenCalledTimes(2);
    parseSpy.mockRestore();
  });

  it('falls back to res.json() when response mock omits text()', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => 99 })),
    );
    expect(await loadResource('/json-only', isNumber)).toBe(99);
    expect(cachedResource('/json-only', isNumber)).toBe(99);
  });

  it('extracts retry_after_secs from 429 JSON error responses into ResourceError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: 'Slow down', code: 'busy', retry_after_secs: 6 },
          { status: 429 },
        ),
      ),
    );
    await expect(loadResource('/rate-limited', isNumber)).rejects.toMatchObject({
      status: 429,
      code: 'busy',
      detail: 'Slow down',
      retryAfterSecs: 6,
    });
  });
});
