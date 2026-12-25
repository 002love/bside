import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ROOM_ACCENT_BUTTON, ROOM_BUTTON, ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import { cn } from '@/lib/utils';

/** Spotify takes no more letters either. */
const LONGEST_NAME = 100;

export interface DialogState {
  isBusy: boolean;
  /** Why it did not work, in plain words. */
  problem: string | null;
}

interface PartsProps extends DialogState {
  title: string;
  children?: ReactNode;
  action: string;
  cancel?: string;
  isDangerous?: boolean;
  canSend?: boolean;
  onSend: () => void;
  onCancel: () => void;
}

const SMALL = 'h-10 text-[14px]';

/** What all of them have in common: a question, perhaps a line about it, and two buttons. */
function DialogForm({
  title,
  children,
  action,
  cancel = 'Cancel',
  isDangerous = false,
  canSend = true,
  isBusy,
  problem,
  onSend,
  onCancel,
}: PartsProps) {
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canSend && !isBusy) onSend();
  };
  return (
    <form onSubmit={handleSubmit} aria-busy={isBusy} className="px-6 pt-6 pb-5">
      <Dialog.Title className="line-clamp-2 font-display text-[22px] leading-[1.2] font-bold tracking-[-0.03em] break-words text-white">
        {title}
      </Dialog.Title>
      {children}
      {problem && (
        <p role="alert" className="mt-3 text-[14px] leading-5 text-[var(--warning)]">
          {problem}
        </p>
      )}
      <div className="mt-5 flex items-center justify-end gap-1.5">
        <button type="button" onClick={onCancel} className={cn(ROOM_QUIET_BUTTON, SMALL)}>
          {cancel}
        </button>
        <button
          type="submit"
          disabled={!canSend}
          // It keeps the focus while it waits, which a disabled button would lose.
          aria-disabled={isBusy}
          className={cn(
            isDangerous ? cn(ROOM_BUTTON, 'text-[#ff8f94]') : ROOM_ACCENT_BUTTON,
            SMALL,
            isBusy && 'cursor-default opacity-45',
          )}
        >
          {action}
        </button>
      </div>
    </form>
  );
}

const LINE = 'mt-2 text-[14px] leading-[21px] text-pretty text-[var(--ink-secondary)]';

/** Asks for a name. */
export function NameDialog({
  name: nameBefore = '',
  hint,
  isFixed = false,
  onSend,
  ...rest
}: Omit<PartsProps, 'children' | 'canSend' | 'isDangerous' | 'onSend'> & {
  /** The one it has now. */
  name?: string;
  /** A line about what happens. */
  hint?: string;
  /** The name was taken already, and only the rest has to be tried again. */
  isFixed?: boolean;
  onSend: (name: string) => void;
}) {
  const id = useId();
  const [name, setName] = useState(nameBefore);
  const wasSelected = useRef(false);
  const clean = name.trim();
  return (
    <DialogForm {...rest} canSend={clean !== ''} onSend={() => onSend(clean)}>
      <Dialog.Description className={hint ? LINE : 'sr-only'}>
        {hint ?? 'Type a name and press Enter.'}
      </Dialog.Description>
      <label htmlFor={id} className="sr-only">
        Name
      </label>
      <input
        id={id}
        type="text"
        value={name}
        maxLength={LONGEST_NAME}
        readOnly={isFixed}
        autoComplete="off"
        spellCheck={false}
        placeholder="Name"
        data-autofocus
        onFocus={(event) => {
          // Only at first, or coming back from another window would select what was typed.
          if (!wasSelected.current) event.currentTarget.select();
          wasSelected.current = true;
        }}
        onChange={(event) => setName(event.target.value)}
        className="mt-4 h-11 w-full min-w-0 rounded-[var(--radius-control)] bg-[var(--surface-control)] px-4 text-[15px] text-white outline-none placeholder:text-[var(--ink-secondary)] read-only:text-[var(--ink-secondary)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] max-sm:text-[16px]"
      />
    </DialogForm>
  );
}

/** Asks before something is deleted. No button has the focus, so that no key says yes by itself. */
export function DeleteDialog({
  name,
  children,
  ...rest
}: DialogState & {
  name: string;
  children: ReactNode;
  onSend: () => void;
  onCancel: () => void;
}) {
  return (
    <DialogForm {...rest} title={`Delete ${name}?`} action="Delete" isDangerous>
      <Dialog.Description className={LINE}>{children}</Dialog.Description>
    </DialogForm>
  );
}
