import { useCallback, useState } from 'react';

export type SideTab = 'queue' | 'friends' | 'history';

export interface SidePanelState {
  isOpen: boolean;
  /** The one that was looked at last. */
  tab: SideTab;
}

export interface UseSidePanelResult extends SidePanelState {
  /** Really on the screen, not only remembered. */
  isOpen: boolean;
  /** Its place next to the page is taken, also while the fullscreen player covers both. */
  isBeside: boolean;
  /** It lies over whatever is on the screen. */
  isOver: boolean;
  closeOver: () => void;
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

function savedSidePanel(): SidePanelState {
  try {
    return readSidePanel(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return CLOSED;
  }
}

/** Whether the app was closed with the panel open. */
export const wasSidePanelOpen = (): boolean => savedSidePanel().isOpen;

/**
 * The panel on the right: whether it is open, and what it shows. Next to the page (`hasRoom`) that is
 * remembered on this computer. Over the page, or over the fullscreen player that covers it, it opens
 * only when somebody asks for it. A page that takes the whole place (`isPageFull`) has none.
 */
export function useSidePanel(
  hasRoom: boolean,
  isCovered: boolean,
  isPageFull: boolean,
): UseSidePanelResult {
  const [panel, setPanel] = useState<SidePanelState>(savedSidePanel);
  const place = isCovered ? 'over player' : hasRoom ? 'beside page' : 'over page';
  const goesBeside = place === 'beside page';
  const [isOver, setIsOver] = useState(false);
  const [lastPlace, setLastPlace] = useState(place);
  if (lastPlace !== place) {
    setLastPlace(place);
    setIsOver(false);
  }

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

  const isBeside = hasRoom && !isPageFull && panel.isOpen;
  const closeOver = useCallback(() => setIsOver(false), []);
  const open = useCallback(
    (tab: SideTab) => {
      change((prev) => ({ isOpen: goesBeside || prev.isOpen, tab }));
      if (!goesBeside) setIsOver(true);
    },
    [change, goesBeside],
  );
  const close = useCallback(() => {
    if (goesBeside) change((prev) => ({ ...prev, isOpen: false }));
    else closeOver();
  }, [change, closeOver, goesBeside]);
  const toggle = useCallback(() => {
    if (goesBeside) change((prev) => ({ ...prev, isOpen: !prev.isOpen }));
    else setIsOver((prev) => !prev);
  }, [change, goesBeside]);
  return {
    tab: panel.tab,
    isOpen: goesBeside ? isBeside : isOver,
    isBeside,
    isOver,
    closeOver,
    open,
    close,
    toggle,
  };
}
