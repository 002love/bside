import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { edgeSpeed, scrollPage } from '@/components/library/songDrag';
import type { QueuedSong } from '@/components/side/queueParts';

/** A press that trembles is not a drag. */
const DRAG_FROM = 5;
/** So far beside the panel it still counts as on it. */
const REACH = 40;
/** Where the name is, seen from the pointer. */
const LABEL = { x: 14, y: 16 };

export interface DraggedQueueSong {
  key: string;
  name: string;
}

export interface QueueDrag {
  dragged: DraggedQueueSong | null;
  listRef: RefObject<HTMLOListElement | null>;
  lineRef: RefObject<HTMLDivElement | null>;
  labelRef: RefObject<HTMLDivElement | null>;
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onDragStart: (event: ReactMouseEvent) => void;
  };
}

interface Options {
  scrollerRef: RefObject<HTMLDivElement | null>;
  songs: readonly QueuedSong[];
  rowHeight: number;
  /** Without it nothing can be dragged. */
  onMove?: (song: QueuedSong, toIndex: number, before: QueuedSong | null) => void;
}

/**
 * Where a queued song lands in `gap`, which is the place above the row with that index.
 * Null when it would stay in the same place or cannot be moved.
 */
export function queueLanding(
  songs: readonly QueuedSong[],
  key: string,
  gap: number,
): { toIndex: number; before: QueuedSong | null } | null {
  const from = songs.findIndex((song) => song.key === key);
  if (from < 0 || !songs[from].move) return null;
  if (gap < 0 || gap > songs.length || gap === from || gap === from + 1) return null;
  if (gap === songs.length) return { toIndex: gap, before: null };
  const before = songs[gap];
  return before?.move ? { toIndex: gap, before } : null;
}

