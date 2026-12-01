// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractPalette,
  fallbackPaletteForSeed,
  paletteFromRgbInt,
  peekPalette,
  useCoverAccent,
} from './extractColor';
import { clearImageCache } from './imageCache';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** `Image` stand-in: records requests; the test decides when each one loads. */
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

/** Solid color of each fake image, and URLs whose plain (non-CORS) copy taints the canvas. */
const COLORS: Record<string, number> = {};
const CROSS_ORIGIN = new Set<string>();

function fakeContext() {
  let drawn: FakeImage | null = null;
  return {
    drawImage(img: FakeImage) {
      drawn = img;
    },
    getImageData(_x: number, _y: number, w: number, h: number) {
      if (drawn && CROSS_ORIGIN.has(drawn.src) && drawn.crossOrigin === null) {
        throw new DOMException('The canvas has been tainted', 'SecurityError');
      }
      const color = COLORS[drawn!.src];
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
}

const requestsFor = (url: string) => FakeImage.requests.filter((img) => img.src === url);

async function finishLoading(url: string, which = 0) {
  await act(async () => {
    requestsFor(url)[which].onload?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

let container: HTMLDivElement;
let root: Root;
let seen: string[];

function Probe({ url, color }: { url: string | null; color?: number }) {
  const palette = useCoverAccent(url, 'seed', color);
  seen.push(palette.accent);
  return <span data-accent={palette.accent} />;
}

const accent = () => container.querySelector('span')!.dataset.accent;

async function render(url: string | null, color?: number) {
  await act(async () => root.render(<Probe url={url} color={color} />));
}

beforeEach(() => {
  FakeImage.requests = [];
  seen = [];
  clearImageCache();
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    fakeContext as unknown as typeof HTMLCanvasElement.prototype.getContext,
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearImageCache();
});

describe('useCoverAccent', () => {
  it('keeps the previous palette until the next cover has been read', async () => {
    COLORS['/red-1.jpg'] = 0xd0202a;
    COLORS['/blue-1.jpg'] = 0x2040d0;
    const red = paletteFromRgbInt(0xd0202a).accent;
    const blue = paletteFromRgbInt(0x2040d0).accent;
    const fallback = fallbackPaletteForSeed('seed').accent;

    await render('/red-1.jpg');
    expect(accent()).toBe(fallback); // nothing to hold on first mount
    await finishLoading('/red-1.jpg');
    expect(accent()).toBe(red);

    seen = [];
    await render('/blue-1.jpg');
    expect(accent()).toBe(red); // not the fallback while blue loads
    await finishLoading('/blue-1.jpg');
    expect(accent()).toBe(blue);

    // Straight from red to blue: no fallback (or anything else) in between.
    expect(new Set(seen)).toEqual(new Set([red, blue]));
  });

  it('switches at once to a cover whose palette is already known', async () => {
    COLORS['/red-2.jpg'] = 0xd0202a;
    COLORS['/green-2.jpg'] = 0x20b040;
    void extractPalette('/green-2.jpg');
    await finishLoading('/green-2.jpg');

    await render('/red-2.jpg');
    await finishLoading('/red-2.jpg');
    await render('/green-2.jpg');
    expect(accent()).toBe(paletteFromRgbInt(0x20b040).accent);
  });

  it("uses Spotify's color, then the seed, when a cover can't be read", async () => {
    await render('/broken-3.jpg', 0x1db954);
    await act(async () => {
      requestsFor('/broken-3.jpg')[0].onerror?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(accent()).toBe(paletteFromRgbInt(0x1db954).accent);
    expect(peekPalette('/broken-3.jpg')).toBeNull();

    await render(null);
    expect(accent()).toBe(fallbackPaletteForSeed('seed').accent);
  });
});

describe('extractPalette', () => {
  it('reads the shared cached image instead of requesting its own copy', async () => {
    COLORS['/same-origin-4.jpg'] = 0xd0202a;
    const palette = extractPalette('/same-origin-4.jpg');
    expect(extractPalette('/same-origin-4.jpg')).toBe(palette);
    await finishLoading('/same-origin-4.jpg');
    await expect(palette).resolves.toEqual(paletteFromRgbInt(0xd0202a));
    expect(requestsFor('/same-origin-4.jpg')).toHaveLength(1);
    expect(requestsFor('/same-origin-4.jpg')[0].crossOrigin).toBeNull();
  });

  it('reads a CORS copy of a cross-origin cover, after the shared one has loaded', async () => {
    const url = 'https://i.scdn.co/image/cross-origin-5';
    COLORS[url] = 0x2040d0;
    CROSS_ORIGIN.add(url);
    const palette = extractPalette(url);
    expect(requestsFor(url)).toHaveLength(1);

    await finishLoading(url);
    const [shared, cors] = requestsFor(url);
    expect(shared.crossOrigin).toBeNull();
    expect(cors.crossOrigin).toBe('anonymous');

    await finishLoading(url, 1);
    await expect(palette).resolves.toEqual(paletteFromRgbInt(0x2040d0));
  });
});
