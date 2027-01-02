import { useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { isSettingsShortcut } from '@/lib/settingsUi';

/**
 * Counts as a dialog for the page's shortcuts while the file is on its way. Leave focus on
 * the opener so the real dialog can give it back. Escape or a press outside cancels the request.
 */
export function PendingEdit({ onCancel }: { onCancel: () => void }) {
  useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      // The focused button underneath must not take another press.
      if (!['Escape', 'Tab', 'Enter', ' '].includes(event.key) && !isSettingsShortcut(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onCancel]);

  return createPortal(
    <div
      role="dialog"
      aria-busy="true"
      aria-label="Loading"
      className="pointer-events-auto fixed inset-0 z-[102]"
      onPointerDown={(event) => event.preventDefault()}
      onClick={onCancel}
    />,
    document.body,
  );
}
