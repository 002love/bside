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
  listRef: RefObject<HTMLOListElement | null>;
  lineRef: RefObject<HTMLDivElement | null>;
  labelRef: RefObject<HTMLDivElement | null>;
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLOListElement>) => void;
    onDragStart: (event: ReactMouseEvent) => void;
    onClickCapture: (event: ReactMouseEvent) => void;
  };
}

interface Options {
  scrollerRef: RefObject<HTMLDivElement | null>;
  songs: readonly QueuedSong[];
  rowHeight: number;
  /** Without it nothing can be dragged. */
  onMove?: (song: QueuedSong, before: QueuedSong | null) => void;
}

/**
 * Where a queued song lands in `gap`, which is the place above the row with that index.
 * Null when it would stay in the same place or cannot be moved.
 */
export function queueLanding(
  songs: readonly QueuedSong[],
  key: string,
  gap: number,
): { before: QueuedSong | null } | null {
  const from = songs.findIndex((song) => song.key === key);
  if (from < 0 || !songs[from].move) return null;
  if (gap < 0 || gap > songs.length || gap === from || gap === from + 1) return null;
  if (gap === songs.length) return { before: null };
  const before = songs[gap];
  return before?.move ? { before } : null;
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

/**
 * Dragging queued songs with the mouse. Only the line and the name move while dragging; React
 * hears of the start and the end, and a drop never clicks the row underneath.
 */
export function useQueueDrag({ scrollerRef, songs, rowHeight, onMove }: Options): QueueDrag {
  const listRef = useRef<HTMLOListElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<DraggedQueueSong | null>(null);
  const isClickOfDrag = useRef(false);

  const latest = useRef({ scrollerRef, songs, rowHeight, onMove });
  useLayoutEffect(() => {
    latest.current = { scrollerRef, songs, rowHeight, onMove };
  });
  const drag = useRef<{ stop: () => void; draw: () => void } | null>(null);
  useEffect(() => () => drag.current?.stop(), []);
  useLayoutEffect(() => {
    if (dragged) drag.current?.draw();
  }, [dragged, songs]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLOListElement>) => {
    const list = listRef.current;
    // A finger scrolls, and with Ctrl a press on a Mac opens the menu.
    if (event.button !== 0 || event.ctrlKey || event.pointerType === 'touch') return;
    if (!list || !latest.current.onMove || drag.current) return;
    if (event.target instanceof Element && event.target.closest('button:not([data-row-play]), a')) {
      return;
    }
    const row = Math.floor(
      (event.clientY - list.getBoundingClientRect().top) / latest.current.rowHeight,
    );
    const song = latest.current.songs[row];
    if (!song?.move) return;

    const { pointerId, clientX: fromX, clientY: fromY } = event;
    let x = fromX;
    let y = fromY;
    let isOn = false;
    let target: ReturnType<typeof queueLanding> = null;
    let frame = 0;
    let drawnAt = 0;
    const scroller = latest.current.scrollerRef.current ?? document.documentElement;

    const draw = () => {
      const { songs, rowHeight } = latest.current;
      const page = scroller.getBoundingClientRect();
      const inPage = Math.min(page.bottom, Math.max(page.top, y));
      const gap = Math.round((inPage - list.getBoundingClientRect().top) / rowHeight);
      const place = Math.min(songs.length, Math.max(0, gap));
      const isNear = x >= page.left - REACH && x <= page.right + REACH;
      target = isNear ? queueLanding(songs, song.key, place) : null;
      if (lineRef.current) {
        lineRef.current.style.transform = `translateY(${place * rowHeight}px)`;
        lineRef.current.style.opacity = target ? '1' : '0';
      }
      if (labelRef.current) {
        labelRef.current.style.transform = `translate(${x + LABEL.x}px, ${y + LABEL.y}px)`;
      }
    };
    const step = (time: number) => {
      const page = scroller.getBoundingClientRect();
      const speed = edgeSpeed(y, page.top, page.bottom);
      const way = (speed * Math.min(40, drawnAt ? time - drawnAt : 16)) / 1000;
      const before = scroller.scrollTop;
      scroller.scrollTop += Math.sign(way) * Math.ceil(Math.abs(way));
      const isScrolling = scroller.scrollTop !== before;
      draw();
      drawnAt = isScrolling ? time : 0;
      frame = isScrolling ? requestAnimationFrame(step) : 0;
    };
    const follow = () => {
      if (isOn) frame ||= requestAnimationFrame(step);
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
      window.removeEventListener('keydown', handleKey, true);
      window.removeEventListener('scroll', follow, true);
      list.removeEventListener('lostpointercapture', stop);
      drag.current = null;
      if (!isOn) return;
      if (list.hasPointerCapture?.(pointerId)) list.releasePointerCapture(pointerId);
      setDragged(null);
      // The browser may still send a click to the row's play button.
      isClickOfDrag.current = true;
      window.setTimeout(() => {
        isClickOfDrag.current = false;
      });
    };
    const handleMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      if (move.buttons === 0) return stop();
      x = move.clientX;
      y = move.clientY;
      if (!isOn && Math.hypot(x - fromX, y - fromY) >= DRAG_FROM) {
        isOn = true;
        list.setPointerCapture?.(pointerId);
        list.addEventListener('lostpointercapture', stop);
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
      stop();
      if (landed) latest.current.onMove?.(song, landed.before);
    };
    const handleKey = (key: KeyboardEvent) => {
      if (key.key !== 'Escape' || !isOn) return;
      key.preventDefault();
      key.stopPropagation();
      stop();
    };

    drag.current = { stop, draw };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    window.addEventListener('keydown', handleKey, true);
    window.addEventListener('scroll', follow, { capture: true, passive: true });
  }, []);

  const onDragStart = useCallback((event: ReactMouseEvent) => event.preventDefault(), []);
  const onClickCapture = useCallback((event: ReactMouseEvent) => {
    if (isClickOfDrag.current) event.stopPropagation();
  }, []);

  return {
    dragged,
    listRef,
    lineRef,
    labelRef,
    handlers: { onPointerDown, onDragStart, onClickCapture },
  };
}
