import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowUpDown,
  ExternalLink,
  Minus,
  Plus,
  Search,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { SPRING_SNAPPY, StaggerItem } from '@/components/ui/motion';
import { RollingNumber } from '@/components/RollingNumber';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { cn, formatRelativeTime, spotifyUriToUrl } from '@/lib/utils';
import type {
  AvatarMap,
  ProfileEvent,
  SocialEdgeItem,
  UserSocialReport,
} from '@/types/api';

export type SocialSubTab = 'followers' | 'following' | 'mutuals' | 'changes';
type StatusFilter = 'active' | 'new' | 'removed' | 'all';
type SortMode = 'newest' | 'oldest' | 'name';

export interface SocialConnectionsSectionProps {
  userUri: string;
  userName: string;
  days: number | null;
  refreshTick: number;
  avatarMap: AvatarMap;
  requestedSubTab?: { tab: SocialSubTab; seq: number } | null;
  onSelectFriend?: (userUri: string) => void;
}

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'new', label: 'New' },
  { value: 'removed', label: 'Removed' },
  { value: 'all', label: 'All' },
];

const SORT_OPTIONS: { value: SortMode; label: string }[] = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first (OG)' },
  { value: 'name', label: 'Name' },
];

function formatShortDate(ms: number | null | undefined): string {
  if (ms == null || ms <= 0) return '';
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

function formatSinceLabel(item: SocialEdgeItem): string {
  if (!item.first_seen_ms) return '';
  const diffDays = (Date.now() - item.first_seen_ms) / 86_400_000;
  if (diffDays < 7) {
    return `First seen ${formatRelativeTime(item.first_seen_ms)}`;
  }
  return `Since ${formatShortDate(item.first_seen_ms)}`;
}

interface UnifiedChangeItem {
  key: string;
  kind: 'added' | 'removed';
  label: string;
  timestampMs: number;
  targetUri?: string;
  targetName: string;
  targetImageUrl?: string | null;
  isTrackedFriend?: boolean;
  summary?: string;
}

export function SocialConnectionsSection({
  userUri,
  userName,
  days,
  refreshTick,
  avatarMap,
  requestedSubTab,
  onSelectFriend,
}: SocialConnectionsSectionProps) {
  const [subTab, setSubTab] = useState<SocialSubTab>('followers');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [sortMode, setSortMode] = useState<SortMode>('newest');
  const [query, setQuery] = useState('');
  const [includeArtists, setIncludeArtists] = useState(false);

  const [report, setReport] = useState<UserSocialReport | null>(null);
  const [loading, setLoading] = useState(true);
  const loadedUserRef = useRef<string | null>(null);

  // Respond to Hero click requests (e.g. clicking "42 followers" or "17 following")
  useEffect(() => {
    if (!requestedSubTab) return;
    setSubTab(requestedSubTab.tab);
    setStatusFilter('active');
  }, [requestedSubTab]);

  // Reset search when switching user or sub-tab
  useEffect(() => {
    setQuery('');
  }, [userUri, subTab]);

  useEffect(() => {
    let active = true;
    const isNewUser = loadedUserRef.current !== userUri;
    if (isNewUser) {
      setLoading(true);
      setReport(null);
    }

    const params = new URLSearchParams();
    params.set('user', userUri);
    params.set('include_artists', String(includeArtists));
    if (days != null) params.set('days', String(days));

    fetch(`/api/social?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: UserSocialReport | null) => {
        if (!active) return;
        loadedUserRef.current = userUri;
        if (data && typeof data === 'object') {
          setReport(data);
        }
      })
      .catch(() => {
        // Keep previous report on background refresh failure
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [userUri, includeArtists, days, refreshTick]);

  // Derive mutuals list from active followers/following marked is_mutual
  const mutualsList = useMemo<SocialEdgeItem[]>(() => {
    if (!report) return [];
    const seen = new Set<string>();
    const out: SocialEdgeItem[] = [];
    for (const item of [...report.followers, ...report.following]) {
      if (item.status === 'active' && item.is_mutual && !seen.has(item.target_uri)) {
        seen.add(item.target_uri);
        out.push(item);
      }
    }
    return out;
  }, [report]);

  // Build unified chronological change feed from edges + recent_changes events
  const changeItems = useMemo<UnifiedChangeItem[]>(() => {
    if (!report) return [];
    const items: UnifiedChangeItem[] = [];
    const coveredKeys = new Set<string>();

    for (const edge of report.followers) {
      if (edge.status === 'removed') {
        const ts = edge.removed_at_ms ?? edge.last_seen_ms;
        coveredKeys.add(`follower_removed:${edge.target_name.toLowerCase()}`);
        items.push({
          key: `edge-follower-rm-${edge.target_uri}`,
          kind: 'removed',
          label: 'Lost follower',
          timestampMs: ts,
          targetUri: edge.target_uri,
          targetName: edge.target_name,
          targetImageUrl: edge.target_image_url,
          isTrackedFriend: edge.is_tracked_friend,
        });
      } else if (edge.is_new) {
        coveredKeys.add(`follower_added:${edge.target_name.toLowerCase()}`);
        items.push({
          key: `edge-follower-add-${edge.target_uri}`,
          kind: 'added',
          label: 'New follower',
          timestampMs: edge.first_seen_ms,
          targetUri: edge.target_uri,
          targetName: edge.target_name,
          targetImageUrl: edge.target_image_url,
          isTrackedFriend: edge.is_tracked_friend,
        });
      }
    }

    for (const edge of report.following) {
      if (edge.status === 'removed') {
        const ts = edge.removed_at_ms ?? edge.last_seen_ms;
        coveredKeys.add(`following_removed:${edge.target_name.toLowerCase()}`);
        items.push({
          key: `edge-following-rm-${edge.target_uri}`,
          kind: 'removed',
          label: 'Unfollowed',
          timestampMs: ts,
          targetUri: edge.target_uri,
          targetName: edge.target_name,
          targetImageUrl: edge.target_image_url,
          isTrackedFriend: edge.is_tracked_friend,
        });
      } else if (edge.is_new) {
        coveredKeys.add(`following_added:${edge.target_name.toLowerCase()}`);
        items.push({
          key: `edge-following-add-${edge.target_uri}`,
          kind: 'added',
          label: 'Started following',
          timestampMs: edge.first_seen_ms,
          targetUri: edge.target_uri,
          targetName: edge.target_name,
          targetImageUrl: edge.target_image_url,
          isTrackedFriend: edge.is_tracked_friend,
        });
      }
    }

    for (const ev of report.recent_changes as ProfileEvent[]) {
      const lowerSummary = ev.summary.toLowerCase();
      let alreadyCovered = false;
      for (const ck of coveredKeys) {
        const [evType, name] = ck.split(':');
        if (ev.event_type === evType && name && lowerSummary.includes(name)) {
          alreadyCovered = true;
          break;
        }
      }
      if (alreadyCovered) continue;

      const isRemoved =
        ev.event_type === 'follower_removed' ||
        ev.event_type === 'following_removed' ||
        ev.event_type.includes('removed');
      const label =
        ev.event_type === 'follower_added'
          ? 'New follower'
          : ev.event_type === 'follower_removed'
            ? 'Lost follower'
            : ev.event_type === 'following_added'
              ? 'Started following'
              : ev.event_type === 'following_removed'
                ? 'Unfollowed'
                : ev.event_type.replace(/_/g, ' ');

      items.push({
        key: `ev-${ev.id}`,
        kind: isRemoved ? 'removed' : 'added',
        label,
        timestampMs: ev.detected_at_ms,
        targetName: ev.summary,
        summary: ev.summary,
      });
    }

    return items.sort((a, b) => b.timestampMs - a.timestampMs);
  }, [report]);

  const rawEdgeList = useMemo<SocialEdgeItem[]>(() => {
    if (!report) return [];
    if (subTab === 'followers') return report.followers;
    if (subTab === 'following') return report.following;
    if (subTab === 'mutuals') return mutualsList;
    return [];
  }, [report, subTab, mutualsList]);

  const visibleEdges = useMemo<SocialEdgeItem[]>(() => {
    let list = rawEdgeList;

    if (subTab === 'followers' || subTab === 'following') {
      if (statusFilter === 'active') {
        list = list.filter((item) => item.status === 'active');
      } else if (statusFilter === 'new') {
        list = list.filter((item) => item.status === 'active' && item.is_new);
      } else if (statusFilter === 'removed') {
        list = list.filter((item) => item.status === 'removed');
      }
    }

    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((item) => item.target_name.toLowerCase().includes(q));
    }

    const sorted = [...list];
    if (sortMode === 'newest') {
      sorted.sort((a, b) => b.first_seen_ms - a.first_seen_ms);
    } else if (sortMode === 'oldest') {
      sorted.sort((a, b) => a.first_seen_ms - b.first_seen_ms);
    } else {
      sorted.sort((a, b) => a.target_name.localeCompare(b.target_name));
    }
    return sorted;
  }, [rawEdgeList, subTab, statusFilter, query, sortMode]);

  const counts = report?.counts;
  const changesCount = Math.max(
    changeItems.length,
    counts
      ? counts.new_followers +
          counts.lost_followers +
          counts.new_following +
          counts.unfollowed
      : 0,
  );

  const hasSyncedSocial = Boolean(
    report &&
      (report.followers_synced_at_ms != null ||
        report.following_synced_at_ms != null ||
        report.followers.length > 0 ||
        report.following.length > 0),
  );

  const showSearch = subTab !== 'changes' && rawEdgeList.length > 6;

  const subTabs: { key: SocialSubTab; label: string; count: number; highlight?: boolean }[] = [
    {
      key: 'followers',
      label: 'Followers',
      count: counts?.followers_active ?? report?.followers.filter((f) => f.status === 'active').length ?? 0,
    },
    {
      key: 'following',
      label: 'Following',
      count: counts?.following_active ?? report?.following.filter((f) => f.status === 'active').length ?? 0,
    },
    {
      key: 'mutuals',
      label: 'Mutuals',
      count: counts?.mutuals ?? mutualsList.length,
    },
    {
      key: 'changes',
      label: 'Changes',
      count: changesCount,
      highlight: changesCount > 0,
    },
  ];

  const syncedTimeMs = report?.followers_synced_at_ms ?? report?.following_synced_at_ms ?? null;

  return (
    <section className="space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-[var(--ink-secondary)]" />
          <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
            Followers &amp; following
          </h2>
          {syncedTimeMs != null && (
            <span className="text-[13px] text-[var(--ink-secondary)]">
              &middot; Synced {formatRelativeTime(syncedTimeMs)}
            </span>
          )}
        </div>

        {/* Sub-tab Segmented Control */}
        {hasSyncedSocial && (
          <div
            role="tablist"
            aria-label="Social connections"
            className="isolate inline-flex max-w-full items-center overflow-x-auto rounded-[8px] border border-white/[0.08] bg-white/[0.03] p-0.5"
          >
            {subTabs.map((tab) => {
              const active = subTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSubTab(tab.key)}
                  className={cn(
                    'tactile-press relative inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[13px] font-medium sm:h-8 transition-colors cursor-pointer select-none',
                    active
                      ? 'z-0 text-white'
                      : 'z-10 text-[var(--ink-secondary)] hover:text-white',
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId={`social-subtab-${userUri}`}
                      transition={SPRING_SNAPPY}
                      className="absolute inset-0 rounded-[6px] bg-white/[0.12] ring-1 ring-inset ring-white/[0.08]"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                  <RollingNumber
                    value={tab.count}
                    className={cn(
                      'relative z-10 text-[12px]',
                      tab.highlight
                        ? 'text-[var(--accent-sage)] font-semibold'
                        : active
                          ? 'text-white/80'
                          : 'text-[var(--ink-secondary)]',
                    )}
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Loading State (initial load for this user only) */}
      {loading && !report ? (
        <div className="divide-y divide-white/[0.055]">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex items-center justify-between py-2.5">
              <div className="flex items-center gap-3">
                <div className="h-7 w-7 rounded-full bg-white/[0.06]" />
                <div className="h-3.5 w-32 rounded bg-white/[0.06]" />
              </div>
              <div className="h-3 w-20 rounded bg-white/[0.04]" />
            </div>
          ))}
        </div>
      ) : !hasSyncedSocial ? (
        <p className="py-5 text-sm text-[var(--ink-secondary)]">
          Followers &amp; following will appear after the next profile sync.
        </p>
      ) : (
        <>
          {/* Compact Controls Bar */}
          {subTab !== 'changes' && (
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {(subTab === 'followers' || subTab === 'following') && (
                  <div className="inline-flex items-center gap-1">
                    {STATUS_FILTERS.map((opt) => {
                      const active = statusFilter === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setStatusFilter(opt.value)}
                          className={cn(
                            'tactile-press h-10 rounded-[6px] px-2.5 text-[13px] font-medium sm:h-8 transition-colors cursor-pointer',
                            active
                              ? 'bg-white/[0.1] text-white'
                              : 'text-[var(--ink-secondary)] hover:bg-white/[0.05] hover:text-white',
                          )}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {subTab === 'following' && (
                  <label className="inline-flex cursor-pointer items-center min-h-10 gap-1.5 rounded-[6px] px-2 text-[13px] sm:min-h-8 text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.04] hover:text-white select-none">
                    <input
                      type="checkbox"
                      checked={includeArtists}
                      onChange={(e) => setIncludeArtists(e.target.checked)}
                      className="h-4 w-4 rounded border-white/20 bg-transparent accent-white cursor-pointer"
                    />
                    <span>Include artists</span>
                  </label>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {showSearch && (
                  <div className="relative w-44 sm:w-52">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-secondary)]" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Filter people..."
                      className="h-10 w-full rounded-[6px] border border-white/[0.08] bg-white/[0.03] pr-9 pl-8 text-[13px] sm:h-8 text-white placeholder:text-[var(--ink-secondary)] focus:border-white/[0.22] focus:outline-none"
                    />
                    {query && (
                      <button
                        type="button"
                        onClick={() => setQuery('')}
                        aria-label="Clear filter"
                        className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-[var(--ink-secondary)] hover:text-white cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                )}

                <div className="relative inline-flex items-center">
                  <ArrowUpDown className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--ink-secondary)]" />
                  <select
                    aria-label="Sort connections"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as SortMode)}
                    className="h-10 cursor-pointer appearance-none sm:h-8 rounded-[6px] border border-white/[0.08] bg-white/[0.03] pr-6 pl-7 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-white/[0.15] hover:text-white focus:border-white/[0.22] focus:outline-none"
                  >
                    {SORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value} className="bg-[#16161b] text-white">
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* Content: Changes Sub-tab */}
          {subTab === 'changes' ? (
            changeItems.length === 0 ? (
              <p className="py-6 text-sm text-[var(--ink-secondary)]">
                No follower or following changes recorded for {userName} yet.
              </p>
            ) : (
              <div className="divide-y divide-white/[0.055]">
                {changeItems.map((item, idx) => {
                  const isAdded = item.kind === 'added';
                  const avatarUrl =
                    item.targetImageUrl ??
                    (item.targetUri
                      ? lookupAvatar(avatarMap, item.targetUri, item.targetName)
                      : null);
                  const spotifyUrl = item.targetUri ? spotifyUriToUrl(item.targetUri) : null;

                  return (
                    <StaggerItem key={item.key} index={idx}>
                      <div className="group -mx-2.5 flex items-center justify-between gap-3 rounded-[8px] px-2.5 py-2.5 transition-colors hover:bg-white/[0.055]">
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className={cn(
                              'flex h-5 w-5 shrink-0 items-center justify-center rounded-full',
                              isAdded
                                ? 'bg-[var(--accent-sage)]/15 text-[var(--accent-sage)]'
                                : 'bg-[var(--danger)]/15 text-[var(--danger)]',
                            )}
                          >
                            {isAdded ? (
                              <Plus className="h-3 w-3 stroke-[2.5]" />
                            ) : (
                              <Minus className="h-3 w-3 stroke-[2.5]" />
                            )}
                          </span>

                          {item.targetUri && (
                            <UserAvatar
                              name={item.targetName}
                              imageUrl={avatarUrl}
                              size="sm"
                            />
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              {item.isTrackedFriend && item.targetUri && onSelectFriend ? (
                                <button
                                  type="button"
                                  onClick={() => onSelectFriend(item.targetUri!)}
                                  className="truncate text-[14px] font-medium text-white transition-colors hover:text-[var(--accent-ember)] cursor-pointer"
                                >
                                  {item.targetName}
                                </button>
                              ) : spotifyUrl ? (
                                <a
                                  href={spotifyUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="truncate text-[14px] font-medium text-white transition-colors hover:underline"
                                >
                                  {item.targetName}
                                </a>
                              ) : (
                                <span className="truncate text-[14px] font-medium text-white">
                                  {item.targetName}
                                </span>
                              )}

                              <span
                                className={cn(
                                  'text-[13px] font-medium',
                                  isAdded ? 'text-[var(--accent-sage)]' : 'text-[var(--danger)]',
                                )}
                              >
                                {item.label}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
                            {formatRelativeTime(item.timestampMs)}
                          </span>
                          {spotifyUrl && (
                            <a
                              href={spotifyUrl}
                              target="_blank"
                              rel="noreferrer"
                              title="Open in Spotify"
                              aria-label={`Open ${item.targetName} in Spotify`}
                              className="tactile-press-icon inline-flex h-10 w-10 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] opacity-0 [@media(hover:none)]:opacity-100 transition-[opacity,background-color,color] duration-150 sm:h-8 sm:w-8 hover:bg-white/[0.1] hover:text-white group-hover:opacity-100 focus-visible:opacity-100"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    </StaggerItem>
                  );
                })}
              </div>
            )
          ) : visibleEdges.length === 0 ? (
            <p className="py-6 text-sm text-[var(--ink-secondary)]">
              {query.trim()
                ? `No matches for "${query.trim()}".`
                : subTab === 'mutuals'
                  ? `No mutual connections found for ${userName}.`
                  : statusFilter === 'new'
                    ? `No new ${subTab} detected yet.`
                    : statusFilter === 'removed'
                      ? `No removed ${subTab} recorded.`
                      : `No ${subTab} found for ${userName}.`}
            </p>
          ) : (
            <div className="divide-y divide-white/[0.055]">
              {visibleEdges.map((item, idx) => {
                const avatarUrl =
                  item.target_image_url ??
                  lookupAvatar(avatarMap, item.target_uri, item.target_name);
                const spotifyUrl = spotifyUriToUrl(item.target_uri);
                const isRemoved = item.status === 'removed';
                const removedLabel = subTab === 'following' ? 'Unfollowed' : 'Lost';

                return (
                  <StaggerItem key={`${subTab}-${item.target_uri}`} index={idx}>
                    <div className="group -mx-2.5 flex items-center justify-between gap-3 rounded-[8px] px-2.5 py-2.5 transition-colors hover:bg-white/[0.055]">
                      <div className="flex min-w-0 items-center gap-3">
                        <UserAvatar
                          name={item.target_name}
                          imageUrl={avatarUrl}
                          size="sm"
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {item.is_tracked_friend && onSelectFriend ? (
                              <button
                                type="button"
                                onClick={() => onSelectFriend(item.target_uri)}
                                title={`View ${item.target_name}'s profile`}
                                className={cn(
                                  'truncate text-[14px] font-medium transition-colors hover:text-[var(--accent-ember)] cursor-pointer',
                                  isRemoved ? 'text-[var(--ink-secondary)] line-through decoration-white/25' : 'text-white',
                                )}
                              >
                                {item.target_name}
                              </button>
                            ) : spotifyUrl ? (
                              <a
                                href={spotifyUrl}
                                target="_blank"
                                rel="noreferrer"
                                className={cn(
                                  'truncate text-[14px] font-medium transition-colors hover:underline',
                                  isRemoved ? 'text-[var(--ink-secondary)] line-through decoration-white/25' : 'text-white',
                                )}
                              >
                                {item.target_name}
                              </a>
                            ) : (
                              <span
                                className={cn(
                                  'truncate text-[14px] font-medium',
                                  isRemoved ? 'text-[var(--ink-secondary)] line-through decoration-white/25' : 'text-white',
                                )}
                              >
                                {item.target_name}
                              </span>
                            )}

                            {item.is_tracked_friend && (
                              <span
                                className="inline-flex items-center gap-1 text-[12px] text-[var(--ink-secondary)]"
                                title="Tracked in your circle"
                              >
                                <UserCheck className="h-3 w-3" />
                              </span>
                            )}

                            {item.target_type === 'artist' && (
                              <span className="text-[12px] text-[var(--ink-secondary)]">Artist</span>
                            )}

                            {item.is_mutual && !isRemoved && subTab !== 'mutuals' && (
                              <span className="text-[12px] font-medium text-[var(--accent-blue)]">
                                Mutual
                              </span>
                            )}

                            {item.is_new && !isRemoved && (
                              <span className="text-[12px] font-medium text-[var(--accent-sage)]">
                                New
                              </span>
                            )}

                            {isRemoved && (
                              <span className="text-[12px] font-medium text-[var(--danger)]">
                                {removedLabel}
                                {item.removed_at_ms
                                  ? ` · ${formatRelativeTime(item.removed_at_ms)}`
                                  : ''}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          title={
                            item.first_seen_ms
                              ? new Date(item.first_seen_ms).toLocaleString()
                              : undefined
                          }
                          className="text-[12px] text-[var(--ink-secondary)] tabular-nums"
                        >
                          {formatSinceLabel(item)}
                        </span>

                        {spotifyUrl && (
                          <a
                            href={spotifyUrl}
                            target="_blank"
                            rel="noreferrer"
                            title="Open in Spotify"
                            aria-label={`Open ${item.target_name} in Spotify`}
                            className="tactile-press-icon inline-flex h-10 w-10 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] opacity-0 [@media(hover:none)]:opacity-100 transition-[opacity,background-color,color] duration-150 sm:h-8 sm:w-8 hover:bg-white/[0.1] hover:text-white group-hover:opacity-100 focus-visible:opacity-100"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  </StaggerItem>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
