// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoverArt } from './CoverArt';
import { clearImageCache, loadImage } from '@/lib/imageCache';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** `Image` stand-in for the shared preload cache (jsdom never loads images). */
class FakeImage {
  static requests: FakeImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  decoding = 'auto';
  src = '';
  decode() {
    return Promise.resolve();
  }
  constructor() {
    FakeImage.requests.push(this);
  }
}

// React listens for the prefixed event where `AnimationEvent` is missing (as in jsdom).
const ANIMATION_END = 'AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd';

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
});

/** The layers inside the cover box, bottom to top, and whether each is on screen. */
function layers() {
  const box = container.firstElementChild!;
  return [...box.children].map((el) => ({
    src: el instanceof HTMLImageElement ? el.getAttribute('src') : 'fallback',
    visible: !el.classList.contains('opacity-0'),
  }));
}

const visibleSrcs = () => layers().filter((l) => l.visible).map((l) => l.src);
const imgFor = (src: string) => container.querySelector<HTMLImageElement>(`img[src="${src}"]`)!;

async function render(src: string | null) {
  await act(async () => root.render(<CoverArt src={src} alt="cover" />));
}

async function finishLoading(src: string) {
  await act(async () => {
    imgFor(src).dispatchEvent(new Event('load'));
  });
}

async function finishFade(src: string) {
  await act(async () => {
    imgFor(src).dispatchEvent(new Event(ANIMATION_END, { bubbles: true }));
  });
}

describe('CoverArt', () => {
  it('fades the first image in once it has loaded', async () => {
    await render('/a.jpg');
    expect(layers().map((l) => [l.src, l.visible])).toEqual([['/a.jpg', false]]);

    await finishLoading('/a.jpg');
    expect(visibleSrcs()).toEqual(['/a.jpg']);
    expect(imgFor('/a.jpg').classList.contains('animate-cover-in')).toBe(true);
  });

  it('never shows an empty box when the cover changes', async () => {
    await render('/a.jpg');
    await finishLoading('/a.jpg');
    await finishFade('/a.jpg');

    // New track: the old cover stays on screen while the new one loads.
    await render('/b.jpg');
    expect(visibleSrcs()).toEqual(['/a.jpg']);
    expect(layers().map((l) => l.src)).toEqual(['/a.jpg', '/b.jpg']);

    // Loaded and decoded: it fades in on top, the old one still underneath.
    await finishLoading('/b.jpg');
    expect(visibleSrcs()).toEqual(['/a.jpg', '/b.jpg']);
    expect(imgFor('/b.jpg').classList.contains('animate-cover-in')).toBe(true);

    // Fade done: only now does the old cover go.
    await finishFade('/b.jpg');
    expect(visibleSrcs()).toEqual(['/b.jpg']);
    expect(imgFor('/b.jpg').getAttribute('alt')).toBe('cover');
  });

  it('keeps the old cover through several quick changes', async () => {
    await render('/a.jpg');
    await finishLoading('/a.jpg');

    await render('/b.jpg');
    await render('/c.jpg');
    expect(visibleSrcs()).toEqual(['/a.jpg']);
    expect(layers().map((l) => l.src)).toEqual(['/a.jpg', '/c.jpg']);

    await finishLoading('/c.jpg');
    await finishFade('/c.jpg');
    expect(visibleSrcs()).toEqual(['/c.jpg']);
  });

  it('crossfades at once to a cover that was preloaded', async () => {
    const preload = loadImage('/b.jpg');
    const fake = FakeImage.requests.find((img) => img.src === '/b.jpg')!;
    await act(async () => {
      fake.onload?.();
      await preload;
    });

    await render('/a.jpg');
    await finishLoading('/a.jpg');
    await render('/b.jpg');
    expect(visibleSrcs()).toEqual(['/a.jpg', '/b.jpg']);
  });

  it('shows a preloaded cover on its first frame, without a fade', async () => {
    const preload = loadImage('/a.jpg');
    await act(async () => {
      FakeImage.requests[0].onload?.();
      await preload;
    });

    await render('/a.jpg');
    expect(visibleSrcs()).toEqual(['/a.jpg']);
    expect(imgFor('/a.jpg').classList.contains('animate-cover-in')).toBe(false);
  });

  it('falls back to generated art when the new cover fails, without a gap', async () => {
    await render('/a.jpg');
    await finishLoading('/a.jpg');

    await render('/broken.jpg');
    await act(async () => {
      imgFor('/broken.jpg').dispatchEvent(new Event('error'));
    });
    expect(visibleSrcs()).toEqual(['/a.jpg', 'fallback']);
  });

  it('drops the old cover even if the fade never reports its end', async () => {
    vi.useFakeTimers();
    try {
      await render('/a.jpg');
      await finishLoading('/a.jpg');
      await render('/b.jpg');
      await finishLoading('/b.jpg');
      expect(visibleSrcs()).toEqual(['/a.jpg', '/b.jpg']);

      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(visibleSrcs()).toEqual(['/b.jpg']);
    } finally {
      vi.useRealTimers();
    }
  });
});
