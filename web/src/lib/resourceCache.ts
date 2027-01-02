/**
 * Answers of read-only API requests, kept in memory by URL. A page that is opened again shows
 * what it had right away and refreshes it in place instead of starting from an empty screen.
 */

import { textHash } from '@/lib/textFingerprint';

export type Validator<T> = (value: unknown) => value is T;

/**
 * Every page with its default filters, plus the people, artists, albums and playlists of a long
 * evening. A playlist takes two, and most take less than 60 KB.
 */
export const RESOURCE_CACHE_LIMIT = 120;

/**
 * Characters of recent answers kept as raw text besides parsed data until flushed to disk.
 * Unchanged refreshes use content fingerprints (`rawLength` + `rawHash`) even after raw text
 * is dropped, so this buffer only needs to cover recent active responses.
 */
export const RESOURCE_TEXT_LIMIT = 1_500_000;

/** Default freshness window for warm tab switches before revalidating in the background. */
export const DEFAULT_STALE_TIME_MS = 20_000;

/** The server answered, but not with what was asked for. */
export class ResourceError extends Error {
  readonly status: number;
  /** What it says went wrong, e.g. `not_found`. Not every address says so. */
  readonly code: string | null;
  /** The same in a sentence. */
  readonly detail: string | null;
  /** Seconds the server asked to wait before trying again (e.g. HTTP 429). */
  readonly retryAfterSecs?: number;

  constructor(
    status: number,
    code: string | null,
    detail: string | null = null,
    retryAfterSecs?: number,
  ) {
    super(`HTTP ${status}`);
    this.name = 'ResourceError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.retryAfterSecs = retryAfterSecs;
  }
}

async function refusal(res: Response): Promise<ResourceError> {
  const body: unknown = await Promise.resolve(res.json?.()).catch(() => null);
  const { code, error, retry_after_secs } = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const retryAfterSecs =
    typeof retry_after_secs === 'number' && Number.isFinite(retry_after_secs) && retry_after_secs > 0
      ? Math.ceil(retry_after_secs)
      : undefined;
  return new ResourceError(
    res.status,
    typeof code === 'string' ? code : null,
    typeof error === 'string' ? error : null,
    retryAfterSecs,
  );
}

export interface LoadResourceOptions {
  /** Return cached data immediately when younger than this many milliseconds. */
  staleTimeMs?: number;
}

/** An answer as text, as it is kept on the disk. */
export interface KeptAnswer {
  url: string;
  text: string;
}

/** Stands for data that is only there as text so far. Most of what was kept is never looked at. */
const UNREAD = Symbol('unread');

interface CacheEntry {
  id: number;
  data: unknown;
  rawText?: string;
  rawLength?: number;
  rawHash?: string;
  storedAt: number;
  seq: number;
}

interface InflightEntry {
  promise: Promise<unknown>;
  controller: AbortController;
  subscribers: number;
  shared: boolean;
  seq: number;
}

const cache = new Map<string, CacheEntry>();
/** All in-flight loads & prefetches by URL, so concurrent callers share one request. */
const inflight = new Map<string, InflightEntry>();
/** Changes when the cache is cleared; answers to requests from before that are not kept. */
let generation = 0;
/** Monotonic request counter so an older slow response never overwrites a newer cache entry. */
let nextSeq = 0;
/** Monotonic answer identity that stays the same when raw text is dropped or parsed lazily. */
let nextAnswerId = 0;
const listeners = new Set<() => void>();
/** Addresses that keep what they have, whatever the server answers. */
const held = new Set<string>();
/** How often answers of an earlier visit were taken back. */
let restored = 0;
/** How often an address was touched. */
const touches = new Map<string, number>();

