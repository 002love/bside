import type { ComponentProps } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { SearchField } from '@/components/shell/SearchField';

export interface HistoryArrowsProps {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
}

export type TopBarProps = HistoryArrowsProps & ComponentProps<typeof SearchField>;

const ARROW =
  'tactile-press-icon inline-flex h-10 w-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none disabled:pointer-events-none disabled:text-white/25';

/** The way back and forward. */
export function HistoryArrows({ canGoBack, canGoForward, onBack, onForward }: HistoryArrowsProps) {
  return (
    <div className="-ml-0.5 flex shrink-0">
      <button type="button" onClick={onBack} disabled={!canGoBack} aria-label="Back" className={ARROW}>
        <ChevronLeft className="h-6 w-6 shrink-0" />
      </button>
      <button
        type="button"
        onClick={onForward}
        disabled={!canGoForward}
        aria-label="Forward"
        className={ARROW}
      >
        <ChevronRight className="h-6 w-6 shrink-0" />
      </button>
    </div>
  );
}

/** Above every page: the way back and forward, and the search. Phones have only the search. */
export function TopBar({ canGoBack, canGoForward, onBack, onForward, ...search }: TopBarProps) {
  return (
    <div className="flex h-[68px] shrink-0 items-center gap-4 px-6 max-lg:h-[60px] lg:px-8">
      <div className="max-lg:hidden">
        <HistoryArrows
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onBack={onBack}
          onForward={onForward}
        />
      </div>
      <SearchField {...search} className="w-full lg:max-w-[420px]" />
    </div>
  );
}
