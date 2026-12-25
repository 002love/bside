import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { FolderPlus, Plus } from 'lucide-react';
import { askNewFolder, askNewPlaylist } from '@/components/library/edit/dialogs';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import { MenuSheet } from '@/components/ui/MenuSheet';
import { PopoverSurface } from '@/components/ui/popover';
import { useIsPhone } from '@/hooks/useIsPhone';
import { cn } from '@/lib/utils';

type MenuEntry = Extract<ContextMenuEntry, { type: 'item' }>;

const ITEM =
  'flex h-9 w-full cursor-pointer items-center gap-3 rounded-[6px] px-2.5 text-left text-[14px] text-white pointer-coarse:h-11 hover:bg-white/[0.08] focus-visible:bg-white/[0.08] focus-visible:outline-none [&_svg]:h-[17px] [&_svg]:w-[17px] [&_svg]:text-[var(--ink-secondary)]';

/** Opens the small menu that makes playlists and folders. */
export function NewButton({
  className,
  findFolder,
  children,
}: {
  className?: string;
  /** The folder one is in, looked up when the menu opens. */
  findFolder?: () => string | null;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState<{ folder: string | null } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const isOpen = opened !== null;
  const isPhone = useIsPhone();

  const close = useCallback(() => {
    // Whoever used the keyboard goes on where they were.
    if (listRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
    setOpened(null);
  }, []);

  useEffect(() => {
    if (!isOpen || isPhone) return;
    // The popover is hidden until it has found its place, and nothing hidden takes the focus.
    const frame = window.requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus(),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, isPhone]);

  const handleKeyDown = (event: KeyboardEvent) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const from = items.indexOf(document.activeElement as HTMLElement);
    items[(from + by + items.length) % items.length]?.focus();
  };

  const folder = opened?.folder ?? null;
  const items: MenuEntry[] = [
    {
      type: 'item',
      id: 'playlist',
      label: folder === null ? 'New playlist' : 'New playlist here',
      icon: <Plus aria-hidden="true" />,
      onSelect: () => askNewPlaylist({ folder }),
    },
  ];
  // New folders come on top of the library, and nobody would see that from inside of one.
  if (folder === null) {
    items.push({
      type: 'item',
      id: 'folder',
      label: 'New folder',
      icon: <FolderPlus aria-hidden="true" />,
      onSelect: askNewFolder,
    });
  }
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label="New playlist or folder"
        title="New playlist or folder"
        onClick={() =>
          setOpened((was) => (was ? null : { folder: findFolder ? findFolder() : null }))
        }
        className={cn(
          'cursor-pointer hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none',
          className,
          isOpen && 'text-white',
        )}
      >
        {children}
      </button>
      <MenuSheet open={isPhone && isOpen} items={items} title="New" onClose={close} />
      <PopoverSurface
        open={isOpen && !isPhone}
        onClose={close}
        anchorRef={buttonRef}
        preferredWidth={212}
        sideOffset={4}
        role="menu"
        aria-label="New playlist or folder"
        className="p-1.5"
      >
        <div ref={listRef} onKeyDown={handleKeyDown}>
          {items.map(({ id, label, icon, onSelect }) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                onSelect();
              }}
              className={ITEM}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      </PopoverSurface>
    </>
  );
}
