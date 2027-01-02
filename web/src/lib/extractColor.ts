import { useCallback, useEffect, useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import {
  blurCoverFromOklab,
  fieldFromOklab,
  lampColorsFromOklab,
  pixelsToOklab,
  renderGlowFromBlur,
  rgbToOklab,
  toField,
  type BlurredCoverOklab,
  type OklabPixels,
  type Rgb,
} from '@/lib/coverColors';
import { isSpotifyCorsImage, spotifyCoverUrl, type CoverUrlVariant } from '@/lib/coverUrl';
import { imageStatus, loadCorsImage, loadImage } from '@/lib/imageCache';
import { isDjVoiceClip } from '@/lib/utils';

export interface AccentPalette {
  /** Vivid, legible accent color for progress bars, dancing EQ bars, active highlights */
  accent: string;
  /** Soft translucent tint for pills/buttons/glows */
  soft: string;
  /** Rich saturated top gradient color for full-bleed hero washes */
  wash: string;
  /** Mid-tone fade color blending hero into #09090b */
  washMid: string;
  /** RGB tuple string "r, g, b" for custom alpha composition */
  rgb: string;
  /** The cover's own color, dark enough to fill a screen with. Never more colorful than the cover. */
  field: string;
}

/** The lilac of the logo, for when there is no picture to take a color from. */
const DEFAULT_PALETTE: AccentPalette = {
  accent: '#c8b6ff',
  soft: 'rgba(200, 182, 255, 0.2)',
  wash: 'rgba(72, 54, 138, 0.55)',
  washMid: 'rgba(33, 25, 62, 0.28)',
  rgb: '200, 182, 255',
  field: 'rgb(43, 35, 66)',
};

const FALLBACK_HUES = [18, 345, 212, 152, 268, 36, 188, 326] as const;

/** Extracted palettes by image URL; `null` means the image had no usable pixels. */
const PALETTE_CACHE_LIMIT = 256;
const paletteCache = new Map<string, AccentPalette | null>();
const inflight = new Map<string, Promise<AccentPalette | null>>();
const paletteListeners = new Map<string, Set<() => void>>();
/**
 * Covers that could not be loaded the last time. Nothing else is kept of them, so whoever wants
 * their colors asks `imageCache` again, and that alone decides when there is another request.
 */
const unloaded = new Set<string>();

function noteLoaded(url: string, isLoaded: boolean): void {
  unloaded.delete(url);
  if (isLoaded) return;
  unloaded.add(url);
  if (unloaded.size > PALETTE_CACHE_LIMIT) unloaded.delete(unloaded.values().next().value!);
}

/**
 * What `cache` has for the cover at `url`. Until one that could not be loaded is there it is `null`,
 * so the cover has no colors, and not those of the one before it.
 */
function peek<T>(cache: ReadonlyMap<string, T>, key: string, url: string): T | null | undefined {
  const known = cache.get(key);
  return known === undefined && unloaded.has(url) ? null : known;
}

function subscribeKey(
  registry: Map<string, Set<() => void>>,
  key: string | null,
  listener: () => void,
): () => void {
  if (!key) return () => {};
  let set = registry.get(key);
  if (!set) {
    set = new Set();
    registry.set(key, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) registry.delete(key);
  };
}

function notifyKey(registry: Map<string, Set<() => void>>, key: string): void {
  const set = registry.get(key);
  if (!set) return;
  for (const listener of [...set]) listener();
}

class StickyCache<T> {
  private initialized = false;
  private value: T | undefined = undefined;

  read(
    getResolved: () => T | undefined,
    getInitialFallback: () => T,
    isEqual: (a: T, b: T) => boolean,
  ): T {
    const next = getResolved();
    if (next !== undefined) {
      if (this.initialized && isEqual(this.value as T, next)) {
        return this.value as T;
      }
      this.initialized = true;
      this.value = next;
      return next;
    }
    if (this.initialized) {
      return this.value as T;
    }
    const fallback = getInitialFallback();
    this.initialized = true;
    this.value = fallback;
    return fallback;
  }
}

/**
 * External-store hook with sticky fallback: returns synchronous cache hits on the first render
 * (zero render-time `setState` cascades) while holding the previously displayed value whenever
 * the current key is still loading.
 */
function useStickyExternalValue<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getResolved: () => T | undefined,
  getInitialFallback: () => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useMemo(() => new StickyCache<T>(), []);
  const getSnapshot = () => cache.read(getResolved, getInitialFallback, isEqual);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) return [0, 0, l];

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  switch (max) {
    case rn:
      h = (gn - bn) / d + (gn < bn ? 6 : 0);
      break;
    case gn:
      h = (bn - rn) / d + 2;
      break;
    default:
      h = (rn - gn) / d + 4;
      break;
  }
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;

  let rp: number;
  let gp: number;
  let bp: number;

  if (hn < 60) [rp, gp, bp] = [c, x, 0];
  else if (hn < 120) [rp, gp, bp] = [x, c, 0];
  else if (hn < 180) [rp, gp, bp] = [0, c, x];
  else if (hn < 240) [rp, gp, bp] = [0, x, c];
  else if (hn < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];

  return [
    Math.round((rp + m) * 255),
    Math.round((gp + m) * 255),
    Math.round((bp + m) * 255),
  ];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** How bright a color looks (WCAG relative luminance, 0-1). */
