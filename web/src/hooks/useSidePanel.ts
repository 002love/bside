import { useCallback, useState } from 'react';

export type SideTab = 'queue' | 'friends' | 'history';

export interface SidePanelState {
  isOpen: boolean;
  /** The one that was looked at last. */
  tab: SideTab;
}

export interface UseSidePanelResult extends SidePanelState {
  open: (tab: SideTab) => void;
  close: () => void;
  /** Opens it on what was looked at last. */
  toggle: () => void;
}

const STORAGE_KEY = 'bside:side-panel';
const CLOSED: SidePanelState = { isOpen: false, tab: 'queue' };

export function readSidePanel(saved: string | null): SidePanelState {
  const [state, tab] = (saved ?? '').split(' ');
  if (tab !== 'queue' && tab !== 'friends' && tab !== 'history') return CLOSED;
  return { isOpen: state === 'open', tab };
}

/** The panel on the right: whether it is open, and what it shows. Remembered on this computer. */
export function useSidePanel(): UseSidePanelResult {
  const [panel, setPanel] = useState<SidePanelState>(() => {
    try {
      return readSidePanel(window.localStorage.getItem(STORAGE_KEY));
    } catch {
      return CLOSED;
    }
  });

  const change = useCallback((next: (prev: SidePanelState) => SidePanelState) => {
    setPanel((prev) => {
      const value = next(prev);
      try {
        window.localStorage.setItem(STORAGE_KEY, `${value.isOpen ? 'open' : 'closed'} ${value.tab}`);
      } catch {
        // Ignore storage errors (private mode / restricted webviews).
      }
      return value;
    });
  }, []);

  const open = useCallback((tab: SideTab) => change(() => ({ isOpen: true, tab })), [change]);
  const close = useCallback(() => change((prev) => ({ ...prev, isOpen: false })), [change]);
  const toggle = useCallback(
    () => change((prev) => ({ ...prev, isOpen: !prev.isOpen })),
    [change],
  );
  return { ...panel, open, close, toggle };
}
