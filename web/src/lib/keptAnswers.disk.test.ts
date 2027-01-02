// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { forgetKept, keepAnswersOf, readKept, restoreKept, setShelf } from '@/lib/keptAnswers';
import {
  cachedResource,
  clearResourceCache,
  forgetResource,
  loadResource,
  putResource,
  touchResources,
} from '@/lib/resourceCache';

/*
 * What is kept, on a real disk as far as a browser goes: enough of IndexedDB for one store, with
 * answers that come later, other windows, and everything that can go wrong with a connection.
 */

const ROBIN = 'spotify:user:robin';
const KIKI = 'spotify:user:kiki';
const ALBUM = '/api/album?uri=a';
const ARTIST = '/api/artist?uri=a';
const HISTORY = '/api/history';
const isThing = (value: unknown): value is { name: string } =>
  typeof value === 'object' && value !== null && 'name' in value;
const nameOf = (url: string) => cachedResource(url, isThing)?.name ?? null;

type Handler = (() => void) | null;
class FakeRequest<T> {
  result!: T;
  error: Error | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onblocked: Handler = null;
  onupgradeneeded: Handler = null;
}

let rows: Map<string, unknown> | null;
let connections: FakeDatabase[];
let opened: number;
let refusal: Error | null;
/** The next transactions that come to nothing, e.g. because the browser lost the disk. */
let failures: number;
let failure: Error;
let delay: number;
let afterAbort: (() => void) | undefined;

class FakeDatabase {
  isClosed = false;
  onversionchange: Handler = null;
  onclose: Handler = null;
  createObjectStore() {
    rows = new Map();
  }
  close() {
    this.isClosed = true;
    connections = connections.filter((other) => other !== this);
  }
  transaction() {
    if (this.isClosed) throw new DOMException('closing', 'InvalidStateError');
    const own = {
      error: null as Error | null,
      oncomplete: null as Handler,
      onabort: null as Handler,
      objectStore: () => store,
    };
    const work: (() => void)[] = [];
    const ask = <T>(answer: () => T) => {
      const request = new FakeRequest<T>();
      work.push(() => {
        request.result = answer();
        request.onsuccess?.();
      });
      return request;
    };
    const store = {
      get: (key: string) => ask(() => rows!.get(key)),
      put: (value: unknown, key: string) => ask(() => rows!.set(key, value)),
      delete: (key: string) => ask(() => rows!.delete(key)),
      clear: () => ask(() => rows!.clear()),
      getAll: () => ask(() => [...rows!.values()]),
      getAllKeys: () => ask(() => [...rows!.keys()]),
    };
    setTimeout(() => {
      if (failures > 0) {
        failures -= 1;
        own.error = failure;
        own.onabort?.();
        afterAbort?.();
        return;
      }
      for (const step of work) step();
      own.oncomplete?.();
    }, delay);
    delay = 0;
    return own;
  }
}

const open = () => {
  const request = new FakeRequest<FakeDatabase>();
  opened += 1;
  setTimeout(() => {
    if (refusal) {
      request.error = refusal;
      request.onerror?.();
      return;
    }
    request.result = new FakeDatabase();
    if (rows === null) request.onupgradeneeded?.();
    connections.push(request.result);
    request.onsuccess?.();
  });
  return request;
};

/** Another window wants the whole database gone. True if nobody is in its way. */
function deleteFromOutside(): boolean {
  for (const connection of [...connections]) connection.onversionchange?.();
  if (connections.length > 0) return false;
  rows = null;
  return true;
}

let stop: () => void;
const wait = (ms = 2_000) => vi.advanceTimersByTimeAsync(ms);
const textOf = (url: string) => (rows?.get(url) as { text: string } | undefined)?.text ?? null;

async function restart(account = ROBIN) {
  stop();
  clearResourceCache();
  setShelf(null);
  stop = keepAnswersOf(account);
  await wait(10);
}

function saveOutside(account: string, url: string, name: string) {
  rows!.set('owner', `${account}  ${__APP_VERSION__}`);
  rows!.set(url, { text: JSON.stringify({ name }), at: Date.now() });
}

