import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Download,
  Loader2,
  Lock,
  Repeat,
  Search,
  SkipForward,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTrackContextMenu, type TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { Input } from '@/components/ui/input';
import { SPRING_SNAPPY } from '@/components/ui/motion';
import { EmptyState } from '@/components/EmptyState';
import { PlayableCover } from '@/components/PlaybackActions';
import { PlaylistCover } from '@/components/PlaylistCover';
import { RollingNumber } from '@/components/RollingNumber';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import {
  cn,
  downloadTextFile,
  escapeCsvCell,
  formatContextLabel,
  formatDuration,
  formatRelativeTime,
  isInspectableContext,
  isSingleTrackContext,
  spotifyUriToUrl,
} from '@/lib/utils';
import {
  buildUsersParam,
  type AvatarMap,
  type ListenRecord,
  type PaginatedHistoryResponse,
} from '@/types/api';

export interface HistoryTabProps {
  selectedUsers: string[];
  days: number | null;
  refreshTick: number;
  avatarMap: AvatarMap;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenFriend?: (userUri: string) => void;
}

type PlaybackFilter = 'all' | 'completed' | 'skipped' | 'repeats';

const PAGE_SIZE = 50;
const DAY_HEADER_FIRST_PX = 34;
const DAY_HEADER_NEXT_PX = 56;
const LISTEN_ROW_HEIGHT_PX = 56;
const VIRTUAL_OVERSCAN_PX = 640;

const FILTER_OPTIONS: { value: PlaybackFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'completed', label: 'Completed' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'repeats', label: 'Repeats' },
];

const HISTORY_GRID_COLS =
  'grid grid-cols-[minmax(0,1fr)_76px] sm:grid-cols-[minmax(0,1fr)_140px_48px_76px] md:grid-cols-[minmax(0,1fr)_140px_200px_48px_76px] lg:grid-cols-[minmax(0,1fr)_150px_220px_48px_56px_76px] items-center gap-3';

function shouldShowPrivateLock(
  isPrivate?: boolean | null,
  contextType?: string | null,
): boolean {
  if (!isPrivate) return false;
  const normalized = (contextType ?? '').toLowerCase();
  return normalized !== 'dj' && normalized !== 'liked_songs' && normalized !== 'collection';
}

interface DayGroup {
  key: string;
  label: string;
  items: ListenRecord[];
}

type VirtualHistoryRow =
  | {
      kind: 'day';
      key: string;
      label: string;
      count: number;
      isFirst: boolean;
      height: number;
    }
  | {
      kind: 'listen';
      key: number;
      item: ListenRecord;
      isLastInGroup: boolean;
      height: number;
    };

function formatDayGroup(ms: number): { key: string; label: string } {
  const date = new Date(ms);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfDate) / 86_400_000);

  const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;

  if (diffDays === 0) return { key, label: 'Today' };
  if (diffDays === 1) return { key, label: 'Yesterday' };

  const sameYear = date.getFullYear() === now.getFullYear();
  const label = date.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  return { key, label };
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/** Binary search for the first row index whose bottom offset exceeds `targetPx`. */
function findStartIndex(offsets: number[], targetPx: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] <= targetPx) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** Binary search for the exclusive end index whose top offset is strictly below `targetPx`. */
function findEndIndex(offsets: number[], targetPx: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] < targetPx) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

interface HistoryListenRowProps {
  item: ListenRecord;
  isLastInGroup: boolean;
  userAvatarUrl: string | null;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenFriend?: (userUri: string) => void;
  onOpenContextMenu: (e: React.MouseEvent, target: TrackContextMenuTarget) => void;
}