export function luminance([r, g, b]: [number, number, number]): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

/** The least an accent needs to be read as small text (4.5:1) on every dark surface of the app. */
const MIN_ACCENT_LUMINANCE = 0.232;

export function buildPaletteFromHsl(
  h: number,
  s: number,
  l: number,
  field: Rgb = toField(rgbToOklab(...hslToRgb(h, s, l))),
): AccentPalette {
  const isNeutral = s < 0.08;
  // Vivid, high-contrast accent for bars, progress fills, and active text
  const accentS = isNeutral ? 0.08 : clamp(Math.max(s * 1.15, 0.62), 0.56, 0.9);
  let accentL = isNeutral ? 0.78 : clamp(l, 0.58, 0.68);
  // Red, blue and violet look darker than other hues of the same lightness
  while (accentL < 0.85 && luminance(hslToRgb(h, accentS, accentL)) < MIN_ACCENT_LUMINANCE) {
    accentL += 0.01;
  }
  const [ar, ag, ab] = hslToRgb(h, accentS, accentL);

  // Rich, atmospheric wash for Spotify-style full-bleed hero gradients
  const washS = isNeutral ? 0.06 : clamp(Math.max(s * 1.05, 0.48), 0.44, 0.78);
  const washL = isNeutral ? 0.24 : 0.3;
  const [wr, wg, wb] = hslToRgb(h, washS, washL);

  const [mr, mg, mb] = hslToRgb(h, washS * 0.85, 0.16);

  return {
    accent: `rgb(${ar}, ${ag}, ${ab})`,
    soft: `rgba(${ar}, ${ag}, ${ab}, 0.2)`,
    wash: `rgba(${wr}, ${wg}, ${wb}, 0.62)`,
    washMid: `rgba(${mr}, ${mg}, ${mb}, 0.34)`,
    rgb: `${ar}, ${ag}, ${ab}`,
    field: `rgb(${field.join(', ')})`,
  };
}

export function paletteFromRgbInt(colorInt: number): AccentPalette {
  const r = (colorInt >> 16) & 255;
  const g = (colorInt >> 8) & 255;
  const b = colorInt & 255;
  const [h, s, l] = rgbToHsl(r, g, b);
  return buildPaletteFromHsl(h, s, l);
}

export function fallbackPaletteForSeed(seed?: string | null): AccentPalette {
  if (!seed) return DEFAULT_PALETTE;
  const lower = seed.trim().toLowerCase();
  // What the DJ says has the lilac of bside's own cover for it.
  if (lower.includes(':collection') || lower.includes('liked songs') || isDjVoiceClip(lower)) {
    return buildPaletteFromHsl(256, 0.78, 0.64);
  }
  if (
    lower.includes(':dj') ||
    lower.includes('37i9dqzf1eykqdzj48dyyq') ||
    lower === 'dj'
  ) {
    return buildPaletteFromHsl(224, 0.82, 0.62);
  }
  const hue = FALLBACK_HUES[hashString(seed) % FALLBACK_HUES.length];
  return buildPaletteFromHsl(hue, 0.68, 0.62);
}

