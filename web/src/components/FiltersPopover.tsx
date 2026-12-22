import type { RefObject } from 'react';
import { X } from 'lucide-react';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { ListenerPicker } from '@/components/ListenerPicker';
import { DEFAULT_TIMEFRAME, TIMEFRAMES } from '@/components/shell/TimeControl';
import { PopoverSurface } from '@/components/ui/popover';
import { SegmentedControl } from '@/components/ui/segmented';
import type { TimeframeKey } from '@/types/api';

export interface FiltersPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  align?: 'start' | 'end';
  timeframe: TimeframeKey;
  onTimeframeChange: (timeframe: TimeframeKey) => void;
  friends: FriendOption[];
  selectedUsers: string[];
  onSelectedUsersChange: (next: string[]) => void;
}

export function FiltersPopover({
  open,
  onClose,
  anchorRef,
  align = 'start',
  ...panelProps
}: FiltersPopoverProps) {
  return (
    <PopoverSurface
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      align={align}
      preferredWidth={340}
      role="dialog"
      aria-label="Filters"
      className="flex flex-col overflow-hidden"
    >
      {/* Mounted only while open, so the search query resets each time the panel closes. */}
      <FiltersPanel onClose={onClose} {...panelProps} />
    </PopoverSurface>
  );
}

type FiltersPanelProps = Omit<FiltersPopoverProps, 'open' | 'anchorRef' | 'align'>;

function FiltersPanel({
  onClose,
  timeframe,
  onTimeframeChange,
  friends,
  selectedUsers,
  onSelectedUsersChange,
}: FiltersPanelProps) {
  const isDefault = selectedUsers.length === 0 && timeframe === DEFAULT_TIMEFRAME;

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3.5 pb-3">
        <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-white">Filters</h2>
        <div className="flex items-center gap-1">
          {!isDefault && (
            <button
              type="button"
              onClick={() => {
                onSelectedUsersChange([]);
                onTimeframeChange(DEFAULT_TIMEFRAME);
              }}
              className="h-7 cursor-pointer rounded-[7px] px-2 text-[12px] font-medium text-[var(--ink-body)] transition-colors hover:bg-[var(--surface-raised)] hover:text-white"
            >
              Reset
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-[var(--ink-body)] transition-colors hover:bg-[var(--surface-raised)] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="shrink-0 space-y-2 px-4 pb-4">
        <div className="text-[12px] font-medium text-[var(--ink-body)]">Time range</div>
        <SegmentedControl
          aria-label="Time range"
          size="sm"
          value={timeframe}
          options={TIMEFRAMES}
          onChange={onTimeframeChange}
        />
      </div>

      <ListenerPicker
        friends={friends}
        selectedUsers={selectedUsers}
        onChange={onSelectedUsersChange}
        onDone={onClose}
        className="border-t border-[var(--hairline)]"
      />
    </>
  );
}
