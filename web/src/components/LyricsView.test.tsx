// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LyricsView, type LyricsViewProps } from './LyricsView';
import { DEFAULT_LYRICS_PREFS, updateLyricsPrefs } from '@/lib/lyricsPrefs';
import type { TrackLyrics } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
/** Where the text was put, one after the other. */
let scrollCalls: number[];
/** How far lines were from their new place when they began to move there. */
let glides: { text: string | null; from: string }[];
let contentHeight: number;
let onScrollTo: (() => void) | null;
let resizeCallbacks: Set<() => void>;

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
  Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
    const { top = 0 } = options as ScrollToOptions;
    this.scrollTop = top;
    scrollCalls.push(top);
    onScrollTo?.();
  } as typeof Element.prototype.scrollTo;
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    if (frames[0].translate) glides.push({ text: this.textContent, from: `${frames[0].translate}` });
  } as unknown as typeof Element.prototype.animate;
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
    ...overrides,
  };
}

beforeEach(() => {
  scrollCalls = [];
  glides = [];
  contentHeight = 1800;
  onScrollTo = null;
  resizeCallbacks = new Set();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe = () => void resizeCallbacks.add(this.callback);
      disconnect = () => void resizeCallbacks.delete(this.callback);
    },
  );
  stubLayout();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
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
  [...container.querySelectorAll('button')].find((b) => b.textContent === 'Back to the song');

