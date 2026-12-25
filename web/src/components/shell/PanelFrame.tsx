import { useEffect, useRef, type ReactNode } from 'react';
import { PanelEdge } from '@/components/shell/PanelEdge';
import {
  LEFT_WIDTH,
  PAGE_MIN_WIDTH,
  RIGHT_WIDTH,
  STRIP_WIDTH,
  leftFromDrag,
  type PanelSide,
  usePanelWidth,
  widthFromKey,
  widthWithin,
} from '@/components/shell/panelWidth';
import { isTypingTarget } from '@/lib/nowPlaying';
import { cn } from '@/lib/utils';

export interface PanelFrameProps {
  /** The panel on the left, next to the page. Phones have none. */
  left: ReactNode;
  /** It is only a strip of covers and icons. */
  isLeftStrip: boolean;
  /** Its edge was pulled to where it becomes a strip, or out of it. Left out where only that has room. */
  onLeftStripChange?: (isStrip: boolean) => void;
  /** The whole left panel over the page, where there is only room for a strip next to it. */
  leftOver: ReactNode;
  onCloseLeft: () => void;
  /** The panel on the right, next to the page. */
  right: ReactNode;
  /** The same over the page, or over the fullscreen player. */
  rightOver: ReactNode;
  onCloseRight: () => void;
  /** Above the page: the bar of a phone, the search field. */
  top: ReactNode;
  /** The page itself, with the title of its section. */
  page: ReactNode;
  /** The page can ask for its own width with `@container/page`. */
  isContainer: boolean;
  /** Lies over the page and what is above it, like the lyrics. Nothing below can be reached then. */
  cover: ReactNode;
}

/**
 * Puts the parts of the app into the window: a panel on each side and the page in between. The parts
 * do not know where they are, so that another frame can put them somewhere else.
 */
