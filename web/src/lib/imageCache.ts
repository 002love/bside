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
}

/** Enough for every friend's current cover plus the player's and avatars. */
export const IMAGE_CACHE_LIMIT = 96;

const entries = new Map<string, Entry>();
const corsEntries = new Map<string, Promise<HTMLImageElement>>();

function touch(url: string, entry: Entry): void {
  entries.delete(url);
  entries.set(url, entry);
}

function trim(): void {
  while (entries.size > IMAGE_CACHE_LIMIT) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

function trimCors(): void {
  while (corsEntries.size > IMAGE_CACHE_LIMIT) {
    const oldest = corsEntries.keys().next().value;
    if (oldest === undefined) break;
    corsEntries.delete(oldest);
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

/**
 * Loads and decodes `url` once and returns the shared promise for it. Repeat
 * calls (while loading or after) reuse the same request. The promise rejects if
 * the image can't be loaded; the failure is remembered so a broken URL isn't
 * re-requested on every snapshot.
 */
export function loadImage(url: string): Promise<HTMLImageElement> {
  const hit = entries.get(url);
  if (hit) {
    touch(url, hit);
    return hit.promise;
  }

  if (typeof Image === 'undefined') {
    return Promise.reject(new Error('images are not available in this environment'));
  }

  const img = new Image();
  img.decoding = 'async';
  const entry: Entry = { status: 'loading', promise: Promise.resolve(img) };
  entry.promise = new Promise<HTMLImageElement>((resolve, reject) => {
    img.onload = () => {
      void decodeImage(img).then(() => {
        entry.status = 'ready';
        resolve(img);
      });
    };
    img.onerror = () => {
      entry.status = 'error';
      reject(new Error(`failed to load image: ${url}`));
    };
  });
  // Preloads are fire-and-forget; a failed one must not surface as an unhandled rejection.
  entry.promise.catch(() => undefined);

  entries.set(url, entry);
  trim();
  img.src = pictureUrl(url);
  return entry.promise;
}

/**
 * Loads `url` with `crossOrigin = "anonymous"` for canvas pixel reads (color/glow
 * extraction), sharing the in-flight/completed promise across callers in a bounded LRU.
 */
export function loadCorsImage(url: string): Promise<HTMLImageElement> {
  const hit = corsEntries.get(url);
  if (hit) {
    corsEntries.delete(url);
    corsEntries.set(url, hit);
    return hit;
  }

  if (typeof Image === 'undefined') {
    return Promise.reject(new Error('images are not available in this environment'));
  }

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`failed to load image: ${url}`));
    img.src = pictureUrl(url);
  });
  promise.catch(() => undefined);

  corsEntries.set(url, promise);
  trimCors();
  return promise;
}

/**
 * Registers an already-loaded and decoded `<img>` element under `url` so a
 * subsequent mount finds it ready on its first frame without creating a duplicate
 * `new Image()` request and decode.
 */
export function markImageReady(url: string, img: HTMLImageElement): void {
  const hit = entries.get(url);
  if (hit?.status === 'ready') {
    touch(url, hit);
    return;
  }
  entries.set(url, { status: 'ready', promise: Promise.resolve(img) });
  trim();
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

/** Cache state for `url`, or `undefined` if it has never been requested (or was evicted). */
export function imageStatus(url: string): ImageStatus | undefined {
  return entries.get(url)?.status;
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
