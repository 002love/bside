import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  History as HistoryIcon,
  Loader2,
  Lock,
  Repeat,
  Search,
  SearchX,
  SkipForward,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTrackContextMenu, type TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/EmptyState';
import { PlayableCover } from '@/components/PlaybackActions';
import { PlaylistCover } from '@/components/PlaylistCover';
import { RollingNumber } from '@/components/RollingNumber';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { useVirtualWindow } from '@/hooks/useVirtualWindow';
import { appendHistoryPage, groupHistoryDays, mergeHistoryRefresh } from '@/lib/historyPages';
import { HISTORY_PAGE_SIZE, historyUrl, isHistoryPage } from '@/lib/pageRequests';
import {
  cachedResource,
  DEFAULT_STALE_TIME_MS,
  fetchResource,
  isResourceFresh,
  loadResource,
} from '@/lib/resourceCache';
import { SPOTIFY_HISTORY_LABEL } from '@/lib/spotifyHistory';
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

const DAY_HEADER_FIRST_PX = 34;
const DAY_HEADER_NEXT_PX = 56;
const LISTEN_ROW_HEIGHT_PX = 56;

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

function initialHistory(url: string) {
  const page = cachedResource(url, isHistoryPage);
  const items = page?.items ?? [];
  return {
    url,
    items,
    seen: new Set(items.map((item) => item.id)),
    offset: 0,
    total: page?.total ?? 0,
    // A concurrent load-more can observe an import before page one refreshes.
    firstPageTotal: page?.total ?? 0,
    hasMore: page?.has_more ?? false,
    loading: !page,
    moreFailed: false,
  };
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
        ) : item.imported ? (
          <span
            title="From before bside was here. Spotify’s history leaves out the playlist and whether a song was skipped."
            className="cursor-default truncate text-xs text-[var(--ink-muted)]"
          >
            {SPOTIFY_HISTORY_LABEL}
          </span>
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
      <div className="hidden text-right font-mono text-[12px] tabular-nums text-[var(--ink-muted)] lg:block">
        {formatDuration(item.duration_ms)}
      </div>

      {/* 6. When */}
      <div
        title={item.played_at_local}
        className="text-right font-mono text-[12px] tabular-nums text-[var(--ink-muted)]"
      >
        {formatRelativeTime(item.played_at_ms)}
      </div>
    </div>
  );
});

interface HistoryVirtualListProps {
  flatRows: VirtualHistoryRow[];
  offsets: number[];
  totalHeight: number;
  avatarMap: AvatarMap;
  canAutoLoad: boolean;
  onNearEnd: () => void;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenFriend?: (userUri: string) => void;
  onOpenContextMenu: (e: React.MouseEvent, target: TrackContextMenuTarget) => void;
}

