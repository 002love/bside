// @vitest-environment jsdom
import { act, useCallback, useRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrollPage, useSongDrag } from '@/components/library/songDrag';
import type { PanelRow } from '@/components/shell/leftPanel';
import { useTreeDrag } from '@/components/shell/treeDrag';
import { TREE_ROW_HEIGHT } from '@/components/shell/treeMoves';
import { useQueueDrag } from '@/components/side/queueDrag';
import type { QueuedSong } from '@/components/side/queueParts';
import type { Song } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COUNT = 60;
const ROW = 50;
const PAGE = 400;

/** What a frame asks of the page and what it changes, in this order. */
let log: string[] = [];
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let now = 0;
let container: HTMLDivElement;
let root: Root;

/** Asking after a change makes the browser lay out the page once more in the same frame. */
const asksAfterChange = () => {
  const firstChange = log.findIndex((entry) => entry.startsWith('write'));
  return firstChange < 0 ? [] : log.slice(firstChange).filter((entry) => entry.startsWith('read'));
};
const runFrame = () => {
  const due = [...frames.values()];
  frames.clear();
  log = [];
  now += 16;
  act(() => due.forEach((run) => run(now)));
};

function asPage(el: HTMLElement, height: number) {
  let top = 0;
  const ask = <T,>(what: string, value: () => T) => ({
    configurable: true,
    get: () => {
      log.push(`read ${what}`);
      return value();
    },
  });
  Object.defineProperties(el, {
    clientHeight: ask('clientHeight', () => PAGE),
    scrollHeight: ask('scrollHeight', () => height),
    scrollTop: {
      ...ask('scrollTop', () => top),
      set: (value: number) => {
        log.push('write scrollTop');
        top = Math.min(height - PAGE, Math.max(0, value));
      },
    },
  });
  el.getBoundingClientRect = () => {
    log.push('read page');
    return new DOMRect(0, 0, 300, PAGE);
  };
  el.setPointerCapture = vi.fn();
  el.releasePointerCapture = vi.fn();
  el.hasPointerCapture = () => true;
  return { top: () => top };
}

const watched = new WeakSet<HTMLElement>();
/** Notes what is set on the style of an element that follows the pointer. */
function watchStyle(el: HTMLElement | null, what: string) {
  if (!el || watched.has(el)) return;
  watched.add(el);
  let transform = '';
  Object.defineProperty(el.style, 'transform', {
    configurable: true,
    get: () => transform,
    set: (value: string) => {
      log.push(`write ${what}`);
      transform = value;
    },
  });
}

interface Drag {
  height: number;
  rowHeight: number;
  Example: () => ReactNode;
}

let page: ReturnType<typeof asPage>;

function usePage(height: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const setPage = useCallback(
    (el: HTMLDivElement | null) => {
      ref.current = el;
      if (el) page = asPage(el, height);
    },
    [height],
  );
  return { ref, setPage };
}
const watchList = (el: HTMLElement | null) => {
  if (!el) return;
  el.getBoundingClientRect = () => {
    log.push('read list');
    return new DOMRect(0, -page.top(), 300, COUNT * ROW);
  };
  el.setPointerCapture = vi.fn();
  el.releasePointerCapture = vi.fn();
  el.hasPointerCapture = () => true;
};
const line = () => container.querySelector<HTMLElement>('[data-line]');
const label = () => container.querySelector<HTMLElement>('[data-label]');

const also =
  <T extends HTMLElement>(ref: { current: T | null }, watch: (el: T | null) => void) =>
  (el: T | null) => {
    ref.current = el;
    watch(el);
  };
const follower = (ref: { current: HTMLDivElement | null }, what: string) =>
  also(ref, (el) => watchStyle(el, what));

function SongsExample() {
  const { setPage } = usePage(COUNT * ROW);
  const songs = Array.from({ length: COUNT }, (_, i) => ({ row_id: `r${i}`, name: `Song ${i}` }));
  const drag = useSongDrag({
    songs: songs as unknown as Song[],
    rowHeight: ROW,
    onMove: () => {},
  });
  return (
    <div ref={setPage} style={{ overflowY: 'auto' }}>
      <div data-press="" ref={also(drag.rowsRef, watchList)} onPointerDown={drag.onPointerDown}>
        {drag.dragged && <div data-line="" ref={follower(drag.lineRef, 'line')} />}
      </div>
      {drag.dragged && <div data-label="" ref={follower(drag.labelRef, 'label')} />}
    </div>
  );
}

const QUEUED = Array.from({ length: COUNT }, (_, i) => ({
  key: `q${i}`,
  name: `Song ${i}`,
  move: { index: i },
})) as unknown as QueuedSong[];

function QueueExample() {
  const { ref, setPage } = usePage(COUNT * ROW);
  const drag = useQueueDrag({
    scrollerRef: ref,
    songs: QUEUED,
    rowHeight: ROW,
    onMove: () => {},
  });
  return (
    <div ref={setPage}>
      <div data-press="" ref={captures} {...drag.handlers}>
        <ol ref={also(drag.listRef, watchList)}>
          <li data-row={1}>Song 1</li>
          {drag.dragged && <div data-line="" ref={follower(drag.lineRef, 'line')} />}
        </ol>
      </div>
      {drag.dragged && <div data-label="" ref={follower(drag.labelRef, 'label')} />}
    </div>
  );
}
const captures = (el: HTMLElement | null) => {
  if (!el) return;
  el.setPointerCapture = vi.fn();
  el.releasePointerCapture = vi.fn();
  el.hasPointerCapture = () => true;
};