function rememberPalette(url: string, palette: AccentPalette | null): void {
  paletteCache.delete(url);
  paletteCache.set(url, palette);
  while (paletteCache.size > PALETTE_CACHE_LIMIT) {
    const oldest = paletteCache.keys().next().value;
    if (oldest === undefined) break;
    paletteCache.delete(oldest);
  }
  notifyKey(paletteListeners, url);
}

/**
 * The palette already extracted for `url`: a palette, `null` if extraction failed,
 * or `undefined` if it hasn't been extracted yet.
 */
export function peekPalette(url: string): AccentPalette | null | undefined {
  return peek(paletteCache, url, url);
}

/** Covers are read this small: enough to tell their colors, and quick. */
const SAMPLE_SIZE = 24;

let sampleCanvas: HTMLCanvasElement | null = null;

function getSampleCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!sampleCanvas) {
    sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = SAMPLE_SIZE;
    sampleCanvas.height = SAMPLE_SIZE;
  }
  return sampleCanvas;
}

/** Throws a `SecurityError` if the image is cross-origin without CORS. */
function readPixels(img: CanvasImageSource): Uint8ClampedArray | null {
  const canvas = getSampleCanvas();
  if (!canvas) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect?.(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  try {
    return ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
  } catch (err) {
    // Once a non-CORS cross-origin image taints a canvas, its origin-clean flag
    // stays false permanently; discard it so the next read gets a fresh canvas.
    if (err instanceof DOMException && err.name === 'SecurityError') {
      sampleCanvas = null;
    }
    throw err;
  }
}

interface SampledCover {
  rgba: Uint8ClampedArray;
  oklab: OklabPixels;
}

/** Extracts the signature color from already-sampled `24x24` pixels and their shared OKLab buffer. */
function paletteFromSample(sample: SampledCover): AccentPalette | null {
  const { rgba: data, oklab } = sample;
  const field = fieldFromOklab(oklab) ?? undefined;

  // Bucket hues into 24 sectors weighted by vibrancy so the true signature cover color wins
  const buckets = Array.from({ length: 24 }, () => ({
    weight: 0,
    rSum: 0,
    gSum: 0,
    bSum: 0,
  }));

  let totalR = 0;
  let totalG = 0;
  let totalB = 0;
  let totalCount = 0;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 180) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    totalR += r;
    totalG += g;
    totalB += b;
    totalCount += 1;

    const [h, s, l] = rgbToHsl(r, g, b);
    if (l < 0.08 || l > 0.93) continue;

    // Strongly reward saturated mid-luminance pixels (like album accent tones)
    const lumScore = 1 - Math.abs(l - 0.5) * 1.45;
    const weight = Math.pow(s, 1.45) * Math.max(0.12, lumScore);
    if (weight < 0.02) continue;

    const idx = Math.floor((h % 360) / 15) % 24;
    const bucket = buckets[idx];
    bucket.weight += weight;
    bucket.rSum += r * weight;
    bucket.gSum += g * weight;
    bucket.bSum += b * weight;
  }

  let best = buckets[0];
  for (const b of buckets) {
    if (b.weight > best.weight) best = b;
  }

  if (best.weight > 0.25) {
    const r = best.rSum / best.weight;
    const g = best.gSum / best.weight;
    const b = best.bSum / best.weight;
    const [h, s, l] = rgbToHsl(r, g, b);
    return buildPaletteFromHsl(h, s, l, field);
  }
  if (totalCount > 0) {
    const [h, s, l] = rgbToHsl(totalR / totalCount, totalG / totalCount, totalB / totalCount);
    return buildPaletteFromHsl(h, s, l, field);
  }
  return null;
}

/**
 * Picks the signature color of an image. Returns `null` if there are no usable
 * pixels, and throws a `SecurityError` if the image is cross-origin without CORS
 * (the canvas can't be read).
 */