const HistoryVirtualList = memo(function HistoryVirtualList({
  flatRows,
  offsets,
  totalHeight,
  avatarMap,
  canAutoLoad,
  onNearEnd,
  onSelectPlaylist,
  onOpenFriend,
  onOpenContextMenu,
}: HistoryVirtualListProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const { start: windowStart, end: windowEnd } = useVirtualWindow(listRef, offsets);
  const nearEnd = windowEnd >= flatRows.length - 12;

  useEffect(() => {
    if (canAutoLoad && flatRows.length > 0 && nearEnd) {
      onNearEnd();
    }
  }, [canAutoLoad, flatRows.length, nearEnd, onNearEnd]);

  const visibleSlice = flatRows.slice(windowStart, windowEnd);

  return (
    <div
      ref={listRef}
      className="mt-3"
      style={{
        position: 'relative',
        height: totalHeight,
        overflowAnchor: 'none',
      }}
    >
      {visibleSlice.map((row, idx) => {
        const y = offsets[windowStart + idx] ?? 0;
        const rowStyle = {
          position: 'absolute' as const,
          top: 0,
          left: 0,
          right: 0,
          height: row.height,
          transform: `translateY(${y}px)`,
          contain: 'layout style' as const,
        };

        if (row.kind === 'day') {
          return (
            <div
              key={row.key}
              style={rowStyle}
              className={cn(
                'flex items-center gap-3',
                row.isFirst ? 'h-[34px] pb-1.5' : 'h-[56px] pt-5 pb-1.5',
              )}
            >
              <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-white">
                {row.label}
              </h2>
              <div className="h-px flex-1 bg-white/[0.07]" />
              <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">
                {row.count} {row.count === 1 ? 'listen' : 'listens'}
              </span>
            </div>
          );
        }

        const userAvatarUrl =
          row.item.user_image_url ??
          lookupAvatar(avatarMap, row.item.user_uri, row.item.user_name);

        return (
          <div key={row.key} style={rowStyle}>
            <HistoryListenRow
              item={row.item}
              isLastInGroup={row.isLastInGroup}
              userAvatarUrl={userAvatarUrl}
              onSelectPlaylist={onSelectPlaylist}
              onOpenFriend={onOpenFriend}
              onOpenContextMenu={onOpenContextMenu}
            />
          </div>
        );
      })}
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
  const usersParam = useMemo(() => buildUsersParam(selectedUsers), [selectedUsers]);
  const firstPageUrl = historyUrl(usersParam, days, { query: debouncedQuery });
  const [history, setHistory] = useState(() => initialHistory(firstPageUrl));
  const { items, total, hasMore, loading, moreFailed } = history;
  const [loadingMore, setLoadingMore] = useState(false);
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  // Both request paths commit to the same snapshot before React schedules the next render.
  const historyRef = useRef(history);
  const loadingMoreRef = useRef<AbortController | null>(null);
  const lastRefresh = useRef(refreshTick);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(id);
  }, [query]);

  useEffect(() => {
    if (historyRef.current.url !== firstPageUrl) {
      historyRef.current = initialHistory(firstPageUrl);
      setHistory(historyRef.current);
    }
    // Activity can reconnect with the same URL after cleanup aborted a later page.
    if (loadingMoreRef.current === null) setLoadingMore(false);
    return () => {
      loadingMoreRef.current?.abort();
      loadingMoreRef.current = null;
    };
  }, [firstPageUrl]);

  useEffect(() => {
    const force = lastRefresh.current !== refreshTick;
    lastRefresh.current = refreshTick;
    if (!force && !historyRef.current.loading && isResourceFresh(firstPageUrl)) return;

    const controller = new AbortController();
    const { signal } = controller;
    const request = debouncedQuery
      ? fetchResource(firstPageUrl, isHistoryPage, signal)
      : loadResource(firstPageUrl, isHistoryPage, signal, {
          staleTimeMs: force ? 0 : DEFAULT_STALE_TIME_MS,
        });
    request.then((page) => {
      if (signal.aborted) return;
      const prev = historyRef.current;
      const refreshed = mergeHistoryRefresh(prev, page);
      if (refreshed.offset === 0 && (prev.offset > 0 || page.total !== prev.firstPageTotal)) {
        // A pending page still uses the pre-import offset.
        loadingMoreRef.current?.abort();
      }
      historyRef.current = {
        ...prev,
        ...refreshed,
        firstPageTotal: page.total,
        moreFailed: refreshed.offset > 0 && prev.moreFailed,
        loading: false,
      };
      setHistory(historyRef.current);
    }).catch(() => {
      if (signal.aborted || !historyRef.current.loading) return;
      historyRef.current = { ...historyRef.current, loading: false };
      setHistory(historyRef.current);
    });
    return () => controller.abort();
  }, [firstPageUrl, debouncedQuery, refreshTick]);

  const handleLoadMore = useCallback(async (manual = false) => {
    const current = historyRef.current;
    if (
      current.url !== firstPageUrl || current.loading || !current.hasMore ||
      loadingMoreRef.current || (current.moreFailed && !manual)
    ) return;
    const controller = new AbortController();
    loadingMoreRef.current = controller;
    setLoadingMore(true);
    const url = historyUrl(usersParam, days, {
      offset: current.offset + HISTORY_PAGE_SIZE,
      query: debouncedQuery,
    });
    try {
      const page = await fetchResource(url, isHistoryPage, controller.signal);
      if (controller.signal.aborted) return;
      const prev = historyRef.current;
      historyRef.current = {
        ...prev,
        items: appendHistoryPage(prev.items, page.items, prev.seen),
        total: page.total,
        offset: page.offset,
        hasMore: page.has_more,
        moreFailed: false,
      };
      setHistory(historyRef.current);
    } catch {
      if (controller.signal.aborted) return;
      historyRef.current = { ...historyRef.current, moreFailed: true };
      setHistory(historyRef.current);
    } finally {
      if (loadingMoreRef.current === controller) {
        loadingMoreRef.current = null;
        setLoadingMore(false);
      }
    }
  }, [firstPageUrl, usersParam, days, debouncedQuery]);

  const filteredItems = useMemo(() => {
    switch (playbackFilter) {
      case 'completed':
        // The Spotify history doesn't say whether a song was heard to the end.
        return items.filter((item) => !item.was_skipped && !(item.imported && item.was_skipped == null));
      case 'skipped':
        return items.filter((item) => Boolean(item.was_skipped));
      case 'repeats':
        return items.filter((item) => Boolean(item.inferred_repeat));
      default:
        return items;
    }
  }, [items, playbackFilter]);

  const dayGroups = useMemo(() => groupHistoryDays(filteredItems), [filteredItems]);

  // Flatten day headers and listens into a single variable-height list.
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

  const canAutoLoad = history.url === firstPageUrl && hasMore && !loading && !loadingMore && !moreFailed;
  const handleNearEnd = useCallback(() => {
    void handleLoadMore();
  }, [handleLoadMore]);

  useEffect(() => {
    if (!canAutoLoad || !flatRows.length) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void handleLoadMore();
      },
      { rootMargin: '240px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [canAutoLoad, flatRows.length, handleLoadMore]);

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
          (item.context_type ? formatContextLabel(item.context_type) : '') ||
          (item.imported ? SPOTIFY_HISTORY_LABEL : '');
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
        item.was_skipped ? 'Yes' : item.imported ? '' : 'No',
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

  return (
    <div className="w-full bg-[#09090b] px-6 pt-1 pb-6 lg:px-8">
      {/* Inline Search + Segmented Filter */}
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
            className="isolate inline-flex items-center rounded-[var(--radius-control)] border border-white/[0.08] bg-white/[0.03] p-0.5"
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
                      ? 'bg-white/[0.12] text-white ring-1 ring-inset ring-white/[0.08]'
                      : 'z-10 text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
                  )}
                >
                  {opt.label}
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
            icon={debouncedQuery || hasActiveLocalFilter ? SearchX : HistoryIcon}
            title={
              debouncedQuery || hasActiveLocalFilter
                ? 'No matching listens'
                : 'No songs here yet'
            }
            description={
              debouncedQuery
                ? `No listens matched "${debouncedQuery}" in the current view.`
                : hasActiveLocalFilter
                  ? `No ${playbackFilter} listens found in the currently loaded history.`
                  : 'Every song you and your friends play while bside is running lands in this list.'
            }
          />
        </div>
      ) : (
        <div className="mt-4">
          {/* Razor-Sharp Column Header Bar */}
          <div
            className={cn(
              HISTORY_GRID_COLS,
              'border-b border-white/[0.06] pb-2 text-[12px] font-medium text-[var(--ink-muted)]',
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
          <HistoryVirtualList
            flatRows={flatRows}
            offsets={offsets}
            totalHeight={totalHeight}
            avatarMap={avatarMap}
            canAutoLoad={canAutoLoad}
            onNearEnd={handleNearEnd}
            onSelectPlaylist={onSelectPlaylist}
            onOpenFriend={onOpenFriend}
            onOpenContextMenu={openTrackMenu}
          />
        </div>
      )}

      {/* Clean Pagination & Infinite Scroll Footer */}
      {(filteredItems.length > 0 || hasMore) && (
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
              <Button variant="secondary" size="sm" onClick={() => void handleLoadMore(true)}>
                {moreFailed ? 'Retry loading more' : 'Load more'}
              </Button>
            )}
          </div>
        </div>
      )}

      {contextMenu}
    </div>
  );
});
