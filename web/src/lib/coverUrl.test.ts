// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrossfadeImage } from '@/components/CrossfadeImage';
import { isSpotifyCorsImage, isThumbClassName, spotifyCoverUrl } from './coverUrl';
import { extractPalette, paletteFromRgbInt } from './extractColor';
import { clearImageCache } from './imageCache';

// Pictures come straight from their source here, like on any other computer.
vi.mock('@/lib/pictures', () => ({ pictureUrl: (url: string) => url }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HASH = '0123456789abcdef01234567';
const FULL_URL = `https://i.scdn.co/image/ab67616d0000b273${HASH}`;
const THUMB_URL = `https://i.scdn.co/image/ab67616d00001e02${HASH}`;
const SAMPLE_URL = `https://i.scdn.co/image/ab67616d00004851${HASH}`;

describe('spotifyCoverUrl', () => {
  it('rewrites Spotify 640x640 album URLs for sample and thumb variants', () => {
    expect(spotifyCoverUrl(FULL_URL, 'sample')).toBe(SAMPLE_URL);
    expect(spotifyCoverUrl(FULL_URL, 'thumb')).toBe(THUMB_URL);
    expect(spotifyCoverUrl(FULL_URL, 'full')).toBe(FULL_URL);
  });

  it('returns null, undefined, and empty strings verbatim', () => {
    expect(spotifyCoverUrl(null, 'thumb')).toBeNull();
    expect(spotifyCoverUrl(undefined, 'sample')).toBeUndefined();
    expect(spotifyCoverUrl('', 'thumb')).toBe('');
  });

  it('leaves non-640 Spotify URLs and other origins unchanged', () => {
    const unchanged = [
      THUMB_URL,
      SAMPLE_URL,
      `https://i.scdn.co/image/ab6775700000ee85${HASH}`,
      `https://i.scdn.co/image/ab67706c0000da84${HASH}`,
      `https://mosaic.scdn.co/640/${HASH}`,
      `https://image-cdn-ak.spotifycdn.com/image/ab67616d0000b273${HASH}`,
      `http://i.scdn.co/image/ab67616d0000b273${HASH}`,
      `${FULL_URL}?v=1`,
      'https://i.scdn.co/image/ab67616d0000b273NOTHEX',
      '/api/cover/123.jpg',
      'data:image/png;base64,iVBORw0KGgo=',
      'https://example.com/cover.jpg',
    ];

    for (const url of unchanged) {
      expect(spotifyCoverUrl(url, 'sample'), `sample: ${url}`).toBe(url);
      expect(spotifyCoverUrl(url, 'thumb'), `thumb: ${url}`).toBe(url);
      expect(spotifyCoverUrl(url, 'full'), `full: ${url}`).toBe(url);
    }
  });
});

describe('isSpotifyCorsImage', () => {
  it('matches real Spotify CDN image hashes on i.scdn.co', () => {
    expect(isSpotifyCorsImage(FULL_URL)).toBe(true);
    expect(isSpotifyCorsImage(THUMB_URL)).toBe(true);
    expect(isSpotifyCorsImage(SAMPLE_URL)).toBe(true);
    expect(isSpotifyCorsImage(`https://i.scdn.co/image/ab6775700000ee85${HASH}`)).toBe(true);
  });

  it('rejects non-matching and non-Spotify URLs', () => {
    expect(isSpotifyCorsImage('https://i.scdn.co/image/cross-origin-5')).toBe(false);
    expect(isSpotifyCorsImage('/local.jpg')).toBe(false);
    expect(isSpotifyCorsImage('https://example.com/cover.jpg')).toBe(false);
  });
});

describe('isThumbClassName', () => {
  it('accepts explicit small Tailwind boxes up to 96px on both axes', () => {
    expect(isThumbClassName('relative shrink-0 h-5 w-5 rounded-[4px]')).toBe(true);
    expect(isThumbClassName('h-6 w-6 rounded-[5px]')).toBe(true);
    expect(isThumbClassName('h-9 w-9 rounded-[6px]')).toBe(true);
    expect(isThumbClassName('h-12 w-12 rounded-[8px]')).toBe(true);
    expect(isThumbClassName('h-12 w-12 @dock/bar:h-14 @dock/bar:w-14')).toBe(true);
    expect(isThumbClassName('h-[72px] w-[72px] rounded-[10px]')).toBe(true);
    expect(isThumbClassName('h-20 w-20 rounded-[10px]')).toBe(true);
    expect(isThumbClassName('size-16 rounded-md')).toBe(true);
    expect(isThumbClassName('h-24 w-24')).toBe(true);
    expect(isThumbClassName('h-[96px] w-[96px]')).toBe(true);
  });

  it('rejects large, fluid, fill, or incomplete sizing classes', () => {
    expect(isThumbClassName('')).toBe(false);
    expect(isThumbClassName(null)).toBe(false);
    expect(isThumbClassName('h-36 w-36 rounded-[12px]')).toBe(false);
    expect(isThumbClassName('h-32 w-32 rounded-[12px]')).toBe(false);
    expect(isThumbClassName('h-28 w-28')).toBe(false);
    expect(isThumbClassName('h-[97px] w-[97px]')).toBe(false);
    expect(isThumbClassName('aspect-square w-full rounded-[10px]')).toBe(false);
    expect(isThumbClassName('h-full w-full')).toBe(false);
    expect(isThumbClassName('absolute inset-0 h-12 w-12')).toBe(false);
    expect(isThumbClassName('absolute inset-y-0 left-0 aspect-square h-full w-auto')).toBe(false);
    expect(isThumbClassName('h-12 w-12 sm:h-36 sm:w-36')).toBe(false);
    expect(isThumbClassName('w-12')).toBe(false);
    expect(isThumbClassName('h-12')).toBe(false);
    expect(isThumbClassName('h-[var(--cover)] w-[var(--cover)]')).toBe(false);
  });
});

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

describe('extractPalette Spotify sampling', () => {
  const colors: Record<string, number> = {};

  beforeEach(() => {
    FakeImage.requests = [];
    clearImageCache();
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => {
      let drawn: FakeImage | null = null;
      return {
        clearRect: vi.fn(),
        drawImage(img: FakeImage) {
          drawn = img;
        },
        getImageData(_x: number, _y: number, w: number, h: number) {
          const color = colors[drawn!.src] ?? 0xd0202a;
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < data.length; i += 4) {
            data[i] = (color >> 16) & 255;
            data[i + 1] = (color >> 8) & 255;
            data[i + 2] = color & 255;
            data[i + 3] = 255;
          }
          return { data };
        },
      };
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearImageCache();
  });

  it('loads the 64x64 CORS sample directly on the first attempt without double fetch', async () => {
    const hash = 'aaaa1111bbbb2222cccc3333';
    const full = `https://i.scdn.co/image/ab67616d0000b273${hash}`;
    const sample = `https://i.scdn.co/image/ab67616d00004851${hash}`;
    colors[sample] = 0x20a060;

    const palettePromise = extractPalette(full);
    expect(FakeImage.requests).toHaveLength(1);
    expect(FakeImage.requests[0].src).toBe(sample);
    expect(FakeImage.requests[0].crossOrigin).toBe('anonymous');

    FakeImage.requests[0].onload?.();
    await expect(palettePromise).resolves.toEqual(paletteFromRgbInt(0x20a060));
    expect(FakeImage.requests).toHaveLength(1);
  });

  it('falls back to original 640x640 CORS URL if the 64x64 sample fails', async () => {
    const hash = 'dddd4444eeee5555ffff6666';
    const full = `https://i.scdn.co/image/ab67616d0000b273${hash}`;
    const sample = `https://i.scdn.co/image/ab67616d00004851${hash}`;
    colors[full] = 0xd04020;

    const palettePromise = extractPalette(full);
    expect(FakeImage.requests).toHaveLength(1);
    expect(FakeImage.requests[0].src).toBe(sample);

    FakeImage.requests[0].onerror?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(FakeImage.requests).toHaveLength(2);
    expect(FakeImage.requests[1].src).toBe(full);
    expect(FakeImage.requests[1].crossOrigin).toBe('anonymous');

    FakeImage.requests[1].onload?.();
    await expect(palettePromise).resolves.toEqual(paletteFromRgbInt(0xd04020));
  });

  it('reuses a single 24x24 sampling canvas across extractions', async () => {
    const createSpy = vi.spyOn(document, 'createElement');

    const firstHash = '111122223333444455556666';
    const secondHash = '666655554444333322221111';
    const firstPromise = extractPalette(`https://i.scdn.co/image/ab67616d0000b273${firstHash}`);
    FakeImage.requests[0].onload?.();
    await firstPromise;

    const canvasesAfterFirst = createSpy.mock.calls.filter(([tag]) => tag === 'canvas').length;

    const secondPromise = extractPalette(`https://i.scdn.co/image/ab67616d0000b273${secondHash}`);
    FakeImage.requests[1].onload?.();
    await secondPromise;

    const canvasesAfterSecond = createSpy.mock.calls.filter(([tag]) => tag === 'canvas').length;
    expect(canvasesAfterSecond).toBe(canvasesAfterFirst);
  });
});

describe('CrossfadeImage thumbnail optimization', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    clearImageCache();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearImageCache();
  });

  it('uses 300x300 thumb and decoding=async inside small containers and falls back to 640x640 on error', async () => {
    await act(async () => {
      root.render(
        createElement(
          'div',
          { className: 'relative h-12 w-12 overflow-hidden' },
          createElement(CrossfadeImage, {
            src: FULL_URL,
            alt: 'cover',
            fallback: createElement('div', { 'data-testid': 'fb' }, 'fallback'),
          }),
        ),
      );
    });

    const img = container.querySelector('img')!;
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toBe(THUMB_URL);
    expect(img.getAttribute('decoding')).toBe('async');

    // If 300x300 fails, automatically falls back to original 640x640 URL.
    await act(async () => {
      img.dispatchEvent(new Event('error'));
    });
    const retryImg = container.querySelector('img')!;
    expect(retryImg).not.toBeNull();
    expect(retryImg.getAttribute('src')).toBe(FULL_URL);

    // If original 640x640 also fails, renders fallback.
    await act(async () => {
      retryImg.dispatchEvent(new Event('error'));
    });
    expect(container.querySelector('[data-testid="fb"]')).not.toBeNull();
  });

  it('preserves full 640x640 resolution in large and fluid containers', async () => {
    for (const boxClass of ['relative h-36 w-36', 'relative aspect-square w-full']) {
      await act(async () => {
        root.render(
          createElement(
            'div',
            { className: boxClass },
            createElement(CrossfadeImage, {
              src: FULL_URL,
              alt: 'hero',
              disableCrossfade: true,
              fallback: createElement('div', null, 'fallback'),
            }),
          ),
        );
      });

      const img = container.querySelector('img')!;
      expect(img.getAttribute('src'), boxClass).toBe(FULL_URL);
    }
  });

  it('supports static fallback from 300x300 to 640x640 on error when disableCrossfade is true', async () => {
    await act(async () => {
      root.render(
        createElement(
          'div',
          { className: 'relative h-9 w-9 overflow-hidden' },
          createElement(CrossfadeImage, {
            src: FULL_URL,
            alt: 'row',
            disableCrossfade: true,
            fallback: createElement('div', { 'data-testid': 'fb' }, 'fallback'),
          }),
        ),
      );
    });

    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe(THUMB_URL);

    await act(async () => {
      img.dispatchEvent(new Event('error'));
    });
    expect(container.querySelector('img')!.getAttribute('src')).toBe(FULL_URL);
  });
});