beforeEach(async () => {
  vi.useFakeTimers();
  rows = null;
  connections = [];
  opened = 0;
  refusal = null;
  failures = 0;
  failure = new Error('connection lost');
  delay = 0;
  afterAbort = undefined;
  vi.stubGlobal('indexedDB', { open });
  setShelf(null);
  stop = keepAnswersOf(ROBIN);
  await wait(10);
});
afterEach(() => {
  stop();
  setShelf(null);
  clearResourceCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('opens the disk once for many writes, and has everything after a restart', async () => {
  for (const name of ['one', 'two', 'three']) {
    putResource(ALBUM, { name });
    await wait();
    expect(textOf(ALBUM)).toBe(JSON.stringify({ name }));
  }
  expect(opened).toBe(1);

  await restart();
  expect(nameOf(ALBUM)).toBe('three');
});

it('is not in the way when another window deletes the database, and goes on after that', async () => {
  putResource(ALBUM, { name: 'one' });
  await wait();
  expect(deleteFromOutside()).toBe(true);
  putResource(ARTIST, { name: 'two' });
  await wait();
  expect(textOf(ARTIST)).toBe(JSON.stringify({ name: 'two' }));
  expect(connections).toHaveLength(1);
});

it('opens the disk again after the browser has closed it', async () => {
  const [lost] = connections;
  lost.close();
  lost.onclose?.();
  putResource(ALBUM, { name: 'one' });
  await wait();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'one' }));
});

it('writes once more when a connection that was open for long turns out to be dead', async () => {
  connections[0].close();
  putResource(ALBUM, { name: 'one' });
  await wait();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'one' }));
  expect(opened).toBe(2);
  expect(connections).toHaveLength(1);
});

it('never repeats a write that was lost halfway, as another window may have deleted it all since', async () => {
  failures = 1;
  putResource(ALBUM, { name: 'one' });
  await wait(20_000);
  expect(rows!.size).toBe(0);
  expect(connections).toHaveLength(0);

  touchResources('/api/dj');
  await wait();
  expect(opened).toBe(1);
  expect(rows!.size).toBe(0);
  putResource(ARTIST, { name: 'two' });
  await wait();
  expect(textOf(ALBUM)).toBeNull();
  expect(textOf(ARTIST)).toBe(JSON.stringify({ name: 'two' }));
  expect(opened).toBe(2);

  putResource(ALBUM, { name: 'changed' });
  await wait();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'changed' }));
});

it('cannot claim another account’s history after a lost write, even with new data', async () => {
  failures = 1;
  putResource(ALBUM, { name: 'lost' });
  await wait();
  rows!.clear();
  saveOutside(KIKI, HISTORY, 'private');
  touchResources('/api/dj');
  await wait();
  expect(textOf(ALBUM)).toBeNull();
  putResource(ALBUM, { name: 'changed' });
  await wait();
  expect(textOf(ALBUM)).toBeNull();
  expect(rows!.get('owner')).toBe(`${KIKI}  ${__APP_VERSION__}`);
  expect(textOf(HISTORY)).toBe(JSON.stringify({ name: 'private' }));
  await restart();
  expect(nameOf(HISTORY)).toBeNull();
});

it('does not replace or forget a newer answer saved by another window', async () => {
  putResource(ALBUM, { name: 'original' });
  await wait();
  failures = 1;
  putResource(ALBUM, { name: 'lost' });
  await wait();
  saveOutside(ROBIN, ALBUM, 'newer');
  touchResources('/api/dj');
  await wait();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'newer' }));
  forgetResource(ALBUM);
  await wait();
  await restart();
  expect(nameOf(ALBUM)).toBe('newer');
});

it('does not replay a failed loadResource write after unrelated radio loads evict its raw text', async () => {
  const radioBody = JSON.stringify({ name: 'x'.repeat(80_000) });
  const albumBodies = [JSON.stringify({ name: 'old' }), JSON.stringify({ name: 'changed' })];
  vi.stubGlobal('fetch', async (url: string) =>
    new Response(url === ALBUM ? albumBodies.shift()! : radioBody),
  );

  failures = 1;
  await loadResource(ALBUM, isThing);
  await wait();
  expect(textOf(ALBUM)).toBeNull();

  saveOutside(ROBIN, ALBUM, 'newer');
  for (let i = 0; i < 100; i += 1) {
    await loadResource(`/api/radio?uri=${i}`, isThing);
  }
  await wait();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'newer' }));

  putResource(ARTIST, { name: 'two' });
  await wait();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'newer' }));
  expect(textOf(ARTIST)).toBe(JSON.stringify({ name: 'two' }));

  await loadResource(ALBUM, isThing);
  await wait();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'changed' }));
});

