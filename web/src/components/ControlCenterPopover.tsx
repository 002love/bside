import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import {
  Bell,
  Check,
  Headphones,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { ListenAlongSettingsFields } from '@/components/ListenAlongControls';
import { NotificationSettingsPanel } from '@/components/NotificationSettingsPanel';
import { PixelEq } from '@/components/PixelEq';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { PopoverSurface } from '@/components/ui/popover';
import { useListenAlongContext } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import { formatListenAlongStatus } from '@/lib/listenAlongUi';
import { cn } from '@/lib/utils';
import type { AvatarMap, LiveFriendItem, TimeframeKey } from '@/types/api';

export type ControlCenterSection = 'filters' | 'listen-along' | 'notifications';

export interface ControlCenterPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  align?: 'start' | 'end';
  section: ControlCenterSection;
  onSectionChange: (section: ControlCenterSection) => void;
  timeframe: TimeframeKey;
  onTimeframeChange: (timeframe: TimeframeKey) => void;
  friends: FriendOption[];
  selectedUsers: string[];
  onSelectedUsersChange: (next: string[]) => void;
  liveFriends: LiveFriendItem[];
  avatarMap: AvatarMap;
}

const TIMEFRAMES: { key: TimeframeKey; label: string }[] = [
  { key: '7', label: '7d' },
  { key: '30', label: '30d' },
  { key: '90', label: '90d' },
  { key: 'all', label: 'All' },
];

