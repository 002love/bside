import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import type { PanelRow } from '@/components/shell/leftPanel';
import {
  canMove,
  dropAt,
  scrollSpeed,
  TREE_INDENT,
  TREE_ROW_HEIGHT,
  type TreeDrop,
  type TreeMove,
} from '@/components/shell/treeMoves';
import type { LibraryEntry } from '@/types/library';

/** A press that trembles is not a drag. */
const DRAG_FROM = 5;
const OPENS_AFTER_MS = 600;
/** So far beside the panel it still counts as on it. */
const REACH = 40;

interface Grip {
  key: string;
  pointerId: number;
  fromX: number;
  fromY: number;
  x: number;
  y: number;
  hasMoved: boolean;
  frame: number;
}

export interface HeldRow {
  key: string;
  drop: TreeDrop | null;
}

export interface TreeDragOptions {
  scrollerRef: RefObject<HTMLDivElement | null>;
  rows: readonly PanelRow[];
  entries: readonly LibraryEntry[];
  isOff: boolean;
  onOpenFolder: (folderId: string) => void;
  onDrop: (row: PanelRow, move: TreeMove) => void;
}

const isSameDrop = (a: TreeDrop | null, b: TreeDrop | null): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Dragging rows with the mouse. The list holds the pointer and not the row, which is gone when it
 * is scrolled out of sight. React only hears of another place to land; the label follows without it.
 */
export function useTreeDrag(options: TreeDragOptions) {
  const [held, setHeld] = useState<HeldRow | null>(null);
  const latest = useRef(options);
  const grip = useRef<Grip | null>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const hover = useRef<{ key: string; timer: number } | null>(null);
  const isClickOfDrag = useRef(false);
  const nextFrame = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    latest.current = options;
  });

  const waitOver = useCallback((key: string | null) => {
    if (hover.current?.key === key) return;
    if (hover.current) window.clearTimeout(hover.current.timer);
    hover.current = key === null ? null : {
      key,
      timer: window.setTimeout(() => {
        const { rows, onOpenFolder } = latest.current;
        const row = rows.find((other) => other.key === key);
        if (row?.kind === 'folder') onOpenFolder(row.folderId!);
      }, OPENS_AFTER_MS),
    };
  }, []);

  const placeLabel = useCallback(() => {
    const at = grip.current;
    if (!at || !labelRef.current) return;
    labelRef.current.style.transform = `translate(${at.x + 14}px, ${at.y + 10}px)`;
  }, []);

  const letGo = useCallback(() => {
    const at = grip.current;
    grip.current = null;
    waitOver(null);
    if (!at) return;
    cancelAnimationFrame(at.frame);
    if (!at.hasMoved) return;
    setHeld(null);
    // The browser may still send a click to what is under the pointer.
    isClickOfDrag.current = true;
    window.setTimeout(() => {
      isClickOfDrag.current = false;
    });
  }, [waitOver]);

  /** What is under the pointer now, scrolled further if it is near an edge. */
  const follow = useCallback((): { row: PanelRow; drop: TreeDrop | null } | null => {
    const at = grip.current;
    const { scrollerRef, rows, entries } = latest.current;
    const scroller = scrollerRef.current;
    const row = rows.find((other) => other.key === at?.key);
    if (!at || !scroller || !row) {
      letGo();
      return null;
    }
    at.frame = 0;
    placeLabel();
    const box = scroller.getBoundingClientRect();
    const isNear = at.x > box.left - REACH && at.x < box.right + REACH;
    const speed = isNear ? scrollSpeed(at.y, box.top, box.bottom) : 0;
    const before = scroller.scrollTop;
    if (speed !== 0) scroller.scrollTop += speed;
    if (scroller.scrollTop !== before) {
      at.frame = requestAnimationFrame(() => nextFrame.current());
    }

    const y = Math.min(Math.max(at.y, box.top), box.bottom - 1) - box.top + scroller.scrollTop;
    const drop = isNear
      ? dropAt(rows, entries, row, {
          index: Math.min(Math.floor(y / TREE_ROW_HEIGHT), rows.length),
          part: (y % TREE_ROW_HEIGHT) / TREE_ROW_HEIGHT,
          pull: Math.trunc((at.x - at.fromX) / TREE_INDENT),
        })
      : null;
    waitOver(drop?.intoKey ?? null);
    setHeld((prev) =>
      prev?.key === row.key && isSameDrop(prev.drop, drop) ? prev : { key: row.key, drop },
    );
    return { row, drop };
  }, [letGo, placeLabel, waitOver]);
  useLayoutEffect(() => {
    nextFrame.current = follow;
  }, [follow]);

  const isHeld = held !== null;
  // The label is there from now on: without this it would start in a corner of the window.
  useLayoutEffect(placeLabel, [isHeld, placeLabel]);
  useEffect(() => {
    if (!isHeld) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      letGo();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', letGo);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', letGo);
    };
  }, [isHeld, letGo]);
  // Never leave a timer or a frame behind.
  useEffect(() => letGo, [letGo]);

  return {
    held,
    labelRef,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        const isDrag = event.button === 0 && !event.ctrlKey && event.pointerType === 'mouse';
        if (options.isOff || !isDrag) return;
        const { top } = event.currentTarget.getBoundingClientRect();
        const y = event.clientY - top + event.currentTarget.scrollTop;
        const row = options.rows[Math.floor(y / TREE_ROW_HEIGHT)];
        if (!row || !canMove(row)) return;
        const { pointerId, clientX: fromX, clientY: fromY } = event;
        const place = { fromX, fromY, x: fromX, y: fromY };
        grip.current = { key: row.key, pointerId, ...place, hasMoved: false, frame: 0 };
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const at = grip.current;
        if (!at) return;
        // It was let go somewhere else.
        if ((event.buttons & 1) === 0) {
          letGo();
          return;
        }
        at.x = event.clientX;
        at.y = event.clientY;
        if (!at.hasMoved) {
          if (Math.hypot(at.x - at.fromX, at.y - at.fromY) < DRAG_FROM) return;
          at.hasMoved = true;
          event.currentTarget.setPointerCapture(at.pointerId);
        }
        at.frame ||= requestAnimationFrame(follow);
      },
      onPointerUp: () => {
        const landed = grip.current?.hasMoved ? follow() : null;
        letGo();
        if (landed?.drop) options.onDrop(landed.row, landed.drop.move);
      },
      onPointerCancel: letGo,
      onLostPointerCapture: letGo,
      // The browser would drag the picture of the cover instead.
      onDragStart: (event: MouseEvent) => event.preventDefault(),
      onClickCapture: (event: MouseEvent) => {
        if (isClickOfDrag.current) event.stopPropagation();
      },
    },
  };
}
