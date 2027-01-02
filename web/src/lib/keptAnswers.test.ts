// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  forgetKept,
  keepAnswersOf,
  readKept,
  restoreKept,
  setShelf,
  type Shelf,
  type ShelfAnswer,
} from '@/lib/keptAnswers';
import {
  cachedResource,
  clearResourceCache,
  forgetResource,
  isResourceFresh,
  loadResource,
  putResource,
} from '@/lib/resourceCache';
import { textHash } from '@/lib/textFingerprint';

const ROBIN = 'spotify:user:robin';
const ALBUM = '/api/album?uri=a';
const isThing = (value: unknown): value is { name: string } =>
  typeof value === 'object' && value !== null && 'name' in value;
const nameOf = (url: string) => cachedResource(url, isThing)?.name ?? null;

/** The disk. It outlives a page, which begins anew with `open`. */
let kept: Map<string, ShelfAnswer>;
let owner: string | null;
let writes: number;
let stop: () => void;

const shelf: Shelf = {
  read: async () => ({ owner, answers: [...kept.values()] }),
  write: async (whose, put, gone, previous) => {
    writes += 1;
    if (owner !== null && owner !== whose) return false;
    owner = whose;
    for (const answer of put) kept.set(answer.url, answer);
    for (const url of gone) {
      const row = kept.get(url);
      const prev = previous.get(url);
      if (
        row &&
        prev &&
        row.at === prev.at &&
        row.text.length === prev.length &&
        textHash(row.text) === prev.hash
      ) {
        kept.delete(url);
      }
    }
  },
  clear: async () => {
    owner = null;
    kept.clear();
  },
};
async function open(account: string) {
  stop();
  clearResourceCache();
  setShelf(shelf);
  stop = keepAnswersOf(account);
  await vi.advanceTimersByTimeAsync(0);
}
const wait = (ms = 2_000) => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  vi.useFakeTimers();
  kept = new Map();
  owner = null;
  writes = 0;
  stop = () => undefined;
  await open(ROBIN);
});
afterEach(() => {
  stop();
  setShelf(null);
  clearResourceCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('has a page again after a restart, but asks for it anew', async () => {
  putResource(ALBUM, { name: 'Discovery' });
  await wait();
  await open(ROBIN);
  expect(nameOf(ALBUM)).toBe('Discovery');
  expect(isResourceFresh(ALBUM)).toBe(false);
});

it('never shows what another account had open, and deletes it', async () => {
  putResource(ALBUM, { name: 'Discovery' });
  await wait();
  await open('spotify:user:kiki');
  expect(nameOf(ALBUM)).toBeNull();
  await wait();
  expect(kept.size).toBe(0);
});

it('keeps no searches and nothing that decides what a press does', async () => {
  for (const url of ['/api/search?q=a', '/api/history?limit=50&q=a', '/api/library/holding?uri=a', '/api/dj']) {
    putResource(url, { name: 'secret' });
  }
  await wait();
  expect(kept.size).toBe(0);
});

it('writes only what is different, and takes away what is gone', async () => {
  const answers = ['Discovery', 'Discovery', 'Discovery (Deluxe)'];
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ name: answers.shift() })));
  await loadResource(ALBUM, isThing);
  await wait();
  expect(writes).toBe(1);
  await loadResource(ALBUM, isThing);
  await wait();
  expect(writes).toBe(1);
  await loadResource(ALBUM, isThing);
  await wait();
  expect(kept.get(ALBUM)?.text).toContain('Deluxe');
  forgetResource(ALBUM);
  await wait();
  expect(kept.size).toBe(0);
});

it('makes text only of what has changed, also if it is too long to be kept', async () => {
  const album = { name: 'Discovery', toJSON: vi.fn(() => ({ name: 'Discovery' })) };
  const long = { name: 'long', toJSON: vi.fn(() => 'x'.repeat(700_000)) };
  putResource(ALBUM, album);
  putResource('/api/overview', long);
  await wait();
  for (const name of ['one', 'two']) {
    putResource('/api/artist?uri=a', { name });
    await wait();
  }
  expect(album.toJSON).toHaveBeenCalledTimes(1);
  expect(long.toJSON).toHaveBeenCalledTimes(1);
  expect([...kept.keys()].sort()).toEqual([ALBUM, '/api/artist?uri=a']);
  putResource(ALBUM, { name: 'Homework' });
  await wait();
  expect(kept.get(ALBUM)?.text).toContain('Homework');
});

