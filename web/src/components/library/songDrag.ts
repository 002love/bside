import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { landing } from '@/components/library/songEdits';
import type { Song } from '@/types/library';

/** A press that trembles is not a drag. */
const DRAG_FROM = 5;
/** So close to its upper and lower edge the page scrolls, faster and faster. */
const EDGE = 80;
const SLOWEST = 120;
const FASTEST = 1500;
/** Where the name is, seen from the pointer. */
const LABEL = { x: 14, y: 16 };

export interface DraggedRow {
  rowId: string;
  name: string;
}

export interface SongDrag {
  /** What is being dragged. */
  dragged: DraggedRow | null;
  /** For the box that holds the rows and nothing else. */
  rowsRef: RefObject<HTMLDivElement | null>;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  /** Shows where the row lands. In the box with the rows. */
  lineRef: RefObject<HTMLDivElement | null>;
  /** Follows the pointer. Fixed to the window. */
  labelRef: RefObject<HTMLDivElement | null>;
}

interface Options {
  songs: readonly (Song | null)[];
  rowHeight: number;
  /** Without it nothing can be dragged. */
  onMove?: (rowId: string, beforeRowId: string | null) => void;
}

/** How far to scroll in a second. */
export function edgeSpeed(y: number, top: number, bottom: number): number {
  const above = top + EDGE - y;
  const below = y - (bottom - EDGE);
  const depth = Math.min(1, Math.max(above, below) / EDGE);
  if (depth <= 0) return 0;
  return (above > below ? -1 : 1) * (SLOWEST + (FASTEST - SLOWEST) * depth * depth);
}

function scrollerOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/auto|scroll/.test(window.getComputedStyle(node).overflowY)) return node;
  }
  return document.documentElement;
}

/**
 * Rows of equal height that are dragged with the mouse. While that goes on only the line and the
 * name move, straight on their elements; React hears of the start and the end.
 */
export function useSongDrag({ songs, rowHeight, onMove }: Options): SongDrag {
  const rowsRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<DraggedRow | null>(null);

  const latest = useRef({ songs, rowHeight, onMove });
  useLayoutEffect(() => {
    latest.current = { songs, rowHeight, onMove };
  });
  const drag = useRef<{ stop: () => void; draw: () => void } | null>(null);
  useEffect(() => () => drag.current?.stop(), []);
  // The line and the name are there now, but nobody has told them where to be.
  useLayoutEffect(() => {
    if (dragged) drag.current?.draw();
  }, [dragged, songs]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const rows = rowsRef.current;
    // A finger scrolls, and with Ctrl a press on a Mac opens the menu.
    if (event.button !== 0 || event.ctrlKey || event.pointerType === 'touch') return;
    if (!rows || !latest.current.onMove || drag.current) return;
    if (event.target instanceof Element && event.target.closest('button, a')) return;
    const row = Math.floor(
      (event.clientY - rows.getBoundingClientRect().top) / latest.current.rowHeight,
    );
    const song = latest.current.songs[row];
    const rowId = song?.row_id;
    if (!rowId) return;

    const { pointerId, clientX: fromX, clientY: fromY } = event;
    let x = fromX;
    let y = fromY;
    let isOn = false;
    let target: ReturnType<typeof landing> = null;
    let frame = 0;
    let drawnAt = 0;
    const scroller = scrollerOf(rows);

    const draw = () => {
      const { songs, rowHeight } = latest.current;
      const page = scroller.getBoundingClientRect();
      const inPage = Math.min(page.bottom, Math.max(page.top, y));
      const gap = Math.round((inPage - rows.getBoundingClientRect().top) / rowHeight);
      const place = Math.min(songs.length, Math.max(0, gap));
      target = x >= page.left && x <= page.right ? landing(songs, rowId, place) : null;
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
      // Whole pixels, or a slow start would not move at all.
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
      rows.removeEventListener('lostpointercapture', stop);
      drag.current = null;
      if (!isOn) return;
      if (rows.hasPointerCapture(pointerId)) rows.releasePointerCapture(pointerId);
      setDragged(null);
    };
    const handleMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      // It was let go of where nobody could see it.
      if (move.buttons === 0) return stop();
      x = move.clientX;
      y = move.clientY;
      if (!isOn && Math.hypot(x - fromX, y - fromY) >= DRAG_FROM) {
        isOn = true;
        // The rows below the pointer stay dark, and no click comes at the end.
        rows.setPointerCapture(pointerId);
        rows.addEventListener('lostpointercapture', stop);
        setDragged({ rowId, name: song.name || 'This song is gone' });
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
      if (landed) latest.current.onMove?.(rowId, landed.before);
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

  return { dragged, rowsRef, onPointerDown, lineRef, labelRef };
}
