import { isOnThisComputer } from '@/lib/pictures';
import {
  knownAnswers,
  restoreAnswers,
  subscribeResources,
  type KeptAnswer,
} from '@/lib/resourceCache';
import { connectedServer } from '@/lib/server';
import { textHash } from '@/lib/textFingerprint';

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

/** Lightweight fingerprint of a row committed to disk, avoiding pinning full JSON strings in RAM. */
export interface CommittedMeta {
  /** When it was written. */
  at: number;
  length: number;
  hash: string;
}

function metaOf({ at, text }: { at: number; text: string }): CommittedMeta {
  return { at, length: text.length, hash: textHash(text) };
}

function sameRow(row: unknown, meta: CommittedMeta): boolean {
  if (!row || typeof row !== 'object') return false;
  const { at, text } = row as { at?: unknown; text?: unknown };
  return (
    at === meta.at &&
    typeof text === 'string' &&
    text.length === meta.length &&
    textHash(text) === meta.hash
  );
}

/** Where the answers are kept. Whoever reads them has to look whose they are. */
export interface Shelf {
  read: () => Promise<{ owner: string | null; answers: ShelfAnswer[] }>;
  /** Remove only matching rows. False if another account owns the store now. */
  write: (
    owner: string,
    put: readonly ShelfAnswer[],
    gone: readonly string[],
    previous: ReadonlyMap<string, CommittedMeta>,
  ) => Promise<void | false>;
  clear: (owner?: string | null, previous?: ReadonlyMap<string, CommittedMeta>) => Promise<void>;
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

function clearKnown(
  owner: string | null,
  previous: ReadonlyMap<string, CommittedMeta>,
): Promise<void> {
  return onStore(
    'readwrite',
    (store) => {
      const request = store.get(OWNER);
      request.onsuccess = () => {
        const current = request.result === undefined ? null : String(request.result);
        if (current !== owner) return;
        const finish = () => {
          if (owner === null) return;
          const keys = store.getAllKeys();
          keys.onsuccess = () => {
            if (keys.result.length === 1 && keys.result[0] === OWNER) store.delete(OWNER);
          };
        };
        if (previous.size === 0) {
          finish();
          return;
        }
        let left = previous.size;
        for (const [url, meta] of previous) {
          const row = store.get(url);
          row.onsuccess = () => {
            if (sameRow(row.result, meta)) store.delete(url);
            if ((left -= 1) === 0) finish();
          };
        }
      };
    },
    false,
  );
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
  write: async (owner, put, gone, previous) => {
    let changedOwner = false;
    await onStore('readwrite', (store) => {
      // Another window may have signed in since we read. Check and write in the same transaction.
      const request = store.get(OWNER);
      request.onsuccess = () => {
        if (request.result !== undefined && request.result !== owner) {
          changedOwner = true;
          return;
        }
        if (request.result === undefined && put.length > 0) store.put(owner, OWNER);
        for (const { url, text, at } of put) store.put({ text, at }, url);
        for (const url of gone) {
          const meta = previous.get(url)!;
          const row = store.get(url);
          row.onsuccess = () => {
            // Even the same account may have saved a newer answer in another window.
            if (sameRow(row.result, meta)) store.delete(url);
          };
        }
      };
    }, false);
    if (changedOwner) return false;
  },
  clear: async (owner, previous) => {
    let started = false;
    try {
      await onStore(
        'readwrite',
        (store) => {
          started = true;
          store.clear();
        },
        false,
      );
    } catch (err) {
      // Never repeat a full clear after it started: another window may have written since.
      // Remove only matching rows if the store still belongs to the same owner.
      if (!started || owner === undefined || (owner === null && !previous?.size)) throw err;
      await clearKnown(owner, previous ?? new Map());
    }
  },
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
  /** Identifies one answer in {@link knownAnswers}, even if its raw text was dropped. */
  id: number | undefined;
  length: number;
  fits: boolean;
  /** Do not offer this version again, even if it falls out of the size limit and back in. */
  failed?: boolean;
}

/** A failed replacement was seen, but the row to remove is still the previous one. */
const newSession = () => ({
  owner: null as string | null,
  seen: new Map<string, Seen>(),
  committed: new Map<string, CommittedMeta>(),
});
let session = newSession();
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
    if (owner !== null || answers.length > 0) {
      const previous = new Map(answers.map((answer) => [answer.url, metaOf(answer)]));
      void inTurn(() => shelf.clear(owner, previous));
    }
    return;
  }
  const oldest = Date.now() - LONGEST_MS;
  const own = answers
    .filter(({ url, at }) => at > oldest && canKeep(url))
    .sort((a, b) => a.at - b.at);
  // Also those that are too old: they are gone from the disk with the next change.
  const nextSession = newSession();
  nextSession.owner = owner;
  session = nextSession;
  const restored = restoreAnswers(own);
  for (const answer of answers) {
    const { url, text } = answer;
    nextSession.seen.set(url, { id: restored.get(url), length: text.length, fits: true });
    nextSession.committed.set(url, metaOf(answer));
  }
}