/** Tells when any answer is new, changed, touched or gone. */
export function subscribeResources(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function abortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

/** Without its text an answer is read anew with the next refresh, so the oldest ones lose it. */
function trimTexts(): void {
  let room = RESOURCE_TEXT_LIMIT;
  for (const entry of [...cache.values()].reverse()) {
    room -= entry.rawText?.length ?? 0;
    if (room < 0 && entry.data !== UNREAD) entry.rawText = undefined;
  }
}

function store(
  url: string,
  data: unknown,
  seq: number,
  rawText?: string,
  rawLength?: number,
  rawHash?: string,
): void {
  const existing = cache.get(url);
  if (existing && existing.seq > seq) return;
  const id = existing && Object.is(existing.data, data) ? existing.id : (nextAnswerId += 1);
  const length = rawLength ?? rawText?.length;
  const hash = rawHash ?? (rawText !== undefined ? textHash(rawText) : undefined);
  cache.delete(url);
  cache.set(url, { id, data, rawText, rawLength: length, rawHash: hash, storedAt: Date.now(), seq });
  if (cache.size > RESOURCE_CACHE_LIMIT) {
    cache.delete(cache.keys().next().value as string);
  }
  trimTexts();
  notify();
}

/** An answer that is on its way was given before a change, so it is not kept. */
function detach(isMeant: (url: string) => boolean): void {
  for (const url of [...inflight.keys()]) if (isMeant(url)) inflight.delete(url);
}

/** Takes `data` as what `url` answers from now on: a change came with the new state. */
export function putResource(url: string, data: unknown): void {
  detach((other) => other === url);
  store(url, data, (nextSeq += 1));
}

/** Changes the known answer of `url` ahead of the server. Nothing happens if there is none. */
export function changeResource<T>(
  url: string,
  isValid: Validator<T>,
  change: (data: T) => T,
): void {
  const data = cachedResource(url, isValid);
  if (data !== null) putResource(url, change(data));
}

/**
 * While it is held, only changes made here reach what is known of `url`: the server answers without
 * them. Whoever lets go of it puts or asks for the new state.
 */
export function holdResource(url: string, isHeld: boolean): void {
  if (isHeld) held.add(url);
  else held.delete(url);
}

/** Whether `url` is `address`, or `address` with more parameters. */
const isAbout = (url: string, address: string): boolean =>
  url.startsWith(address) && ['', '?', '&'].includes(url.charAt(address.length));

/**
 * Something behind `address` has changed, with whatever parameters follow it: whoever shows it asks
 * again, and keeps what is there until the answer comes.
 */
export function touchResources(address: string): void {
  detach((url) => isAbout(url, address));
  for (const [url, entry] of cache) if (isAbout(url, address)) entry.storedAt = 0;
  touches.set(address, (touches.get(address) ?? 0) + 1);
  notify();
}

/** Another number means that `url` was touched. */
export function touchedTimes(url: string): number {
  let times = 0;
  for (const [address, count] of touches) if (isAbout(url, address)) times += count;
  return times;
}

function read(entry: CacheEntry): unknown {
  if (entry.data === UNREAD) {
    const raw = entry.rawText;
    if (raw !== undefined) {
      entry.rawLength ??= raw.length;
      entry.rawHash ??= textHash(raw);
    }
    try {
      entry.data = JSON.parse(raw ?? 'null');
    } catch {
      entry.data = null;
    }
    // Restored entries are already persisted on disk; drop rawText once parsed into memory.
    entry.rawText = undefined;
  }
  return entry.data;
}

/** What `url` answered last, or `null` if that is not known. Safe to call while rendering. */
export function cachedResource<T>(url: string, isValid: Validator<T>): T | null {
  const entry = cache.get(url);
  if (entry === undefined) return null;
  const data = read(entry);
  return isValid(data) ? data : null;
}

/**
 * Takes back what an earlier visit has kept, the oldest first. All of it is out of date, and nothing
 * takes the place of an answer that is already here. Returns the ids of the answers taken back.
 */
export function restoreAnswers(kept: readonly KeptAnswer[]): Map<string, number> {
  const restoredIds = new Map<string, number>();
  const known = [...cache];
  const missing = kept.filter(({ url }) => !cache.has(url));
  const room = RESOURCE_CACHE_LIMIT - known.length;
  if (missing.length === 0 || room <= 0) return restoredIds;
  // They go first, so they are also the first ones to make room.
  cache.clear();
  for (const { url, text } of missing.slice(-room)) {
    const id = (nextAnswerId += 1);
    cache.set(url, {
      id,
      data: UNREAD,
      rawText: text,
      rawLength: text.length,
      storedAt: 0,
      seq: 0,
    });
    restoredIds.set(url, id);
  }
  for (const [url, entry] of known) cache.set(url, entry);
  restored += 1;
  notify();
  return restoredIds;
}

/** Another number means that there can be an answer now where there was none. */
export const restoredTimes = (): number => restored;

/** Everything that is known right now, the newest first. `text` is made only if it is asked for. */
export function knownAnswers(): { url: string; id: number; text: () => string }[] {
  return [...cache]
    .map(([url, { id, data, rawText }]) => ({
      url,
      id,
      text: () => rawText ?? JSON.stringify(data),
    }))
    .reverse();
}

/** Drops what `url` answered: there is no such thing any more. */
export function forgetResource(url: string): void {
  if (cache.delete(url)) notify();
}

/** Whether `url` has a cached value younger than `staleTimeMs`. */
export function isResourceFresh(url: string, staleTimeMs = DEFAULT_STALE_TIME_MS): boolean {
  const entry = cache.get(url);
  if (!entry || staleTimeMs <= 0) return false;
  return Date.now() - entry.storedAt < staleTimeMs;
}

/**
 * Marks cached entries stale without discarding their data. Whoever waits for an answer still gets
 * it, but it is not kept.
 */
export function invalidateResourceCache(urlPrefix?: string): void {
  for (const [url, entry] of cache) {
    if (!urlPrefix || url.startsWith(urlPrefix)) {
      entry.storedAt = 0;
    }
  }
  detach((url) => !urlPrefix || url.startsWith(urlPrefix));
}

/** Loads JSON without keeping it. Rejects on an error status and on an unexpected shape. */
export async function fetchResource<T>(
  url: string,
  isValid: Validator<T>,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw await refusal(res);
  const data: unknown = await res.json();
  if (!isValid(data)) throw new Error('Unexpected response');
  return data;
}

async function fetchForCache<T>(
  url: string,
  isValid: Validator<T>,
  signal: AbortSignal,
  startedIn: number,
): Promise<{ data: T; rawText?: string; rawLength?: number; rawHash?: string }> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw await refusal(res);

  if (typeof res.text === 'function') {
    const rawText = await res.text();
    const rawLength = rawText.length;
    let rawHash: string | undefined;
    if (startedIn === generation) {
      const existing = cache.get(url);
      if (existing !== undefined && existing.rawLength === rawLength) {
        rawHash = textHash(rawText);
        const existingHash =
          existing.rawHash ??
          (existing.rawText !== undefined
            ? (existing.rawHash = textHash(existing.rawText))
            : undefined);
        if (existingHash !== undefined && existingHash === rawHash) {
          const data = read(existing);
          if (isValid(data)) {
            return { data, rawText: existing.rawText, rawLength, rawHash };
          }
        }
      }
    }
    const data: unknown = JSON.parse(rawText);
    if (!isValid(data)) throw new Error('Unexpected response');
    return { data, rawText, rawLength, rawHash: rawHash ?? textHash(rawText) };
  }

  const data: unknown = await res.json();
  if (!isValid(data)) throw new Error('Unexpected response');
  return { data };
}

