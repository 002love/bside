// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LyricsView, type LyricsViewProps } from './LyricsView';
import type { AccentPalette } from '@/lib/extractColor';
import type { TrackLyrics } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PALETTE: AccentPalette = {
  accent: 'rgb(232, 139, 90)',
  soft: 'rgba(232, 139, 90, 0.2)',
  wash: 'rgba(138, 66, 36, 0.55)',
  washMid: 'rgba(62, 30, 18, 0.28)',
  rgb: '232, 139, 90',
};

const SYNCED_LYRICS: TrackLyrics = {
  track_uri: 'spotify:track:test-1',
  sync_type: 'synced',
  source: 'spotify',
  provider: 'Musixmatch',
  cached: false,
  lines: [
    { start_time_ms: 5_000, text: 'Line zero' },
    { start_time_ms: 15_000, text: 'Line one' },
    { start_time_ms: 25_000, text: 'Line two' },
    { start_time_ms: 35_000, text: 'Line three' },
    { start_time_ms: 45_000, text: 'Line four' },
  ],
};

const SECOND_TRACK_LYRICS: TrackLyrics = {
  track_uri: 'spotify:track:test-2',
  sync_type: 'synced',
  source: 'spotify',
  provider: 'Musixmatch',
  cached: false,
  lines: [
    { start_time_ms: 4_000, text: 'Second track line zero' },
    { start_time_ms: 14_000, text: 'Second track line one' },
    { start_time_ms: 24_000, text: 'Second track line two' },
  ],
};

let container: HTMLDivElement;
let root: Root;
let scrollCalls: Array<{ top: number; behavior?: ScrollBehavior }>;
let contentHeight: number;

/** jsdom has no layout: gives each lyric line a place in a 600 px high scroller. */
function stubLayout() {
  const isScroller = (el: Element) => el.classList.contains('lyrics-scroll');
  const stub = (name: string, get: (el: HTMLElement) => number) =>
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return get(this);
      },
    });
  stub('clientHeight', (el) => (isScroller(el) ? 600 : 0));
  stub('scrollHeight', (el) => (isScroller(el) ? contentHeight : 0));
  stub('offsetHeight', (el) => (el.tagName === 'BUTTON' ? 48 : 0));
  stub('offsetTop', (el) =>
    el.tagName === 'BUTTON'
      ? 200 + [...el.parentElement!.querySelectorAll('button')].indexOf(el as HTMLButtonElement) * 120
      : 0,
  );
  Element.prototype.scrollTo = function (options?: ScrollToOptions | number) {
    const { top = 0, behavior } = options as ScrollToOptions;
    scrollCalls.push({ top, behavior });
  } as typeof Element.prototype.scrollTo;
}

/** Where the scroller must be for line `index` to sit at its reading position. */
const topOfLine = (index: number) => 200 + index * 120 - 600 * 0.36 + 48 / 2;

function defaultProps(overrides: Partial<LyricsViewProps> = {}): LyricsViewProps {
  return {
    lyrics: SYNCED_LYRICS,
    loading: false,
    error: null,
    onRetry: vi.fn(),
    positionMs: 36_000, // activeIndex = 3 ("Line three")
    isActivelyPlaying: false,
    isBuffering: false,
    canSeek: true,
    onSeek: vi.fn(),
    palette: PALETTE,
    ...overrides,
  };
}

beforeEach(() => {
  scrollCalls = [];
  contentHeight = 1800;
  stubLayout();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderView(props: LyricsViewProps) {
  await act(async () => {
    root.render(<LyricsView {...props} />);
  });
}

async function wheel() {
  const scroller = container.querySelector('.lyrics-scroll')!;
  await act(async () => {
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }));
  });
}

const syncButton = () =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Sync'));

describe('LyricsView', () => {
  it('jumps to the current line when lyrics appear, then follows smoothly', async () => {
    await renderView(defaultProps({ loading: true, lyrics: null, positionMs: 36_000 }));
    expect(scrollCalls).toEqual([]);

    await renderView(defaultProps({ positionMs: 36_000 }));
    expect(scrollCalls).toEqual([{ top: topOfLine(3), behavior: 'auto' }]);

    await renderView(defaultProps({ positionMs: 46_000 }));
    expect(scrollCalls[1]).toEqual({ top: topOfLine(4), behavior: 'smooth' });
  });

  it('jumps to the current line when opened with lyrics already loaded', async () => {
    await renderView(defaultProps({ positionMs: 36_000 }));
    expect(scrollCalls).toEqual([{ top: topOfLine(3), behavior: 'auto' }]);
  });

  it('stops following after a manual scroll until asked to sync again', async () => {
    await renderView(defaultProps({ positionMs: 36_000 }));
    expect(syncButton()).toBeUndefined();
    await wheel();
    scrollCalls = [];

    await renderView(defaultProps({ positionMs: 46_000 }));
    expect(scrollCalls).toEqual([]);

    await act(async () => syncButton()!.click());
    expect(scrollCalls).toEqual([{ top: topOfLine(4), behavior: 'smooth' }]);

    await renderView(defaultProps({ positionMs: 16_000 }));
    expect(scrollCalls[1]).toEqual({ top: topOfLine(1), behavior: 'smooth' });
  });

  it('keeps following when all lyrics fit on screen', async () => {
    contentHeight = 500;
    await renderView(defaultProps({ positionMs: 16_000 }));
    await wheel();
    expect(syncButton()).toBeUndefined();
  });

  it('follows again when the track changes', async () => {
    await renderView(defaultProps({ positionMs: 36_000 }));
    await wheel();
    expect(syncButton()).toBeDefined();
    scrollCalls = [];

    await renderView(defaultProps({ lyrics: SECOND_TRACK_LYRICS, positionMs: 15_000 }));
    expect(scrollCalls).toEqual([{ top: topOfLine(1), behavior: 'auto' }]);

    await renderView(defaultProps({ lyrics: SECOND_TRACK_LYRICS, positionMs: 25_000 }));
    expect(scrollCalls[1]).toEqual({ top: topOfLine(2), behavior: 'smooth' });
  });
});
