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

/**
 * Opening takes longer than writing, so the disk stays open between two writes. Null after anything
 * went wrong with it, and then the next one opens it anew.
 */
let connection: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  const own = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let isLate = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      const database = request.result;
      if (isLate) {
        database.close();
        return;
      }
      // Another window wants to delete it or to change it, and waits until nobody has it open.
      database.onversionchange = () => {
        forgetConnection(own);
        database.close();
      };
      // The browser closed it, e.g. because somebody cleared the data of this page.
      database.onclose = () => forgetConnection(own);
      resolve(database);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      isLate = true;
      reject(new Error('blocked'));
    };
  });
  return own;
}

function forgetConnection(own: Promise<IDBDatabase>): void {
  if (connection === own) connection = null;
}

/** Nobody waits for this one any more. What still runs on it comes to its end. */
function dropConnection(own: Promise<IDBDatabase>): void {
  forgetConnection(own);
  own.then((database) => database.close()).catch(() => undefined);
}

/**
 * Runs `work` as a whole or not at all, and answers with what it returned once that is done. Lost
 * halfway, it begins anew only if it `canRepeat`: another window may have had its turn since.
 */
async function onStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => T,
  canRepeat = true,
  isAgain = false,
): Promise<T> {
  const wasOpen = connection !== null;
  let hasBegun = false;
  const own = (connection ??= openDatabase());
  try {
    const database = await own;
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      hasBegun = true;
      const result = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch (err) {
    dropConnection(own);
    // One that was open for long can be dead without a word, e.g. in WebKit after the computer slept.
    if (!wasOpen || isAgain || (hasBegun && !canRepeat)) throw err;
    return onStore(mode, work, canRepeat, true);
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
    }, false),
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

interface Seen {
  /** As {@link knownAnswers} tells answers apart. */
  data: unknown;
  length: number;
  /** Not if it is too long, or if there was no room for it. */
  isOnDisk: boolean;
}

/** What was there with the last write. Nothing that is still the same is made into text again. */
let written = new Map<string, Seen>();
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
  written = new Map(
    answers.map(({ url, text }) => [url, { data: text, length: text.length, isOnDisk: true }]),
  );
  restoreAnswers(own);
}

function writeKnown(account: string): void {
  const put: ShelfAnswer[] = [];
  const next = new Map<string, Seen>();
  let room = MOST;
  for (const { url, data, text } of knownAnswers()) {
    if (!canKeep(url)) continue;
    const last = written.get(url);
    const same = last?.data === data ? last : null;
    const words = same ? '' : text();
    const { length } = same ?? words;
    const isOnDisk = length <= LONGEST && length <= room;
    next.set(url, { data, length, isOnDisk });
    if (!isOnDisk) continue;
    room -= length;
    if (!same?.isOnDisk) put.push({ url, text: words || text(), at: Date.now() });
  }
  const wasOnDisk = [...written.keys()].filter((url) => written.get(url)!.isOnDisk);
  const gone = wasOnDisk.filter((url) => !next.get(url)?.isOnDisk);
  written = next;
  if (put.length === 0 && gone.length === 0) return;
  void inTurn(async () => {
    try {
      await shelf.write(ownerOf(account), put, gone);
    } catch (err) {
      // Whatever of it is still open goes with the next change, unless there is no room for it.
      if (err instanceof DOMException && err.name === 'QuotaExceededError') return;
      for (const { url } of put) {
        const seen = written.get(url);
        if (seen) written.set(url, { ...seen, isOnDisk: false });
      }
    }
  });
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
  if (connection) dropConnection(connection);
}