const TREE = Array.from({ length: COUNT }, (_, i) => ({
  key: `p${i}`,
  kind: 'playlist',
  uri: `p${i}`,
  folderId: null,
  name: `List ${i}`,
  depth: 0,
  parentId: null,
  isPinned: false,
  card: { uri: `p${i}` },
})) as unknown as PanelRow[];
const ENTRIES = TREE.map(({ uri }) => ({ type: 'playlist', uri })) as never;
const noop = () => {};

function TreeExample() {
  const { ref, setPage } = usePage(COUNT * TREE_ROW_HEIGHT);
  const { held, labelRef, handlers } = useTreeDrag({
    scrollerRef: ref,
    rows: TREE,
    entries: ENTRIES,
    isOff: false,
    onOpenFolder: noop,
    onDrop: noop,
  });
  return (
    <div ref={setPage} {...handlers}>
      <i data-press="" role="treeitem" data-row-key="p1" />
      {held && <div data-label="" ref={follower(labelRef, 'label')} />}
      {held?.drop?.line && <i data-at={held.drop.line.index} />}
    </div>
  );
}

const DRAGS: Record<string, Drag> = {
  'songs of a playlist': { height: COUNT * ROW, rowHeight: ROW, Example: SongsExample },
  'songs of the queue': { height: COUNT * ROW, rowHeight: ROW, Example: QueueExample },
  'rows of the library': {
    height: COUNT * TREE_ROW_HEIGHT,
    rowHeight: TREE_ROW_HEIGHT,
    Example: TreeExample,
  },
};

const pointer = (type: string, target: EventTarget, x: number, y: number) =>
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerType: 'mouse',
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
  });

beforeEach(() => {
  frames = new Map();
  log = [];
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    frames.set(nextFrame, run);
    return nextFrame++;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => void frames.delete(id));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe.each(Object.entries(DRAGS))('dragging %s', (_, { height, rowHeight, Example }) => {
  const start = () => {
    act(() => root.render(<Example />));
    pointer('pointerdown', container.querySelector('[data-row]') ?? container.querySelector('[data-press]')!, 100, 75);
  };
  /** The place that is shown, as the row above which it lands. */
  const shownGap = () => {
    const at = container.querySelector('[data-at]');
    if (at) return Number(at.getAttribute('data-at'));
    return Number(/translateY\((.*)px\)/.exec(line()!.style.transform)![1]) / rowHeight;
  };

  it('asks for every place before it moves anything, in each frame', () => {
    start();
    pointer('pointermove', window, 100, PAGE - 10);
    for (let i = 0; i < 20; i++) {
      const before = page.top();
      runFrame();
      expect(log).toContain('write scrollTop');
      expect(asksAfterChange()).toEqual([]);
      expect(page.top()).toBeGreaterThan(before);
    }
    expect(label()!.style.transform).toContain('translate(');
  });

  it('shows the place where the page is after the scroll', () => {
    start();
    pointer('pointermove', window, 100, PAGE - 10);
    for (let i = 0; i < 12; i++) {
      runFrame();
      expect(shownGap()).toBe(Math.round((PAGE - 10 + page.top()) / rowHeight));
    }
  });

  it('goes to the very end and rests there, and back to the very top', () => {
    start();
    pointer('pointermove', window, 100, PAGE);
    for (let i = 0; i < 2000 && frames.size; i++) runFrame();
    expect(page.top()).toBe(height - PAGE);
    expect(frames.size).toBe(0);
    pointer('pointermove', window, 100, 1);
    for (let i = 0; i < 2000 && frames.size; i++) runFrame();
    expect(page.top()).toBe(0);
    expect(frames.size).toBe(0);
  });
});

describe('scrollPage', () => {
  /** How far it says the page goes, and where the page is told to be. */
  const scroll = (way: number, scrollTop: number) => {
    const page = { scrollTop, scrollHeight: 1000, clientHeight: 400 };
    return [scrollPage(page, way), page.scrollTop];
  };

  it('goes as far as there is room', () => {
    expect(scroll(20, 100)).toEqual([20, 120]);
    expect(scroll(-20, 100)).toEqual([-20, 80]);
    // The browser itself stops at the end.
    expect(scroll(20, 590)).toEqual([10, 610]);
    expect(scroll(-20, 5)).toEqual([-5, -15]);
  });

  it('rests at the ends, also when they are not on a whole pixel', () => {
    expect(scroll(20, 600)).toEqual([0, 600]);
    expect(scroll(20, 599.6)).toEqual([0, 599.6]);
    expect(scroll(20, 600.4)).toEqual([0, 600.4]);
    expect(scroll(-20, 0)).toEqual([0, 0]);
    expect(scroll(-20, -30)).toEqual([0, -30]);
    expect(scroll(0, 100)).toEqual([0, 100]);
  });
});