export function paletteFromImage(img: CanvasImageSource): AccentPalette | null {
  const data = readPixels(img);
  return data ? paletteFromSample({ rgba: data, oklab: pixelsToOklab(data) }) : null;
}

/**
 * Shared sampled-pixel + OKLab LRU so palette, dark/bright glow, and lamps read each cover
 * and convert its 24x24 buffer to OKLab exactly once.
 */
const PIXEL_CACHE_LIMIT = 16;
const pixelCache = new Map<string, SampledCover | null>();
const pixelInflight = new Map<string, Promise<SampledCover | null | undefined>>();

function rememberSample(url: string, sample: SampledCover | null): void {
  pixelCache.delete(url);
  pixelCache.set(url, sample);
  while (pixelCache.size > PIXEL_CACHE_LIMIT) {
    const oldest = pixelCache.keys().next().value;
    if (oldest === undefined) break;
    pixelCache.delete(oldest);
  }
}

/** `null` if the cover has no usable pixels, `undefined` if it could not be loaded for now. */
function loadCoverSample(url: string): Promise<SampledCover | null | undefined> {
  const cached = pixelCache.get(url);
  if (cached !== undefined) {
    pixelCache.delete(url);
    pixelCache.set(url, cached);
    return Promise.resolve(cached);
  }
  const existing = pixelInflight.get(url);
  if (existing) return existing;
  if (typeof document === 'undefined') return Promise.resolve(null);

  const promise = readCover(url)
    .then(
      (rgba) => (rgba ? { rgba, oklab: pixelsToOklab(rgba) } : null),
      () => undefined,
    )
    .catch(() => null)
    .then((sample) => {
      const wasUnloaded = unloaded.has(url);
      noteLoaded(url, sample !== undefined);
      if (sample !== undefined) rememberSample(url, sample);
      pixelInflight.delete(url);
      if (wasUnloaded && sample !== undefined) askForShown(url);
      return sample;
    });
  pixelInflight.set(url, promise);
  return promise;
}

/**
 * Reads pixels from `url`. For Spotify 640x640 covers, fetches the 64x64 `'sample'`
 * variant directly with CORS (falling back to the original URL with CORS on error),
 * eliminating the guaranteed `SecurityError` double-fetch + 640x640 decode. Other
 * same-origin/unknown URLs still reuse `loadImage(url)` and fall back to CORS only
 * if the canvas is tainted. Rejects only if the cover can't be loaded; `null` means it can't be read.
 */
function readCover(url: string): Promise<Uint8ClampedArray | null> {
  const read = (img: HTMLImageElement) => {
    try {
      return readPixels(img);
    } catch {
      return null;
    }
  };
  const sampleUrl = spotifyCoverUrl(url, 'sample');
  if (sampleUrl !== url) {
    return loadCorsImage(sampleUrl)
      .catch(() => loadCorsImage(url))
      .then(read);
  }
  if (isSpotifyCorsImage(url)) {
    return loadCorsImage(url).then(read);
  }
  return loadImage(url).then((img) => {
    try {
      return readPixels(img);
    } catch (err) {
      const isTainted = err instanceof DOMException && err.name === 'SecurityError';
      return isTainted ? loadCorsImage(url).then(read) : null;
    }
  });
}

/**
 * Extracts the palette of the image at `url` (once per URL). Resolves to `null` if the image
 * can't be read, or can't be loaded for now.
 */
export function extractPalette(url: string): Promise<AccentPalette | null> {
  const known = paletteCache.get(url);
  if (known !== undefined) return Promise.resolve(known);

  const existing = inflight.get(url);
  if (existing) return existing;

  if (typeof document === 'undefined') return Promise.resolve(null);

  const promise = loadCoverSample(url)
    .then((sample) => sample && paletteFromSample(sample))
    .catch(() => null)
    .then((palette) => {
      inflight.delete(url);
      if (palette !== undefined) rememberPalette(url, palette);
      else notifyKey(paletteListeners, url);
      return palette ?? null;
    });

  inflight.set(url, promise);
  return promise;
}

interface PreloadItem {
  key: string;
  rawUrl: string;
  displayUrl: string;
}

