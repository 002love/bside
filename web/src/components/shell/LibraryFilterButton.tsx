import type { RefObject } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { DEFAULT_TIMEFRAME, TIMEFRAMES } from '@/components/shell/TimeControl';
import { cn, describePeople } from '@/lib/utils';
import type { TimeframeKey } from '@/types/api';

export interface LibraryFilterButtonProps {
  buttonRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  besideTitle?: boolean;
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
  besideTitle,
  timeframe,
  people,
  onToggle,
  onReset,
}: LibraryFilterButtonProps) {
  const period = TIMEFRAMES.find((t) => t.value === timeframe)?.label ?? '';
  const changed = people.length > 0 || timeframe !== DEFAULT_TIMEFRAME;

  return (
    <div className={cn('flex min-w-0 items-center', besideTitle ? 'max-sm:max-w-[calc(100%-8rem)]' : 'max-sm:w-full')}>
      <button
        ref={buttonRef}
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Filters (F)"
        className={cn(
          'flex h-10 min-w-0 cursor-pointer items-center gap-2 rounded-[8px] text-left text-[14px] transition-colors duration-150 hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none',
          changed || open ? 'text-white' : 'text-[var(--ink-body)]',
        )}
      >
        <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className={cn('min-w-0 truncate', besideTitle && 'max-sm:text-[13px]')}>
          <span className={cn(besideTitle && !people.length && 'max-[365px]:sr-only')}>
            {describePeople(people)} ·{' '}
          </span>
          {period}
        </span>
      </button>
      {changed && (
        <button
          type="button"
          onClick={onReset}
          aria-label="Clear filters"
          title="Clear filters"
          className="tactile-press-icon -mr-2.5 inline-flex h-10 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-body)] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
