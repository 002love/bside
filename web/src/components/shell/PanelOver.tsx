import { useEffect, type ReactNode } from 'react';
import type { PanelSide } from '@/components/shell/panelWidth';
import { isTypingTarget } from '@/lib/nowPlaying';
import { cn } from '@/lib/utils';

/** The fullscreen player is a dialog as well, but lies below the panel. */
const ON_TOP_OF_PANEL =
  '[role="dialog"]:not(.lyrics-fullscreen), [role="menu"], .bside-popover:not(.panel-over)';

/** A panel over the page. Escape and a press beside it put it away; the player bar stays free. */
export function PanelOver({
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
