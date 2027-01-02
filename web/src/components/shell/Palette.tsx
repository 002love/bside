import { createElement, useState } from 'react';
import { Search, X } from 'lucide-react';
import { commandPalette } from '@/components/shell/laterParts';
import {
  PALETTE_BEHIND,
  PALETTE_BOX,
  PALETTE_BUTTON,
  PALETTE_HINT,
  PALETTE_INPUT,
  PALETTE_SIGN,
  PALETTE_TOP,
} from '@/components/shell/paletteLook';
import type { PaletteActions } from '@/components/shell/paletteCommands';

/**
 * The command palette. Its file comes after the start, so whoever is faster gets the field first,
 * and then the rest with everything typed so far.
 */
export function Palette({ onClose, ...actions }: PaletteActions & { onClose: () => void }) {
  const CommandPalette = commandPalette.use(true);
  const [typed, setTyped] = useState('');
  const [focusBefore] = useState(() => document.activeElement);
  if (CommandPalette) {
    return createElement(CommandPalette, { ...actions, onClose, typedBefore: typed, focusBefore });
  }

  const close = () => {
    onClose();
    if (focusBefore instanceof HTMLElement) focusBefore.focus({ preventScroll: true });
  };
  return (
    <>
      <div aria-hidden="true" className={PALETTE_BEHIND} onClick={close} />
      <div role="dialog" aria-modal="true" aria-label="Command palette" className={PALETTE_BOX}>
        <div className={PALETTE_TOP}>
          <Search size={19} className={PALETTE_SIGN} />
          <input
            autoFocus
            aria-label="Find a command, friend or music"
            placeholder={PALETTE_HINT}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
              // What lies below it has the same key.
              event.stopPropagation();
              close();
            }}
            className={PALETTE_INPUT}
          />
          <button
            type="button"
            className={PALETTE_BUTTON}
            aria-label="Close command palette"
            onClick={close}
          >
            <X size={18} />
          </button>
        </div>
      </div>
    </>
  );
}
