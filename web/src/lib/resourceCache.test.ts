import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RESOURCE_CACHE_LIMIT,
  cachedResource,
  clearResourceCache,
  loadResource,
  prefetchResource,
} from './resourceCache';

const isNumber = (value: unknown): value is number => typeof value === 'number';

let answers: ((body: unknown, ok?: boolean) => void)[];

beforeEach(() => {
  answers = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise((resolve) => {
          answers.push((body, ok = true) =>
            resolve({ ok, status: ok ? 200 : 500, json: async () => body }),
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
});
