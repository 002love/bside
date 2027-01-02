import type { ReactNode } from 'react';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import { Sheet } from '@/components/ui/Sheet';
import { cn } from '@/lib/utils';

/** What a menu or a list is about, shown on top of it on phones. */
export interface SheetSubject {
  name: string;
  detail?: string | null;
  /** A cover, 52px wide and high. */
  art?: ReactNode;
}

export function SheetHeader({ name, detail, art }: SheetSubject) {
  return (
    <div className="flex items-center gap-3.5 pb-4">
      {art && <span className="h-13 w-13 shrink-0">{art}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[16px] leading-[22px] text-white">{name}</span>
        {detail && (
          <span className="block truncate text-[14px] leading-[19px] text-[var(--ink-secondary)]">
            {detail}
          </span>
        )}
      </span>
    </div>
  );
}

/** The entries of a menu on phones, where they come up from the bottom. */
export function MenuSheet({
  open,
  items,
  subject,
  title = subject?.name ?? 'Menu',
  onClose,
  onExitComplete,
}: {
  open: boolean;
  items: readonly ContextMenuEntry[];
  subject?: SheetSubject | null;
  /** For screen readers, where there is no subject. */
  title?: string;
  onClose: () => void;
  onExitComplete?: () => void;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      onExitComplete={onExitComplete}
      title={title}
      header={subject && <SheetHeader {...subject} />}
    >
      <div
        role="menu"
        className={cn(
          'min-h-0 overflow-y-auto overscroll-contain px-5 pb-3',
          subject && 'border-t border-[var(--hairline)] pt-1.5',
        )}
      >
        {items.map((entry) =>
          entry.type === 'divider' ? (
            <div key={entry.id} role="separator" className="my-1.5 h-px bg-white/[0.08]" />
          ) : (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              onClick={(event) => {
                event.stopPropagation();
                entry.onSelect();
                onClose();
              }}
              className={cn(
                'flex h-13 w-full cursor-pointer items-center gap-4.5 text-left text-[16px] focus-visible:bg-white/[0.08] focus-visible:outline-none active:opacity-60 disabled:pointer-events-none disabled:opacity-40',
                entry.destructive
                  ? 'text-[var(--danger)]'
                  : entry.accent
                    ? 'text-[var(--accent-ember)]'
                    : 'text-white',
              )}
            >
              {entry.icon && (
                <span
                  className={cn(
                    'flex w-5.5 shrink-0 items-center justify-center [&_svg]:h-[21px] [&_svg]:w-[21px]',
                    !entry.destructive && !entry.accent && 'text-[var(--ink-secondary)]',
                  )}
                >
                  {entry.icon}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            </button>
          ),
        )}
      </div>
    </Sheet>
  );
}