export function PanelFrame({
  left,
  isLeftStrip,
  onLeftStripChange,
  leftOver,
  onCloseLeft,
  right,
  rightOver,
  onCloseRight,
  top,
  page,
  isContainer,
  cover,
}: PanelFrameProps) {
  const [leftWidth, setLeftWidth] = usePanelWidth(LEFT_WIDTH);
  const [rightWidth, setRightWidth] = usePanelWidth(RIGHT_WIDTH);
  const frameRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  /** The width under the pointer. While an edge is held it is only on the element, not in React. */
  const draggedRef = useRef<number | null>(null);

  const pullLeft = (wanted: number) => {
    const { isStrip, width } = leftFromDrag(wanted);
    draggedRef.current = isStrip ? null : width;
    if (isStrip !== isLeftStrip) {
      // The one time a drag needs React. It opens at the pointer, not at the width of before.
      if (!isStrip) setLeftWidth(width);
      onLeftStripChange?.(isStrip);
    } else if (!isStrip) {
      leftRef.current!.style.width = `${width}px`;
    }
  };
  const pullRight = (wanted: number) => {
    const room = frameRef.current!.offsetWidth - leftRef.current!.offsetWidth - PAGE_MIN_WIDTH;
    draggedRef.current = widthWithin(RIGHT_WIDTH, wanted, room);
    rightRef.current!.style.width = `${draggedRef.current}px`;
  };
  const keepDragged = (setWidth: (width: number) => void) => {
    if (draggedRef.current !== null) setWidth(draggedRef.current);
    draggedRef.current = null;
  };
  const handleLeftKey = (key: string) => {
    const wanted = widthFromKey('left', leftWidth, key);
    if (wanted === null) return false;
    if (isLeftStrip) {
      if (wanted > leftWidth) onLeftStripChange?.(false);
    } else if (wanted < leftWidth && leftWidth === LEFT_WIDTH.min) {
      onLeftStripChange?.(true);
    } else {
      setLeftWidth(widthWithin(LEFT_WIDTH, wanted));
    }
    return true;
  };
  const handleRightKey = (key: string) => {
    const wanted = widthFromKey('right', rightRef.current!.offsetWidth, key);
    if (wanted === null) return false;
    pullRight(wanted);
    keepDragged(setRightWidth);
    return true;
  };
  const resetLeft = () => {
    setLeftWidth(LEFT_WIDTH.usual);
    onLeftStripChange?.(false);
  };

  return (
    <div ref={frameRef} className="edge-x relative flex min-h-0 flex-1 overflow-hidden">
      {left && (
        <aside
          ref={leftRef}
          aria-label="Library"
          style={{ width: isLeftStrip ? STRIP_WIDTH : leftWidth }}
          className="contain-chrome shrink-0 border-r border-white/[0.07]"
        >
          {left}
        </aside>
      )}
      {left && onLeftStripChange && (
        <PanelEdge
          side="left"
          label="Width of the library"
          width={isLeftStrip ? STRIP_WIDTH : leftWidth}
          min={STRIP_WIDTH}
          max={LEFT_WIDTH.max}
          measure={() => leftRef.current!.offsetWidth}
          onDrag={pullLeft}
          onDragEnd={() => keepDragged(setLeftWidth)}
          onKey={handleLeftKey}
          onReset={resetLeft}
        />
      )}
      {/* With no room for all three it is the right panel that gives way, down to its smallest. */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] lg:min-w-[480px]">
        <div inert={Boolean(cover)} className="flex min-h-0 w-full flex-1 flex-col">
          {top}
          <main
            className={cn(
              'flex min-h-0 w-full flex-1 flex-col overflow-hidden',
              isContainer && '@container/page',
            )}
          >
            {page}
          </main>
        </div>
        {cover}
      </div>
      {right && (
        <>
          <PanelEdge
            side="right"
            label="Width of the queue"
            width={rightWidth}
            min={RIGHT_WIDTH.min}
            max={RIGHT_WIDTH.max}
            measure={() => rightRef.current!.offsetWidth}
            onDrag={pullRight}
            onDragEnd={() => keepDragged(setRightWidth)}
            onKey={handleRightKey}
            onReset={() => setRightWidth(RIGHT_WIDTH.usual)}
          />
          <aside
            ref={rightRef}
            aria-label="Queue, friends and history"
            style={{ width: rightWidth, minWidth: RIGHT_WIDTH.min }}
            className="contain-chrome border-l border-white/[0.07]"
          >
            {right}
          </aside>
        </>
      )}
      {leftOver && (
        <PanelOver side="left" label="Library" width={leftWidth} onClose={onCloseLeft}>
          {leftOver}
        </PanelOver>
      )}
      {rightOver && (
        <PanelOver side="right" label="Queue, friends and history" onClose={onCloseRight}>
          {rightOver}
        </PanelOver>
      )}
    </div>
  );
}

/** The fullscreen player is a dialog as well, but lies below the panel. */
const ON_TOP_OF_PANEL =
  '[role="dialog"]:not(.lyrics-fullscreen), [role="menu"], .bside-popover:not(.panel-over)';

/** A panel over the page. Escape and a press beside it put it away; the player bar stays free. */
function PanelOver({
  side,
  label,
  width,
  onClose,
  children,
}: {
  side: PanelSide;
  label: string;
  width?: number;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A field, a dialog or a popover on top of the panel takes this Esc for itself.
      if (isTypingTarget(event.target)) return;
      if (document.querySelector(ON_TOP_OF_PANEL)) return;
      event.preventDefault();
      // The panel is gone before the next one is asked, and that would then go away as well.
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  return (
    <>
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 z-[46]" />
      <aside
        aria-label={label}
        style={{ width }}
        className={cn(
          // To the lyrics and the fullscreen player it is a popover: they leave Esc to it.
          'bside-popover panel-over absolute inset-y-0 z-[47] overflow-hidden',
          side === 'left'
            ? 'panel-over-left left-0'
            : 'panel-over-right right-0 w-[236px] max-sm:w-[min(320px,86vw)]',
        )}
      >
        {children}
      </aside>
    </>
  );
}
