import {
  useCallback,
  useEffect,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { ThingContextMenu, type Thing } from '@/components/library/useThingEntries';
import { ContextMenu, type ContextMenuEntry } from '@/components/ui/ContextMenu';
import type { SheetSubject } from '@/components/ui/MenuSheet';
import { MOTION_DURATION } from '@/components/ui/motion';
import { useIsPhone } from '@/hooks/useIsPhone';

/** The entries of a menu, or a thing, which has the same ones everywhere. */
export type MenuContent = ContextMenuEntry[] | Thing;

interface OpenedMenu {
  x: number;
  y: number;
  content: MenuContent;
  isFromKeyboard: boolean;
  subject?: SheetSubject;
}

export interface MenuHandlers {
  onContextMenu: (event: MouseEvent) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

export interface EntryMenu {
  /** At the pointer. The menu of the browser stays where there is nothing to choose. */
  openAt: (
    place: MouseEvent | { x: number; y: number },
    content: MenuContent,
    /** What the entries are about, which phones show on top of them. A thing says so itself. */
    subject?: SheetSubject,
  ) => void;
  /** Next to something, for those who use the keyboard. */
  openNextTo: (element: Element, content: MenuContent) => void;
  /** Both for something that takes the focus itself, like a tile. */
  menuOf: (content: () => MenuContent) => MenuHandlers;
  isOpen: boolean;
  /** Belongs next to what opens it and not inside: its own clicks would come up there. */
  menu: ReactNode;
}

/** The menu key, or what stands in for it on keyboards that have none. */
export const isMenuKey = (event: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean =>
  event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);

const isNothing = (content: MenuContent) => Array.isArray(content) && content.length === 0;

const EXIT_FALLBACK_MS = Math.ceil(MOTION_DURATION.sheetExit * 1000) + 150;

interface EntryMenuState {
  isOpen: boolean;
  opened: OpenedMenu | null;
}

/** One menu for many playlists, folders, albums and artists. */
export function useEntryMenu(): EntryMenu {
  const isPhone = useIsPhone();
  const [state, setState] = useState<EntryMenuState>({ isOpen: false, opened: null });
  const close = useCallback(() => {
    setState((prev) => {
      if (!prev.isOpen) return prev;
      const keepForExit = isPhone || Array.isArray(prev.opened?.content);
      return { isOpen: false, opened: keepForExit ? prev.opened : null };
    });
  }, [isPhone]);
  const clearOpened = useCallback(() => {
    setState((prev) => (prev.isOpen || !prev.opened ? prev : { isOpen: false, opened: null }));
  }, []);
  const open = useCallback((menu: OpenedMenu) => {
    setState({ isOpen: true, opened: menu });
  }, []);

  useEffect(() => {
    if (state.isOpen || !state.opened) return;
    const timer = window.setTimeout(clearOpened, EXIT_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [state.isOpen, state.opened, clearOpened]);

  const openAt = useCallback<EntryMenu['openAt']>((place, content, subject) => {
    if (isNothing(content)) return;
    if ('preventDefault' in place) place.preventDefault();
    const { x, y } = 'clientX' in place ? { x: place.clientX, y: place.clientY } : place;
    open({ x, y, content, isFromKeyboard: false, subject });
  }, [open]);
  const openNextTo = useCallback((element: Element, content: MenuContent) => {
    if (isNothing(content)) return;
    const box = element.getBoundingClientRect();
    // Over it, but below its name.
    const x = box.left + Math.min(box.width / 2, 60);
    open({ x, y: box.bottom - 6, content, isFromKeyboard: true });
  }, [open]);
  const menuOf = useCallback(
    (content: () => MenuContent): MenuHandlers => ({
      onContextMenu: (event) => openAt(event, content()),
      onKeyDown: (event) => {
        if (!isMenuKey(event)) return;
        event.preventDefault();
        openNextTo(event.currentTarget, content());
      },
    }),
    [openAt, openNextTo],
  );
  let menu: ReactNode = null;
  if (state.opened) {
    const { x, y, content, subject, isFromKeyboard } = state.opened;
    const place = {
      open: state.isOpen,
      x,
      y,
      onClose: close,
      onExitComplete: clearOpened,
      takesFocus: isFromKeyboard,
    };
    if (Array.isArray(content)) {
      // The last ones stay until the menu is out of sight.
      menu = <ContextMenu {...place} items={content} subject={subject} />;
    } else if (state.isOpen || isPhone) {
      menu = <ThingContextMenu {...place} thing={content} />;
    }
  }
  return { openAt, openNextTo, menuOf, isOpen: state.isOpen, menu };
}
