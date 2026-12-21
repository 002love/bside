import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, Users, X } from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import { PopoverSurface } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface FriendOption {
  user_uri: string;
  user_name: string;
  image_url: string | null;
  play_count?: number;
  is_self?: boolean;
  is_live?: boolean;
}

export interface FriendMultiSelectProps {
  friends: FriendOption[];
  selectedUsers: string[];
  onChange: (next: string[]) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

export function FriendMultiSelect({
  friends,
  selectedUsers,
  onChange,
  open: controlledOpen,
  onOpenChange,
  className,
}: FriendMultiSelectProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;

  const setOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(open) : next;
      if (!isControlled) {
        setInternalOpen(resolved);
      }
      onOpenChange?.(resolved);
    },
    [isControlled, onOpenChange, open],
  );

  const closePopover = useCallback(() => setOpen(false), [setOpen]);

  const showSearch = friends.length > 4;

  // Autofocus search when popover opens; reset query when it closes
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (!showSearch) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, showSearch]);

  const selectedSet = useMemo(() => new Set(selectedUsers), [selectedUsers]);
  const selfOption = useMemo(() => friends.find((f) => f.is_self) ?? null, [friends]);
  const liveFriends = useMemo(() => friends.filter((f) => f.is_live), [friends]);

  const selectedFriends = useMemo(
    () => friends.filter((f) => selectedSet.has(f.user_uri)),
    [friends, selectedSet],
  );

  const filteredFriends = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return friends;
    return friends.filter((f) => f.user_name.toLowerCase().includes(q));
  }, [friends, query]);

  const toggleUser = (uri: string) => {
    if (selectedSet.has(uri)) {
      onChange(selectedUsers.filter((u) => u !== uri));
    } else {
      onChange([...selectedUsers, uri]);
    }
  };

  const selectOnlyUser = (uri: string) => {
    onChange([uri]);
    closePopover();
  };

  const selectAll = () => onChange([]);
  const selectOnlyMe = () => {
    if (selfOption) onChange([selfOption.user_uri]);
  };
  const selectLiveNow = () => {
    if (liveFriends.length > 0) {
      onChange(liveFriends.map((f) => f.user_uri));
    }
  };

  const isOnlyMeActive =
    selfOption != null &&
    selectedUsers.length === 1 &&
    selectedUsers[0] === selfOption.user_uri;

  const isLiveNowActive =
    liveFriends.length > 0 &&
    selectedUsers.length === liveFriends.length &&
    liveFriends.every((f) => selectedSet.has(f.user_uri));

  const isFiltered = selectedUsers.length > 0;

  return (
    <div ref={containerRef} className={cn('relative inline-block', className)}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={cn(
          'tactile-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] cursor-pointer',
          isFiltered
            ? 'border-white/[0.15] bg-white/[0.08] text-white hover:bg-white/[0.12]'
            : open
              ? 'border-white/[0.12] bg-white/[0.07] text-white'
              : 'border-transparent bg-transparent text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white',
        )}
      >
        {selectedFriends.length === 0 ? (
          <>
            {friends.length > 0 ? (
              <span className="flex items-center -space-x-1.5">
                {friends.slice(0, 3).map((friend) => (
                  <UserAvatar
                    key={friend.user_uri}
                    name={friend.user_name}
                    imageUrl={friend.image_url}
                    size="xs"
                    className="ring-1 ring-[#09090b]"
                  />
                ))}
              </span>
            ) : (
              <Users className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
            )}
            <span className="whitespace-nowrap">Everyone</span>
            {friends.length > 0 && (
              <span className="tabular-nums text-[11px] text-[var(--ink-muted)]">
                {friends.length}
              </span>
            )}
          </>
        ) : selectedFriends.length === 1 ? (
          <>
            <UserAvatar
              name={selectedFriends[0].user_name}
              imageUrl={selectedFriends[0].image_url}
              size="xs"
              isLive={selectedFriends[0].is_live}
              isSelf={selectedFriends[0].is_self}
            />
            <span className="max-w-[120px] truncate">{selectedFriends[0].user_name}</span>
          </>
        ) : (
          <>
            <span className="flex items-center -space-x-1.5">
              {selectedFriends.slice(0, 3).map((friend) => (
                <UserAvatar
                  key={friend.user_uri}
                  name={friend.user_name}
                  imageUrl={friend.image_url}
                  size="xs"
                  className="ring-1 ring-[#09090b]"
                />
              ))}
            </span>
            <span className="whitespace-nowrap text-[var(--accent-ember)]">
              {selectedFriends.length} selected
            </span>
          </>
        )}
        <ChevronDown
          className={cn(
            'h-3 w-3 text-[var(--ink-muted)] transition-transform duration-150',
            open && 'rotate-180',
          )}
        />
      </button>

      <PopoverSurface
        open={open}
        onClose={closePopover}
        anchorRef={containerRef}
        preferredWidth={296}
        role="listbox"
        aria-multiselectable="true"
        className="flex flex-col overflow-hidden p-2"
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 pb-2">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={selectAll}
              className={cn(
                'rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                selectedUsers.length === 0
                  ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]',
              )}
            >
              Everyone
            </button>
            {selfOption && (
              <button
                type="button"
                onClick={selectOnlyMe}
                className={cn(
                  'rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  isOnlyMeActive
                    ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]',
                )}
              >
                Only me
              </button>
            )}
            {liveFriends.length > 0 && (
              <button
                type="button"
                onClick={selectLiveNow}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  isLiveNowActive
                    ? 'bg-[var(--bg-active)] text-[var(--accent-sage)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent-sage)]',
                )}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-sage)]" />
                <span>Live now</span>
                <span className="tabular-nums opacity-75">{liveFriends.length}</span>
              </button>
            )}
          </div>
          {isFiltered && (
            <button
              type="button"
              onClick={selectAll}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              title="Clear selection"
            >
              <X className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>

        {showSearch && (
          <div className="relative mb-2 shrink-0">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search listeners..."
              className="h-7 w-full rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] pr-7 pl-8 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-focus)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear listener search"
                className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-white cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        <div className="min-h-0 max-h-64 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
          {filteredFriends.length === 0 ? (
            <div className="py-5 text-center text-xs text-[var(--ink-muted)]">
              No listeners found
            </div>
          ) : (
            filteredFriends.map((friend) => {
              const isSelected = selectedSet.has(friend.user_uri);
              return (
                <div
                  key={friend.user_uri}
                  role="option"
                  aria-selected={isSelected}
                  className={cn(
                    'group relative flex w-full items-center gap-1 rounded-[7px] pr-1.5 transition-colors',
                    isSelected
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => toggleUser(friend.user_uri)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 pl-2 text-left cursor-pointer focus-visible:outline-none"
                  >
                    <span
                      className={cn(
                        'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
                        isSelected
                          ? 'border-[var(--accent-cta)] bg-[var(--accent-cta)] text-[var(--ink-on-accent)]'
                          : 'border-[var(--border-strong)] bg-transparent',
                      )}
                    >
                      {isSelected && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                    </span>

                    <UserAvatar
                      name={friend.user_name}
                      imageUrl={friend.image_url}
                      size="sm"
                      isLive={friend.is_live}
                      isSelf={friend.is_self}
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-[var(--ink-primary)]">
                          {friend.user_name}
                        </span>
                        {friend.is_self && (
                          <span className="text-[10px] text-[var(--ink-muted)]">You</span>
                        )}
                        {friend.is_live && (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-[var(--accent-sage)]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-sage)]" />
                            Live
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="relative flex shrink-0 items-center">
                    {typeof friend.play_count === 'number' && (
                      <span className="tabular-nums text-[11px] text-[var(--ink-muted)] group-hover:opacity-0 group-focus-within:opacity-0 transition-opacity">
                        {friend.play_count.toLocaleString()}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        selectOnlyUser(friend.user_uri);
                      }}
                      title={`Solo filter to ${friend.user_name}`}
                      className={cn(
                        'tactile-press rounded-[5px] border border-white/[0.12] bg-white/[0.08] px-1.5 py-0.5 text-[10.5px] font-medium text-white transition-[opacity,background-color,color] duration-150 hover:bg-white/[0.16] cursor-pointer',
                        typeof friend.play_count === 'number'
                          ? 'absolute right-0 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto'
                          : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto',
                      )}
                    >
                      Only
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="mt-2 flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-[11px] leading-snug text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span>Press</span>
            <kbd className="rounded border border-white/[0.14] bg-white/[0.06] px-1 py-px font-mono text-[10px] text-[var(--ink-secondary)]">
              F
            </kbd>
            <span>to filter · Filters views & sidebar</span>
          </span>
        </div>
      </PopoverSurface>
    </div>
  );
}
