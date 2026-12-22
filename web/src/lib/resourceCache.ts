/**
 * Answers of read-only API requests, kept in memory by URL. A page that is opened again shows
 * what it had right away and refreshes it in place instead of starting from an empty screen.
 */

export type Validator<T> = (value: unknown) => value is T;

/** Every page with its default filters, plus a good number of people, playlists and periods. */
export const RESOURCE_CACHE_LIMIT = 40;

const cache = new Map<string, unknown>();
/** Prefetches under way, so a page opened meanwhile waits for them instead of asking twice. */
const prefetching = new Map<string, Promise<unknown>>();
/** Changes when the cache is cleared; answers to requests from before that are not kept. */
let generation = 0;

function store(url: string, data: unknown): void {
  cache.delete(url);
  cache.set(url, data);
  if (cache.size > RESOURCE_CACHE_LIMIT) {
    cache.delete(cache.keys().next().value as string);
  }
}

/** What `url` answered last, or `null` if that is not known. Safe to call while rendering. */
export function cachedResource<T>(url: string, isValid: Validator<T>): T | null {
  const data = cache.get(url);
  return data !== undefined && isValid(data) ? data : null;
}

/** Loads JSON without keeping it. Rejects on an error status and on an unexpected shape. */
export async function fetchResource<T>(
  url: string,
  isValid: Validator<T>,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: unknown = await res.json();
  if (!isValid(data)) throw new Error('Unexpected response');
  return data;
}

/** Loads JSON and keeps it for {@link cachedResource}. */
export async function loadResource<T>(
  url: string,
  isValid: Validator<T>,
  signal?: AbortSignal,
): Promise<T> {
  const startedIn = generation;
  const pending = prefetching.get(url);
  const data = pending ? await pending : await fetchResource(url, isValid, signal);
  if (!isValid(data)) throw new Error('Unexpected response');
  if (startedIn === generation) store(url, data);
  return data;
}

/** Loads `url` ahead of time unless it is already known. Resolves to `null` if that fails. */
export async function prefetchResource<T>(url: string, isValid: Validator<T>): Promise<T | null> {
  const known = cachedResource(url, isValid);
  if (known !== null) return known;

  let pending = prefetching.get(url);
  if (!pending) {
    const startedIn = generation;
    pending = fetchResource(url, isValid)
      .then((data) => {
        if (startedIn === generation) store(url, data);
        return data;
      })
      .finally(() => {
        if (prefetching.get(url) === pending) prefetching.delete(url);
      });
    prefetching.set(url, pending);
  }
  return pending.then(
    (data) => (isValid(data) ? data : null),
    () => null,
  );
}

/** Forgets everything, e.g. when another account signs in. */
export function clearResourceCache(): void {
  generation += 1;
  cache.clear();
  prefetching.clear();
}
