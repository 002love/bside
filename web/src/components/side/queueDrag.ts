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
import { edgeSpeed } from '@/components/library/songDrag';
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
  addedListRef: RefObject<HTMLOListElement | null>;
  nextListRef: RefObject<HTMLOListElement | null>;
  addedLineRef: RefObject<HTMLDivElement | null>;
  nextLineRef: RefObject<HTMLDivElement | null>;
  labelRef: RefObject<HTMLDivElement | null>;
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onDragStart: (event: ReactMouseEvent) => void;
  };
}

interface Options {
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** How many leading songs of `songs` are in the `Added by hand` / Jam list. */
  addedCount: number;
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
export function useQueueDrag({ scrollerRef, addedCount, songs, rowHeight, onMove }: Options): QueueDrag {
  const addedListRef = useRef<HTMLOListElement>(null);
  const nextListRef = useRef<HTMLOListElement>(null);
  const addedLineRef = useRef<HTMLDivElement>(null);
  const nextLineRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<DraggedQueueSong | null>(null);

  const latest = useRef({ scrollerRef, addedCount, songs, rowHeight, onMove });
  useLayoutEffect(() => {
    latest.current = { scrollerRef, addedCount, songs, rowHeight, onMove };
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
  }, [dragged, songs, addedCount]);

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
        const addedList = addedListRef.current;
        const nextList = nextListRef.current;
        if (addedList && targetEl && addedList.contains(targetEl)) {
          rowIndex = Math.floor(
            (event.clientY - addedList.getBoundingClientRect().top) / latest.current.rowHeight,
          );
        } else if (nextList && targetEl && nextList.contains(targetEl)) {
          rowIndex =
            latest.current.addedCount +
            Math.floor(
              (event.clientY - nextList.getBoundingClientRect().top) / latest.current.rowHeight,
            );
        }
      }
      const song = Number.isInteger(rowIndex) ? latest.current.songs[rowIndex] : undefined;
      if (!song?.move) return;

      // Clean up any stale drag before starting a fresh one.
      drag.current?.stop(false);

      const { pointerId, clientX: fromX, clientY: fromY } = event;
      const captureHost = event.currentTarget;
      let activeSong = song;
      let x = fromX;
      let y = fromY;
      let isOn = false;
      let target: ReturnType<typeof queueLanding> = null;
      let frame = 0;
      let drawnAt = 0;
      const scroller = latest.current.scrollerRef.current ?? document.documentElement;

      const hideLines = () => {
        if (addedLineRef.current) addedLineRef.current.style.opacity = '0';
        if (nextLineRef.current) nextLineRef.current.style.opacity = '0';
      };

      const resolveActiveSong = (list: readonly QueuedSong[]): QueuedSong | null => {
        const byKey = list.find((item) => item.key === activeSong.key);
        if (byKey) {
          activeSong = byKey;
          return byKey;
        }
        // If Spotify/demo assigns a real `queue_id` mid-drag, `key` changes from `${uri} 0` to `q:${id}`.
        const byUri = list.find((item) => item.uri === activeSong.uri && item.move !== null);
        if (byUri) {
          activeSong = byUri;
          setDragged((prev) =>
            prev && prev.key !== byUri.key ? { key: byUri.key, name: byUri.name } : prev,
          );
          return byUri;
        }
        return null;
      };

      const draw = () => {
        const { songs, addedCount, rowHeight } = latest.current;
        const currentSong = resolveActiveSong(songs);
        const nextCount = Math.max(0, songs.length - addedCount);
        const page = scroller.getBoundingClientRect();
        const inPage = clamp(y, page.top, page.bottom);
        const addedRect = addedCount > 0 ? addedListRef.current?.getBoundingClientRect() : null;
        const nextRect = nextCount > 0 ? nextListRef.current?.getBoundingClientRect() : null;

        let section: 'added' | 'next' | null = null;
        let localGap = 0;
        let unifiedGap = 0;

        if (addedRect && nextRect) {
          const mid = (addedRect.bottom + nextRect.top) / 2;
          if (inPage <= mid) {
            section = 'added';
            localGap = clamp(Math.round((inPage - addedRect.top) / rowHeight), 0, addedCount);
            unifiedGap = localGap;
          } else {
            section = 'next';
            localGap = clamp(Math.round((inPage - nextRect.top) / rowHeight), 0, nextCount);
            unifiedGap = addedCount + localGap;
          }
        } else if (addedRect) {
          section = 'added';
          localGap = clamp(Math.round((inPage - addedRect.top) / rowHeight), 0, addedCount);
          unifiedGap = localGap;
        } else if (nextRect) {
          section = 'next';
          localGap = clamp(Math.round((inPage - nextRect.top) / rowHeight), 0, nextCount);
          unifiedGap = addedCount + localGap;
        }

        const isNear = x >= page.left - REACH && x <= page.right + REACH;
        target = isNear && section && currentSong ? queueLanding(songs, currentSong.key, unifiedGap) : null;

        // Visually keep an `Added by hand` song targeting the end of `Added by hand` inside its own list.
        if (target && currentSong && section === 'next' && localGap === 0 && addedRect) {
          const fromIdx = songs.findIndex((item) => item.key === currentSong.key);
          if (fromIdx >= 0 && fromIdx < addedCount) {
            section = 'added';
            localGap = addedCount;
          }
        }

        if (addedLineRef.current) {
          if (target && section === 'added') {
            addedLineRef.current.style.transform = `translateY(${localGap * rowHeight}px)`;
            addedLineRef.current.style.opacity = '1';
          } else {
            addedLineRef.current.style.opacity = '0';
          }
        }
        if (nextLineRef.current) {
          if (target && section === 'next') {
            nextLineRef.current.style.transform = `translateY(${localGap * rowHeight}px)`;
            nextLineRef.current.style.opacity = '1';
          } else {
            nextLineRef.current.style.opacity = '0';
          }
        }
        if (labelRef.current) {
          labelRef.current.style.transform = `translate(${x + LABEL.x}px, ${y + LABEL.y}px)`;
        }
      };

      const step = (time: number) => {
        const page = scroller.getBoundingClientRect();
        const isNear = x >= page.left - REACH && x <= page.right + REACH;
        const speed = isNear ? edgeSpeed(y, page.top, page.bottom) : 0;
        const way = (speed * Math.min(40, drawnAt ? time - drawnAt : 16)) / 1000;
        const before = scroller.scrollTop;
        if (way !== 0) scroller.scrollTop += Math.sign(way) * Math.ceil(Math.abs(way));
        const isScrolling = scroller.scrollTop !== before;
        draw();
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
        hideLines();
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
        const movedSong = activeSong;
        stop(isOn);
        if (landed) latest.current.onMove?.(movedSong, landed.toIndex, landed.before);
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

      drag.current = { stop, draw };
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
    addedListRef,
    nextListRef,
    addedLineRef,
    nextLineRef,
    labelRef,
    handlers: { onPointerDown, onDragStart },
  };
}