it('does not overwrite a newer disk answer with a restored row after raw text eviction', async () => {
  const radioBody = JSON.stringify({ name: 'x'.repeat(80_000) });
  vi.stubGlobal('fetch', async () => new Response(radioBody));

  putResource(ALBUM, { name: 'original' });
  await wait();
  await restart();
  expect(nameOf(ALBUM)).toBe('original');

  saveOutside(ROBIN, ALBUM, 'newer');
  for (let i = 0; i < 100; i += 1) {
    await loadResource(`/api/radio?uri=${i}`, isThing);
  }
  const stringify = vi.spyOn(JSON, 'stringify');
  await wait();
  expect(stringify).not.toHaveBeenCalled();
  stringify.mockRestore();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'newer' }));
});

it.each([ROBIN, KIKI])('forgets a queued answer for %s after the first write aborts', async (account) => {
  failures = 1;
  delay = 5_000;
  putResource(ALBUM, { name: 'lost' });
  await wait();
  if (account !== ROBIN) {
    stop();
    clearResourceCache();
    void forgetKept();
    stop = keepAnswersOf(account);
  }
  putResource(ALBUM, { name: 'queued' });
  await wait();
  expect(failures).toBe(1);
  await wait(5_000);
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'queued' }));
  expect(rows!.get('owner')).toBe(`${account}  ${__APP_VERSION__}`);
  forgetResource(ALBUM);
  await wait();
  await restart(account);
  expect(nameOf(ALBUM)).toBeNull();
});

it('keeps only the latest update while a previous write is blocked', async () => {
  delay = 30_000;
  putResource(ALBUM, { name: 'first' });
  await wait();
  const serialized: number[] = [];
  for (let i = 0; i < 10; i++) {
    putResource(ALBUM, {
      toJSON() {
        serialized.push(i);
        return { name: String(i) };
      },
    });
    await wait();
  }
  expect(textOf(ALBUM)).toBeNull();
  await wait(12_000);
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: '9' }));
  expect(serialized).toEqual([9]);
});

it('drops queued work on sign-out before it can read the next account’s answers', async () => {
  delay = 10_000;
  putResource(ALBUM, { name: 'first' });
  await wait();
  const stale = vi.fn(() => ({ name: 'stale' }));
  putResource(ALBUM, { toJSON: stale });
  await wait();

  stop();
  clearResourceCache();
  void forgetKept();
  stop = keepAnswersOf(KIKI);
  const current = vi.fn(() => ({ name: 'current' }));
  putResource(HISTORY, { toJSON: current });
  await wait(12_000);
  expect(stale).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledOnce();
  await restart(KIKI);
  expect(nameOf(ALBUM)).toBeNull();
  expect(nameOf(HISTORY)).toBe('current');
});

it('forgets the previous row after its replacement aborts', async () => {
  putResource(ALBUM, { name: 'original' });
  await wait();
  failures = 1;
  putResource(ALBUM, { name: 'lost' });
  await wait();
  forgetResource(ALBUM);
  await wait();
  await restart();
  expect(nameOf(ALBUM)).toBeNull();
});

it('recovers a lost deletion without repeating the puts from that transaction', async () => {
  putResource(ALBUM, { name: 'original' });
  await wait();
  failures = 1;
  forgetResource(ALBUM);
  putResource(ARTIST, { name: 'lost' });
  await wait();
  await restart();
  expect(nameOf(ALBUM)).toBeNull();
  expect(nameOf(ARTIST)).toBeNull();
});

it('protects another window’s replacement when recovering a lost deletion', async () => {
  putResource(ALBUM, { name: 'original' });
  await wait();
  failures = 1;
  afterAbort = () => saveOutside(ROBIN, ALBUM, 'newer');
  forgetResource(ALBUM);
  await wait();
  await restart();
  expect(nameOf(ALBUM)).toBe('newer');
});

it('stops after one deletion retry and can finish the removal with a later write', async () => {
  putResource(ALBUM, { name: 'one' });
  await wait();
  failures = 2;
  forgetResource(ALBUM);
  await wait(20_000);
  expect(failures).toBe(0);
  expect(opened).toBe(2);
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'one' }));
  touchResources('/api/dj');
  await wait();
  expect(opened).toBe(2);
  putResource(ARTIST, { name: 'two' });
  await wait();
  expect(textOf(ALBUM)).toBeNull();
  expect(textOf(ARTIST)).toBe(JSON.stringify({ name: 'two' }));
});

it('does not write everything again and again when there is no room', async () => {
  failures = 1;
  failure = new DOMException('full', 'QuotaExceededError');
  const album = { name: 'one', toJSON: vi.fn(() => ({ name: 'one' })) };
  putResource(ALBUM, album);
  await wait();
  touchResources('/api/dj');
  await wait();
  expect(opened).toBe(1);
  putResource(ARTIST, { name: 'two' });
  await wait();
  expect(album.toJSON).toHaveBeenCalledTimes(1);
  expect(textOf(ALBUM)).toBeNull();
  expect(textOf(ARTIST)).toBe(JSON.stringify({ name: 'two' }));
});

