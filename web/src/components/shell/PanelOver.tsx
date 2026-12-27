import type { ReactNode } from 'react';
import type { PanelSide } from '@/components/shell/panelWidth';
import { usePanelEscape } from '@/components/shell/usePanelEscape';
import { cn } from '@/lib/utils';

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
  usePanelEscape(onClose);

  return (
    <>
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 z-[46]" />
      <aside
        aria-label={label}
        style={{ width }}
        className={cn(
          // To the lyrics it is a popover: they leave Esc to it.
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
