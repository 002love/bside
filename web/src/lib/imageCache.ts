/**
 * Shared cache of loaded and decoded images, keyed by URL.
 *
 * Covers, avatars and playlist art that the UI is about to need are loaded here
 * once. Components that later show the same URL get it straight from the
 * browser's memory cache (no second request, no blank frame while it decodes),
 * and the accent-color extractor reads the same image instead of fetching its
 * own copy.
 *
 * Images load in the same mode as a plain `<img src>` (no `crossOrigin`), so the
 * cached request is the one the page's `<img>` elements reuse.
 *
 * The cache is a small LRU: it holds at most {@link IMAGE_CACHE_LIMIT} entries,
 * and evicting one only drops our reference (the browser's HTTP cache still has
 * the bytes).
 */

import { pictureUrl } from '@/lib/pictures';

export type ImageStatus = 'loading' | 'ready' | 'error';

interface Entry {
  status: ImageStatus;
  promise: Promise<HTMLImageElement>;
  /** How often it failed in a row. */
  failures: number;
  /** When it may be asked for once more after that. */
  againAt: number;
}

/** Enough for currently playing + next + host + active friends so CrossfadeImage never flashes blank. */
export const IMAGE_CACHE_LIMIT = 32;

/**
 * An `<img>` does not say whether the network was gone or the picture is. So a failed one may be
 * asked for again after this, and every further failure doubles it, up to 16 minutes. Nothing asks
 * by itself: only the next one who wants the picture does.
 */
const AGAIN_AFTER_MS = 30_000;
const MOST_DOUBLINGS = 5;

type Cache = Map<string, Entry>;
const entries: Cache = new Map();
const corsEntries: Cache = new Map();

/** What is known of `url`. A failure that is long enough ago does not count any more. */
function lookUp(cache: Cache, url: string): Entry | undefined {
  const entry = cache.get(url);
  return entry?.status === 'error' && Date.now() >= entry.againAt ? undefined : entry;
}

/** The network is back, so whatever failed is worth another try right away. */
function forgetFailures(): void {
  for (const cache of [entries, corsEntries]) {
    for (const [url, { status }] of cache) if (status === 'error') cache.delete(url);
  }
}
if (typeof window !== 'undefined') window.addEventListener('online', forgetFailures);

/** Puts `entry` to the end, where it stays the longest. */
function touch(cache: Cache, url: string, entry: Entry): void {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > IMAGE_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * Resolves once the element's pixels are ready to paint. `decode()` can reject
 * for an image that did load (WebKit does this for some SVGs); the load itself
 * succeeded, so treat that as ready too.
 */
export function decodeImage(img: HTMLImageElement): Promise<void> {
  if (typeof img.decode !== 'function') return Promise.resolve();
  return img.decode().catch(() => undefined);
}

function request(
  cache: Cache,
  url: string,
  src: string,
  { status = 'loading', isForPixels = false }: { status?: ImageStatus; isForPixels?: boolean } = {},
): Entry {
  const img = new Image();
  if (isForPixels) img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  const entry: Entry = {
    status,
    promise: Promise.resolve(img),
    failures: cache.get(url)?.failures ?? 0,
    againAt: 0,
  };
  entry.promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const finish = () => {
      entry.status = 'ready';
      entry.failures = 0;
      if (isForPixels && cache.get(url) === entry) {
        cache.delete(url);
      }
      resolve(img);
    };
    img.onload = () => {
      img.onload = null;
      img.onerror = null;
      if (isForPixels || entry.status === 'ready') finish();
      else void decodeImage(img).then(finish);
    };
    img.onerror = () => {
      img.onload = null;
      img.onerror = null;
      entry.status = 'error';
      entry.againAt = Date.now() + AGAIN_AFTER_MS * 2 ** Math.min(entry.failures, MOST_DOUBLINGS);
      entry.failures += 1;
      reject(new Error(`failed to load image: ${url}`));
    };
  });
  // Preloads are fire-and-forget; a failed one must not surface as an unhandled rejection.
  entry.promise.catch(() => undefined);

  touch(cache, url, entry);
  img.src = src;
  return entry;
}

function load(cache: Cache, url: string, isForPixels: boolean): Promise<HTMLImageElement> {
  const hit = lookUp(cache, url);
  if (hit) {
    touch(cache, url, hit);
    return hit.promise;
  }

  if (typeof Image === 'undefined') {
    return Promise.reject(new Error('images are not available in this environment'));
  }
  return request(cache, url, pictureUrl(url), { isForPixels }).promise;
}

/**
 * Loads and decodes `url` once and returns the shared promise for it. Repeat
 * calls (while loading or after) reuse the same request. The promise rejects if
 * the image can't be loaded; the failure is remembered for a while so a broken
 * URL isn't re-requested on every snapshot.
 */
export function loadImage(url: string): Promise<HTMLImageElement> {
  return load(entries, url, false);
}

/**
 * Loads `url` with `crossOrigin = "anonymous"` for canvas pixel reads (color/glow
 * extraction), sharing in-flight requests and error backoff across callers, and
 * releasing the entry immediately once loaded so decoded bitmaps aren't pinned.
 */
export function loadCorsImage(url: string): Promise<HTMLImageElement> {
  return load(corsEntries, url, true);
}

/**
 * Registers that the `<img>` on the page has loaded and decoded `url`, so a
 * subsequent mount finds it ready on its first frame. What is kept is another
 * element with the same picture, which the browser takes from its memory without
 * a request: the one on the page would keep everything around it alive after it left.
 */
export function markImageReady(url: string, img: HTMLImageElement): void {
  if (
    !url ||
    url.startsWith('blob:') ||
    url.startsWith('data:') ||
    img.src.startsWith('blob:') ||
    img.src.startsWith('data:')
  ) {
    return;
  }
  const hit = entries.get(url);
  if (hit?.status === 'ready') touch(entries, url, hit);
  else request(entries, url, img.src, { status: 'ready' });
}

/** Starts loading every distinct, non-empty URL. Already cached ones are not requested again. */
export function preloadImages(urls: Iterable<string | null | undefined>): void {
  for (const url of new Set(urls)) {
    if (url) void loadImage(url);
  }
}

/** Whether `url` is loaded and decoded, i.e. an `<img>` showing it can paint on its first frame. */
export function isImageReady(url: string | null | undefined): boolean {
  return Boolean(url && entries.get(url)?.status === 'ready');
}

/**
 * Cache state for `url`, or `undefined` if it has never been requested, was evicted, or failed long
 * enough ago to be worth another try.
 */
export function imageStatus(url: string): ImageStatus | undefined {
  return lookUp(entries, url)?.status;
}

/** Number of cached entries (for tests and debugging). */
export function imageCacheSize(): number {
  return entries.size;
}

/** Drops every entry. Only meant for tests. */
export function clearImageCache(): void {
  entries.clear();
  corsEntries.clear();
}
