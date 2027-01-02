import {
  memo,
  useCallback,
  useDeferredValue,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { flushSync } from 'react-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, ListPlus, Search, X } from 'lucide-react';
import {
  usePaletteCommands,
  type Command,
  type PaletteActions,
  type PaletteSublist,
} from './paletteCommands';
import {
  PALETTE_BEHIND,
  PALETTE_BOX,
  PALETTE_BUTTON as BUTTON,
  PALETTE_HINT,
  PALETTE_INPUT,
  PALETTE_SIGN,
  PALETTE_TOP,
} from './paletteLook';
import { cn } from '@/lib/utils';

export interface CommandPaletteProps extends PaletteActions {
  onClose: () => void;
  /** What was typed while this file was on its way. */
  typedBefore?: string;
  /** What had the focus when it was opened, and gets it back. */
  focusBefore?: Element | null;
}

/** The input keeps focus while the active option follows either the arrow keys or the pointer. */
export function CommandPalette({
  onClose,
  typedBefore = '',
  focusBefore,
  ...actions
}: CommandPaletteProps) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const [typed, setTyped] = useState(typedBefore);
  const [sublist, setSublist] = useState<PaletteSublist>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hurried, setHurried] = useState<string | null>(null);
  const change = useCallback((value: string) => {
    setTyped(value);
    setSelected(null);
    if (list.current) list.current.scrollTop = 0;
  }, []);
  const switchList = useCallback(
    (next: PaletteSublist) => {
      setSublist(next);
      change('');
      // The old letters would be looked for in the new list otherwise, for one picture.
      setHurried('');
      input.current?.focus();
    },
    [change],
  );
  const query = typed.trim().replace(/\s+/g, ' ');
  // The letters come first and the results right after them. A key that acts on the results does not
  // wait for that: it asks for the ones of its query.
  const laterQuery = useDeferredValue(query);
  const shownQuery = hurried === query ? query : laterQuery;
  const { groups, status } = usePaletteCommands(actions, shownQuery, sublist, switchList);
  const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const index = Math.max(
    0,
    rows.findIndex((row) => row.id === selected),
  );
  const active: Command | undefined = rows[index];
  const shown = useRef({ rows, index });
  useLayoutEffect(() => {
    shown.current = { rows, index };
  }, [rows, index]);

  useLayoutEffect(() => {
    if (selected)
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [selected, index]);

  const choose = useCallback(
    (row: Command | undefined, queue = false) => {
      if (!row || (queue && !row.queue)) return;
      if (!row.keepOpen) {
        restore.current = null;
        onClose();
      }
      if (queue) row.queue?.();
      else row.run();
    },
    [onClose],
  );
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Enter' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      if (shownQuery !== query) flushSync(() => setHurried(query));
      const { rows, index } = shown.current;
      if (event.key === 'Enter') {
        if (!event.repeat) choose(rows[index], event.shiftKey);
      } else if (rows.length) {
        const step = event.key === 'ArrowUp' ? -1 : 1;
        setSelected(rows[(index + step + rows.length) % rows.length].id);
      }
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
        <Dialog.Overlay className={PALETTE_BEHIND} />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const before = focusBefore ?? document.activeElement;
            if (before instanceof HTMLElement) restore.current = before;
            input.current?.focus();
            // The next letter goes behind them.
            input.current?.setSelectionRange(typedBefore.length, typedBefore.length);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restore.current?.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(event) => {
            if (event.isComposing) event.preventDefault();
          }}
          className={PALETTE_BOX}
        >
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <div className={PALETTE_TOP}>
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
              <Search size={19} className={PALETTE_SIGN} />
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
                    : PALETTE_HINT
              }
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => change(event.target.value)}
              onKeyDown={keyDown}
              className={PALETTE_INPUT}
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
                      <PaletteRow
                        key={row.id}
                        id={listId + row.id}
                        row={row}
                        isActive={row === active}
                        onPoint={setSelected}
                        onChoose={choose}
                      />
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

/** Pointing at a row or going on with the arrows draws two of them anew: the old one and the new. */
const PaletteRow = memo(function PaletteRow({
  id,
  row,
  isActive,
  onPoint,
  onChoose,
}: {
  id: string;
  row: Command;
  isActive: boolean;
  onPoint: (id: string) => void;
  onChoose: (row: Command, queue?: boolean) => void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={isActive}
      onPointerMove={(event) => {
        // Scrolling a row under a stationary mouse can also fire pointermove.
        if (event.pointerType === 'mouse' && (event.movementX || event.movementY)) {
          onPoint(row.id);
        }
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onChoose(row)}
      className={cn(
        'tactile-press flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-[14px]',
        isActive && 'bg-[var(--surface-raised)]',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'grid size-7 shrink-0 place-items-center [&>svg]:size-[18px]',
          isActive ? 'text-[var(--accent-ember)]' : 'text-[var(--ink-secondary)]',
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
        <kbd className="mr-2 font-body text-[12px] text-[var(--ink-secondary)]">{row.hint}</kbd>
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
            onChoose(row, true);
          }}
        >
          <ListPlus size={18} />
        </button>
      )}
    </div>
  );
});
