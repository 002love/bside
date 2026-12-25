import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { FolderPlus, Plus } from 'lucide-react';
import { askNewFolder, askNewPlaylist } from '@/components/library/edit/dialogs';
import { PopoverSurface } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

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

  const close = useCallback(() => {
    // Whoever used the keyboard goes on where they were.
    if (listRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
    setOpened(null);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    // The popover is hidden until it has found its place, and nothing hidden takes the focus.
    const frame = window.requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus(),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  const handleKeyDown = (event: KeyboardEvent) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const from = items.indexOf(document.activeElement as HTMLElement);
    items[(from + by + items.length) % items.length]?.focus();
  };
  const choose = (ask: () => void) => () => {
    close();
    ask();
  };

  const folder = opened?.folder ?? null;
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
      <PopoverSurface
        open={isOpen}
        onClose={close}
        anchorRef={buttonRef}
        preferredWidth={212}
        sideOffset={4}
        role="menu"
        aria-label="New playlist or folder"
        className="p-1.5"
      >
        <div ref={listRef} onKeyDown={handleKeyDown}>
          <button
            type="button"
            role="menuitem"
            onClick={choose(() => askNewPlaylist({ folder }))}
            className={ITEM}
          >
            <Plus aria-hidden="true" />
            {folder === null ? 'New playlist' : 'New playlist here'}
          </button>
          {/* New folders come on top of the library, and nobody would see that from inside of one. */}
          {folder === null && (
            <button type="button" role="menuitem" onClick={choose(askNewFolder)} className={ITEM}>
              <FolderPlus aria-hidden="true" />
              New folder
            </button>
          )}
        </div>
      </PopoverSurface>
    </>
  );
}
