// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractPalette,
  fallbackPaletteForSeed,
  paletteFromRgbInt,
  peekPalette,
  preloadCovers,
  useCoverAccent,
  useCoverGlow,
  useCoverLamps,
} from './extractColor';
import { clearImageCache, isImageReady } from './imageCache';

// Pictures come straight from their source here, like on any other computer.
vi.mock('@/lib/pictures', () => ({ pictureUrl: (url: string) => url }));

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
/** Loads, but there is nothing to see on it. */
const EMPTY = new Set<string>();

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
        data[i + 3] = EMPTY.has(drawn!.src) ? 0 : 255;
      }
      return { data };
    },
    putImageData() {},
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

describe('a cover that could not be loaded', () => {
  const RED = paletteFromRgbInt(0xd0202a).accent;
  const FALLBACK = fallbackPaletteForSeed('seed').accent;

  const fail = (url: string) =>
    act(async () => {
      requestsFor(url).at(-1)!.onerror?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubGlobal('ImageData', class {});
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob()));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:glow');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gets its colors when the song comes up again', async () => {
    COLORS['/lost-1.jpg'] = 0xd0202a;
    await render('/lost-1.jpg');
    await fail('/lost-1.jpg');
    expect(accent()).toBe(FALLBACK);

    await render(null);
    later(31_000);
    await render('/lost-1.jpg');
    expect(requestsFor('/lost-1.jpg')).toHaveLength(2);
    await finishLoading('/lost-1.jpg', 1);
    expect(accent()).toBe(RED);
  });

  it('never has the colors of the song before it, and is not asked for too early', async () => {
    COLORS['/blue-2.jpg'] = 0x2040d0;
    await render('/lost-2.jpg');
    await fail('/lost-2.jpg');
    await render('/blue-2.jpg');
    await finishLoading('/blue-2.jpg');

    await render('/lost-2.jpg');
    expect(accent()).toBe(FALLBACK);
    expect(peekPalette('/lost-2.jpg')).toBeNull();
    expect(requestsFor('/lost-2.jpg')).toHaveLength(1);

    await render('/blue-2.jpg');
    later(31_000);
    await render('/lost-2.jpg');
    expect(requestsFor('/lost-2.jpg')).toHaveLength(2);
    expect(accent()).toBe(FALLBACK);
  });

  it('gets its light and its lamps as well', async () => {
    COLORS['/lost-3.jpg'] = 0xd0202a;
    function Room({ url }: { url: string | null }) {
      const dark = useCoverGlow(url, false);
      const bright = useCoverGlow(url, true);
      const lamps = useCoverLamps(url);
      return <p>{[dark, bright, lamps?.length].join(' ')}</p>;
    }
    const show = (url: string | null) => act(async () => root.render(<Room url={url} />));
    await show('/lost-3.jpg');
    await fail('/lost-3.jpg');
    expect(container.textContent).toBe('  ');
    await show(null);
    later(31_000);
    await show('/lost-3.jpg');
    await finishLoading('/lost-3.jpg', 1);
    expect(container.textContent).toBe('blob:glow blob:glow 4');
    expect(requestsFor('/lost-3.jpg')).toHaveLength(2);
  });

  it('gets them everywhere on the screen when it loads for somebody else', async () => {
    COLORS['/lost-6.jpg'] = 0xd0202a;
    function Room({ url }: { url: string }) {
      const color = useCoverAccent(url, 'seed').accent;
      const light = [useCoverGlow(url, false), useCoverGlow(url, true)];
      return <p>{[color, ...light, useCoverLamps(url)?.length].join(' ')}</p>;
    }
    await act(async () => root.render(<Room url="/lost-6.jpg" />));
    await fail('/lost-6.jpg');
    expect(container.textContent).toBe(`${FALLBACK}   `);

    later(31_000);
    void extractPalette('/lost-6.jpg');
    await finishLoading('/lost-6.jpg', 1);
    expect(container.textContent).toBe(`${RED} blob:glow blob:glow 4`);
    expect(requestsFor('/lost-6.jpg')).toHaveLength(2);
  });

  it('gets its colors on the screen once the network is back', async () => {
    COLORS['/lost-4.jpg'] = 0xd0202a;
    const online = () =>
      act(async () => {
        window.dispatchEvent(new Event('online'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await render('/lost-4.jpg');
    await fail('/lost-4.jpg');
    later(60 * 60_000);
    expect(requestsFor('/lost-4.jpg')).toHaveLength(1);

    // Right away, whatever is left of the wait, and once for every time.
    await online();
    expect(requestsFor('/lost-4.jpg')).toHaveLength(2);
    await fail('/lost-4.jpg');
    expect(requestsFor('/lost-4.jpg')).toHaveLength(2);
    await online();
    await finishLoading('/lost-4.jpg', 2);
    expect(accent()).toBe(RED);

    await online();
    expect(requestsFor('/lost-4.jpg')).toHaveLength(3);
  });

  it('is something else than one without any color, which is read only once', async () => {
    EMPTY.add('/empty-5.jpg');
    await render('/empty-5.jpg');
    await finishLoading('/empty-5.jpg');
    expect(peekPalette('/empty-5.jpg')).toBeNull();
    await render(null);
    clearImageCache();
    later(60 * 60_000);
    await render('/empty-5.jpg');
    expect(accent()).toBe(FALLBACK);
    expect(requestsFor('/empty-5.jpg')).toHaveLength(1);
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

  it('commits cached palettes in a single render without render-time setState cascades', async () => {
    COLORS['/cached-hit-a.jpg'] = 0xd0202a;
    COLORS['/cached-hit-b.jpg'] = 0x20a060;
    const pA = extractPalette('/cached-hit-a.jpg');
    await finishLoading('/cached-hit-a.jpg');
    await pA;
    const pB = extractPalette('/cached-hit-b.jpg');
    await finishLoading('/cached-hit-b.jpg');
    await pB;

    const seenAccents: string[] = [];
    function CountingProbe({ url }: { url: string }) {
      const palette = useCoverAccent(url, 'seed');
      seenAccents.push(palette.accent);
      return <span data-accent={palette.accent} />;
    }

    await act(async () => root.render(<CountingProbe url="/cached-hit-a.jpg" />));
    expect(seenAccents).toEqual([paletteFromRgbInt(0xd0202a).accent]);
    expect(accent()).toBe(paletteFromRgbInt(0xd0202a).accent);

    seenAccents.length = 0;
    await act(async () => root.render(<CountingProbe url="/cached-hit-b.jpg" />));
    expect(seenAccents).toEqual([paletteFromRgbInt(0x20a060).accent]);
    expect(accent()).toBe(paletteFromRgbInt(0x20a060).accent);
  });

  it('preloadCovers fetches both display cover image and 64x64 CORS sample and cancels queued items', async () => {
    const hashA = '00112233445566778899aabb';
    const hashB = 'ffeeddccbbaa998877665544';
    const hashC = '11223344556677889900aabb';
    const fullA = `https://i.scdn.co/image/ab67616d0000b273${hashA}`;
    const sampleA = `https://i.scdn.co/image/ab67616d00004851${hashA}`;
    const fullB = `https://i.scdn.co/image/ab67616d0000b273${hashB}`;
    const sampleB = `https://i.scdn.co/image/ab67616d00004851${hashB}`;
    const fullC = `https://i.scdn.co/image/ab67616d0000b273${hashC}`;
    COLORS[sampleA] = 0xd0202a;
    COLORS[sampleB] = 0x2040d0;

    const cancel = preloadCovers([fullA, fullB, fullC]);
    // Pump runs asynchronously on idle/timeout; cancel C before the 3rd slot starts by cancelling immediately after pump starts.
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Concurrency is capped at 2: A and B have started (each fetching display image + 64x64 sample), C has not started yet.
    expect(requestsFor(fullA)).toHaveLength(1);
    expect(requestsFor(fullA)[0].crossOrigin).toBeNull();
    expect(requestsFor(sampleA)).toHaveLength(1);
    expect(requestsFor(sampleA)[0].crossOrigin).toBe('anonymous');
    expect(requestsFor(fullB)).toHaveLength(1);
    expect(requestsFor(sampleB)).toHaveLength(1);
    expect(requestsFor(fullC)).toHaveLength(0);

    // Cancel before A/B complete: C must remain unrequested when A/B finish.
    cancel();
    await finishLoading(fullA);
    await finishLoading(sampleA);
    await finishLoading(fullB);
    await finishLoading(sampleB);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(isImageReady(fullA)).toBe(true);
    expect(peekPalette(fullA)).toEqual(paletteFromRgbInt(0xd0202a));
    expect(isImageReady(fullB)).toBe(true);
    expect(requestsFor(fullC)).toHaveLength(0);
  });

  it('renders concurrent dark and bright glows on isolated canvases without overwriting pixels', async () => {
    const url = '/race-free-glow.jpg';
    COLORS[url] = 0xd05020;

    const createdCanvases: HTMLCanvasElement[] = [];
    const blobCallbacks: Array<() => void> = [];
    const origCreateElement = document.createElement.bind(document);
    const origImageData = globalThis.ImageData;
    const origCreateObjectURL = URL.createObjectURL;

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
    let blobSeq = 0;
    URL.createObjectURL = (blob: Blob) => {
      blobSeq += 1;
      return `blob:mock-${blobSeq}-${(blob as unknown as { firstR: number }).firstR}`;
    };

    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === 'canvas') {
        const canvas = el as HTMLCanvasElement;
        createdCanvases.push(canvas);
        let lastPutR = -1;
        canvas.getContext = (() => ({
          ...fakeContext(),
          putImageData(imgData: ImageData) {
            lastPutR = imgData.data[0];
          },
        })) as unknown as typeof canvas.getContext;
        canvas.toBlob = ((cb: BlobCallback) => {
          blobCallbacks.push(() => cb({ firstR: lastPutR } as unknown as Blob));
        }) as typeof canvas.toBlob;
      }
      return el;
    }) as typeof document.createElement);

    function DualGlow({ src }: { src: string }) {
      const dark = useCoverGlow(src, false);
      const bright = useCoverGlow(src, true);
      return <div data-dark={dark ?? ''} data-bright={bright ?? ''} />;
    }

    try {
      await act(async () => root.render(<DualGlow src={url} />));
      await finishLoading(url);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      // Both dark and bright deferred toBlob callbacks are pending simultaneously.
      expect(blobCallbacks).toHaveLength(2);
      await act(async () => {
        blobCallbacks.forEach((finish) => finish());
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const el = container.querySelector('div')!;
      const darkUrl = el.dataset.dark!;
      const brightUrl = el.dataset.bright!;
      expect(darkUrl).toMatch(/^blob:mock-/);
      expect(brightUrl).toMatch(/^blob:mock-/);
      // Extract the first red pixel channel written into each canvas: bright must be strictly lighter than dark!
      const darkR = Number(darkUrl.split('-').at(-1));
      const brightR = Number(brightUrl.split('-').at(-1));
      expect(brightR).toBeGreaterThan(darkR);
    } finally {
      createSpy.mockRestore();
      URL.createObjectURL = origCreateObjectURL;
      if (origImageData) vi.stubGlobal('ImageData', origImageData);
      else Reflect.deleteProperty(globalThis, 'ImageData');
    }
  });
});