it('deletes everything at sign-out also when that is lost halfway', async () => {
  putResource(ALBUM, { name: 'one' });
  await wait();
  failures = 1;
  void forgetKept();
  await wait(20);
  expect(rows!.size).toBe(0);
});

it('deletes everything at sign-out when the open connection turns out to be dead', async () => {
  putResource(ALBUM, { name: 'one' });
  await wait();
  connections[0].close();
  void forgetKept();
  await wait(20);
  expect(rows!.size).toBe(0);
  expect(opened).toBe(2);
  expect(connections).toHaveLength(1);
});

it('keeps a newer same-owner write committed while a sign-out clear aborts', async () => {
  putResource(ALBUM, { name: 'old' });
  putResource(HISTORY, { name: 'stale' });
  await wait();
  failures = 1;
  afterAbort = () => {
    saveOutside(ROBIN, ALBUM, 'newer');
    saveOutside(ROBIN, ARTIST, 'fresh');
  };
  void forgetKept();
  await wait(20);
  expect(rows!.get('owner')).toBe(`${ROBIN}  ${__APP_VERSION__}`);
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'newer' }));
  expect(textOf(ARTIST)).toBe(JSON.stringify({ name: 'fresh' }));
  expect(textOf(HISTORY)).toBeNull();
  await restart(ROBIN);
  expect(nameOf(ALBUM)).toBe('newer');
  expect(nameOf(ARTIST)).toBe('fresh');
  expect(nameOf(HISTORY)).toBeNull();
});

it('keeps another account’s data committed while a sign-out clear aborts', async () => {
  putResource(ALBUM, { name: 'old' });
  await wait();
  failures = 1;
  afterAbort = () => {
    rows!.clear();
    saveOutside(KIKI, HISTORY, 'private');
    saveOutside(KIKI, ALBUM, 'old');
  };
  void forgetKept();
  await wait(20);
  expect(rows!.get('owner')).toBe(`${KIKI}  ${__APP_VERSION__}`);
  expect(textOf(HISTORY)).toBe(JSON.stringify({ name: 'private' }));
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'old' }));
  await restart(KIKI);
  expect(nameOf(HISTORY)).toBe('private');
  expect(nameOf(ALBUM)).toBe('old');
});

it('stops after one sign-out recovery attempt when the retry also aborts', async () => {
  putResource(ALBUM, { name: 'one' });
  await wait();
  failures = 2;
  void forgetKept();
  await wait(20);
  expect(failures).toBe(0);
  expect(opened).toBe(2);
  expect(connections).toHaveLength(0);
});

it('keeps a newer write committed while an account-mismatch clear aborts', async () => {
  putResource(ALBUM, { name: 'robin' });
  await wait();
  stop();
  clearResourceCache();
  setShelf(null);
  const reading = readKept();
  await wait(10);
  await reading;
  failures = 1;
  afterAbort = () => {
    rows!.clear();
    saveOutside(KIKI, HISTORY, 'fresh');
  };
  restoreKept(KIKI);
  await wait(20);
  expect(rows!.get('owner')).toBe(`${KIKI}  ${__APP_VERSION__}`);
  expect(textOf(HISTORY)).toBe(JSON.stringify({ name: 'fresh' }));
});

it('deletes everything at sign-out while another window has it open too', async () => {
  const other = open();
  await wait(10);
  expect(other.result.isClosed).toBe(false);
  putResource(ALBUM, { name: 'one' });
  await wait();
  void forgetKept();
  await wait(10);
  expect(rows!.size).toBe(0);
});

it('asks a disk that refuses only when there is something to write', async () => {
  stop();
  setShelf(null);
  refusal = new Error('private window');
  opened = 0;
  stop = keepAnswersOf(ROBIN);
  await wait(20_000);
  expect(opened).toBe(1);
  const album = { name: 'one', toJSON: vi.fn(() => ({ name: 'one' })) };
  putResource(ALBUM, album);
  await wait(20_000);
  expect(opened).toBe(2);
  for (let i = 0; i < 3; i++) {
    touchResources('/api/dj');
    await wait();
  }
  expect(album.toJSON).toHaveBeenCalledTimes(1);
  expect(opened).toBe(2);
  expect(nameOf(ALBUM)).toBe('one');
});
