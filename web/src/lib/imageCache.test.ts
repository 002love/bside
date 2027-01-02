import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IMAGE_CACHE_LIMIT,
  clearImageCache,
  imageCacheSize,
  imageStatus,
  isImageReady,
  loadCorsImage,
  loadImage,
  markImageReady,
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
    expect(img.onload).toBeNull();
    expect(img.onerror).toBeNull();

    // Still a single request once it has loaded.
    expect(await loadImage('/a.jpg')).toBe(img);
    expect(requestsFor('/a.jpg')).toHaveLength(1);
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
    const img = requestsFor('/broken.jpg')[0];
    img.fail();
    await expect(promise).rejects.toThrow('/broken.jpg');
    expect(img.onload).toBeNull();
    expect(img.onerror).toBeNull();
    expect(imageStatus('/broken.jpg')).toBe('error');
    expect(isImageReady('/broken.jpg')).toBe(false);

    await expect(loadImage('/broken.jpg')).rejects.toThrow();
    expect(requestsFor('/broken.jpg')).toHaveLength(1);
  });
});

describe('loadCorsImage', () => {
  it('deduplicates in-flight requests and releases the entry immediately after load', async () => {
    const first = loadCorsImage('/cors.jpg');
    const second = loadCorsImage('/cors.jpg');
    expect(second).toBe(first);
    expect(requestsFor('/cors.jpg')).toHaveLength(1);
    const img = requestsFor('/cors.jpg')[0];
    expect(img.crossOrigin).toBe('anonymous');

    img.load();
    expect(await first).toBe(img);
    expect(await second).toBe(img);
    expect(img.onload).toBeNull();
    expect(img.onerror).toBeNull();

    // Once loaded, the CORS image is no longer pinned: a later caller makes a fresh request.
    const next = loadCorsImage('/cors.jpg');
    expect(next).not.toBe(first);
    expect(requestsFor('/cors.jpg')).toHaveLength(2);
    requestsFor('/cors.jpg')[1].load();
    await expect(next).resolves.toBe(requestsFor('/cors.jpg')[1]);
  });
});

describe('a picture that failed', () => {
  const MINUTE = 60_000;
  const failLast = async (url: string) => {
    requestsFor(url).at(-1)!.fail();
    await vi.advanceTimersByTimeAsync(0);
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('loads later, when the network is there again', async () => {
    preloadImages(['/a.jpg']);
    await failLast('/a.jpg');
    await vi.advanceTimersByTimeAsync(MINUTE);
    // Whoever looks whether it was asked for sees that it is worth another try.
    expect(imageStatus('/a.jpg')).toBeUndefined();
    const again = loadImage('/a.jpg');
    expect(requestsFor('/a.jpg')).toHaveLength(2);
    requestsFor('/a.jpg')[1].load();
    await expect(again).resolves.toBe(requestsFor('/a.jpg')[1]);
    expect(isImageReady('/a.jpg')).toBe(true);
  });

  it('is asked for less and less often if it is really gone', async () => {
    // Somebody wants it every second for an hour.
    for (let second = 0; second < 3600; second += 1) {
      preloadImages(['/gone.jpg']);
      if (imageStatus('/gone.jpg') === 'loading') await failLast('/gone.jpg');
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(requestsFor('/gone.jpg').length).toBeGreaterThan(3);
    expect(requestsFor('/gone.jpg').length).toBeLessThan(10);
  });

  it('is asked for by nobody if nobody wants it', async () => {
    preloadImages(['/gone.jpg']);
    await failLast('/gone.jpg');
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(requestsFor('/gone.jpg')).toHaveLength(1);
  });

  it('can be read for its colors later as well', async () => {
    void loadCorsImage('/a.jpg');
    await failLast('/a.jpg');
    await expect(loadCorsImage('/a.jpg')).rejects.toThrow('/a.jpg');
    expect(requestsFor('/a.jpg')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    void loadCorsImage('/a.jpg');
    expect(requestsFor('/a.jpg')).toHaveLength(2);
  });
});

describe('markImageReady', () => {
  const shown = (src: string) => ({ src }) as HTMLImageElement;

  it('holds a picture of its own, not the one on the page with everything around it', async () => {
    const onPage = shown('http://localhost/api/picture?url=a');
    markImageReady('/a.jpg', onPage);
    expect(isImageReady('/a.jpg')).toBe(true);
    // The same address, so the browser has it already.
    const [own] = requestsFor(onPage.src);
    own.load();
    expect(await loadImage('/a.jpg')).toBe(own);
    expect(FakeImage.requests).toHaveLength(1);
  });

  it('stays ready and asks for nothing more when it is shown and wanted again', () => {
    markImageReady('/a.jpg', shown('/a.jpg'));
    markImageReady('/a.jpg', shown('/a.jpg'));
    preloadImages(['/a.jpg']);
    expect(isImageReady('/a.jpg')).toBe(true);
    expect(FakeImage.requests).toHaveLength(1);
  });

  it('counts again after an earlier failure', async () => {
    preloadImages(['/a.jpg']);
    requestsFor('/a.jpg')[0].fail();
    markImageReady('/a.jpg', shown('/a.jpg'));
    expect(isImageReady('/a.jpg')).toBe(true);
  });

  it('ignores blob: and data: URLs so ephemeral images are never pinned in the cache', () => {
    markImageReady('blob:http://localhost/glow-1', shown('blob:http://localhost/glow-1'));
    markImageReady('data:image/png;base64,AAAA', shown('data:image/png;base64,AAAA'));
    markImageReady('/proxied', shown('blob:http://localhost/glow-2'));
    expect(isImageReady('blob:http://localhost/glow-1')).toBe(false);
    expect(isImageReady('data:image/png;base64,AAAA')).toBe(false);
    expect(isImageReady('/proxied')).toBe(false);
    expect(imageCacheSize()).toBe(0);
    expect(FakeImage.requests).toHaveLength(0);
  });
});

describe('preloadImages', () => {
  // Vitest fails the run on any unhandled rejection, so this only has to let one happen.
  it('does not surface failed preloads as unhandled rejections', async () => {
    preloadImages(['/broken.jpg']);
    requestsFor('/broken.jpg')[0].fail();
    await flush();
    expect(imageStatus('/broken.jpg')).toBe('error');
  });
});

describe('cache bound', () => {
  it('caps the decoded image cache at 32 entries', () => {
    expect(IMAGE_CACHE_LIMIT).toBe(32);
  });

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
