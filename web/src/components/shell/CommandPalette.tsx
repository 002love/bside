import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, ListPlus, Search, X } from 'lucide-react';
import { usePaletteCommands, type PaletteActions, type PaletteSublist } from './paletteCommands';
import { cn } from '@/lib/utils';

const BUTTON =
  'tactile-press-icon grid size-10 shrink-0 cursor-pointer place-items-center text-[var(--ink-secondary)] hover:text-white';

/** The input keeps focus while the active option follows either the arrow keys or the pointer. */
export function CommandPalette({ onClose, ...actions }: PaletteActions & { onClose: () => void }) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const [typed, setTyped] = useState('');
  const [sublist, setSublist] = useState<PaletteSublist>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const change = (value: string) => {
    setTyped(value);
    setSelected(null);
    if (list.current) list.current.scrollTop = 0;
  };
  const switchList = (next: PaletteSublist) => {
    setSublist(next);
    change('');
    input.current?.focus();
  };
  const query = typed.trim().replace(/\s+/g, ' ');
  const { groups, status } = usePaletteCommands(actions, query, sublist, switchList);
  const rows = groups.flatMap((group) => group.rows);
  const index = Math.max(
    0,
    rows.findIndex((row) => row.id === selected),
  );
  const active = rows[index];

  useLayoutEffect(() => {
    if (selected)
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [selected, index]);

  const choose = (row: typeof active, queue = false) => {
    if (!row || (queue && !row.queue)) return;
    if (!row.keepOpen) {
      restore.current = null;
      onClose();
    }
    if (queue) row.queue?.();
    else row.run();
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) choose(active, event.shiftKey);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const step = event.key === 'ArrowUp' ? -1 : 1;
      if (rows.length) setSelected(rows[(index + step + rows.length) % rows.length].id);
    } else if (sublist && !typed && event.key === 'Backspace') {
      event.preventDefault();
      switchList(null);
    }
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[85] bg-black/55" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (document.activeElement instanceof HTMLElement) restore.current = document.activeElement;
            input.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restore.current?.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(event) => {
            if (event.isComposing) event.preventDefault();
          }}
          className="fixed top-[12dvh] left-1/2 z-[86] flex max-h-[76dvh] w-[min(580px,94vw)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--surface-overlay)] text-white shadow-2xl outline-none max-sm:top-[3dvh] short:top-[3dvh] short:max-h-[94dvh]"
        >
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--hairline)] px-2">
            {sublist ? (
              <button
                type="button"
                className={BUTTON}
                aria-label="Back to commands"
                onClick={() => switchList(null)}
              >
                <ArrowLeft size={18} />
              </button>
            ) : (
              <Search size={19} className="ml-3 shrink-0 text-[var(--ink-secondary)]" />
            )}
            <input
              ref={input}
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={active ? listId + active.id : undefined}
              aria-description={active?.queue ? 'Press Shift+Enter to add to queue' : undefined}
              aria-label={
                sublist === 'devices'
                  ? 'Find a device'
                  : sublist === 'sleep'
                    ? 'Set sleep timer'
                    : 'Find a command, friend or music'
              }
              placeholder={
                sublist === 'devices'
                  ? 'Find a device'
                  : sublist === 'sleep'
                    ? 'Pick a preset or type minutes'
                    : 'Search commands, friends and music'
              }
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => change(event.target.value)}
              onKeyDown={keyDown}
              className="h-full min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-[var(--ink-secondary)]"
            />
            <Dialog.Close className={BUTTON} aria-label="Close command palette">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label="Results"
            className="min-h-0 overflow-y-auto overscroll-contain p-2 [overflow-anchor:none]"
          >
            {groups.map(
              ({ name, rows }) =>
                rows.length > 0 && (
                  <div key={name} role="group" aria-label={name}>
                    <div className="px-3 pt-3 pb-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                      {name}
                    </div>
                    {rows.map((row) => (
                      <div
                        key={row.id}
                        id={listId + row.id}
                        role="option"
                        aria-selected={row === active}
                        onPointerMove={(event) => {
                          // Scrolling a row under a stationary mouse can also fire pointermove.
                          if (event.pointerType === 'mouse' && (event.movementX || event.movementY)) {
                            setSelected(row.id);
                          }
                        }}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => choose(row)}
                        className={cn(
                          'tactile-press flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-[14px]',
                          row === active && 'bg-[var(--surface-raised)]',
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            'grid size-7 shrink-0 place-items-center [&>svg]:size-[18px]',
                            row === active ? 'text-[var(--accent-ember)]' : 'text-[var(--ink-secondary)]',
                          )}
                        >
                          {row.icon}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{row.name}</span>
                        {row.detail && (
                          <span className="max-w-[40%] truncate text-xs text-[var(--ink-secondary)]">
                            {row.detail}
                          </span>
                        )}
                        {row.hint && (
                          <kbd className="mr-2 font-body text-[12px] text-[var(--ink-secondary)]">
                            {row.hint}
                          </kbd>
                        )}
                        {row.queue && (
                          <button
                            type="button"
                            tabIndex={-1}
                            aria-label={`Add ${row.name} to queue`}
                            title="Add to queue (Shift+Enter)"
                            className={BUTTON}
                            onClick={(event) => {
                              event.stopPropagation();
                              choose(row, true);
                            }}
                          >
                            <ListPlus size={18} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ),
            )}
            {(status || !active) && (
              <div role="status" className="p-4 text-center text-xs text-[var(--ink-secondary)]">
                {status || 'No results'}
              </div>
            )}
          </div>
          <div className="flex shrink-0 gap-5 border-t border-[var(--hairline)] bg-[var(--surface-group)] px-5 py-3 text-[12px] text-[var(--ink-secondary)] max-sm:hidden pointer-coarse:hidden">
            <span>↑ ↓ Navigate</span>
            <span>Enter {active?.queue ? 'to play' : 'to select'}</span>
            {active?.queue && <span>Shift Enter to queue</span>}
            <span className="ml-auto">Esc to close</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
