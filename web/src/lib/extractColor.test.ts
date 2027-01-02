// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildPaletteFromHsl,
  paletteFromRgbInt,
  peekPalette,
  preloadCovers,
  useCoverGlow,
  useCoverLamps,
} from './extractColor';
import { clearImageCache, isImageReady } from './imageCache';

vi.mock('@/lib/pictures', () => ({ pictureUrl: (url: string) => url }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('cover palettes', () => {
  it('keep the accent legible for black, white and everything between', () => {
    for (const l of [0, 0.05, 0.3, 0.5, 0.63, 0.8, 1]) {
      const channels = buildPaletteFromHsl(200, 0.7, l).rgb.split(', ').map(Number);
      const lightness = (Math.max(...channels) + Math.min(...channels)) / 2 / 255;
      expect(lightness, `input l=${l}`).toBeGreaterThan(0.57);
      expect(lightness, `input l=${l}`).toBeLessThan(0.69);
    }
  });

  it('keep the accent readable as text in every hue, also in blue and violet', () => {
    const light = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (r: number, g: number, b: number) =>
      0.2126 * light(r) + 0.7152 * light(g) + 0.0722 * light(b);
    const raised = luminance(0x1b, 0x1b, 0x21); // --surface-raised, the lightest thing it stands on
    for (let hue = 0; hue < 360; hue += 10) {
      const [r, g, b] = buildPaletteFromHsl(hue, 0.9, 0.3).rgb.split(', ').map(Number);
      expect((luminance(r, g, b) + 0.05) / (raised + 0.05), `hue ${hue}`).toBeGreaterThan(4.5);
    }
  });

  it("read Spotify's colors with or without alpha, also as signed 32-bit numbers", () => {
    const rgbOnly = paletteFromRgbInt(0x1db954);
    expect(paletteFromRgbInt(0xff1db954)).toEqual(rgbOnly);
    expect(paletteFromRgbInt(0xff1db954 - 2 ** 32)).toEqual(rgbOnly);
  });
});

describe('preloadCovers variant & loadGlow eviction race', () => {
  class FakeImage {
    static requests: FakeImage[] = [];
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    decoding = 'auto';
    crossOrigin: string | null = null;
    src = '';
    decode() {
      return Promise.resolve();
    }
    constructor() {
      FakeImage.requests.push(this);
    }
  }

  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    FakeImage.requests = [];
    clearImageCache();
    vi.stubGlobal('Image', FakeImage);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearImageCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('preloadCovers with thumb variant loads 300x300 display image while caching palette under raw URL', async () => {
    const hash = 'abcdef0123456789abcdef01';
    const rawUrl = `https://i.scdn.co/image/ab67616d0000b273${hash}`;
    const thumbUrl = `https://i.scdn.co/image/ab67616d00001e02${hash}`;
    const sampleUrl = `https://i.scdn.co/image/ab67616d00004851${hash}`;

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        clearRect() {},
        drawImage() {},
        getImageData(_x: number, _y: number, w: number, h: number) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < data.length; i += 4) {
            data[i] = 0xd0;
            data[i + 1] = 0x20;
            data[i + 2] = 0x2a;
            data[i + 3] = 255;
          }
          return { data };
        },
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    );

    const cancel = preloadCovers([rawUrl], 'thumb');
    await new Promise((resolve) => setTimeout(resolve, 10));

    const bySrc = (url: string) => FakeImage.requests.filter((img) => img.src === url);
    expect(bySrc(thumbUrl)).toHaveLength(1);
    expect(bySrc(thumbUrl)[0].crossOrigin).toBeNull();
    expect(bySrc(rawUrl)).toHaveLength(0);
    expect(bySrc(sampleUrl)).toHaveLength(1);
    expect(bySrc(sampleUrl)[0].crossOrigin).toBe('anonymous');

    bySrc(thumbUrl)[0].onload?.();
    bySrc(sampleUrl)[0].onload?.();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(isImageReady(thumbUrl)).toBe(true);
    expect(isImageReady(rawUrl)).toBe(false);
    expect(peekPalette(rawUrl)).toEqual(paletteFromRgbInt(0xd0202a));
    expect(peekPalette(thumbUrl)).toBeUndefined();
    cancel();
  });

  it('revokes late-resolving glow blob URLs if evicted while in flight and never pollutes glowResolved', async () => {
    vi.stubGlobal(
      'ImageData',
      class FakeImageData {
        constructor(
          public data: Uint8ClampedArray,
          public width: number,
          public height: number,
        ) {}
      },
    );

    const pendingBlobs: Array<() => void> = [];
    let blobSeq = 0;
    const createObjectURL = vi.fn(() => `blob:evict-test-${(blobSeq += 1)}`);
    const revokeObjectURL = vi.fn();
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURL);

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        clearRect() {},
        drawImage() {},
        putImageData() {},
        getImageData(_x: number, _y: number, w: number, h: number) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < data.length; i += 4) {
            data[i] = 0x40;
            data[i + 1] = 0x80;
            data[i + 2] = 0xd0;
            data[i + 3] = 255;
          }
          return { data };
        },
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      pendingBlobs.push(() => cb(new Blob()));
    });

    function GlowProbe({ url }: { url: string }) {
      const glow = useCoverGlow(url, false);
      return createElement('span', { 'data-glow': glow ?? '' });
    }

    // Start encoding glow for /evict-0.jpg and hold its toBlob callback in flight.
    await act(async () => root.render(createElement(GlowProbe, { url: '/evict-0.jpg' })));
    await act(async () => {
      FakeImage.requests.find((img) => img.src === '/evict-0.jpg')!.onload?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(pendingBlobs).toHaveLength(1);
    const evictedToBlob = pendingBlobs[0];

    // Push 32 more distinct glow entries to evict /evict-0.jpg from glowCache (GLOW_CACHE_LIMIT = 32).
    for (let i = 1; i <= 32; i += 1) {
      await act(async () => root.render(createElement(GlowProbe, { url: `/evict-${i}.jpg` })));
    }

    // Now the evicted /evict-0.jpg toBlob finishes late: its blob URL must be revoked immediately.
    await act(async () => {
      evictedToBlob();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:evict-test-1');

    // Mounting a fresh GlowProbe for /evict-0.jpg must NOT observe the revoked URL in glowResolved.
    await act(async () =>
      root.render(createElement(GlowProbe, { key: 'fresh', url: '/evict-0.jpg' })),
    );
    expect(container.querySelector('span')!.dataset.glow).toBe('');
  });

  it('does not pollute lampResolved when an in-flight loadLamps entry is evicted', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        clearRect() {},
        drawImage() {},
        getImageData(_x: number, _y: number, w: number, h: number) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < data.length; i += 4) {
            data[i] = 0xc0;
            data[i + 1] = 0x50;
            data[i + 2] = 0x30;
            data[i + 3] = 255;
          }
          return { data };
        },
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    );

    const firstSnapshots: Array<readonly string[] | null> = [];
    function LampProbe({ url, record = false }: { url: string; record?: boolean }) {
      const lamps = useCoverLamps(url);
      if (record) firstSnapshots.push(lamps);
      return createElement('span', { 'data-lamps': lamps ? String(lamps.length) : '' });
    }

    // Start loadLamps for /lamp-evict-0.jpg while its image stays in flight.
    await act(async () => root.render(createElement(LampProbe, { url: '/lamp-evict-0.jpg' })));
    const firstImg = FakeImage.requests.find((img) => img.src === '/lamp-evict-0.jpg')!;
    expect(firstImg).toBeDefined();

    // Evict /lamp-evict-0.jpg from lampCache (limit 32) before its image resolves.
    for (let i = 1; i <= 32; i += 1) {
      await act(async () => root.render(createElement(LampProbe, { url: `/lamp-evict-${i}.jpg` })));
    }

    // Now resolve the evicted image: loadLamps must bail out without populating lampResolved.
    await act(async () => {
      firstImg.onload?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Fresh mount must initially see null (cache miss), not a leaked stale entry in lampResolved.
    await act(async () =>
      root.render(
        createElement(LampProbe, { key: 'fresh', url: '/lamp-evict-0.jpg', record: true }),
      ),
    );
    expect(firstSnapshots[0]).toBeNull();
  });
});