function startOrJoinRequest<T>(url: string, isValid: Validator<T>): InflightEntry {
  const existing = inflight.get(url);
  if (existing) {
    existing.subscribers += 1;
    existing.shared = true;
    return existing;
  }

  const startedIn = generation;
  const seq = (nextSeq += 1);
  const controller = new AbortController();

  const entry: InflightEntry = {
    controller,
    subscribers: 1,
    shared: false,
    seq,
    promise: Promise.resolve(),
  };

  entry.promise = fetchForCache(url, isValid, controller.signal, startedIn)
    .then(({ data, rawText, rawLength, rawHash }) => {
      if (
        startedIn === generation &&
        inflight.get(url) === entry &&
        !controller.signal.aborted &&
        !held.has(url)
      ) {
        store(url, data, seq, rawText, rawLength, rawHash);
      }
      return data;
    })
    .finally(() => {
      if (inflight.get(url) === entry) inflight.delete(url);
    });

  inflight.set(url, entry);
  return entry;
}

function releaseSubscriber(url: string, entry: InflightEntry): void {
  entry.subscribers -= 1;
  if (entry.subscribers <= 0) {
    if (inflight.get(url) === entry) inflight.delete(url);
    entry.controller.abort();
  }
}

/**
 * Loads JSON and keeps it for {@link cachedResource}.
 * Deduplicates concurrent requests by URL and aborts the underlying fetch only when all
 * subscribers cancel. Pass `{ staleTimeMs }` to return fresh cached data without refetching.
 */
