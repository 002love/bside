import {
  useCallback,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { ContextMenu, type ContextMenuEntry } from '@/components/ui/ContextMenu';
import type { SheetSubject } from '@/components/ui/MenuSheet';

interface OpenedMenu {
  x: number;
  y: number;
  items: ContextMenuEntry[];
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
    items: ContextMenuEntry[],
    /** What it is about, which phones show on top of it. */
    subject?: SheetSubject,
  ) => void;
  /** Next to something, for those who use the keyboard. */
  openNextTo: (element: Element, items: ContextMenuEntry[]) => void;
  /** Both for something that takes the focus itself, like a tile. */
  menuOf: (items: () => ContextMenuEntry[]) => MenuHandlers;
  isOpen: boolean;
  /** Belongs next to what opens it and not inside: its own clicks would come up there. */
  menu: ReactNode;
}

/** The menu key, or what stands in for it on keyboards that have none. */
export const isMenuKey = (event: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean =>
  event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);

/** One menu for many playlists and folders. */
export function useEntryMenu(): EntryMenu {
  const [opened, setOpened] = useState<OpenedMenu | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const open = useCallback((menu: OpenedMenu) => {
    setOpened(menu);
    setIsOpen(true);
  }, []);
  const openAt = useCallback<EntryMenu['openAt']>((place, items, subject) => {
    if (items.length === 0) return;
    if ('preventDefault' in place) place.preventDefault();
    const { x, y } = 'clientX' in place ? { x: place.clientX, y: place.clientY } : place;
    open({ x, y, items, isFromKeyboard: false, subject });
  }, [open]);
  const openNextTo = useCallback((element: Element, items: ContextMenuEntry[]) => {
    if (items.length === 0) return;
    const box = element.getBoundingClientRect();
    // Over it, but below its name.
    const x = box.left + Math.min(box.width / 2, 60);
    open({ x, y: box.bottom - 6, items, isFromKeyboard: true });
  }, [open]);
  const menuOf = useCallback(
    (items: () => ContextMenuEntry[]): MenuHandlers => ({
      onContextMenu: (event) => openAt(event, items()),
      onKeyDown: (event) => {
        if (!isMenuKey(event)) return;
        event.preventDefault();
        openNextTo(event.currentTarget, items());
      },
    }),
    [openAt, openNextTo],
  );
  return {
    openAt,
    openNextTo,
    menuOf,
    isOpen,
    menu: (
      <ContextMenu
        open={isOpen}
        x={opened?.x ?? 0}
        y={opened?.y ?? 0}
        // The last ones stay until the menu is out of sight.
        items={opened?.items ?? []}
        subject={opened?.subject}
        onClose={close}
        takesFocus={opened?.isFromKeyboard}
      />
    ),
  };
}
