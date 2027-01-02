// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DjCoverArt } from '@/components/DjCoverArt';
import { LikedCoverArt, LIKED_HEART_PATH } from '@/components/LikedCoverArt';
import { PlaylistCover } from '@/components/PlaylistCover';
import { ThingArt } from '@/components/library/ThingArt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.softwareRenderer;
  await act(async () => root.unmount());
  host.remove();
});

const render = (node: React.ReactNode) => act(async () => root.render(node));

describe('DjCoverArt', () => {
  it('renders dual bside wave rings, toggles speaking distortion, and keeps gradient IDs unique', async () => {
    // Use software-renderer mode so speaking applies its distorted wave path deterministically without waiting on rAF.
    document.documentElement.dataset.softwareRenderer = '1';
    await render(
      <>
        <DjCoverArt />
        <DjCoverArt speaking />
        <DjCoverArt simplified speaking />
      </>,
    );
    const svgs = [...host.querySelectorAll('svg.dj-orb')];
    expect(svgs).toHaveLength(3);
    expect(svgs[0].getAttribute('data-speaking')).toBeNull();
    expect(svgs[1].getAttribute('data-speaking')).toBe('true');
    expect(svgs[2].getAttribute('data-speaking')).toBe('true');

    const idleFront = svgs[0].querySelector('.dj-wave-front')?.getAttribute('d');
    const speakingFront = svgs[1].querySelector('.dj-wave-front')?.getAttribute('d');
    expect(idleFront).toBeTruthy();
    expect(speakingFront).toBeTruthy();
    expect(speakingFront).not.toBe(idleFront);

    // Simplified uses a heavier stroke for crisp legibility at small sizes.
    expect(Number(svgs[2].querySelector('.dj-wave-front')?.getAttribute('stroke-width'))).toBeGreaterThan(
      Number(svgs[1].querySelector('.dj-wave-front')?.getAttribute('stroke-width')),
    );

    const gradientIds = [...host.querySelectorAll('linearGradient, radialGradient')].map(
      (node) => node.id,
    );
    expect(new Set(gradientIds).size).toBe(gradientIds.length);
  });

  it('omits background plate and glow when frameless is true', async () => {
    await render(<DjCoverArt simplified frameless />);
    const svg = host.querySelector('svg.dj-orb')!;
    expect(svg.querySelector('rect')).toBeNull();
    expect(svg.querySelector('circle')).toBeNull();
    expect(svg.querySelectorAll('path')).toHaveLength(2);
  });

  it('pauses the 60fps wave rAF loop when hidden, offscreen, or paused and resumes when visible', async () => {
    let now = 100;
    let frames: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    const origIo = globalThis.IntersectionObserver;
    let ioCallback: ((entries: Partial<IntersectionObserverEntry>[]) => void) | null = null;
    let visibility: DocumentVisibilityState = 'visible';

    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      frames = [];
    });
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: Partial<IntersectionObserverEntry>[]) => void) {
          ioCallback = cb;
        }
        observe() {}
        disconnect() {
          ioCallback = null;
        }
      },
    );
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });

    const tick = () => {
      now += 16;
      const batch = frames;
      frames = [];
      act(() => batch.forEach((cb) => cb(now)));
    };

    try {
      await render(<DjCoverArt speaking />);
      expect(frames).toHaveLength(1);
      const beforePath = host.querySelector('.dj-wave-front')?.getAttribute('d');
      tick();
      expect(host.querySelector('.dj-wave-front')?.getAttribute('d')).not.toBe(beforePath);
      expect(frames).toHaveLength(1);

      // Tab hidden -> cancels rAF immediately.
      visibility = 'hidden';
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      expect(frames).toHaveLength(0);

      // Tab visible -> resumes rAF.
      visibility = 'visible';
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      expect(frames).toHaveLength(1);

      // Scrolled offscreen -> cancels rAF immediately.
      await act(async () => ioCallback?.([{ isIntersecting: false }]));
      expect(frames).toHaveLength(0);

      // Scrolled back into view -> resumes rAF.
      await act(async () => ioCallback?.([{ isIntersecting: true }]));
      expect(frames).toHaveLength(1);

      // Explicit paused prop -> cancels rAF.
      await render(<DjCoverArt speaking paused />);
      expect(frames).toHaveLength(0);
    } finally {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
      vi.stubGlobal('requestAnimationFrame', origRaf);
      vi.stubGlobal('cancelAnimationFrame', origCancel);
      if (origIo) vi.stubGlobal('IntersectionObserver', origIo);
      else Reflect.deleteProperty(globalThis, 'IntersectionObserver');
    }
  });
});

describe('LikedCoverArt', () => {
  it('renders bside prism gradient and heart with unique IDs', async () => {
    await render(
      <>
        <LikedCoverArt />
        <LikedCoverArt simplified />
      </>,
    );
    const svgs = [...host.querySelectorAll('svg')];
    expect(svgs).toHaveLength(2);
    for (const svg of svgs) {
      const stops = [...svg.querySelectorAll('linearGradient stop')].map((s) =>
        s.getAttribute('stop-color'),
      );
      expect(stops[0]).toBe('#4e32c8');
      expect(stops.at(-1)).toBe('#b8f2e6');
      expect(svg.querySelector('path')?.getAttribute('d')).toBe(LIKED_HEART_PATH);
    }
    const ids = [...host.querySelectorAll('linearGradient')].map((g) => g.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe('ThingArt and PlaylistCover integration', () => {
  it('renders Liked Songs and animated DJ covers through shared cover components', async () => {
    await render(
      <>
        <ThingArt kind="liked" className="h-10 w-10" />
        <ThingArt kind="dj" speaking className="h-10 w-10" />
        <PlaylistCover name="Liked Songs" contextType="liked_songs" size="md" />
        <PlaylistCover name="DJ" contextType="dj" speaking size="md" />
      </>,
    );
    expect(host.querySelectorAll('svg.dj-orb[data-speaking="true"]')).toHaveLength(2);
    expect(host.querySelectorAll(`path[d="${LIKED_HEART_PATH}"]`)).toHaveLength(2);
  });
});