const PRELOAD_CONCURRENCY = 2;
const preloadQueue: PreloadItem[] = [];
const preloadQueued = new Set<string>();
const preloadDemand = new Map<string, number>();
let preloadActive = 0;
let preloadScheduled = false;

function needsPreload(rawUrl: string, displayUrl: string): boolean {
  const needsPalette = !paletteCache.has(rawUrl) && !inflight.has(rawUrl);
  const needsDisplayImage = imageStatus(displayUrl) === undefined;
  return needsPalette || needsDisplayImage;
}

function schedulePreloadPump(): void {
  if (preloadScheduled || preloadActive >= PRELOAD_CONCURRENCY || preloadQueue.length === 0) return;
  preloadScheduled = true;
  const run = () => {
    preloadScheduled = false;
    while (preloadActive < PRELOAD_CONCURRENCY && preloadQueue.length > 0) {
      const next = preloadQueue.shift()!;
      preloadQueued.delete(next.key);
      const tasks: Promise<unknown>[] = [];
      if (!paletteCache.has(next.rawUrl) && !inflight.has(next.rawUrl)) {
        tasks.push(extractPalette(next.rawUrl));
      }
      if (imageStatus(next.displayUrl) === undefined) {
        tasks.push(loadImage(next.displayUrl).catch(() => undefined));
      }
      if (tasks.length === 0) continue;
      preloadActive += 1;
      void Promise.allSettled(tasks).finally(() => {
        preloadActive = Math.max(0, preloadActive - 1);
        schedulePreloadPump();
      });
    }
  };
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run, { timeout: 600 });
  } else {
    setTimeout(run, 0);
  }
}

/**
 * Loads display cover images (`loadImage`) and extracts their palettes in the background with
 * low concurrency during idle time. Returns a cleanup function that cancels any still-queued
 * entries no longer requested by another caller.
 */
export function preloadCovers(
  urls: Iterable<string | null | undefined>,
  variant: CoverUrlVariant = 'full',
): () => void {
  const claimed: string[] = [];
  for (const rawUrl of new Set(urls)) {
    if (!rawUrl) continue;
    const displayUrl = spotifyCoverUrl(rawUrl, variant);
    if (!needsPreload(rawUrl, displayUrl)) continue;
    const key = `${rawUrl}\0${displayUrl}`;
    claimed.push(key);
    preloadDemand.set(key, (preloadDemand.get(key) ?? 0) + 1);
    if (!preloadQueued.has(key)) {
      preloadQueued.add(key);
      preloadQueue.push({ key, rawUrl, displayUrl });
    }
  }
  schedulePreloadPump();
  return () => {
    for (const key of claimed) {
      const remaining = (preloadDemand.get(key) ?? 0) - 1;
      if (remaining > 0) {
        preloadDemand.set(key, remaining);
      } else {
        preloadDemand.delete(key);
        if (preloadQueued.delete(key)) {
          const idx = preloadQueue.findIndex((item) => item.key === key);
          if (idx !== -1) preloadQueue.splice(idx, 1);
        }
      }
    }
  };
}

/**
 * Inline style for an element with the `accent-fade` class (see index.css): sets
 * `--accent-fade-1`, `--accent-fade-2`, ... to `colors`. A background built from
 * those variables transitions smoothly when the colors change.
 */
export function accentFadeVars(...colors: string[]): CSSProperties {
  const style: Record<string, string> = {};
  colors.forEach((color, i) => {
    style[`--accent-fade-${i + 1}`] = color;
  });
  return style as CSSProperties;
}

function samePalette(a: AccentPalette, b: AccentPalette): boolean {
  return (
    a.accent === b.accent && a.wash === b.wash && a.washMid === b.washMid && a.field === b.field
  );
}

/** The palette for when there's no image (or it couldn't be read). */
function staticPalette(seed: string | null | undefined, spotifyColorInt?: number | null): AccentPalette {
  if (spotifyColorInt != null && spotifyColorInt > 0) return paletteFromRgbInt(spotifyColorInt);
  return fallbackPaletteForSeed(seed);
}

