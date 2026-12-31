import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { Ellipsis } from 'lucide-react';
import { PopoverSurface } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

const CloseMenu = createContext<() => void>(() => {});

const ITEM =
  'flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-[8px] px-3 text-left text-[14px] font-medium text-white hover:bg-white/[0.07] focus-visible:bg-white/[0.07] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45';

/** Three dots that open a menu. */
export function DotsButton({
  ref,
  label,
  popup = 'menu',
  isOpen,
  onPress,
  className,
}: {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  /** What opens. */
  popup?: 'menu' | 'dialog';
  isOpen: boolean;
  onPress: () => void;
  className?: string;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-haspopup={popup}
      aria-expanded={isOpen}
      title={label}
      onClick={onPress}
      className={cn(
        'tactile-press inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center text-[var(--ink-secondary)] hover:text-white focus-visible:rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
        isOpen && 'text-white',
        className,
      )}
    >
      <Ellipsis aria-hidden="true" className="h-6 w-6" />
    </button>
  );
}

/** Everything about a room that nobody needs all the time, behind three dots. */
export function RoomMenu({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    // Whoever used the keyboard goes on where they were.
    if (listRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
    setIsOpen(false);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    // The popover is hidden until it has found its place, and nothing hidden takes the focus.
    const frame = window.requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus(),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  const handleKeyDown = (event: KeyboardEvent) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const from = items.indexOf(document.activeElement as HTMLElement);
    items[(from + by + items.length) % items.length]?.focus();
  };

  return (
    <>
      <DotsButton
        ref={buttonRef}
        label={label}
        isOpen={isOpen}
        onPress={() => setIsOpen((was) => !was)}
        className={className}
      />
      <PopoverSurface
        open={isOpen}
        onClose={close}
        anchorRef={buttonRef}
        preferredWidth={284}
        role="menu"
        aria-label={label}
        className="overflow-y-auto p-1.5"
      >
        <div ref={listRef} onKeyDown={handleKeyDown}>
          <CloseMenu.Provider value={close}>{children}</CloseMenu.Provider>
        </div>
      </PopoverSurface>
    </>
  );
}

export function RoomMenuItem({
  icon,
  isDangerous = false,
  disabled,
  onSelect,
  children,
}: {
  icon?: ReactNode;
  isDangerous?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  const close = useContext(CloseMenu);
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={disabled}
      onClick={() => {
        close();
        onSelect();
      }}
      className={cn(ITEM, isDangerous && 'text-[#ff8f94]')}
    >
      {icon && (
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex shrink-0 [&_svg]:h-[18px] [&_svg]:w-[18px]',
            !isDangerous && 'text-[var(--ink-secondary)]',
          )}
        >
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

/** Stays open, so that people see what they changed. */
export function RoomMenuSwitch({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      tabIndex={-1}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={ITEM}
    >
      <span className="min-w-0 flex-1 py-2">{children}</span>
      {/* Looks like the switches of the settings, but the whole row is the control. */}
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full px-[2px] transition-colors duration-200',
          checked ? 'bg-[var(--accent-ember)]' : 'bg-[#2a2a31]',
        )}
      >
        <span
          className={cn(
            'h-[18px] w-[18px] rounded-full bg-white transition-transform duration-200 ease-out',
            checked && 'translate-x-4',
          )}
        />
      </span>
    </button>
  );
}

export function RoomMenuSeparator() {
  return <div role="separator" className="mx-3 my-1.5 h-px bg-white/[0.08]" />;
}
