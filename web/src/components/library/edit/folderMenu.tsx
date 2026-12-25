import {
  useCallback,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { ContextMenu, type ContextMenuEntry } from '@/components/ui/ContextMenu';

interface OpenedMenu {
  x: number;
  y: number;
  items: ContextMenuEntry[];
  isFromKeyboard: boolean;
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
  const close = useCallback(() => setOpened(null), []);
  const openAt = useCallback<EntryMenu['openAt']>((place, items) => {
    if (items.length === 0) return;
    if ('preventDefault' in place) place.preventDefault();
    const { x, y } = 'clientX' in place ? { x: place.clientX, y: place.clientY } : place;
    setOpened({ x, y, items, isFromKeyboard: false });
  }, []);
  const openNextTo = useCallback((element: Element, items: ContextMenuEntry[]) => {
    if (items.length === 0) return;
    const box = element.getBoundingClientRect();
    // Over it, but below its name.
    const x = box.left + Math.min(box.width / 2, 60);
    setOpened({ x, y: box.bottom - 6, items, isFromKeyboard: true });
  }, []);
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
    isOpen: opened !== null,
    menu: (
      <ContextMenu
        open={opened !== null}
        x={opened?.x ?? 0}
        y={opened?.y ?? 0}
        items={opened?.items ?? []}
        onClose={close}
        takesFocus={opened?.isFromKeyboard}
      />
    ),
  };
}