async function writeKnown(own: typeof session, owner: string): Promise<void> {
  const put: ShelfAnswer[] = [];
  const next = new Map<string, Seen>();
  let room = MOST;
  for (const { url, id, text } of knownAnswers()) {
    if (!canKeep(url)) continue;
    const last = own.seen.get(url);
    const same = last?.id === id ? last : null;
    const words = same ? '' : text();
    const { length } = same ?? words;
    const fits = length <= LONGEST && length <= room;
    next.set(url, { id, length, fits, failed: same?.failed });
    if (!fits) continue;
    room -= length;
    if (!same?.fits && !same?.failed) put.push({ url, text: words || text(), at: Date.now() });
  }
  // Only a real change can trigger another attempt to remove rows left by a failed deletion.
  const removed = [...own.seen].some(([url, last]) => last.fits && !next.get(url)?.fits);
  own.seen = next;
  if (!removed && put.length === 0) return;

  const { committed } = own;
  const gone = [...committed.keys()].filter((url) => {
    const seen = next.get(url);
    return !seen?.fits || seen.failed;
  });
  if (put.length === 0 && gone.length === 0) return;
  try {
    if ((await shelf.write(owner, put, gone, committed)) === false) {
      for (const { url } of put) next.get(url)!.failed = true;
      return;
    }
    if (put.length > 0) own.owner = owner;
    for (const answer of put) committed.set(answer.url, metaOf(answer));
  } catch {
    // Never replay puts. Give just the conditional removals one more try.
    for (const { url } of put) next.get(url)!.failed = true;
    if (!gone.length || (await shelf.write(owner, [], gone, committed)) === false) return;
  }
  for (const url of gone) committed.delete(url);
}

/** Keeps what `account` has open from now on, until the returned function is called. */
export function keepAnswersOf(account: string): () => void {
  if (!isOnThisComputer()) return () => undefined;
  const owner = ownerOf(account);
  let isOver = false;
  let queuedFor: typeof session | undefined;
  const write = () => {
    window.clearTimeout(timer);
    timer = undefined;
    // A slow disk needs only one follow-up. Read the current answers when that turn comes.
    const own = session;
    if (queuedFor === own) return;
    queuedFor = own;
    void inTurn(async () => {
      if (queuedFor === own) queuedFor = undefined;
      if (!isOver && own === session) await writeKnown(own, owner);
    });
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
  const previous = session;
  const unread = found;
  found = null;
  session = newSession();
  reading = Promise.resolve();
  if (!isOnThisComputer()) return Promise.resolve();
  return inTurn(() => {
    if (previous.owner !== null || previous.committed.size > 0) {
      return shelf.clear(previous.owner, previous.committed);
    }
    if (unread) {
      return shelf.clear(
        unread.owner,
        new Map(unread.answers.map((answer) => [answer.url, metaOf(answer)])),
      );
    }
    return shelf.clear();
  });
}

/** Only meant for tests. */
export function setShelf(other: Shelf | null): void {
  shelf = other ?? disk;
  reading = null;
  found = null;
  session = newSession();
  if (connection) dropConnection(connection);
}
