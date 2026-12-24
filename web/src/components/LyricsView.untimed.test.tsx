// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LyricsView, type LyricsViewProps } from './LyricsView';
import { DEFAULT_LYRICS_PREFS, updateLyricsPrefs } from '@/lib/lyricsPrefs';
import type { TrackLyrics } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOM = 600;
/** The words are sung from 18 s to 188 s of it. */
const SONG_MS = 200_000;
const GUESS_NOTE = 'These words come without times, so the scrolling is a guess';
const STILL_NOTE = 'These words come without times, so they stay still';

const lyricsOf = (trackUri: string): TrackLyrics => ({
  track_uri: trackUri,
  sync_type: 'unsynced',
  source: 'lrclib',
  cached: false,
  lines: Array.from({ length: 40 }, (_, index) => ({
    start_time_ms: null,
    text: index % 10 === 9 ? '' : `Line ${index}`,
  })),
});
const LYRICS = lyricsOf('spotify:track:one');

let container: HTMLDivElement;
let root: Root;
let lineHeight: number;
let isCalm: boolean;
let motionListeners: Set<() => void>;
let resizeCallbacks: Set<() => void>;
let glides: string[];

/** jsdom has no layout: every child of the text is one line high. */
function stubLayout() {
  const stub = (name: string, get: (el: HTMLElement) => number) =>
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return get(this);
      },
    });
  const isScroller = (el: Element) => el.classList.contains('lyrics-scroll');
  const isLine = (el: Element) =>
    Boolean(el.parentElement?.parentElement && isScroller(el.parentElement.parentElement));
  stub('clientHeight', (el) => (isScroller(el) ? ROOM : 0));
  stub('offsetHeight', (el) => (isLine(el) ? lineHeight : el.childElementCount * lineHeight));
  stub('offsetTop', (el) =>
    isLine(el) ? [...el.parentElement!.children].indexOf(el) * lineHeight : 0,
  );
  // A screen where text scrolls by whole pixels.
  Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
    this.scrollTop = Math.round((options as ScrollToOptions).top ?? 0);
  } as typeof Element.prototype.scrollTo;
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    glides.push(frames[0].translate ? `${frames[0].translate}` : 'fade');
  } as unknown as typeof Element.prototype.animate;
}

beforeEach(() => {
  vi.useFakeTimers();
  lineHeight = 50;
  isCalm = false;
  glides = [];
  motionListeners = new Set();
  resizeCallbacks = new Set();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe = () => void resizeCallbacks.add(this.callback);
      disconnect = () => void resizeCallbacks.delete(this.callback);
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return isCalm;
    },
    addEventListener: (_: string, listener: () => void) => motionListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => motionListeners.delete(listener),
  }));
  stubLayout();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
});

let reports = 0;
/** The player tells where the song is. */
async function play(positionMs: number, overrides: Partial<LyricsViewProps> = {}) {
  await act(async () =>
    root.render(
      <LyricsView
        lyrics={LYRICS}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        positionMs={positionMs}
        clockAnchor={(reports += 1)}
        durationMs={SONG_MS}
        isActivelyPlaying
        isBuffering={false}
        canSeek
        onSeek={vi.fn()}
        {...overrides}
      />,
    ),
  );
}

const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const resize = () => act(async () => resizeCallbacks.forEach((callback) => callback()));
const scroller = () => container.querySelector<HTMLElement>('.lyrics-scroll')!;
const column = () => scroller().firstElementChild as HTMLElement;
const note = () => column().firstElementChild!.textContent;
const bottom = () => column().offsetHeight - ROOM;
/** Where the text is for somebody who looks at it. */
const top = () =>
  scroller().scrollTop -
  (parseFloat(column().style.transform.replace('translateY(', '')) || 0);
const send = (event: Event, target: EventTarget = scroller()) =>
  act(async () => void target.dispatchEvent(event));
