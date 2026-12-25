/**
 * Answers of read-only API requests, kept in memory by URL. A page that is opened again shows
 * what it had right away and refreshes it in place instead of starting from an empty screen.
 */

export type Validator<T> = (value: unknown) => value is T;

/** Every page with its default filters, plus a good number of people, playlists and periods. */
export const RESOURCE_CACHE_LIMIT = 40;

/** Default freshness window for warm tab switches before revalidating in the background. */
export const DEFAULT_STALE_TIME_MS = 20_000;

/** The server answered, but not with what was asked for. */
export class ResourceError extends Error {
  readonly status: number;
  /** What it says went wrong, e.g. `not_found`. Not every address says so. */
  readonly code: string | null;

  constructor(status: number, code: string | null) {
    super(`HTTP ${status}`);
    this.name = 'ResourceError';
    this.status = status;
    this.code = code;
  }
}

async function refusal(res: Response): Promise<ResourceError> {
  const body: unknown = await Promise.resolve(res.json?.()).catch(() => null);
  const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : null;
  return new ResourceError(res.status, typeof code === 'string' ? code : null);
}

export interface LoadResourceOptions {
  /** Return cached data immediately when younger than this many milliseconds. */
  staleTimeMs?: number;
}

interface CacheEntry {
  data: unknown;
  rawText?: string;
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

function abortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function store(url: string, data: unknown, seq: number, rawText?: string): void {
  const existing = cache.get(url);
  if (existing && existing.seq > seq) return;
  cache.delete(url);
  cache.set(url, { data, rawText, storedAt: Date.now(), seq });
  if (cache.size > RESOURCE_CACHE_LIMIT) {
    cache.delete(cache.keys().next().value as string);
  }
}

/** What `url` answered last, or `null` if that is not known. Safe to call while rendering. */
export function cachedResource<T>(url: string, isValid: Validator<T>): T | null {
  const entry = cache.get(url);
  return entry !== undefined && isValid(entry.data) ? entry.data : null;
}

/** Whether `url` has a cached value younger than `staleTimeMs`. */
export function isResourceFresh(url: string, staleTimeMs = DEFAULT_STALE_TIME_MS): boolean {
  const entry = cache.get(url);
  if (!entry || staleTimeMs <= 0) return false;
  return Date.now() - entry.storedAt < staleTimeMs;
}

/** Marks cached entries stale without discarding their data, and detaches matching in-flight fetches. */
export function invalidateResourceCache(urlPrefix?: string): void {
  for (const [url, entry] of cache) {
    if (!urlPrefix || url.startsWith(urlPrefix)) {
      entry.storedAt = 0;
    }
  }
  for (const [url, entry] of Array.from(inflight.entries())) {
    if (!urlPrefix || url.startsWith(urlPrefix)) {
      inflight.delete(url);
      entry.controller.abort();
    }
  }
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
): Promise<{ data: T; rawText?: string }> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw await refusal(res);

  if (typeof res.text === 'function') {
    const rawText = await res.text();
    if (startedIn === generation) {
      const existing = cache.get(url);
      if (existing !== undefined && existing.rawText === rawText && isValid(existing.data)) {
        return { data: existing.data, rawText };
      }
    }
    const data: unknown = JSON.parse(rawText);
    if (!isValid(data)) throw new Error('Unexpected response');
    return { data, rawText };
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
    .then(({ data, rawText }) => {
      if (
        startedIn === generation &&
        inflight.get(url) === entry &&
        !controller.signal.aborted
      ) {
        store(url, data, seq, rawText);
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

/** Forgets everything, e.g. when another account signs in. */
export function clearResourceCache(): void {
  generation += 1;
  cache.clear();
  for (const entry of inflight.values()) {
    entry.controller.abort();
  }
  inflight.clear();
}
