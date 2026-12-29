import { isOnThisComputer } from '@/lib/pictures';
import {
  knownAnswers,
  restoreAnswers,
  subscribeResources,
  type KeptAnswer,
} from '@/lib/resourceCache';
import { connectedServer } from '@/lib/server';

/**
 * Keeps the pages that were open on the disk of this computer, so that they are there at once when
 * bside is opened again. The server is asked for all of them anew, like for any page that is opened
 * a second time.
 *
 * They belong to one account, and are only shown once the server has said that it is still that one.
 */

/** What can be shown as it was. Not searches, the DJ, or answers that decide what a press does. */
const KEPT = new Set([
  '/api/discovery',
  '/api/library',
  '/api/library/saved',
  '/api/playlist',
  '/api/playlist/songs',
  '/api/playlist/blend',
  '/api/album',
  '/api/artist',
  '/api/artist/releases',
  '/api/friends/songs',
  '/api/contexts',
  '/api/rebuild',
  '/api/history',
  '/api/overview',
  '/api/overlap',
  '/api/profiles',
]);

/** Longer ones take longer to read than to ask for. */
const LONGEST = 600_000;
/** All of them together, which is read at every start. */
const MOST = 6_000_000;
const LONGEST_MS = 30 * 24 * 60 * 60 * 1000;
/** Pages change several answers at once. */
const WRITE_AFTER_MS = 1_500;

export interface ShelfAnswer extends KeptAnswer {
  /** When it was written. */
  at: number;
}

/** Where the answers are kept. Whoever reads them has to look whose they are. */
export interface Shelf {
  read: () => Promise<{ owner: string | null; answers: ShelfAnswer[] }>;
  write: (owner: string, put: readonly ShelfAnswer[], gone: readonly string[]) => Promise<void>;
  clear: () => Promise<void>;
}

const DATABASE = 'bside-pages';
const STORE = 'answers';
/** Not an address, so no answer is called that. */
const OWNER = 'owner';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      // Another tab may want to delete it.
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('blocked'));
  });
}

/** Runs `work` as a whole or not at all, and answers with what it returned once that is done. */
async function onStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => T): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const result = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

const disk: Shelf = {
  read: async () => {
    const [keys, values] = await onStore('readonly', (store) => [
      store.getAllKeys(),
      store.getAll(),
    ] as const);
    let owner: string | null = null;
    const answers: ShelfAnswer[] = [];
    keys.result.forEach((key, index) => {
      const value: unknown = values.result[index];
      if (key === OWNER) owner = String(value);
      else answers.push({ url: String(key), ...(value as { text: string; at: number }) });
    });
    return { owner, answers };
  },
  write: (owner, put, gone) =>
    onStore('readwrite', (store) => {
      store.put(owner, OWNER);
      for (const { url, text, at } of put) store.put({ text, at }, url);
      for (const url of gone) store.delete(url);
    }),
  clear: () => onStore('readwrite', (store) => void store.clear()),
};

const canKeep = (url: string) => KEPT.has(url.split('?')[0]) && !/[?&]q=/.test(url);

/** The same account can have another history on another server, and a new version other answers. */
const ownerOf = (account: string) =>
  [account, connectedServer() ?? '', __APP_VERSION__].join(' ');

let shelf: Shelf = disk;
let reading: Promise<void> | null = null;
/** What was read and not given back yet. */
let found: { owner: string | null; answers: ShelfAnswer[] } | null = null;
/** What is on the disk now, as {@link knownAnswers} tells answers apart. */
let written = new Map<string, unknown>();
/** Until what has changed is written. */
let timer: number | undefined;
/** One change after the other. */
let writing: Promise<unknown> = Promise.resolve();

/** After an error there is just nothing kept: in private windows, or when the disk is full. */
function inTurn(work: () => Promise<void>): Promise<void> {
  const next = writing.then(work).catch(() => undefined);
  writing = next;
  return next;
}

/** Begins to read what was kept. Only on the computer bside runs on, whose disk has all of it. */
export function readKept(): Promise<void> {
  if (!isOnThisComputer()) return Promise.resolve();
  if (reading) return reading;
  const own: Promise<void> = shelf.read().then(
    (answers) => {
      // Unless it was deleted meanwhile.
      if (reading === own) found = answers;
    },
    () => undefined,
  );
  reading = own;
  return own;
}

/** Shows what was kept for `account`, if it has been read by now. That of anybody else goes away. */
export function restoreKept(account: string): void {
  if (!found) return;
  const { owner, answers } = found;
  found = null;
  if (owner !== ownerOf(account)) {
    if (owner !== null || answers.length > 0) void inTurn(() => shelf.clear());
    return;
  }
  const oldest = Date.now() - LONGEST_MS;
  const own = answers
    .filter(({ url, at }) => at > oldest && canKeep(url))
    .sort((a, b) => a.at - b.at);
  // Also those that are too old: they are gone from the disk with the next change.
  written = new Map(answers.map(({ url, text }) => [url, text]));
  restoreAnswers(own);
}

function writeKnown(account: string): void {
  const put: ShelfAnswer[] = [];
  const next = new Map<string, unknown>();
  let room = MOST;
  for (const { url, data, text } of knownAnswers()) {
    if (!canKeep(url)) continue;
    const words = text();
    if (words.length > LONGEST || words.length > room) continue;
    room -= words.length;
    next.set(url, data);
    if (written.get(url) !== data) put.push({ url, text: words, at: Date.now() });
  }
  const gone = [...written.keys()].filter((url) => !next.has(url));
  written = next;
  if (put.length === 0 && gone.length === 0) return;
  void inTurn(() => shelf.write(ownerOf(account), put, gone));
}

/** Keeps what `account` has open from now on, until the returned function is called. */
export function keepAnswersOf(account: string): () => void {
  if (!isOnThisComputer()) return () => undefined;
  let isOver = false;
  const write = () => {
    window.clearTimeout(timer);
    timer = undefined;
    writeKnown(account);
  };
  const writeSoon = () => {
    timer ??= window.setTimeout(write, WRITE_AFTER_MS);
  };
  const handleHide = () => {
    if (timer !== undefined && document.visibilityState === 'hidden') write();
  };
  let stop: (() => void) | null = null;
  // What was kept comes back first, or it would look as if all of it was gone.
  void readKept().then(() => {
    if (isOver) return;
    restoreKept(account);
    stop = subscribeResources(writeSoon);
    writeSoon();
  });
  document.addEventListener('visibilitychange', handleHide);
  return () => {
    isOver = true;
    stop?.();
    window.clearTimeout(timer);
    timer = undefined;
    document.removeEventListener('visibilitychange', handleHide);
  };
}

/** Deletes all of it, e.g. when the account signs out or the dashboard is locked. */
export function forgetKept(): Promise<void> {
  window.clearTimeout(timer);
  timer = undefined;
  found = null;
  written = new Map();
  reading = Promise.resolve();
  if (!isOnThisComputer()) return Promise.resolve();
  return inTurn(() => shelf.clear());
}

/** Only meant for tests. */
export function setShelf(other: Shelf | null): void {
  shelf = other ?? disk;
  reading = null;
  found = null;
  written = new Map();
}
