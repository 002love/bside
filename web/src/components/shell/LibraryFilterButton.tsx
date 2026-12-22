import type { RefObject } from 'react';
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import { DEFAULT_TIMEFRAME, TIMEFRAMES } from '@/components/shell/TimeControl';
import { cn } from '@/lib/utils';
import type { TimeframeKey } from '@/types/api';

export interface LibraryFilterButtonProps {
  buttonRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  timeframe: TimeframeKey;
  /** Names of the people the library is limited to; empty means everyone. */
  people: string[];
  onToggle: () => void;
  onReset: () => void;
}

/** Says in words what the library is limited to, and opens the filters. */
export function LibraryFilterButton({
  buttonRef,
  open,
  timeframe,
  people,
  onToggle,
  onReset,
}: LibraryFilterButtonProps) {
  const period = TIMEFRAMES.find((t) => t.value === timeframe)?.label ?? '';
  const who =
    people.length === 0
      ? 'Everyone'
      : people.length <= 2
        ? people.join(' and ')
        : `${people.length} people`;
  const changed = people.length > 0 || timeframe !== DEFAULT_TIMEFRAME;

  return (
    <div
      className={cn(
        'flex min-w-0 items-center rounded-[10px] bg-[var(--surface-nav)] shadow-[inset_0_0_0_1px_var(--hairline)] max-sm:w-full',
        changed && 'shadow-[inset_0_0_0_1px_var(--border-active)]',
      )}
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Filters (F)"
        className="tactile-press flex h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[10px] px-3 text-left text-[13px] font-medium text-white hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] sm:h-9"
      >
        <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
        <span className="min-w-0 truncate">
          {who} · {period}
        </span>
        <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
      </button>
      {changed && (
        <button
          type="button"
          onClick={onReset}
          aria-label="Clear filters"
          title="Clear filters"
          className="tactile-press-icon inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-[10px] text-[var(--ink-secondary)] hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] sm:h-9 sm:w-9"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
