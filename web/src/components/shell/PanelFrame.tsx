import { useEffect, type ReactNode } from 'react';
import { isTypingTarget } from '@/lib/nowPlaying';
import { cn } from '@/lib/utils';

export interface PanelFrameProps {
  /** The panel on the left, next to the page. Phones have none. */
  left: ReactNode;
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
  return (
    <div className="edge-x relative flex min-h-0 flex-1 overflow-hidden">
      {left && (
        <aside
          aria-label="Library"
          className="contain-chrome shrink-0 border-r border-white/[0.07]"
        >
          {left}
        </aside>
      )}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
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
        <aside
          aria-label="Queue, friends and history"
          className="contain-chrome w-[236px] shrink-0 border-l border-white/[0.07]"
        >
          {right}
        </aside>
      )}
      {leftOver && (
        <PanelOver side="left" label="Library" onClose={onCloseLeft}>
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

/** A panel over the page. Escape and a press beside it put it away; the player bar stays free. */
function PanelOver({
  side,
  label,
  onClose,
  children,
}: {
  side: 'left' | 'right';
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A field, a dialog or a popover on top of the panel takes this Esc for itself.
      if (isTypingTarget(event.target)) return;
      if (document.querySelector('[role="dialog"], .bside-popover:not(.panel-over)')) return;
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
