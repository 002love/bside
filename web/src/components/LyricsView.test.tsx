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
let originalScrollTo: typeof Element.prototype.scrollTo;

function mockLineGeometry(
  scrollEl: HTMLElement,
  opts: { clientHeight?: number; scrollHeight?: number } = {},
) {
  const clientHeight = opts.clientHeight ?? 600;
  const scrollHeight = opts.scrollHeight ?? 1800;

  Object.defineProperty(scrollEl, 'clientHeight', {
    configurable: true,
    value: clientHeight,
  });
  Object.defineProperty(scrollEl, 'scrollHeight', {
    configurable: true,
    value: scrollHeight,
  });

  const buttons = scrollEl.querySelectorAll('button');
  buttons.forEach((btn, idx) => {
    Object.defineProperty(btn, 'offsetTop', {
      configurable: true,
      value: 200 + idx * 120,
    });
    Object.defineProperty(btn, 'offsetHeight', {
      configurable: true,
      value: 48,
    });
    Object.defineProperty(btn, 'offsetParent', {
      configurable: true,
      value: scrollEl,
    });
  });
}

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
  originalScrollTo = Element.prototype.scrollTo;
  Element.prototype.scrollTo = function (
    this: Element,
    arg1?: ScrollToOptions | number,
    arg2?: number,
  ) {
    if (typeof arg1 === 'object' && arg1 !== null) {
      scrollCalls.push({ top: arg1.top ?? 0, behavior: arg1.behavior });
    } else if (typeof arg1 === 'number') {
      scrollCalls.push({ top: arg2 ?? 0 });
    }
  } as typeof Element.prototype.scrollTo;

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Element.prototype.scrollTo = originalScrollTo;
});

async function renderView(props: LyricsViewProps) {
  await act(async () => {
    root.render(<LyricsView {...props} />);
  });
}