export async function loadResource<T>(
  url: string,
  isValid: Validator<T>,
  signal?: AbortSignal,
  options?: LoadResourceOptions,
): Promise<T> {
  if (signal?.aborted) throw abortError();

  const staleTimeMs = options?.staleTimeMs ?? 0;
  if (staleTimeMs > 0 && isResourceFresh(url, staleTimeMs)) {
    const known = cachedResource(url, isValid);
    if (known !== null) return known;
  }

  const entry = startOrJoinRequest(url, isValid);

  let settled = false;
  const onAbort = () => {
    if (settled) return;
    settled = true;
    releaseSubscriber(url, entry);
  };

  try {
    const data = await new Promise<unknown>((resolve, reject) => {
      if (signal) {
        const handleAbort = () => {
          if (!settled) {
            onAbort();
            reject(abortError());
          } else if (!entry.shared) {
            entry.controller.abort();
          }
        };
        signal.addEventListener('abort', handleAbort, { once: true });
        entry.promise.then(
          (value) => {
            if (entry.shared) signal.removeEventListener('abort', handleAbort);
            if (!settled) {
              settled = true;
              resolve(value);
            }
          },
          (err) => {
            if (entry.shared) signal.removeEventListener('abort', handleAbort);
            if (!settled) {
              settled = true;
              reject(err);
            }
          },
        );
      } else {
        entry.promise.then(
          (value) => {
            settled = true;
            resolve(value);
          },
          (err) => {
            settled = true;
            reject(err);
          },
        );
      }
    });

    if (!isValid(data)) throw new Error('Unexpected response');
    return data;
  } finally {
    if (!settled) {
      settled = true;
      releaseSubscriber(url, entry);
    }
  }
}

/** Loads `url` ahead of time unless it is already known and fresh. Resolves to `null` if that fails. */
export async function prefetchResource<T>(
  url: string,
  isValid: Validator<T>,
  staleTimeMs = Infinity,
): Promise<T | null> {
  const known = cachedResource(url, isValid);
  if (known !== null && (staleTimeMs === Infinity || isResourceFresh(url, staleTimeMs))) {
    return known;
  }

  const entry = startOrJoinRequest(url, isValid);
  return entry.promise.then(
    (data) => (isValid(data) ? data : null),
    () => null,
  );
}

/** Changes wait for each other, so one that never ends would hold up all that follow. */
const LONGEST_CHANGE_MS = 60_000;

/** Sends a change. Rejects with a {@link ResourceError} if the server refuses it. */
export async function sendChange<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(LONGEST_CHANGE_MS),
  });
  if (!res.ok) throw await refusal(res);
  return (await res.json()) as T;
}

/** Forgets everything, e.g. when another account signs in. */
export function clearResourceCache(): void {
  generation += 1;
  cache.clear();
  touches.clear();
  for (const entry of inflight.values()) {
    entry.controller.abort();
  }
  inflight.clear();
  notify();
}