it('does not reserialize unchanged or oversize fetched answers after raw text eviction', async () => {
  const radioBody = JSON.stringify({ name: 'x'.repeat(80_000) });
  const oversizeBody = JSON.stringify({ name: 'y'.repeat(700_000) });
  const albumBodies = [
    JSON.stringify({ name: 'Discovery' }),
    JSON.stringify({ name: 'Homework' }),
  ];
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === ALBUM) return new Response(albumBodies.shift()!);
    if (url === '/api/overview') return new Response(oversizeBody);
    return new Response(radioBody);
  });

  await loadResource(ALBUM, isThing);
  await loadResource('/api/overview', isThing);
  await wait();
  expect(writes).toBe(1);
  expect([...kept.keys()]).toEqual([ALBUM]);

  for (let i = 0; i < 100; i += 1) {
    await loadResource(`/api/radio?uri=${i}`, isThing);
  }
  const stringify = vi.spyOn(JSON, 'stringify');
  await wait();
  expect(stringify).not.toHaveBeenCalled();
  expect(writes).toBe(1);
  stringify.mockRestore();

  await loadResource(ALBUM, isThing);
  await wait();
  expect(writes).toBe(2);
  expect(kept.get(ALBUM)?.text).toContain('Homework');
});

it('does not put an old answer over a newer one', async () => {
  putResource(ALBUM, { name: 'old' });
  await wait();
  stop();
  clearResourceCache();
  setShelf(shelf);
  putResource(ALBUM, { name: 'new' });
  await readKept();
  restoreKept(ROBIN);
  expect(nameOf(ALBUM)).toBe('new');
});

it('forgets everything at once, also what is still being read', async () => {
  putResource(ALBUM, { name: 'Discovery' });
  await wait();
  stop();
  clearResourceCache();
  setShelf(shelf);
  const reading = readKept();
  await forgetKept();
  await reading;
  restoreKept(ROBIN);
  expect(nameOf(ALBUM)).toBeNull();
  expect(kept.size).toBe(0);
});

it('drops what nobody has opened for a month, and what is too long', async () => {
  putResource(ALBUM, { name: 'Discovery' });
  putResource('/api/overview', { name: 'x'.repeat(700_000) });
  await wait();
  expect([...kept.keys()]).toEqual([ALBUM]);
  vi.setSystemTime(Date.now() + 31 * 24 * 60 * 60 * 1000);
  await open(ROBIN);
  expect(nameOf(ALBUM)).toBeNull();
  await wait();
  expect(kept.size).toBe(0);
});

it('keeps the newest answers within the total limit and fills room when one goes away', async () => {
  const urls = Array.from({ length: 11 }, (_, i) => `/api/album?uri=${i}`);
  for (const url of urls) putResource(url, { name: 'x'.repeat(599_989) });
  await wait();
  expect([...kept.keys()]).toEqual(urls.slice(1).reverse());
  expect([...kept.values()].reduce((sum, row) => sum + row.text.length, 0)).toBe(6_000_000);
  forgetResource(urls[10]);
  await wait();
  expect([...kept.keys()]).toEqual(urls.slice(0, 10).reverse());
});

it('works without a disk, and with one that has nonsense on it', async () => {
  const broken = async () => Promise.reject(new Error('private window'));
  setShelf({ read: broken, write: broken, clear: broken });
  stop();
  stop = keepAnswersOf(ROBIN);
  putResource(ALBUM, { name: 'Discovery' });
  await wait();
  expect(nameOf(ALBUM)).toBe('Discovery');

  await open(ROBIN);
  putResource(ALBUM, { name: 'Discovery' });
  await wait();
  kept.set(ALBUM, { url: ALBUM, text: '{"name":', at: Date.now() });
  await open(ROBIN);
  expect(nameOf(ALBUM)).toBeNull();
});
