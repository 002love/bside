import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IMAGE_CACHE_LIMIT,
  clearImageCache,
  imageCacheSize,
  imageStatus,
  isImageReady,
  loadImage,
  preloadImages,
} from './imageCache';

/** Stand-in for `Image`: records every request and lets the test finish it. */
class FakeImage {
  static requests: FakeImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  decoding = 'auto';
  crossOrigin: string | null = null;
  decode: () => Promise<void> = () => Promise.resolve();
  private url = '';

  get src() {
    return this.url;
  }

  set src(value: string) {
    this.url = value;
    FakeImage.requests.push(this);
  }

  load() {
    this.onload?.();
  }

  fail() {
    this.onerror?.();
  }
}

const requestsFor = (url: string) => FakeImage.requests.filter((img) => img.src === url);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  FakeImage.requests = [];
  clearImageCache();
  vi.stubGlobal('Image', FakeImage);
});

afterEach(() => {
  clearImageCache();
});

describe('loadImage', () => {
  it('requests a URL once and shares the promise', async () => {
    const first = loadImage('/a.jpg');
    const second = loadImage('/a.jpg');
    expect(second).toBe(first);
    expect(requestsFor('/a.jpg')).toHaveLength(1);

    requestsFor('/a.jpg')[0].load();
    const img = await first;
    expect(img).toBe(requestsFor('/a.jpg')[0]);

    // Still a single request once it has loaded.
    expect(await loadImage('/a.jpg')).toBe(img);
    expect(requestsFor('/a.jpg')).toHaveLength(1);
  });

  it('loads in plain <img> mode so page images reuse the request', () => {
    void loadImage('/a.jpg');
    expect(requestsFor('/a.jpg')[0].crossOrigin).toBeNull();
  });

  it('is ready only after the image has loaded and decoded', async () => {
    let finishDecode: () => void = () => {};
    void loadImage('/a.jpg');
    const img = requestsFor('/a.jpg')[0];
    img.decode = () => new Promise<void>((resolve) => (finishDecode = resolve));

    expect(isImageReady('/a.jpg')).toBe(false);
    expect(imageStatus('/a.jpg')).toBe('loading');

    img.load();
    await flush();
    expect(isImageReady('/a.jpg')).toBe(false);

    finishDecode();
    await flush();
    expect(isImageReady('/a.jpg')).toBe(true);
    expect(imageStatus('/a.jpg')).toBe('ready');
  });

  it('treats a loaded image whose decode() rejects as ready', async () => {
    const promise = loadImage('/a.svg');
    const img = requestsFor('/a.svg')[0];
    img.decode = () => Promise.reject(new Error('EncodingError'));
    img.load();
    await expect(promise).resolves.toBe(img);
    expect(isImageReady('/a.svg')).toBe(true);
  });

  it('rejects on error and remembers the failure instead of re-requesting', async () => {
    const promise = loadImage('/broken.jpg');
    requestsFor('/broken.jpg')[0].fail();
    await expect(promise).rejects.toThrow('/broken.jpg');
    expect(imageStatus('/broken.jpg')).toBe('error');
    expect(isImageReady('/broken.jpg')).toBe(false);

    await expect(loadImage('/broken.jpg')).rejects.toThrow();
    expect(requestsFor('/broken.jpg')).toHaveLength(1);
  });

  it('rejects without caching when images are unavailable', async () => {
    vi.stubGlobal('Image', undefined);
    await expect(loadImage('/a.jpg')).rejects.toThrow();
    expect(imageCacheSize()).toBe(0);
  });
});

describe('preloadImages', () => {
  it('requests each distinct URL once and skips empty ones', () => {
    preloadImages(['/a.jpg', null, '/b.jpg', '/a.jpg', undefined, '']);
    preloadImages(['/b.jpg', '/a.jpg']);
    expect(FakeImage.requests.map((img) => img.src)).toEqual(['/a.jpg', '/b.jpg']);
  });

  // Vitest fails the run on any unhandled rejection, so this only has to let one happen.
  it('does not surface failed preloads as unhandled rejections', async () => {
    preloadImages(['/broken.jpg']);
    requestsFor('/broken.jpg')[0].fail();
    await flush();
    expect(imageStatus('/broken.jpg')).toBe('error');
  });
});

describe('cache bound', () => {
  it(`keeps at most ${IMAGE_CACHE_LIMIT} entries, evicting the least recently used`, () => {
    for (let i = 0; i < IMAGE_CACHE_LIMIT; i += 1) void loadImage(`/img-${i}.jpg`);
    expect(imageCacheSize()).toBe(IMAGE_CACHE_LIMIT);

    // Use the oldest entry again, then overflow the cache by two.
    void loadImage('/img-0.jpg');
    void loadImage('/extra-1.jpg');
    void loadImage('/extra-2.jpg');

    expect(imageCacheSize()).toBe(IMAGE_CACHE_LIMIT);
    expect(imageStatus('/img-0.jpg')).toBe('loading');
    expect(imageStatus('/img-1.jpg')).toBeUndefined();
    expect(imageStatus('/img-2.jpg')).toBeUndefined();
    expect(imageStatus('/img-3.jpg')).toBe('loading');
    expect(requestsFor('/img-0.jpg')).toHaveLength(1);
  });
});
