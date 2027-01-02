// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { forgetKept, keepAnswersOf, setShelf } from '@/lib/keptAnswers';
import { cachedResource, clearResourceCache, putResource } from '@/lib/resourceCache';

/*
 * What is kept, on a real disk as far as a browser goes: enough of IndexedDB for one store, with
 * answers that come later, other windows, and everything that can go wrong with a connection.
 */

const ROBIN = 'spotify:user:robin';
const ALBUM = '/api/album?uri=a';
const ARTIST = '/api/artist?uri=a';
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
      work.push(() => (request.result = answer()));
      return request;
    };
    const store = {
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
        return;
      }
      for (const step of work) step();
      own.oncomplete?.();
    });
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

beforeEach(async () => {
  vi.useFakeTimers();
  rows = null;
  connections = [];
  opened = 0;
  refusal = null;
  failures = 0;
  failure = new Error('connection lost');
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

  stop();
  clearResourceCache();
  setShelf(null);
  stop = keepAnswersOf(ROBIN);
  await wait(10);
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

  // What is open by then goes to the disk with the next change of anything.
  putResource(ARTIST, { name: 'two' });
  await wait();
  expect(textOf(ALBUM)).toBe(JSON.stringify({ name: 'one' }));
  expect(textOf(ARTIST)).toBe(JSON.stringify({ name: 'two' }));
  expect(opened).toBe(2);
});

it('does not write everything again and again when there is no room', async () => {
  failures = 1;
  failure = new DOMException('full', 'QuotaExceededError');
  putResource(ALBUM, { name: 'one' });
  await wait();
  putResource(ARTIST, { name: 'two' });
  await wait();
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
  putResource(ALBUM, { name: 'one' });
  await wait(20_000);
  expect(opened).toBe(2);
  expect(nameOf(ALBUM)).toBe('one');
});