export function ControlCenterPopover({
  open,
  onClose,
  anchorRef,
  align = 'start',
  section,
  onSectionChange,
  timeframe,
  onTimeframeChange,
  friends,
  selectedUsers,
  onSelectedUsersChange,
  liveFriends,
  avatarMap,
}: ControlCenterPopoverProps) {
  const listenAlong = useListenAlongContext();
  const [query, setQuery] = useState('');
  const [followInput, setFollowInput] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  const showSearch = friends.length > 4;

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (section === 'filters' && showSearch) {
      const raf = window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [open, section, showSearch]);

  const selectedSet = useMemo(() => new Set(selectedUsers), [selectedUsers]);
  const selfOption = useMemo(() => friends.find((f) => f.is_self) ?? null, [friends]);
  const liveFriendOptions = useMemo(() => friends.filter((f) => f.is_live), [friends]);
  const followableLiveHosts = useMemo(
    () => liveFriends.filter((f) => !f.is_self),
    [liveFriends],
  );

  const filteredFriends = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return friends;
    return friends.filter((f) => f.user_name.toLowerCase().includes(q));
  }, [friends, query]);

  const isOnlyMeActive =
    selfOption != null &&
    selectedUsers.length === 1 &&
    selectedUsers[0] === selfOption.user_uri;

  const isLiveNowActive =
    liveFriendOptions.length > 0 &&
    selectedUsers.length === liveFriendOptions.length &&
    liveFriendOptions.every((f) => selectedSet.has(f.user_uri));

  const hasNonDefaultFilters = selectedUsers.length > 0 || timeframe !== '30';

  const activeHostAccent = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );

  const statusInfo = formatListenAlongStatus(
    listenAlong.status,
    listenAlong.driftMs,
    listenAlong.state?.last_error ?? listenAlong.error?.message ?? null,
  );

  const toggleUser = (uri: string) => {
    if (selectedSet.has(uri)) {
      onSelectedUsersChange(selectedUsers.filter((u) => u !== uri));
    } else {
      onSelectedUsersChange([...selectedUsers, uri]);
    }
  };

  const selectOnlyUser = (uri: string) => {
    onSelectedUsersChange([uri]);
    onClose();
  };

  const resetAllFilters = () => {
    onSelectedUsersChange([]);
    onTimeframeChange('30');
  };

  const handleFollowSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = followInput.trim();
    if (!value) return;
    const result = await listenAlong.start(value);
    if (result) {
      setFollowInput('');
    }
  };

  return (
    <PopoverSurface
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      align={align}
      preferredWidth={348}
      aria-label="Controls and settings"
      className="flex flex-col overflow-hidden bg-[#121216]/95 p-3 backdrop-blur-2xl"
    >
      {/* Top Section Switcher */}
      <div className="flex shrink-0 items-center justify-between gap-2 pb-2.5">
        <div
          role="tablist"
          aria-label="Control center sections"
          className="grid flex-1 grid-cols-3 gap-1 rounded-[8px] bg-white/[0.04] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={section === 'filters'}
            onClick={() => onSectionChange('filters')}
            className={cn(
              'tactile-press inline-flex h-7 items-center justify-center gap-1.5 rounded-[6px] text-xs font-medium transition-colors cursor-pointer select-none',
              section === 'filters'
                ? 'bg-white/[0.11] text-white'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
            )}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Filters</span>
            {selectedUsers.length > 0 && (
              <span className="tabular-nums text-[10.5px] text-[var(--accent-ember)]">
                {selectedUsers.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === 'listen-along'}
            onClick={() => onSectionChange('listen-along')}
            className={cn(
              'tactile-press inline-flex h-7 items-center justify-center gap-1.5 rounded-[6px] text-xs font-medium transition-colors cursor-pointer select-none',
              section === 'listen-along'
                ? 'bg-white/[0.11] text-white'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
            )}
          >
            <Headphones className="h-3.5 w-3.5" />
            <span>Listen along</span>
            {listenAlong.active && (
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: activeHostAccent.accent }}
              />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === 'notifications'}
            onClick={() => onSectionChange('notifications')}
            className={cn(
              'tactile-press inline-flex h-7 items-center justify-center gap-1.5 rounded-[6px] text-xs font-medium transition-colors cursor-pointer select-none',
              section === 'notifications'
                ? 'bg-white/[0.11] text-white'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
            )}
          >
            <Bell className="h-3.5 w-3.5" />
            <span>Alerts</span>
          </button>
        </div>
      </div>

      {section === 'notifications' ? (
        <NotificationSettingsPanel friends={friends} />
      ) : section === 'filters' ? (
        <div className="flex min-h-0 flex-1 flex-col space-y-3.5 pt-0.5">
          {/* Timeframe */}
          <div className="shrink-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                Timeframe
              </span>
              {hasNonDefaultFilters && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="text-[11px] font-medium text-[var(--ink-muted)] transition-colors hover:text-white cursor-pointer"
                >
                  Reset all
                </button>
              )}
            </div>

            <div
              role="group"
              aria-label="Timeframe"
              className="grid grid-cols-4 gap-1 rounded-[8px] bg-white/[0.04] p-0.5"
            >
              {TIMEFRAMES.map((tf) => {
                const active = timeframe === tf.key;
                return (
                  <button
                    key={tf.key}
                    type="button"
                    onClick={() => onTimeframeChange(tf.key)}
                    className={cn(
                      'tactile-press h-7 rounded-[6px] text-xs font-medium transition-colors cursor-pointer select-none',
                      active
                        ? 'bg-white/[0.12] text-white'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
                    )}
                  >
                    {tf.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Listeners */}
          <div className="flex min-h-0 flex-1 flex-col space-y-2 border-t border-white/[0.06] pt-3">
            <div className="flex shrink-0 items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                Listeners
              </span>
              <span className="text-[11px] tabular-nums text-[var(--ink-muted)]">
                {selectedUsers.length === 0
                  ? `All ${friends.length}`
                  : `${selectedUsers.length} selected`}
              </span>
            </div>

            {/* Quick preset pills */}
            <div className="flex shrink-0 flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => onSelectedUsersChange([])}
                className={cn(
                  'tactile-press rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer',
                  selectedUsers.length === 0
                    ? 'bg-white/[0.12] text-white'
                    : 'bg-white/[0.04] text-[var(--ink-muted)] hover:bg-white/[0.08] hover:text-white',
                )}
              >
                Everyone
              </button>

              {selfOption && (
                <button
                  type="button"
                  onClick={() => onSelectedUsersChange([selfOption.user_uri])}
                  className={cn(
                    'tactile-press rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer',
                    isOnlyMeActive
                      ? 'bg-white/[0.12] text-white'
                      : 'bg-white/[0.04] text-[var(--ink-muted)] hover:bg-white/[0.08] hover:text-white',
                  )}
                >
                  Only me
                </button>
              )}

              {liveFriendOptions.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    onSelectedUsersChange(liveFriendOptions.map((f) => f.user_uri))
                  }
                  className={cn(
                    'tactile-press inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer',
                    isLiveNowActive
                      ? 'bg-white/[0.12] text-[var(--accent-sage)]'
                      : 'bg-white/[0.04] text-[var(--ink-muted)] hover:bg-white/[0.08] hover:text-[var(--accent-sage)]',
                  )}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-sage)]" />
                  <span>Live</span>
                  <span className="tabular-nums opacity-75">{liveFriendOptions.length}</span>
                </button>
              )}
            </div>

            {/* Borderless Search Input */}
            {showSearch && (
              <div className="relative shrink-0">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search listeners..."
                  className="h-8 w-full rounded-[7px] bg-white/[0.05] pr-7 pl-8 text-xs text-white placeholder:text-[var(--ink-muted)] focus:bg-white/[0.08] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label="Clear search"
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] transition-colors hover:text-white cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            {/* Listener Rows */}
            <div className="min-h-0 max-h-60 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
              {filteredFriends.length === 0 ? (
                <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
                  No listeners found
                </div>
              ) : (
                filteredFriends.map((friend) => {
                  const isSelected = selectedSet.has(friend.user_uri);
                  return (
                    <div
                      key={friend.user_uri}
                      className={cn(
                        'group relative flex w-full items-center gap-1 rounded-[7px] pr-1.5 transition-colors',
                        isSelected
                          ? 'bg-white/[0.09] text-white'
                          : 'text-[var(--ink-secondary)] hover:bg-white/[0.05] hover:text-white',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => toggleUser(friend.user_uri)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 pl-2 text-left cursor-pointer focus-visible:outline-none"
                      >
                        <span
                          className={cn(
                            'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full transition-colors',
                            isSelected
                              ? 'bg-white text-[#050507]'
                              : 'bg-white/[0.08] text-transparent group-hover:bg-white/[0.14]',
                          )}
                        >
                          <Check className="h-2.5 w-2.5 stroke-[3]" />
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
                            <span className="truncate text-xs font-medium text-white">
                              {friend.user_name}
                            </span>
                            {friend.is_self && (
                              <span className="text-[10px] text-[var(--ink-muted)]">
                                You
                              </span>
                            )}
                            {friend.is_live && (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-sage)]" />
                            )}
                          </div>
                        </div>
                      </button>

                      <div className="relative flex shrink-0 items-center">
                        {typeof friend.play_count === 'number' && (
                          <span className="tabular-nums text-[11px] text-[var(--ink-muted)] transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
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
                            'tactile-press rounded-[5px] bg-white/[0.09] px-1.5 py-0.5 text-[10.5px] font-medium text-white transition-all hover:bg-white/[0.18] cursor-pointer',
                            typeof friend.play_count === 'number'
                              ? 'pointer-events-none absolute right-0 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100'
                              : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100',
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
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto pr-0.5 pt-0.5">
          {/* Active Session Summary */}
          {listenAlong.active && listenAlong.target && (
            <div className="space-y-2.5 border-b border-white/[0.06] pb-3.5">
              <div className="flex items-center gap-2.5">
                <UserAvatar
                  name={listenAlong.target.user_name}
                  imageUrl={
                    listenAlong.target.user_image_url ??
                    lookupAvatar(
                      avatarMap,
                      listenAlong.target.user_uri,
                      listenAlong.target.user_name,
                    )
                  }
                  size="md"
                  isLive={listenAlong.target.playing}
                  ringColor={activeHostAccent.accent}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-white">
                      {listenAlong.target.user_name}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 text-[11px] font-medium',
                        statusInfo.tone === 'warning'
                          ? 'text-[var(--warning)]'
                          : statusInfo.tone === 'danger'
                            ? 'text-[var(--danger)]'
                            : 'text-[var(--ink-secondary)]',
                      )}
                      style={
                        statusInfo.tone === 'accent'
                          ? { color: activeHostAccent.accent }
                          : undefined
                      }
                    >
                      {statusInfo.shortLabel}
                    </span>
                  </div>
                  <div className="truncate text-[11.5px] text-[var(--ink-muted)]">
                    {listenAlong.target.track_name
                      ? `${listenAlong.target.track_name}${
                          listenAlong.target.all_artists
                            ? ` · ${listenAlong.target.all_artists}`
                            : ''
                        }`
                      : 'Waiting for host track'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={listenAlong.pendingAction === 'resync'}
                  onClick={() => void listenAlong.resync()}
                  className="tactile-press inline-flex h-7 items-center justify-center gap-1.5 rounded-[7px] bg-white/[0.08] text-xs font-medium text-white transition-colors hover:bg-white/[0.14] disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    className={cn(
                      'h-3 w-3',
                      listenAlong.pendingAction === 'resync' && 'animate-spin',
                    )}
                  />
                  <span>Resync</span>
                </button>
                <button
                  type="button"
                  disabled={listenAlong.pendingAction === 'stop'}
                  onClick={() => void listenAlong.stop()}
                  className="tactile-press inline-flex h-7 items-center justify-center gap-1.5 rounded-[7px] bg-white/[0.06] text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-50 cursor-pointer"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>Stop</span>
                </button>
              </div>
            </div>
          )}

          {/* Quick Live Hosts */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                Live hosts
              </span>
              {followableLiveHosts.length > 0 && (
                <span className="text-[11px] tabular-nums text-[var(--ink-muted)]">
                  {followableLiveHosts.length}
                </span>
              )}
            </div>

            {followableLiveHosts.length > 0 ? (
              <div className="max-h-36 space-y-0.5 overflow-y-auto pr-0.5">
                {followableLiveHosts.map((host) => {
                  const following = listenAlong.isFollowing(host.user_uri);
                  const hostAvatar =
                    host.user_image_url ??
                    lookupAvatar(avatarMap, host.user_uri, host.user_name);
                  return (
                    <button
                      key={host.user_uri}
                      type="button"
                      onClick={() => void listenAlong.toggle(host.user_uri)}
                      className={cn(
                        'tactile-press flex w-full items-center gap-2.5 rounded-[7px] px-2 py-1.5 text-left transition-colors cursor-pointer',
                        following
                          ? 'bg-white/[0.1] text-white'
                          : 'hover:bg-white/[0.055]',
                      )}
                    >
                      <UserAvatar
                        name={host.user_name}
                        imageUrl={hostAvatar}
                        size="sm"
                        isLive
                        ringColor={following ? activeHostAccent.accent : undefined}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-white">
                          {host.user_name}
                        </div>
                        <div className="truncate text-[11px] text-[var(--ink-muted)]">
                          {host.track_name}
                        </div>
                      </div>
                      {following ? (
                        <PixelEq
                          active={listenAlong.status === 'synced'}
                          color={activeHostAccent.accent}
                          className="h-2.5 shrink-0"
                        />
                      ) : (
                        <span className="shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
                          Follow
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11.5px] text-[var(--ink-muted)]">
                No friends live right now. Follow anyone directly below.
              </p>
            )}

            {/* Follow-user borderless input */}
            <form onSubmit={handleFollowSubmit} className="flex items-center gap-1.5 pt-0.5">
              <input
                type="text"
                value={followInput}
                onChange={(e) => setFollowInput(e.target.value)}
                placeholder="Username, URI, or link"
                className="h-8 min-w-0 flex-1 rounded-[7px] bg-white/[0.05] px-2.5 text-xs text-white placeholder:text-[var(--ink-muted)] focus:bg-white/[0.08] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!followInput.trim() || listenAlong.pendingAction === 'start'}
                className="tactile-press h-8 shrink-0 rounded-[7px] bg-white/[0.11] px-3 text-xs font-medium text-white transition-colors hover:bg-white/[0.18] disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
              >
                Follow
              </button>
            </form>

            {listenAlong.error && (
              <p className="text-[11px] text-[var(--danger)]">
                {listenAlong.error.message}
              </p>
            )}
          </div>

          {/* Sync Preferences */}
          <div className="space-y-2.5 border-t border-white/[0.06] pt-3">
            <span className="block text-[11px] font-medium text-[var(--ink-muted)]">
              Sync preferences
            </span>
            <ListenAlongSettingsFields
              compact
              accentColor={listenAlong.active ? activeHostAccent.accent : undefined}
            />
          </div>
        </div>
      )}
    </PopoverSurface>
  );
}