async function scrollByHand(to: number) {
  await send(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
  scroller().scrollTop = to;
  await send(new Event('scroll'));
}
async function select(node: Node | null) {
  if (node) document.getSelection()!.selectAllChildren(node);
  else document.getSelection()!.removeAllRanges();
  await send(new Event('selectionchange'), document);
}

describe('LyricsView without times', () => {
  it('waits for the words to begin, glides along and is at the end with the song', async () => {
    await play(0);
    expect(note()).toBe(GUESS_NOTE);
    await wait(18_000);
    expect(top()).toBe(0);

    await wait(60_000);
    // About 2000 px in 170 s: never a whole pixel at once, and never a rest.
    for (let tenth = 0; tenth < 20; tenth += 1) {
      const before = top();
      await wait(16);
      expect(top() - before).toBeLessThanOrEqual(0.25);
      await wait(84);
      expect(top() - before).toBeGreaterThan(0.5);
    }
    expect(glides).toEqual([]);

    await wait(110_000);
    expect(top()).toBe(bottom());
  });

  it('is in its place at once when it opens in the middle of the song', async () => {
    await play(103_000, { isActivelyPlaying: false });
    // Half of 40 lines, below the note.
    expect(top()).toBeCloseTo(50 + 20 * 50 - ROOM * 0.47, 0);
    expect(glides).toEqual([]);
  });

  it('holds while the song is paused or loads', async () => {
    await play(100_000);
    for (const held of [{ isActivelyPlaying: false }, { isBuffering: true }]) {
      await play(100_000, held);
      const before = top();
      await wait(30_000);
      expect(top()).toBe(before);
    }
  });

  it('stops for somebody who scrolls and goes on from where they left it', async () => {
    await play(80_000);
    await wait(1_000);
    await scrollByHand(1_200);
    await wait(3_000);
    await scrollByHand(300);
    await wait(3_900);
    expect(top()).toBe(300);

    let last = 300;
    for (let second = 0; second < 5; second += 1) {
      await wait(1_000);
      expect(top()).toBeGreaterThan(last);
      expect(top() - last).toBeLessThan(25);
      last = top();
    }
    expect(glides).toEqual([]);
    // The rest of the words still ends with the song.
    await wait(188_000 - 93_000);
    expect(top()).toBe(bottom());
  });

  it('knows a hand on the keyboard or a finger that let go by the text having moved', async () => {
    await play(80_000);
    scroller().scrollTop = 900;
    await send(new Event('scroll'));
    await wait(3_500);
    expect(top()).toBe(900);
  });

  it('lets go for a key that scrolls, before the text has moved, but not for others', async () => {
    const press = (key: string, target: EventTarget = document.body) =>
      send(new KeyboardEvent('keydown', { key, bubbles: true }), target);
    const slider = document.createElement('input');
    container.after(slider);
    await play(80_000);
    let before = top();
    await press('m');
    await press('ArrowDown', slider);
    await wait(1_000);
    expect(top()).toBeGreaterThan(before);

    before = top();
    await press('ArrowDown');
    await wait(3_000);
    expect(top()).toBe(before);
    slider.remove();
  });

  it('does not count its own movement as that of the reader', async () => {
    await play(80_000);
    const before = top();
    for (let tenth = 0; tenth < 20; tenth += 1) {
      await wait(100);
      await send(new Event('scroll'));
    }
    expect(top()).toBeGreaterThan(before + 15);
  });

  it('forgets that when the song jumps, but not for a late report', async () => {
    await play(80_000);
    await scrollByHand(100);
    await wait(5_000);
    const corrected = top();
    expect(corrected).toBeLessThan(130);

    await play(85_400);
    expect(Math.abs(top() - corrected)).toBeLessThan(10);

    glides = [];
    await play(103_000);
    expect(top()).toBeCloseTo(50 + 20 * 50 - ROOM * 0.47, 0);
    expect(glides).toEqual(['fade']);

    await play(108_000);
    expect(glides[1]).toMatch(/^0 \d+(\.\d+)?px$/);
  });

  it('does not take an old report for a jump when the text stops fitting', async () => {
    lineHeight = 10;
    await play(80_000);
    await resize();
    await wait(5_000);
    lineHeight = 50;
    await resize();
    await scrollByHand(100);
    await wait(4_500);
    const corrected = top();
    expect(corrected).toBeLessThan(130);
    await play(89_500);
    expect(Math.abs(top() - corrected)).toBeLessThan(10);
  });

  it('goes to the new place after a jump while paused, and at once after a hand on it', async () => {
    await play(80_000, { isActivelyPlaying: false });
    await scrollByHand(100);
    await play(103_000, { isActivelyPlaying: false });
    expect(top()).toBeCloseTo(50 + 20 * 50 - ROOM * 0.47, 0);
  });

  it('starts anew with the next song', async () => {
    await play(150_000);
    await scrollByHand(1_300);
    await play(500, { lyrics: lyricsOf('spotify:track:two') });
    expect(top()).toBe(0);
    await wait(60_000);
    expect(top()).toBeGreaterThan(0);
  });

  it('holds while text in it is selected, and goes on from there', async () => {
    await play(80_000);
    await select(column().children[3]);
    const before = scroller().scrollTop;
    await wait(20_000);
    expect(top()).toBe(before);
    await select(null);
    await wait(3_800);
    expect(top()).toBe(before);
    await wait(1_000);
    expect(top()).toBeGreaterThan(before);
    expect(top()).toBeLessThan(before + 20);
  });

  it('holds while it is pressed', async () => {
    await play(80_000);
    await send(new MouseEvent('mousedown', { bubbles: true }));
    const before = scroller().scrollTop;
    await wait(2_000);
    expect(top()).toBe(before);
    await send(new MouseEvent('mouseup'), window);
    await wait(200);
    expect(top()).toBeGreaterThan(before + 15);
  });

  it('waits again after a finger has let go of text that it moved', async () => {
    await play(80_000);
    await send(new Event('touchstart', { bubbles: true }));
    await scrollByHand(600);
    await wait(10_000);
    expect(top()).toBe(600);
    await send(new Event('touchend'), window);
    await wait(3_800);
    expect(top()).toBe(600);
    await wait(1_000);
    expect(top()).toBeGreaterThan(600);
  });

  it('stands still for those who asked for less motion, also if they do so now', async () => {
    await play(80_000);
    const before = top();
    isCalm = true;
    await act(async () => motionListeners.forEach((listener) => listener()));
    expect(note()).toBe(STILL_NOTE);
    await wait(20_000);
    await play(150_000);
    expect(Math.abs(top() - before)).toBeLessThanOrEqual(1);
  });

  it('stands still if all of it fits, or nobody knows how long the song is', async () => {
    await play(80_000, { durationMs: 0 });
    expect(note()).toBe(STILL_NOTE);
    await wait(20_000);
    expect(top()).toBe(0);

    lineHeight = 10;
    await play(80_000);
    await resize();
    expect(note()).toBe(STILL_NOTE);
    await wait(20_000);
    expect(top()).toBe(0);
  });

  it('keeps the words in place when the text gets another size', async () => {
    await play(103_000, { isActivelyPlaying: false });
    lineHeight = 80;
    await resize();
    expect(top()).toBeCloseTo(80 + 20 * 80 - ROOM * 0.47, 0);
  });

  it('draws nothing while there is nothing to move', async () => {
    const frames = vi.spyOn(window, 'requestAnimationFrame');
    const count = async (positionMs: number, overrides?: Partial<LyricsViewProps>) => {
      await play(positionMs, overrides);
      await wait(100);
      frames.mockClear();
      await wait(1_000);
      return frames.mock.calls.length;
    };
    expect(await count(80_000)).toBeGreaterThan(50);
    expect(await count(80_000, { isActivelyPlaying: false })).toBe(0);
    expect(await count(2_000)).toBeLessThan(5);
    expect(await count(192_000)).toBeLessThan(5);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await send(new Event('visibilitychange'), document);
    expect(await count(80_000)).toBe(0);
    visibility.mockRestore();
  });

  it('leaves lyrics with times alone', async () => {
    const frames = vi.spyOn(window, 'requestAnimationFrame');
    const lines = LYRICS.lines.map((line, index) => ({ ...line, start_time_ms: index * 4_000 }));
    await play(80_000, { lyrics: { ...LYRICS, sync_type: 'synced', lines } });
    frames.mockClear();
    await wait(1_000);
    expect(column().style.transform).toBe('');
    expect(frames).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('without times');
  });
});