const HistoryListenRow = memo(function HistoryListenRow({
  item,
  isLastInGroup,
  userAvatarUrl,
  onSelectPlaylist,
  onOpenFriend,
  onOpenContextMenu,
}: HistoryListenRowProps) {
  const artists = item.all_artists || item.artist_name;
  const trackUrl =
    (item.spotify_url && item.spotify_url.startsWith('https://')
      ? item.spotify_url
      : spotifyUriToUrl(item.track_uri)) ?? null;
  const contextLabel = isSingleTrackContext(item.context_type, item.context_uri)
    ? 'Single track'
    : item.context_name ||
      (item.context_type ? formatContextLabel(item.context_type) : null);
  const hasClickableContext = Boolean(
    onSelectPlaylist && isInspectableContext(item.context_type, item.context_uri),
  );
  const showPrivateLock = shouldShowPrivateLock(item.context_is_private, item.context_type);

  return (
    <div
      onContextMenu={(e) =>
        onOpenContextMenu(e, {
          trackUri: item.track_uri,
          trackName: item.track_name,
          spotifyUrl: trackUrl,
          userUri: item.user_uri,
          userName: item.user_name,
          contextUri: item.context_uri,
          contextType: item.context_type,
          contextLabel,
          onOpenFriend,
          onSelectPlaylist,
        })
      }
      className={cn(
        HISTORY_GRID_COLS,
        'group -mx-2.5 h-[56px] rounded-[8px] px-2.5 hover:bg-white/[0.055]',
        !isLastInGroup && 'border-b border-white/[0.055]',
      )}
    >
      {/* 1. Cover + Track / Artist */}
      <div className="flex min-w-0 items-center gap-3">
        <PlayableCover
          src={item.cover_url}
          trackUri={item.track_uri}
          trackName={item.track_name}
          size="sm"
          hoverZoom
          disableCrossfade
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {trackUrl ? (
              <a
                href={trackUrl}
                target="_blank"
                rel="noreferrer"
                className="truncate text-[13.5px] font-medium text-white hover:underline"
              >
                {item.track_name}
              </a>
            ) : (
              <span className="truncate text-[13.5px] font-medium text-white">
                {item.track_name}
              </span>
            )}
            {item.explicit && (
              <span
                title="Explicit content"
                className="shrink-0 cursor-default rounded bg-white/[0.08] px-1 py-px text-[9.5px] font-medium leading-tight text-[var(--ink-secondary)]"
              >
                E
              </span>
            )}
          </div>
          <div className="truncate text-xs text-[var(--ink-secondary)]">
            {/* Phones have no room for the listener column. */}
            <button
              type="button"
              disabled={!onOpenFriend}
              onClick={() => onOpenFriend?.(item.user_uri)}
              className="font-medium text-white/90 sm:hidden"
            >
              {item.user_name}
            </button>
            <span className="sm:hidden"> &middot; </span>
            {artists}
            {item.album_name && (
              <span className="hidden text-[var(--ink-muted)] xl:inline">
                {' '}
                &middot; {item.album_name}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 2. Listener */}
      <div className="hidden min-w-0 sm:flex sm:items-center">
        <button
          type="button"
          disabled={!onOpenFriend}
          onClick={() => onOpenFriend?.(item.user_uri)}
          className="tactile-press inline-flex max-w-full items-center gap-1.5 text-xs text-[var(--ink-secondary)] enabled:cursor-pointer enabled:hover:text-white"
          title={`Open ${item.user_name}`}
        >
          <UserAvatar
            name={item.user_name}
            imageUrl={userAvatarUrl}
            size="xs"
            disableCrossfade
          />
          <span className="truncate">{item.user_name}</span>
        </button>
      </div>

      {/* 3. Context */}
      <div className="hidden min-w-0 md:flex md:items-center">
        {contextLabel ? (
          hasClickableContext && item.context_uri ? (
            <button
              type="button"
              onClick={() => onSelectPlaylist?.(item.context_uri!)}
              className="tactile-press -ml-1.5 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-left text-xs text-[var(--ink-muted)] hover:bg-white/[0.07] hover:text-white"
              title={`Inspect ${contextLabel}`}
            >
              <PlaylistCover
                size="xs"
                imageUrl={item.context_image_url}
                name={contextLabel}
                contextType={item.context_type}
                contextUri={item.context_uri}
                isPrivate={item.context_is_private}
                disableCrossfade
              />
              {showPrivateLock && (
                <Lock className="h-3 w-3 shrink-0 text-[var(--warning)]/80" />
              )}
              <span className="truncate">{contextLabel}</span>
            </button>
          ) : (
            <div className="inline-flex max-w-full items-center gap-1.5 text-xs text-[var(--ink-muted)]">
              <PlaylistCover
                size="xs"
                imageUrl={item.context_image_url}
                name={contextLabel}
                contextType={item.context_type}
                contextUri={item.context_uri}
                isPrivate={item.context_is_private}
                disableCrossfade
              />
              {showPrivateLock && (
                <Lock className="h-3 w-3 shrink-0 text-[var(--warning)]/80" />
              )}
              <span className="truncate">{contextLabel}</span>
            </div>
          )
        ) : (
          <span className="text-xs text-[var(--ink-muted)]/50">&mdash;</span>
        )}
      </div>

      {/* 4. Status (Skip / Repeat) */}
      <div className="hidden items-center justify-end gap-1.5 sm:flex">
        {item.was_skipped && (
          <span
            title="Switched to another track before finishing"
            className="inline-flex cursor-default text-[var(--ink-muted)]"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </span>
        )}
        {item.inferred_repeat && (
          <span
            title="Repeated or inferred loop listen"
            className="inline-flex cursor-default text-[var(--ink-muted)]"
          >
            <Repeat className="h-3.5 w-3.5" />
          </span>
        )}
      </div>

      {/* 5. Duration */}
      <div className="hidden text-right font-mono text-[11.5px] tabular-nums text-[var(--ink-muted)] lg:block">
        {formatDuration(item.duration_ms)}
      </div>

      {/* 6. When */}
      <div
        title={item.played_at_local}
        className="text-right font-mono text-[11.5px] tabular-nums text-[var(--ink-muted)]"
      >
        {formatRelativeTime(item.played_at_ms)}
      </div>
    </div>
  );
});

export const HistoryTab = memo(function HistoryTab({
  selectedUsers,
  days,
  refreshTick,
  avatarMap,
  onSelectPlaylist,
  onOpenFriend,
}: HistoryTabProps) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [playbackFilter, setPlaybackFilter] = useState<PlaybackFilter>('all');
  const [items, setItems] = useState<ListenRecord[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [offset, setOffset] = useState<number>(0);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  const listRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef<number>(0);
  const lastFilterKeyRef = useRef<string | null>(null);

  const usersParam = useMemo(() => buildUsersParam(selectedUsers), [selectedUsers]);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(id);
  }, [query]);

  const fetchPage = useCallback(
    async (nextOffset: number, replace: boolean, silent = false) => {
      const reqId = ++requestIdRef.current;
      if (!silent) {
        if (replace) {
          setLoading(true);
        } else {
          setLoadingMore(true);
        }
      }

      const params = new URLSearchParams();
      params.set('limit', String(PAGE_SIZE));
      params.set('offset', String(nextOffset));
      if (usersParam) params.set('users', usersParam);
      if (days != null) params.set('days', String(days));
      if (debouncedQuery) params.set('q', debouncedQuery);

      try {
        const res = await fetch(`/api/history?${params.toString()}`);
        const data: PaginatedHistoryResponse | ListenRecord[] = await res.json();
        if (reqId !== requestIdRef.current) return;

        if (Array.isArray(data)) {
          setItems((prev) => {
            if (replace && !silent) return data;
            if (replace && silent) {
              if (prev.length <= PAGE_SIZE) return data;
              const freshIds = new Set(data.map((r) => r.id));
              return [...data, ...prev.filter((r) => !freshIds.has(r.id))];
            }
            const seen = new Set(prev.map((r) => r.id));
            return [...prev, ...data.filter((r) => !seen.has(r.id))];
          });
          setTotal((prev) => (replace ? data.length : prev + data.length));
          if (!silent) {
            setOffset(nextOffset);
            setHasMore(false);
          }
        } else {
          const pageItems = Array.isArray(data.items) ? data.items : [];
          const nextTotal = typeof data.total === 'number' ? data.total : pageItems.length;
          setItems((prev) => {
            if (replace && !silent) return pageItems;
            if (replace && silent) {
              if (prev.length <= PAGE_SIZE) return pageItems;
              const freshIds = new Set(pageItems.map((r) => r.id));
              return [...pageItems, ...prev.filter((r) => !freshIds.has(r.id))];
            }
            const seen = new Set(prev.map((r) => r.id));
            return [...prev, ...pageItems.filter((r) => !seen.has(r.id))];
          });
          setTotal(nextTotal);
          if (!silent) {
            setOffset(typeof data.offset === 'number' ? data.offset : nextOffset);
            setHasMore(Boolean(data.has_more));
          } else {
            setHasMore((prevHasMore) => prevHasMore || Boolean(data.has_more));
          }
        }
      } catch {
        if (reqId !== requestIdRef.current) return;
        if (replace && !silent) {
          setItems([]);
          setTotal(0);
          setHasMore(false);
        }
      } finally {
        // A background refresh can overtake the first load, so whichever is latest ends it.
        if (reqId === requestIdRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [usersParam, days, debouncedQuery],
  );

  // Full reset only when filters/search actually change; silent merge on background refreshTick
  useEffect(() => {
    const filterKey = `${usersParam ?? ''}|${days ?? 'all'}|${debouncedQuery}`;
    const filtersChanged = lastFilterKeyRef.current !== filterKey;
    lastFilterKeyRef.current = filterKey;

    if (filtersChanged) {
      setItems([]);
      setOffset(0);
      setHasMore(false);
      void fetchPage(0, true, false);
    } else {
      void fetchPage(0, true, true);
    }
  }, [fetchPage, usersParam, days, debouncedQuery, refreshTick]);

  const handleLoadMore = useCallback(() => {
    if (loading || loadingMore || !hasMore) return;
    void fetchPage(offset + PAGE_SIZE, false);
  }, [fetchPage, hasMore, loading, loadingMore, offset]);

  const filteredItems = useMemo(() => {
    switch (playbackFilter) {
      case 'completed':
        return items.filter((item) => !item.was_skipped);
      case 'skipped':
        return items.filter((item) => Boolean(item.was_skipped));
      case 'repeats':
        return items.filter((item) => Boolean(item.inferred_repeat));
      default:
        return items;
    }
  }, [items, playbackFilter]);

  const dayGroups = useMemo<DayGroup[]>(() => {
    const map = new Map<string, DayGroup>();
    for (const item of filteredItems) {
      const { key, label } = formatDayGroup(item.played_at_ms);
      const existing = map.get(key);
      if (existing) {
        existing.items.push(item);
      } else {
        map.set(key, { key, label, items: [item] });
      }
    }
    return Array.from(map.values());
  }, [filteredItems]);

  // Flatten day headers + listen rows for O(1) virtualized windowing
  const { flatRows, offsets, totalHeight } = useMemo(() => {
    const rows: VirtualHistoryRow[] = [];
    for (let gIdx = 0; gIdx < dayGroups.length; gIdx += 1) {
      const group = dayGroups[gIdx];
      const isFirst = gIdx === 0;
      rows.push({
        kind: 'day',
        key: `day-${group.key}`,
        label: group.label,
        count: group.items.length,
        isFirst,
        height: isFirst ? DAY_HEADER_FIRST_PX : DAY_HEADER_NEXT_PX,
      });
      const lastIdx = group.items.length - 1;
      for (let i = 0; i < group.items.length; i += 1) {
        rows.push({
          kind: 'listen',
          key: group.items[i].id,
          item: group.items[i],
          isLastInGroup: i === lastIdx,
          height: LISTEN_ROW_HEIGHT_PX,
        });
      }
    }

    const nextOffsets = new Array<number>(rows.length + 1);
    let y = 0;
    nextOffsets[0] = 0;
    for (let i = 0; i < rows.length; i += 1) {
      y += rows[i].height;
      nextOffsets[i + 1] = y;
    }

    return { flatRows: rows, offsets: nextOffsets, totalHeight: y };
  }, [dayGroups]);

  const [visibleRange, setVisibleRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: 40,
  });

  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;

  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || offsets.length <= 1) return;

    const scroller = findScrollContainer(listEl);
    let rafId: number | null = null;

    const measure = () => {
      rafId = null;
      const curOffsets = offsetsRef.current;
      const count = curOffsets.length - 1;
      if (count <= 0) {
        setVisibleRange((prev) => (prev.start === 0 && prev.end === 0 ? prev : { start: 0, end: 0 }));
        return;
      }

      let scrollTop: number;
      let viewportHeight = window.innerHeight || 900;
      let listTop: number;

      if (scroller) {
        scrollTop = scroller.scrollTop;
        viewportHeight = scroller.clientHeight || viewportHeight;
        listTop =
          listEl.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop;
      } else {
        scrollTop = window.scrollY;
        listTop = listEl.getBoundingClientRect().top + window.scrollY;
      }

      const relStart = Math.max(0, scrollTop - listTop - VIRTUAL_OVERSCAN_PX);
      const relEnd = Math.max(0, scrollTop - listTop + viewportHeight + VIRTUAL_OVERSCAN_PX);

      const start = findStartIndex(curOffsets, relStart);
      const end = Math.min(count, Math.max(start + 1, findEndIndex(curOffsets, relEnd)));

      setVisibleRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };

    const scheduleMeasure = () => {
      if (rafId != null) return;
      rafId = window.requestAnimationFrame(measure);
    };

    measure();

    const scrollTarget: EventTarget = scroller ?? window;
    scrollTarget.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (scroller && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(scroller);
    }

    return () => {
      if (rafId != null) window.cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      resizeObserver?.disconnect();
    };
  }, [offsets]);

  const clampedStart = Math.min(visibleRange.start, flatRows.length);
  const clampedEnd = Math.min(Math.max(visibleRange.end, clampedStart), flatRows.length);

  // Trigger infinite scroll early as the virtual window nears the end of loaded rows
  useEffect(() => {
    if (!hasMore || loading || loadingMore) return;
    if (flatRows.length > 0 && clampedEnd >= flatRows.length - 12) {
      handleLoadMore();
    }
  }, [clampedEnd, flatRows.length, hasMore, loading, loadingMore, handleLoadMore]);

  // Keep IntersectionObserver as a fallback for short lists where everything fits on screen
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          handleLoadMore();
        }
      },
      { rootMargin: '240px' },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, handleLoadMore]);

  const handleExportCsv = useCallback(() => {
    if (filteredItems.length === 0) return;
    const headers = [
      'Played At',
      'Track',
      'Artists',
      'Album',
      'Listener',
      'Context',
      'Duration',
      'Skipped',
      'Repeat',
      'Spotify URL',
    ];
    const rows = filteredItems.map((item) => {
      const artists = item.all_artists || item.artist_name;
      const context = isSingleTrackContext(item.context_type, item.context_uri)
        ? 'Single track'
        : item.context_name ||
          (item.context_type ? formatContextLabel(item.context_type) : '');
      const url =
        (item.spotify_url && item.spotify_url.startsWith('https://')
          ? item.spotify_url
          : spotifyUriToUrl(item.track_uri)) ?? '';
      return [
        item.played_at_local,
        item.track_name,
        artists,
        item.album_name ?? '',
        item.user_name,
        context,
        formatDuration(item.duration_ms),
        item.was_skipped ? 'Yes' : 'No',
        item.inferred_repeat ? 'Yes' : 'No',
        url,
      ]
        .map((cell) => escapeCsvCell(String(cell)))
        .join(',');
    });
    const csv = [headers.join(','), ...rows].join('\n');
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`bside-history-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
  }, [filteredItems]);

  const hasActiveLocalFilter = playbackFilter !== 'all';

  const countLabel = hasActiveLocalFilter
    ? `${filteredItems.length.toLocaleString()} of ${items.length.toLocaleString()} loaded`
    : total > 0
      ? `${total.toLocaleString()} ${total === 1 ? 'listen' : 'listens'}`
      : `${items.length.toLocaleString()} ${items.length === 1 ? 'listen' : 'listens'}`;

  const topSpacerHeight = offsets[clampedStart] ?? 0;
  const bottomSpacerHeight = Math.max(0, totalHeight - (offsets[clampedEnd] ?? totalHeight));
  const visibleSlice = flatRows.slice(clampedStart, clampedEnd);

  return (
    <div className="w-full bg-[#09090b] px-6 pt-1 pb-6 lg:px-8">
      {/* Inline Search + Sliding Segmented Filter */}
      <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2.5">
          {/* Search Input */}
          <div className="relative w-full sm:w-80">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tracks, artists, albums..."
              className="pl-8 pr-7"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="tactile-press absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--ink-muted)] transition-colors hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Segmented Playback Filter */}
          <div
            role="radiogroup"
            aria-label="Filter listens"
            className="inline-flex items-center rounded-[var(--radius-control)] border border-white/[0.08] bg-white/[0.03] p-0.5"
          >
            {FILTER_OPTIONS.map((opt) => {
              const active = playbackFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setPlaybackFilter(opt.value)}
                  className={cn(
                    'tactile-press relative cursor-pointer rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'text-white'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="history-filter-pill"
                      transition={SPRING_SNAPPY}
                      className="absolute inset-0 rounded-[6px] bg-white/[0.12] ring-1 ring-inset ring-white/[0.08]"
                    />
                  )}
                  <span className="relative z-10">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px] text-[var(--ink-secondary)] tabular-nums">
            {loading ? 'Loading...' : <RollingNumber value={countLabel} />}
          </span>
          <Button
            variant="secondary"
            size="md"
            onClick={handleExportCsv}
            disabled={loading || filteredItems.length === 0}
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </Button>
        </div>
      </div>

      {/* Main Content */}
      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-20 text-xs text-[var(--ink-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading listening history...</span>
        </div>
      ) : !loading && filteredItems.length === 0 ? (
        <div className="py-10">
          <EmptyState
            title={
              debouncedQuery || hasActiveLocalFilter
                ? 'No matching listens'
                : 'No history recorded yet'
            }
            description={
              debouncedQuery
                ? `No listens matched "${debouncedQuery}" in the current view.`
                : hasActiveLocalFilter
                  ? `No ${playbackFilter} listens found in the currently loaded history.`
                  : 'Run bside watch to begin logging Spotify Friend Activity.'
            }
            command={debouncedQuery || hasActiveLocalFilter ? undefined : 'bside watch'}
          />
        </div>
      ) : (
        <div className="mt-4">
          {/* Razor-Sharp Column Header Bar */}
          <div
            className={cn(
              HISTORY_GRID_COLS,
              'border-b border-white/[0.06] pb-2 text-[11.5px] font-medium text-[var(--ink-muted)]',
            )}
          >
            <div>Track</div>
            <div className="hidden sm:block">Listener</div>
            <div className="hidden md:block">Context</div>
            <div className="hidden text-right sm:block">Status</div>
            <div className="hidden text-right lg:block">Duration</div>
            <div className="text-right">When</div>
          </div>

          {/* Virtualized Day Groups & Track Rows */}
          <div ref={listRef} className="mt-3">
            {topSpacerHeight > 0 && (
              <div style={{ height: topSpacerHeight }} aria-hidden="true" />
            )}

            {visibleSlice.map((row) => {
              if (row.kind === 'day') {
                return (
                  <div
                    key={row.key}
                    className={cn(
                      'flex items-center gap-3',
                      row.isFirst ? 'h-[34px] pb-1.5' : 'h-[56px] pt-5 pb-1.5',
                    )}
                  >
                    <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-white">
                      {row.label}
                    </h2>
                    <div className="h-px flex-1 bg-white/[0.07]" />
                    <span className="text-[11.5px] text-[var(--ink-muted)] tabular-nums">
                      {row.count} {row.count === 1 ? 'listen' : 'listens'}
                    </span>
                  </div>
                );
              }

              const userAvatarUrl =
                row.item.user_image_url ??
                lookupAvatar(avatarMap, row.item.user_uri, row.item.user_name);

              return (
                <HistoryListenRow
                  key={row.key}
                  item={row.item}
                  isLastInGroup={row.isLastInGroup}
                  userAvatarUrl={userAvatarUrl}
                  onSelectPlaylist={onSelectPlaylist}
                  onOpenFriend={onOpenFriend}
                  onOpenContextMenu={openTrackMenu}
                />
              );
            })}

            {bottomSpacerHeight > 0 && (
              <div style={{ height: bottomSpacerHeight }} aria-hidden="true" />
            )}
          </div>
        </div>
      )}

      {/* Clean Pagination & Infinite Scroll Footer */}
      {filteredItems.length > 0 && (
        <div
          ref={sentinelRef}
          className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4"
        >
          <span className="text-xs text-[var(--ink-muted)] tabular-nums">
            {total > 0
              ? `Showing ${items.length.toLocaleString()} of ${total.toLocaleString()} listens`
              : `Showing ${items.length.toLocaleString()} listens`}
            {hasActiveLocalFilter ? ` · ${filteredItems.length} matching filter` : ''}
          </span>

          <div className="flex items-center gap-2">
            {loadingMore && (
              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--ink-secondary)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Loading more...</span>
              </span>
            )}
            {hasMore && !loadingMore && (
              <Button variant="secondary" size="sm" onClick={handleLoadMore}>
                Load more
              </Button>
            )}
          </div>
        </div>
      )}

      {contextMenu}
    </div>
  );
});