describe('LyricsView', () => {
  it('immediately scrolls to the current active line on initial mount without waiting for the next line', async () => {
    // Provide realistic layout metrics on buttons before layout effect reads them via prototype spy
    const origOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop');
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');

    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get() {
        if (this.tagName === 'BUTTON') {
          const all = Array.from(this.parentElement?.querySelectorAll('button') ?? []);
          const idx = all.indexOf(this as HTMLButtonElement);
          return idx >= 0 ? 200 + idx * 120 : 0;
        }
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        return this.tagName === 'BUTTON' ? 48 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return this.classList.contains('lyrics-scroll') ? 600 : 0;
      },
    });

    try {
      await renderView(defaultProps({ positionMs: 36_000 }));

      // Active line is index 3: offsetTop = 200 + 3 * 120 = 560, offsetHeight = 48, clientHeight = 600
      // targetTop = 560 - 600 * 0.36 + 48 / 2 = 560 - 216 + 24 = 368
      expect(scrollCalls).toHaveLength(1);
      expect(scrollCalls[0]).toEqual({ top: 368, behavior: 'auto' });

      // Advancing to line 4 smoothly scrolls
      await renderView(defaultProps({ positionMs: 46_000 }));
      expect(scrollCalls).toHaveLength(2);
      expect(scrollCalls[1]).toEqual({ top: 488, behavior: 'smooth' });
    } finally {
      if (origOffsetTop) Object.defineProperty(HTMLElement.prototype, 'offsetTop', origOffsetTop);
      if (origOffsetHeight)
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
      if (origClientHeight)
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
    }
  });

  it('immediately scrolls to the current line when transitioning from loading to loaded', async () => {
    const origOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop');
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');

    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get() {
        if (this.tagName === 'BUTTON') {
          const all = Array.from(this.parentElement?.querySelectorAll('button') ?? []);
          const idx = all.indexOf(this as HTMLButtonElement);
          return idx >= 0 ? 200 + idx * 120 : 0;
        }
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        return this.tagName === 'BUTTON' ? 48 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return this.classList.contains('lyrics-scroll') ? 600 : 0;
      },
    });

    try {
      await renderView(defaultProps({ loading: true, lyrics: null, positionMs: 26_000 }));
      expect(scrollCalls).toHaveLength(0);

      await renderView(defaultProps({ loading: false, lyrics: SYNCED_LYRICS, positionMs: 26_000 }));
      // Active line is index 2: offsetTop = 440 -> targetTop = 440 - 216 + 24 = 248
      expect(scrollCalls).toHaveLength(1);
      expect(scrollCalls[0]).toEqual({ top: 248, behavior: 'auto' });
    } finally {
      if (origOffsetTop) Object.defineProperty(HTMLElement.prototype, 'offsetTop', origOffsetTop);
      if (origOffsetHeight)
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
      if (origClientHeight)
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
    }
  });

  it('uses text-only hover highlight without block background and consistent font weight', async () => {
    await renderView(defaultProps({ positionMs: 26_000 }));

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('.lyrics-scroll button'));
    expect(buttons).toHaveLength(SYNCED_LYRICS.lines.length);

    for (const button of buttons) {
      expect(button.className).not.toContain('hover:bg-');
      expect(button.className).toContain('w-fit');
      expect(button.className).toContain('font-bold');
    }

    const active = buttons[2];
    expect(active.getAttribute('aria-current')).toBe('true');
    expect(active.className).toContain('text-white');
  });

  it('shows a centered white Sync to current line pill after manual wheel scroll and resyncs on click', async () => {
    await renderView(defaultProps({ positionMs: 36_000 }));
    const scrollEl = container.querySelector<HTMLDivElement>('.lyrics-scroll')!;
    mockLineGeometry(scrollEl, { clientHeight: 600, scrollHeight: 1800 });

    // Trigger manual wheel scroll
    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }));
    });

    const syncButton = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Sync to current line'),
    );
    expect(syncButton).toBeTruthy();
    expect(syncButton!.className).toContain('bg-white');
    expect(syncButton!.className).toContain('h-10');
    expect(syncButton!.parentElement!.className).toContain('justify-center');
    expect(syncButton!.parentElement!.className).not.toContain('sm:justify-start');

    scrollCalls = [];
    await act(async () => {
      syncButton!.click();
    });

    expect(scrollCalls).toHaveLength(1);
    expect(scrollCalls[0].behavior).toBe('smooth');
  });

  it('ignores manual wheel events when lyrics fit without scrolling', async () => {
    await renderView(defaultProps({ positionMs: 16_000 }));
    const scrollEl = container.querySelector<HTMLDivElement>('.lyrics-scroll')!;
    mockLineGeometry(scrollEl, { clientHeight: 600, scrollHeight: 500 });

    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 60 }));
    });

    const syncButton = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Sync to current line'),
    );
    expect(syncButton).toBeUndefined();
  });

  it('clears manual scroll lock and focuses immediately when switching tracks', async () => {
    await renderView(defaultProps({ lyrics: SYNCED_LYRICS, positionMs: 36_000 }));
    const scrollEl = container.querySelector<HTMLDivElement>('.lyrics-scroll')!;
    mockLineGeometry(scrollEl, { clientHeight: 600, scrollHeight: 1800 });

    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }));
    });
    expect(
      Array.from(container.querySelectorAll('button')).some((b) =>
        b.textContent?.includes('Sync to current line'),
      ),
    ).toBe(true);

    scrollCalls = [];
    await renderView(defaultProps({ lyrics: SECOND_TRACK_LYRICS, positionMs: 15_000 }));

    expect(
      Array.from(container.querySelectorAll('button')).some((b) =>
        b.textContent?.includes('Sync to current line'),
      ),
    ).toBe(false);
    expect(scrollCalls).toHaveLength(1);
    expect(scrollCalls[0].behavior).toBe('auto');
  });
});
