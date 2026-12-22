import type { RefObject } from 'react';
import { ChevronDown, Users } from 'lucide-react';
import type { StatsScope } from '@/components/shell/statsScope';
import { SegmentedControl } from '@/components/ui/segmented';
import { cn, describePeople } from '@/lib/utils';

type Preset = 'me' | 'everyone' | 'picked';

const PRESETS: { value: Preset; label: string }[] = [
  { value: 'me', label: 'Just you' },
  { value: 'everyone', label: 'Everyone' },
];

export interface ScopeControlProps {
  scope: StatsScope;
  /** Without a known account there is no "you" to switch to, only people to pick. */
  hasSelf: boolean;
  /** Names of the people the numbers are limited to; empty means everyone. */
  people: string[];
  pickerRef: RefObject<HTMLButtonElement | null>;
  pickerOpen: boolean;
  onChange: (next: StatsScope) => void;
  onTogglePicker: () => void;
}

/** Whose numbers the You section shows: a switch for the usual two, and a picker for the rest. */
export function ScopeControl({
  scope,
  hasSelf,
  people,
  pickerRef,
  pickerOpen,
  onChange,
  onTogglePicker,
}: ScopeControlProps) {
  const picked = Array.isArray(scope);

  return (
    <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
      {hasSelf && (
        <SegmentedControl
          aria-label="Whose listening to show"
          value={picked ? 'picked' : scope}
          options={PRESETS}
          onChange={(next) => {
            if (next !== 'picked') onChange(next);
          }}
          className="shrink-0 sm:[&_button]:px-3 [&_button]:text-[13px] max-sm:[&_button]:h-10"
        />
      )}
      <button
        ref={pickerRef}
        type="button"
        onClick={onTogglePicker}
        aria-expanded={pickerOpen}
        aria-haspopup="dialog"
        title="Choose people (F)"
        className={cn(
          'tactile-press flex h-[46px] min-w-0 cursor-pointer items-center gap-2 rounded-[10px] bg-[var(--surface-nav)] px-3 text-left text-[13px] font-medium hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] max-sm:flex-1 sm:h-[38px]',
          picked
            ? 'text-white shadow-[inset_0_0_0_1px_var(--border-active)]'
            : 'text-[var(--ink-body)] shadow-[inset_0_0_0_1px_var(--hairline)]',
        )}
      >
        <Users className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
        <span className="min-w-0 truncate sm:max-w-[220px]">
          {picked || !hasSelf ? describePeople(people) : 'Choose people'}
        </span>
        <ChevronDown
          className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]"
          aria-hidden="true"
        />
      </button>
    </div>
  );
}