/**
 * Extracts a vivid, Spotify-grade dynamic accent palette from a track/playlist/avatar image
 * (or directly from Spotify's RGB integer color when provided).
 *
 * When the image changes, the previous palette stays until the new image's palette
 * is ready (immediately, if it was preloaded), so colors change once, from the old
 * track's straight to the new one's.
 */
export function useCoverAccent(
  imageUrl?: string | null,
  seed?: string | null,
  spotifyColorInt?: number | null,
): AccentPalette {
  const url = imageUrl || null;
  const fallbackSeed = seed ?? url;
  const subscribe = useCallback(
    (listener: () => void) => subscribeKey(paletteListeners, url, listener),
    [url],
  );
  const palette = useStickyExternalValue<AccentPalette>(
    subscribe,
    () => {
      if (!url) return staticPalette(seed, spotifyColorInt);
      const known = peekPalette(url);
      if (known === undefined) return undefined;
      return known ?? staticPalette(fallbackSeed, spotifyColorInt);
    },
    () => staticPalette(fallbackSeed, spotifyColorInt),
    samePalette,
  );

  useEffect(() => {
    if (url && !paletteCache.has(url)) void extractPalette(url);
  }, [url]);

  return palette;
}

/** Pixels on each side. It is stretched over the screen, and there is nothing sharp in it. */
const GLOW_SIZE = 64;
const GLOW_CACHE_LIMIT = 32;
const BLUR_CACHE_LIMIT = 8;
const glowCache = new Map<string, Promise<string | null>>();
const glowResolved = new Map<string, string | null>();
const glowListeners = new Map<string, Set<() => void>>();
const blurCache = new Map<string, Promise<BlurredCoverOklab | null | undefined>>();

function encodeCanvasUrl(canvas: HTMLCanvasElement): Promise<string | null> {
  if (
    typeof canvas.toBlob === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    return new Promise((resolve) => {
      canvas.toBlob((blob) => {
        resolve(blob ? URL.createObjectURL(blob) : null);
      }, 'image/png');
    });
  }
  try {
    return Promise.resolve(canvas.toDataURL());
  } catch {
    return Promise.resolve(null);
  }
}

/**
 * Encodes glow pixels on a dedicated single-use 64x64 canvas so concurrent dark and bright
 * `toBlob()` calls for the same cover can never overwrite each other's pixels.
 */
function encodeGlowPixels(pixels: Uint8ClampedArray<ArrayBuffer>): Promise<string | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  const canvas = document.createElement('canvas');
  canvas.width = GLOW_SIZE;
  canvas.height = GLOW_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.putImageData(new ImageData(pixels, GLOW_SIZE, GLOW_SIZE), 0, 0);
  return encodeCanvasUrl(canvas);
}

/** A cover that could not be loaded is not waited for any more: the next one who asks begins anew. */
function forget<T>(cache: Map<string, Promise<T>>, key: string, own: Promise<T> | undefined): void {
  if (cache.get(key) === own) cache.delete(key);
}

function loadBlurredCover(url: string): Promise<BlurredCoverOklab | null | undefined> {
  let cached = blurCache.get(url);
  if (!cached) {
    const own = loadCoverSample(url)
      .then((sample) => sample && blurCoverFromOklab(sample.oklab, SAMPLE_SIZE, GLOW_SIZE))
      .catch(() => null)
      .then((blurred) => {
        if (blurred === undefined) forget(blurCache, url, own);
        return blurred;
      });
    cached = own;
  }
  blurCache.delete(url);
  blurCache.set(url, cached);
  if (blurCache.size > BLUR_CACHE_LIMIT) {
    const oldest = blurCache.keys().next().value;
    if (oldest !== undefined) blurCache.delete(oldest);
  }
  return cached;
}

function glowKey(url: string, isBright: boolean): string {
  return `${isBright ? 'bright' : 'dark'} ${url}`;
}

