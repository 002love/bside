import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Check, Search, X } from 'lucide-react';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { UserAvatar } from '@/components/UserAvatar';
import { PopoverSurface } from '@/components/ui/popover';
import { SegmentedControl } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import type { TimeframeKey } from '@/types/api';

export const DEFAULT_TIMEFRAME: TimeframeKey = '30';

const TIMEFRAMES: { value: TimeframeKey; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
];

const SEARCH_THRESHOLD = 5;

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

function PresetChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'tactile-press inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25',
        active
          ? 'bg-white text-[#09090b]'
          : 'text-[var(--ink-body)] shadow-[inset_0_0_0_1px_var(--hairline-strong)] hover:bg-[var(--surface-raised)] hover:text-white',
      )}
    >
      {children}
    </button>
  );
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
  const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const showSearch = friends.length > SEARCH_THRESHOLD;

  useEffect(() => {
    if (!showSearch) return;
    const raf = window.requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [showSearch]);

  const selectedSet = useMemo(() => new Set(selectedUsers), [selectedUsers]);
  const selfOption = useMemo(() => friends.find((f) => f.is_self) ?? null, [friends]);
  const liveOptions = useMemo(() => friends.filter((f) => f.is_live), [friends]);

  const filteredFriends = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return friends;
    return friends.filter((f) => f.user_name.toLowerCase().includes(q));
  }, [friends, query]);

  const isOnlyMe =
    selfOption != null && selectedUsers.length === 1 && selectedUsers[0] === selfOption.user_uri;
  const isLiveOnly =
    liveOptions.length > 0 &&
    selectedUsers.length === liveOptions.length &&
    liveOptions.every((f) => selectedSet.has(f.user_uri));
  const isDefault = selectedUsers.length === 0 && timeframe === DEFAULT_TIMEFRAME;

  const toggleUser = (uri: string) => {
    onSelectedUsersChange(
      selectedSet.has(uri) ? selectedUsers.filter((u) => u !== uri) : [...selectedUsers, uri],
    );
  };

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

      <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--hairline)] pt-3.5">
        <div className="flex shrink-0 items-center justify-between gap-2 px-4">
          <span className="text-[12px] font-medium text-[var(--ink-body)]">Listeners</span>
          <span className="text-[12px] tabular-nums text-[var(--ink-muted)]">
            {selectedUsers.length === 0
              ? `All ${friends.length}`
              : `${selectedUsers.length} of ${friends.length}`}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pt-2.5">
          <PresetChip active={selectedUsers.length === 0} onClick={() => onSelectedUsersChange([])}>
            Everyone
          </PresetChip>
          {selfOption && (
            <PresetChip
              active={isOnlyMe}
              onClick={() => onSelectedUsersChange([selfOption.user_uri])}
            >
              Only me
            </PresetChip>
          )}
          {liveOptions.length > 0 && (
            <PresetChip
              active={isLiveOnly}
              onClick={() => onSelectedUsersChange(liveOptions.map((f) => f.user_uri))}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  isLiveOnly ? 'bg-[#0f8a3e]' : 'bg-[var(--accent-sage)]',
                )}
              />
              Live now
              <span className="tabular-nums opacity-60">{liveOptions.length}</span>
            </PresetChip>
          )}
        </div>

        {showSearch && (
          <div className="relative shrink-0 px-4 pt-3">
            <Search className="pointer-events-none absolute top-[calc(50%+6px)] left-7 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search listeners"
              aria-label="Search listeners"
              className="h-8 w-full rounded-[8px] bg-[var(--surface-group)] pr-8 pl-8 text-[12.5px] text-white shadow-[inset_0_0_0_1px_var(--hairline)] transition-shadow placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_var(--hairline-strong),0_0_0_3px_rgba(255,255,255,0.05)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute top-[calc(50%+6px)] right-6 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[5px] text-[var(--ink-muted)] transition-colors hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        <div
          role="group"
          aria-label="Listeners"
          className="mt-2 max-h-[264px] min-h-0 flex-1 overflow-y-auto px-2 pb-2"
        >
          {filteredFriends.length === 0 ? (
            <div className="py-6 text-center text-[12.5px] text-[var(--ink-body)]">
              No listeners match “{query.trim()}”
            </div>
          ) : (
            filteredFriends.map((friend) => {
              const selected = selectedSet.has(friend.user_uri);
              return (
                <div
                  key={friend.user_uri}
                  className={cn(
                    'group relative flex items-center rounded-[8px] transition-colors',
                    selected ? 'bg-[var(--surface-raised)]' : 'hover:bg-[var(--surface-group)]',
                  )}
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={selected}
                    onClick={() => toggleUser(friend.user_uri)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[8px] py-1.5 pr-2 pl-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/25"
                  >
                    <span
                      className={cn(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] transition-[background-color,box-shadow] duration-150',
                        selected
                          ? 'bg-white text-[#09090b]'
                          : 'text-transparent shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.22)] group-hover:shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.4)]',
                      )}
                    >
                      <Check className="h-3 w-3 stroke-[3]" />
                    </span>
                    <UserAvatar
                      name={friend.user_name}
                      imageUrl={friend.image_url}
                      size="sm"
                      isLive={friend.is_live}
                      isSelf={friend.is_self}
                    />
                    <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-white">
                      {friend.user_name}
                      {friend.is_self && (
                        <span className="ml-1.5 text-[11.5px] font-normal text-[var(--ink-muted)]">
                          you
                        </span>
                      )}
                    </span>
                    {typeof friend.play_count === 'number' && (
                      <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--ink-muted)] transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
                        {friend.play_count.toLocaleString()}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectedUsersChange([friend.user_uri]);
                      onClose();
                    }}
                    aria-label={`Show only ${friend.user_name}`}
                    className="tactile-press pointer-events-none absolute right-1.5 h-6 cursor-pointer rounded-[6px] bg-[var(--surface-raised-hover)] px-2 text-[11.5px] font-medium text-white opacity-0 shadow-[inset_0_0_0_1px_var(--hairline-strong)] transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25"
                  >
                    Only
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
