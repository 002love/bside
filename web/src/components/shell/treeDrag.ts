import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { scrollPage } from '@/components/library/songDrag';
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
  /** Which vertical drop slot the pointer is currently on, so diagonal drags do not jump depth. */
  slotKey: string | null;
  anchorX: number;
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

function slotKeyOf(rows: readonly PanelRow[], held: PanelRow, index: number, part: number): string {
  const over = rows[index];
  if (over && `${over.key}/`.startsWith(`${held.key}/`)) return 'self';
  if (over?.folderId !== null && over !== undefined && part >= 0.25 && part < 0.75) {
    return `into:${over.key}`;
  }
  return `gap:${index}:${part < 0.5 ? 0 : 1}`;
}

/**
 * Dragging rows with the mouse. Window listeners track the pointer from press to release so fast
 * drags or WebKit pointer-capture quirks cannot drop or freeze a drag, while React only hears of
 * drop-target changes.
 */
export function useTreeDrag(options: TreeDragOptions) {
  const [held, setHeld] = useState<HeldRow | null>(null);
  const latest = useRef(options);
  const grip = useRef<Grip | null>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const hover = useRef<{ key: string; timer: number } | null>(null);
  const suppressClick = useRef<(() => void) | null>(null);
  const detachListeners = useRef<(() => void) | null>(null);
  const nextFrame = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    latest.current = options;
  });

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
    window.addEventListener('click', stopClick, true);
    const timer = window.setTimeout(clearClickGuard, 400);
    suppressClick.current = () => {
      window.clearTimeout(timer);
      window.removeEventListener('click', stopClick, true);
    };
  }, [clearClickGuard]);

  const waitOver = useCallback((key: string | null) => {
    if (hover.current?.key === key) return;
    if (hover.current) window.clearTimeout(hover.current.timer);
    hover.current =
      key === null
        ? null
        : {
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

  const letGo = useCallback(
    (blockClick = false) => {
      const at = grip.current;
      grip.current = null;
      detachListeners.current?.();
      detachListeners.current = null;
      waitOver(null);
      if (!at) return;
      cancelAnimationFrame(at.frame);
      const scroller = latest.current.scrollerRef.current;
      if (scroller) {
        try {
          if (scroller.hasPointerCapture?.(at.pointerId)) {
            scroller.releasePointerCapture(at.pointerId);
          }
        } catch {
          // Capture may already be gone.
        }
      }
      if (!at.hasMoved) return;
      setHeld(null);
      if (blockClick) guardNextClick();
    },
    [guardNextClick, waitOver],
  );

  /** What is under the pointer now, scrolled further if it is near an edge. */
  const follow = useCallback((): { row: PanelRow; drop: TreeDrop | null } | null => {
    const at = grip.current;
    const { scrollerRef, rows, entries } = latest.current;
    const scroller = scrollerRef.current;
    const row = rows.find((other) => other.key === at?.key);
    if (!at || !scroller || !row) {
      letGo(false);
      return null;
    }
    at.frame = 0;
    // Everything is asked for before anything is moved.
    const box = scroller.getBoundingClientRect();
    const before = scroller.scrollTop;
    const isNear = at.x > box.left - REACH && at.x < box.right + REACH;
    const speed = isNear ? scrollSpeed(at.y, box.top, box.bottom) : 0;
    const scrolled = scrollPage(scroller, speed);
    if (scrolled !== 0) at.frame = requestAnimationFrame(() => nextFrame.current());
    placeLabel();

    const y = Math.min(Math.max(at.y, box.top), box.bottom - 1) - box.top + before + scrolled;
    const index = Math.min(Math.floor(y / TREE_ROW_HEIGHT), rows.length);
    const part = (y % TREE_ROW_HEIGHT) / TREE_ROW_HEIGHT;
    const slotKey = isNear ? slotKeyOf(rows, row, index, part) : null;
    if (slotKey !== at.slotKey) {
      if (!(at.slotKey === null && slotKey === 'self')) {
        at.anchorX = at.x;
      }
      at.slotKey = slotKey;
    }
    const pull = Math.trunc((at.x - at.anchorX) / TREE_INDENT);
    const drop = isNear ? dropAt(rows, entries, row, { index, part, pull }) : null;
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
  // Position the portal label immediately when it mounts.
  useLayoutEffect(placeLabel, [isHeld, placeLabel]);
  // Recompute the drop target if rows change mid-drag (e.g. a hovered folder opens).
  useLayoutEffect(() => {
    if (grip.current?.hasMoved) follow();
  }, [options.rows, follow]);

  // Never leave a timer, listener or animation frame behind.
  useEffect(
    () => () => {
      letGo(false);
      clearClickGuard();
    },
    [letGo, clearClickGuard],
  );

  return {
    held,
    labelRef,
    handlers: {
      onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
        clearClickGuard();
        const isDrag = event.button === 0 && !event.ctrlKey && event.pointerType !== 'touch';
        if (options.isOff || !isDrag) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('[data-tree-toggle], [data-tree-play]')) return;
        const itemEl = target?.closest<HTMLElement>('[role="treeitem"]') ?? null;
        if (!itemEl) return;

        const rowByKey = itemEl.dataset.rowKey
          ? options.rows.find((other) => other.key === itemEl.dataset.rowKey)
          : undefined;
        const { top } = event.currentTarget.getBoundingClientRect();
        const y = event.clientY - top + event.currentTarget.scrollTop;
        const row = rowByKey ?? options.rows[Math.floor(y / TREE_ROW_HEIGHT)];
        if (!row || !canMove(row)) return;

        // Clean up any stale grip before starting a fresh one.
        letGo(false);
        const scroller = event.currentTarget;
        const { pointerId, clientX: fromX, clientY: fromY } = event;
        grip.current = {
          key: row.key,
          pointerId,
          fromX,
          fromY,
          x: fromX,
          y: fromY,
          slotKey: null,
          anchorX: fromX,
          hasMoved: false,
          frame: 0,
        };

        const handleMove = (move: PointerEvent) => {
          const at = grip.current;
          if (!at || move.pointerId !== at.pointerId) return;
          if ((move.buttons & 1) === 0) {
            letGo(true);
            return;
          }
          at.x = move.clientX;
          at.y = move.clientY;
          if (!at.hasMoved) {
            if (Math.hypot(at.x - at.fromX, at.y - at.fromY) < DRAG_FROM) return;
            at.hasMoved = true;
            try {
              scroller.setPointerCapture(at.pointerId);
            } catch {
              // Window listeners still track the drag if pointer capture is unavailable.
            }
          }
          // The label goes along in that frame, after everything has been measured.
          at.frame ||= requestAnimationFrame(() => nextFrame.current());
        };

        const handleUp = (up: PointerEvent) => {
          const at = grip.current;
          if (!at || up.pointerId !== at.pointerId) return;
          let landed: { row: PanelRow; drop: TreeDrop | null } | null = null;
          if (at.hasMoved) {
            at.x = up.clientX;
            at.y = up.clientY;
            landed = follow();
          }
          letGo(at.hasMoved);
          if (landed?.drop) latest.current.onDrop(landed.row, landed.drop.move);
        };

        const handleCancel = (cancel: PointerEvent) => {
          const at = grip.current;
          if (!at || cancel.pointerId !== at.pointerId) return;
          letGo(at.hasMoved);
        };

        const handleBlur = () => letGo(true);

        const handleKeyDown = (keyEvent: KeyboardEvent) => {
          if (keyEvent.key !== 'Escape' || !grip.current?.hasMoved) return;
          keyEvent.preventDefault();
          keyEvent.stopImmediatePropagation();
          letGo(true);
        };

        const handleScroll = () => {
          const at = grip.current;
          if (at?.hasMoved) at.frame ||= requestAnimationFrame(() => nextFrame.current());
        };

        window.addEventListener('pointermove', handleMove);
        window.addEventListener('pointerup', handleUp);
        window.addEventListener('pointercancel', handleCancel);
        window.addEventListener('blur', handleBlur);
        window.addEventListener('keydown', handleKeyDown, true);
        scroller.addEventListener('scroll', handleScroll, { passive: true });
        detachListeners.current = () => {
          window.removeEventListener('pointermove', handleMove);
          window.removeEventListener('pointerup', handleUp);
          window.removeEventListener('pointercancel', handleCancel);
          window.removeEventListener('blur', handleBlur);
          window.removeEventListener('keydown', handleKeyDown, true);
          scroller.removeEventListener('scroll', handleScroll);
        };
      },
      // The browser would drag the picture of the cover instead.
      onDragStart: (event: MouseEvent) => event.preventDefault(),
    },
  };
}