function loadGlow(url: string, isBright: boolean): Promise<string | null> {
  const key = glowKey(url, isBright);
  let glow = glowCache.get(key);
  if (!glow) {
    const own = loadBlurredCover(url)
      .then((blurred) => blurred && encodeGlowPixels(renderGlowFromBlur(blurred, isBright)))
      .catch(() => null)
      .then((result) => {
        if (glowCache.get(key) !== own) {
          if (result?.startsWith('blob:') && typeof URL !== 'undefined') {
            URL.revokeObjectURL(result);
          }
          return null;
        }
        if (result === undefined) forget(glowCache, key, own);
        else glowResolved.set(key, result);
        notifyKey(glowListeners, key);
        return result ?? null;
      });
    glow = own;
  }
  glowCache.delete(key);
  glowCache.set(key, glow);
  if (glowCache.size > GLOW_CACHE_LIMIT) {
    const oldest = glowCache.keys().next().value;
    if (oldest !== undefined) {
      glowCache.delete(oldest);
      const evictedUrl = glowResolved.get(oldest);
      glowResolved.delete(oldest);
      if (evictedUrl?.startsWith('blob:') && typeof URL !== 'undefined') {
        URL.revokeObjectURL(evictedUrl);
      }
    }
  }
  return glow;
}

/**
 * The light of a cover as a small picture to stretch over the screen, or null if it has none. While
 * the one of a new cover is being made, the previous one stays. The bright one is for the moment the
 * song drops.
 */
export function useCoverGlow(coverUrl?: string | null, isBright = false): string | null {
  const key = coverUrl ? glowKey(coverUrl, isBright) : null;
  const subscribe = useCallback(
    (listener: () => void) => subscribeKey(glowListeners, key, listener),
    [key],
  );
  const glow = useStickyExternalValue<string | null>(
    subscribe,
    () => (coverUrl && key ? peek(glowResolved, key, coverUrl) : null),
    () => null,
  );

  useEffect(() => {
    if (!coverUrl || !key) return;
    if (glowResolved.get(key) !== undefined) return;
    void loadGlow(coverUrl, isBright);
  }, [coverUrl, isBright, key]);

  return glow;
}

const lampCache = new Map<string, Promise<readonly string[] | null>>();
const lampResolved = new Map<string, readonly string[] | null>();
const lampListeners = new Map<string, Set<() => void>>();

function loadLamps(url: string): Promise<readonly string[] | null> {
  let lamps = lampCache.get(url);
  if (!lamps) {
    const own = loadCoverSample(url)
      .then(
        (sample) =>
          sample && lampColorsFromOklab(sample.oklab).map(([r, g, b]) => `rgb(${r} ${g} ${b})`),
      )
      .catch(() => null)
      .then((result) => {
        if (lampCache.get(url) !== own) return null;
        if (result === undefined) forget(lampCache, url, own);
        else lampResolved.set(url, result);
        notifyKey(lampListeners, url);
        return result ?? null;
      });
    lamps = own;
  }
  lampCache.delete(url);
  lampCache.set(url, lamps);
  if (lampCache.size > GLOW_CACHE_LIMIT) {
    const oldest = lampCache.keys().next().value;
    if (oldest !== undefined) {
      lampCache.delete(oldest);
      lampResolved.delete(oldest);
    }
  }
  return lamps;
}

/** The colors a song can light the room with, or null. The previous ones stay until they are there. */
export function useCoverLamps(coverUrl?: string | null): readonly string[] | null {
  const key = coverUrl || null;
  const subscribe = useCallback(
    (listener: () => void) => subscribeKey(lampListeners, key, listener),
    [key],
  );
  const lamps = useStickyExternalValue<readonly string[] | null>(
    subscribe,
    () => (key ? peek(lampResolved, key, key) : null),
    () => null,
  );

  useEffect(() => {
    if (!key || lampResolved.get(key) !== undefined) return;
    void loadLamps(key);
  }, [key]);

  return lamps;
}

/** Whatever shows the cover at `url` gets the colors it has to do without so far. */
function askForShown(url: string): void {
  if (paletteListeners.has(url)) void extractPalette(url);
  if (lampListeners.has(url)) void loadLamps(url);
  for (const isBright of [false, true]) {
    if (glowListeners.has(glowKey(url, isBright))) void loadGlow(url, isBright);
  }
}
// Once the network is back, and after `imageCache`, which has forgotten by then what failed: it is
// loaded before this module.
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => [...unloaded].forEach(askForShown));
}