describe('LyricsView', () => {
  it('is at the current line when lyrics appear, then every line moves to its next place', async () => {
    await renderView(defaultProps({ loading: true, lyrics: null, positionMs: 36_000 }));
    expect(scrollCalls).toEqual([]);

    await renderView(defaultProps({ positionMs: 36_000 }));
    expect(scrollCalls).toEqual([topOfLine(3)]);
    expect(glides).toEqual([]);

    await renderView(defaultProps({ positionMs: 46_000 }));
    expect(scrollCalls[1]).toBe(topOfLine(4));
    expect(glides).toContainEqual({ text: 'Line three', from: '0 120px' });
    expect(glides).toContainEqual({ text: 'Line four', from: '0 120px' });
  });

  it('jumps to the current line when opened with lyrics already loaded', async () => {
    await renderView(defaultProps({ positionMs: 36_000 }));
    expect(scrollCalls).toEqual([topOfLine(3)]);
  });

  it('stops following after a manual scroll until asked to sync again', async () => {
    await renderView(defaultProps({ positionMs: 36_000 }));
    expect(syncButton()).toBeUndefined();
    await wheel();
    scrollCalls = [];

    await renderView(defaultProps({ positionMs: 46_000 }));
    expect(scrollCalls).toEqual([]);

    await act(async () => syncButton()!.click());
    expect(scrollCalls).toEqual([topOfLine(4)]);

    await renderView(defaultProps({ positionMs: 16_000 }));
    expect(scrollCalls[1]).toBe(topOfLine(1));
  });

  it('tells its own movement from that of the listener', async () => {
    const scroller = () => container.querySelector<HTMLElement>('.lyrics-scroll')!;
    const scrolled = () => act(async () => void scroller().dispatchEvent(new Event('scroll')));
    await renderView(defaultProps({ positionMs: 6_000 }));
    await renderView(defaultProps({ positionMs: 26_000 }));
    await scrolled();
    expect(syncButton()).toBeUndefined();

    // The browser itself does it at times, and nobody asked for that.
    scroller().scrollTop -= 60;
    await scrolled();
    expect(syncButton()).toBeUndefined();
    expect(scroller().scrollTop).toBe(topOfLine(2));

    scroller().dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    scroller().scrollTop += 80;
    await scrolled();
    expect(syncButton()).toBeDefined();
  });

  it('goes back to the song by itself, once nobody has touched the text for a while', async () => {
    vi.useFakeTimers();
    try {
      await renderView(defaultProps({ positionMs: 36_000, isActivelyPlaying: true }));
      await wheel();
      await act(async () => vi.advanceTimersByTime(3_000));
      await wheel();
      scrollCalls = [];
      await act(async () => vi.advanceTimersByTime(3_000));
      expect(scrollCalls).toEqual([]);
      await act(async () => vi.advanceTimersByTime(1_500));
      expect(scrollCalls).toEqual([topOfLine(3)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the text where it is while the song is paused', async () => {
    vi.useFakeTimers();
    try {
      await renderView(defaultProps({ positionMs: 36_000 }));
      await wheel();
      await act(async () => vi.advanceTimersByTime(60_000));
      expect(syncButton()).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lights a line under the pointer only while the pointer points', async () => {
    const line = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Line three')!;
    await renderView(defaultProps({ positionMs: 6_000 }));
    expect(line().className).not.toContain('hover:');
    await act(async () => {
      line().dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    });
    expect(line().className).toContain('hover:');
    // The text moved on by itself under a pointer that lies still.
    await renderView(defaultProps({ positionMs: 16_000 }));
    expect(line().className).not.toContain('hover:');
  });

  it('leaves the focus where it was when a line is clicked', async () => {
    await renderView(defaultProps({ positionMs: 6_000 }));
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    container.querySelector('button')!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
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
    expect(scrollCalls).toEqual([topOfLine(1)]);

    await renderView(defaultProps({ lyrics: SECOND_TRACK_LYRICS, positionMs: 25_000 }));
    expect(scrollCalls[1]).toBe(topOfLine(2));
  });

  it('stays at the line of the new song when the browser measures the old one a last time', async () => {
    await renderView(defaultProps({ positionMs: 6_000 }));
    scrollCalls = [];
    // Between the first scroll of the new song and the effects that come after it.
    onScrollTo = () => {
      onScrollTo = null;
      contentHeight = 900;
      resizeCallbacks.forEach((callback) => callback());
    };
    await renderView(defaultProps({ lyrics: SECOND_TRACK_LYRICS, positionMs: 25_000 }));
    expect(scrollCalls.length).toBeGreaterThan(1);
    expect(new Set(scrollCalls)).toEqual(new Set([topOfLine(2)]));
  });

  it('keeps the line in place when the text gets another size', async () => {
    await renderView(defaultProps({ positionMs: 36_000 }));
    scrollCalls = [];
    await act(async () => updateLyricsPrefs({ size: 1.4 }));
    contentHeight = 2500;
    resizeCallbacks.forEach((callback) => callback());
    expect(scrollCalls).toEqual([topOfLine(3)]);
  });

  it('shows the text earlier or later, as the listener has set it', async () => {
    const current = () => container.querySelector('[aria-current]')?.textContent;
    await renderView(defaultProps({ positionMs: 24_000 }));
    expect(current()).toBe('Line one');
    await act(async () => updateLyricsPrefs({ offsetMs: 1_000 }));
    expect(current()).toBe('Line two');
    await act(async () => updateLyricsPrefs({ offsetMs: -10_000 }));
    expect(current()).toBe('Line zero');
  });

  it('hides the other lines if asked to, until somebody looks for one', async () => {
    updateLyricsPrefs({ otherLines: 'hidden' });
    await renderView(defaultProps({ positionMs: 36_000 }));
    const other = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Line one')!;
    const ink = () => Number(other().style.getPropertyValue('--ink'));
    expect(ink()).toBe(0);
    await wheel();
    expect(ink()).toBeGreaterThan(0.5);
  });

  it('puts a line with syllables together from its parts', async () => {
    const lyrics: TrackLyrics = {
      ...SYNCED_LYRICS,
      lines: [
        {
          start_time_ms: 1_000,
          text: 'Midnight sun',
          syllables: [
            { start_time_ms: 1_000, end_time_ms: 1_400, text: 'Mid' },
            { start_time_ms: 1_400, end_time_ms: 1_900, text: 'night ' },
            { start_time_ms: 1_900, end_time_ms: 2_500, text: 'sun' },
          ],
        },
      ],
    };
    const nextFrames: FrameRequestCallback[] = [];
    vi.spyOn(performance, 'now').mockReturnValue(1_000);
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => nextFrames.push(frame));
    await renderView(defaultProps({ lyrics, positionMs: 1_300, isActivelyPlaying: true }));
    const line = container.querySelector('[aria-current]')!;
    expect(line.textContent).toBe('Midnight sun');
    // 1.3 s and the lead of 0.11 s: the second syllable has just begun, the third has not.
    const places = () => [...line.querySelectorAll('span')].map((s) => s.style.backgroundPositionX);
    expect(places()).toEqual(['0%', '98%', '100%']);
    await act(async () => nextFrames.splice(0).forEach((frame) => frame(0)));
    expect(places()).toEqual(['0%', '0%', '100%']);
  });

  it('keeps SungText accurate across paused seeks (same-line & cross-line), mid-syllable pause, mid-syllable resume, and null-entry restart', async () => {
    vi.useFakeTimers();
    const syllableLyrics: TrackLyrics = {
      ...SYNCED_LYRICS,
      lines: [
        {
          start_time_ms: 1_000,
          text: 'Midnight sun',
          syllables: [
            { start_time_ms: 1_000, end_time_ms: 1_400, text: 'Mid' },
            { start_time_ms: 1_400, end_time_ms: 1_900, text: 'night ' },
            { start_time_ms: 1_900, end_time_ms: 2_500, text: 'sun' },
          ],
        },
        {
          start_time_ms: 5_000,
          text: 'Bright dawn',
          syllables: [
            { start_time_ms: 5_000, end_time_ms: 5_400, text: 'Bright ' },
            { start_time_ms: 5_400, end_time_ms: 5_900, text: 'dawn' },
          ],
        },
      ],
    };

    const nextFrames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => nextFrames.push(frame));
    vi.stubGlobal('cancelAnimationFrame', () => {
      nextFrames.length = 0;
    });

    const readSpans = () => {
      const line = container.querySelector('[aria-current]')!;
      return {
        text: line.textContent,
        places: [...line.querySelectorAll('span')].map((s) => s.style.backgroundPositionX),
        transitions: [...line.querySelectorAll('span')].map((s) => s.style.transition),
      };
    };

    try {
      // 1. Seek while paused (same-line and cross-line) via real useSungLine + useSongClock.
      // 1_090 + WORD_LEAD_MS (110) = 1_200 => 50% through "Mid" [1000, 1400].
      await renderView(
        defaultProps({ lyrics: syllableLyrics, positionMs: 1_090, isActivelyPlaying: false }),
      );
      expect(nextFrames).toHaveLength(0);
      expect(readSpans()).toEqual({
        text: 'Midnight sun',
        places: ['50%', '100%', '100%'],
        transitions: ['', '', ''],
      });

      // Same-line seek while paused: 1_490 + 110 = 1_600 => 40% through "night " [1400, 1900].
      await renderView(
        defaultProps({ lyrics: syllableLyrics, positionMs: 1_490, isActivelyPlaying: false }),
      );
      expect(nextFrames).toHaveLength(0);
      expect(readSpans()).toEqual({
        text: 'Midnight sun',
        places: ['0%', '60%', '100%'],
        transitions: ['', '', ''],
      });

      // Cross-line seek while paused: 5_540 + 110 = 5_650 => 50% through "dawn" [5400, 5900].
      await renderView(
        defaultProps({ lyrics: syllableLyrics, positionMs: 5_540, isActivelyPlaying: false }),
      );
      expect(nextFrames).toHaveLength(0);
      expect(readSpans()).toEqual({
        text: 'Bright dawn',
        places: ['0%', '50%'],
        transitions: ['', ''],
      });

      // 2. Pause mid-syllable with updated positionMs: freezes at exact new position without lag.
      await renderView(
        defaultProps({
          lyrics: syllableLyrics,
          positionMs: 1_290,
          positionAt: performance.now(),
          isActivelyPlaying: true,
        }),
      );
      await act(async () => nextFrames.splice(0).forEach((frame) => frame(performance.now())));
      expect(readSpans().places).toEqual(['0%', '0%', '100%']);

      // Pause with updated positionMs 1_540 (+110 = 1_650 => 50% through "night ").
      nextFrames.length = 0;
      await renderView(
        defaultProps({
          lyrics: syllableLyrics,
          positionMs: 1_540,
          positionAt: performance.now(),
          isActivelyPlaying: false,
        }),
      );
      expect(nextFrames).toHaveLength(0);
      expect(readSpans()).toEqual({
        text: 'Midnight sun',
        places: ['0%', '50%', '100%'],
        transitions: ['', '', ''],
      });

      // 3. Uncover/resume mid-syllable after elapsed time (same positionMs/positionAt anchor):
      // Start covered at pos=1_000, advance +590ms => live pos 1_590 (+110 = 1_700 => 60% through
      // "night " [1400, 1900], exact remaining restMs = 200ms).
      const anchorAt = performance.now();
      await renderView(
        defaultProps({
          lyrics: syllableLyrics,
          positionMs: 1_000,
          positionAt: anchorAt,
          isActivelyPlaying: false,
        }),
      );
      await act(async () => vi.advanceTimersByTime(590));
      nextFrames.length = 0;
      await renderView(
        defaultProps({
          lyrics: syllableLyrics,
          positionMs: 1_000,
          positionAt: anchorAt,
          isActivelyPlaying: true,
        }),
      );
      // Frame 0 (before rAF): already at 60% fill (40% posX), NOT backwards at 100%.
      expect(readSpans()).toEqual({
        text: 'Midnight sun',
        places: ['0%', '40%', '100%'],
        transitions: ['', '', ''],
      });
      // Frame 1 (after rAF): fills to 100% over exact remaining 200ms (not full 500ms).
      await act(async () => nextFrames.splice(0).forEach((frame) => frame(performance.now())));
      expect(readSpans()).toEqual({
        text: 'Midnight sun',
        places: ['0%', '0%', '100%'],
        transitions: ['', 'background-position-x 200ms linear', ''],
      });

      // 4. entry === null -> play all syllables -> pause -> seek back before syllable 0 -> resume:
      // 750 + LINE_LEAD_MS (280) = 1_030 >= 1_000 (Line 0 active), while 750 + 110 = 860 < 1_000 (entry === null).
      const restartAnchor = performance.now();
      await renderView(
        defaultProps({
          lyrics: syllableLyrics,
          positionMs: 750,
          positionAt: restartAnchor,
          isActivelyPlaying: true,
        }),
      );
      await act(async () => nextFrames.splice(0).forEach((frame) => frame(performance.now())));
      expect(readSpans().places).toEqual(['100%', '100%', '100%']);

      // Play through all 3 syllables (750 + 1_600 = 2_350).
      await act(async () => vi.advanceTimersByTime(1_600));
      expect(readSpans().places).toEqual(['0%', '0%', '0%']);

      // Pause and seek back before syllable 0 (same activeIndex = 0, SungText stays mounted).
      await renderView(
        defaultProps({
          lyrics: syllableLyrics,
          positionMs: 750,
          positionAt: performance.now(),
          isActivelyPlaying: false,
        }),
      );
      expect(readSpans().places).toEqual(['100%', '100%', '100%']);

      // Resume before syllable 0: Frame 0 MUST stay at begun=0 (['100%', '100%', '100%']),
      // never colliding on null === null and flashing syllables 0..2 to 100% white.
      nextFrames.length = 0;
      await renderView(
        defaultProps({
          lyrics: syllableLyrics,
          positionMs: 750,
          positionAt: performance.now(),
          isActivelyPlaying: true,
        }),
      );
      expect(readSpans().places).toEqual(['100%', '100%', '100%']);
      await act(async () => nextFrames.splice(0).forEach((frame) => frame(performance.now())));
      expect(readSpans().places).toEqual(['100%', '100%', '100%']);
    } finally {
      vi.useRealTimers();
    }
  });
});
