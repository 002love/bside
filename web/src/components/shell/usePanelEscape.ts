import { useEffect } from 'react';
import { isTypingTarget } from '@/lib/nowPlaying';
import { whatIsOnTop } from '@/lib/onTop';

/** Escape puts a panel away while it is there, before whatever is below it. */
export function usePanelEscape(onClose: () => void) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A field, a dialog or a popover on top of the panel takes this Esc for itself.
      if (isTypingTarget(event.target)) return;
      if (whatIsOnTop()) return;
      event.preventDefault();
      // The panel is gone before the next one is asked, and that would then go away as well.
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);
}