/** Moves `key` in front of `beforeKey`, or to the end when `beforeKey` is null. */
export function reorderKeys(
  keys: readonly string[],
  key: string,
  beforeKey: string | null,
): string[] {
  const from = keys.indexOf(key);
  const to = beforeKey === null ? keys.length : keys.indexOf(beforeKey);
  if (from < 0 || to < 0 || to === from || to === from + 1) return [...keys];
  const next = [...keys];
  const [moved] = next.splice(from, 1);
  next.splice(to > from ? to - 1 : to, 0, moved);
  return next;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Dragging queued songs with the mouse (or via the grip handle on touch). Window listeners track
 * the pointer from press to release so WebKit pointer-capture quirks cannot drop or freeze a drag,
 * while React only hears of the start and the end, and a drop never clicks the row underneath.
 */
export function useQueueDrag({ scrollerRef, songs, rowHeight, onMove }: Options): QueueDrag {
  const listRef = useRef<HTMLOListElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<DraggedQueueSong | null>(null);

  const latest = useRef({ scrollerRef, songs, rowHeight, onMove });
  useLayoutEffect(() => {
    latest.current = { scrollerRef, songs, rowHeight, onMove };
  });

  const suppressClick = useRef<(() => void) | null>(null);
  const clearClickGuard = useCallback(() => {
    suppressClick.current?.();
    suppressClick.current = null;
  }, []);
  const guardNextClick = useCallback(() => {
    clearClickGuard();
    const stopClick = (event: globalThis.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      clearClickGuard();
    };
    const clearOnPress = () => clearClickGuard();
    window.addEventListener('click', stopClick, true);
    window.addEventListener('pointerdown', clearOnPress, true);
    const timer = window.setTimeout(clearClickGuard, 0);
    suppressClick.current = () => {
      window.clearTimeout(timer);
      window.removeEventListener('click', stopClick, true);
      window.removeEventListener('pointerdown', clearOnPress, true);
    };
  }, [clearClickGuard]);

  const drag = useRef<{ stop: (blockClick?: boolean) => void; draw: () => void } | null>(null);
  useEffect(
    () => () => {
      drag.current?.stop(false);
      clearClickGuard();
    },
    [clearClickGuard],
  );
  useLayoutEffect(() => {
    if (dragged) drag.current?.draw();
  }, [dragged, songs]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      clearClickGuard();
      const targetEl = event.target instanceof Element ? event.target : null;
      const isTouch = event.pointerType === 'touch';
      // A finger scrolls unless it grabs the drag handle; Ctrl-click on Mac opens the menu.
      if (isTouch) {
        if (!targetEl?.closest('[data-row-drag]')) return;
      } else if (event.button !== 0 || event.ctrlKey) {
        return;
      }
      if (!latest.current.onMove) return;
      if (targetEl?.closest('button:not([data-row-play]), a')) return;

      // Resolve the pressed row from `[data-row]` first, falling back to list coordinates.
      const rowEl = targetEl?.closest<HTMLElement>('[data-row]') ?? null;
      let rowIndex = rowEl?.dataset.row !== undefined ? Number(rowEl.dataset.row) : Number.NaN;
      if (!Number.isInteger(rowIndex)) {
        const list = listRef.current;
        if (list && targetEl && list.contains(targetEl)) {
          rowIndex = Math.floor(
            (event.clientY - list.getBoundingClientRect().top) / latest.current.rowHeight,
          );
        }
      }
      const song = Number.isInteger(rowIndex) ? latest.current.songs[rowIndex] : undefined;
      if (!song?.move) return;

      // Clean up any stale drag before starting a fresh one.
      drag.current?.stop(false);

      const { pointerId, clientX: fromX, clientY: fromY } = event;
      const captureHost = event.currentTarget;
      let x = fromX;
      let y = fromY;
      let isOn = false;
      let target: ReturnType<typeof queueLanding> = null;
      let frame = 0;
      let drawnAt = 0;
      const scroller = latest.current.scrollerRef.current ?? document.documentElement;

      const measure = () => ({
        page: scroller.getBoundingClientRect(),
        list: listRef.current?.getBoundingClientRect(),
      });
      /** With where things were, and how far the page was scrolled since. */
      const draw = ({ page, list } = measure(), scrolled = 0) => {
        const { songs, rowHeight } = latest.current;
        const inPage = clamp(y, page.top, page.bottom);
        const gap = list
          ? clamp(Math.round((inPage - list.top + scrolled) / rowHeight), 0, songs.length)
          : 0;
        const isNear = x >= page.left - REACH && x <= page.right + REACH;
        target = isNear && list ? queueLanding(songs, song.key, gap) : null;
        if (lineRef.current) {
          lineRef.current.style.transform = `translateY(${gap * rowHeight}px)`;
          lineRef.current.style.opacity = target ? '1' : '0';
        }
        if (labelRef.current) {
          labelRef.current.style.transform = `translate(${x + LABEL.x}px, ${y + LABEL.y}px)`;
        }
      };

      const step = (time: number) => {
        // Everything is asked for before anything is moved.
        const places = measure();
        const { page } = places;
        const isNear = x >= page.left - REACH && x <= page.right + REACH;
        const speed = isNear ? edgeSpeed(y, page.top, page.bottom) : 0;
        const way = (speed * Math.min(40, drawnAt ? time - drawnAt : 16)) / 1000;
        const scrolled = scrollPage(scroller, Math.sign(way) * Math.ceil(Math.abs(way)));
        const isScrolling = scrolled !== 0;
        draw(places, scrolled);
        drawnAt = isScrolling ? time : 0;
        frame = isScrolling ? requestAnimationFrame(step) : 0;
      };
      const follow = () => {
        if (isOn) frame ||= requestAnimationFrame(step);
      };

      const stop = (blockClick = false) => {
        cancelAnimationFrame(frame);
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
        window.removeEventListener('pointercancel', handleCancel);
        window.removeEventListener('blur', handleBlur);
        window.removeEventListener('keydown', handleKey, true);
        window.removeEventListener('scroll', follow, true);
        drag.current = null;
        if (lineRef.current) lineRef.current.style.opacity = '0';
        if (!isOn) return;
        try {
          if (captureHost.hasPointerCapture?.(pointerId)) {
            captureHost.releasePointerCapture(pointerId);
          }
        } catch {
          // Capture may already be gone.
        }
        setDragged(null);
        if (blockClick) guardNextClick();
      };

      const handleMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return;
        if (!isTouch && (move.buttons & 1) === 0) {
          stop(isOn);
          return;
        }
        x = move.clientX;
        y = move.clientY;
        if (!isOn && Math.hypot(x - fromX, y - fromY) >= DRAG_FROM) {
          isOn = true;
          try {
            captureHost.setPointerCapture?.(pointerId);
          } catch {
            // Window listeners still track the drag if pointer capture is unavailable in WebKit.
          }
          setDragged({ key: song.key, name: song.name });
        }
        follow();
      };

      const handleUp = (up: PointerEvent) => {
        if (up.pointerId !== pointerId) return;
        if (isOn) {
          x = up.clientX;
          y = up.clientY;
          draw();
        }
        const landed = isOn ? target : null;
        const movedSong = latest.current.songs.find((item) => item.key === song.key);
        stop(isOn);
        if (landed && movedSong) latest.current.onMove?.(movedSong, landed.toIndex, landed.before);
      };

      const handleCancel = (cancel: PointerEvent) => {
        if (cancel.pointerId !== pointerId) return;
        stop(isOn);
      };

      const handleBlur = () => stop(isOn);

      const handleKey = (key: KeyboardEvent) => {
        if (key.key !== 'Escape' || !isOn) return;
        key.preventDefault();
        key.stopImmediatePropagation();
        stop(true);
      };

      drag.current = { stop, draw: () => draw() };
      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);
      window.addEventListener('pointercancel', handleCancel);
      window.addEventListener('blur', handleBlur);
      window.addEventListener('keydown', handleKey, true);
      window.addEventListener('scroll', follow, { capture: true, passive: true });
    },
    [clearClickGuard, guardNextClick],
  );

  const onDragStart = useCallback((event: ReactMouseEvent) => event.preventDefault(), []);

  return {
    dragged,
    listRef,
    lineRef,
    labelRef,
    handlers: { onPointerDown, onDragStart },
  };
}
