import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Download,
  History as HistoryIcon,
  Lock,
  Repeat,
  Search,
  SearchX,
  SkipForward,
} from 'lucide-react';
import { RebuiltField } from '@/components/library/LibraryRebuiltParts';
import { EmptySongs } from '@/components/library/SearchParts';
import { Button } from '@/components/ui/button';
import { useTrackContextMenu, type TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { EmptyState } from '@/components/EmptyState';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { PlayableCover } from '@/components/PlaybackActions';
import { PlaylistCover } from '@/components/PlaylistCover';
import { RollingNumber } from '@/components/RollingNumber';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { useVirtualWindow } from '@/hooks/useVirtualWindow';
import { appendHistoryPage, groupHistoryDays, mergeHistoryRefresh } from '@/lib/historyPages';
import { fetchWholeHistory, historyCsv } from '@/lib/historyExport';
import { HISTORY_PAGE_SIZE, historyUrl, isHistoryPage, type ListenKind } from '@/lib/pageRequests';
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

const DAY_HEADER_FIRST_PX = 34;
const DAY_HEADER_NEXT_PX = 56;
const LISTEN_ROW_HEIGHT_PX = 56;

const FILTER_OPTIONS: { value: ListenKind; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'completed', label: 'Completed' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'repeats', label: 'Repeats' },
];

const KIND_IS_EMPTY: Record<ListenKind, string> = {
  all: '',
  completed: 'No song was heard to the end in this time.',
  skipped: 'No song was skipped in this time.',
  repeats: 'No song was on repeat in this time.',
};

const HISTORY_GRID_COLS =
  'grid grid-cols-[minmax(0,1fr)_18px_76px] @xl:grid-cols-[minmax(0,1fr)_140px_48px_18px_76px] @3xl:grid-cols-[minmax(0,1fr)_140px_200px_48px_18px_76px] @4xl:grid-cols-[minmax(0,1fr)_150px_220px_48px_18px_56px_76px] items-center gap-3';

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
      /** Null while the rest of the day is not loaded yet. */
      count: number | null;
      isFirst: boolean;
      height: number;
    }
  | {
      kind: 'listen';
      key: number;
      item: ListenRecord;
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
  userAvatarUrl: string | null;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenFriend?: (userUri: string) => void;
  onOpenContextMenu: (e: React.MouseEvent, target: TrackContextMenuTarget) => void;
}

const HistoryListenRow = memo(function HistoryListenRow({
  item,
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
  // Without a picture, the cover itself is a lock.
  const showPrivateLock =
    Boolean(item.context_image_url) &&
    shouldShowPrivateLock(item.context_is_private, item.context_type);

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
          artists: item.artist_uri ? [{ uri: item.artist_uri, name: item.artist_name }] : [],
          album:
            item.album_uri && item.album_name
              ? { uri: item.album_uri, name: item.album_name }
              : null,
          onOpenFriend,
          onSelectPlaylist,
        })
      }
      className={cn(
        HISTORY_GRID_COLS,
        'group -mx-2.5 h-[56px] rounded-[6px] px-2.5 hover:bg-white/[0.04]',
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
                className="shrink-0 cursor-default text-[12px] text-[var(--ink-muted)]"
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
              className="font-medium text-white/90 @xl:hidden"
            >
              {item.user_name}
            </button>
            <span className="@xl:hidden"> &middot; </span>
            {artists}
            {item.album_name && (
              <span className="hidden text-[var(--ink-muted)] @5xl:inline">
                {' '}
                &middot; {item.album_name}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 2. Listener */}
      <div className="hidden min-w-0 @xl:flex @xl:items-center">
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
      <div className="hidden min-w-0 @3xl:flex @3xl:items-center">
        {contextLabel ? (
          hasClickableContext && item.context_uri ? (
            <button
              type="button"
              onClick={() => onSelectPlaylist?.(item.context_uri!)}
              className="tactile-press inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[4px] text-left text-xs text-[var(--ink-secondary)] hover:text-white"
              title={`Open ${contextLabel}`}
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
                <Lock className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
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
                <Lock className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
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
      <div className="hidden items-center justify-end gap-1.5 @xl:flex">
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

      {/* 5. Liked Songs and playlists */}
      <RowSaveButton
        song={{
          uri: item.track_uri,
          name: item.track_name,
          artistNames: item.artist_name,
          coverUrl: item.cover_url,
        }}
      />

      {/* 6. Duration */}
      <div className="hidden text-right font-mono text-[12px] tabular-nums text-[var(--ink-muted)] @4xl:block">
        {formatDuration(item.duration_ms)}
      </div>

      {/* 7. When */}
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
              {row.count !== null && (
                <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {row.count} {row.count === 1 ? 'listen' : 'listens'}
                </span>
              )}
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
  const [kind, setKind] = useState<ListenKind>('all');
  /** On phones the search and the filters stay out of the way until they are wanted. */
  const [showsTools, setShowsTools] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const toolsId = useId();
  const usersParam = useMemo(() => buildUsersParam(selectedUsers), [selectedUsers]);
  const firstPageUrl = historyUrl(usersParam, days, { query: debouncedQuery, kind });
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
      kind,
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
  }, [firstPageUrl, usersParam, days, debouncedQuery, kind]);

  const dayGroups = useMemo(() => groupHistoryDays(items), [items]);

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
        count: hasMore && gIdx === dayGroups.length - 1 ? null : group.items.length,
        isFirst,
        height: isFirst ? DAY_HEADER_FIRST_PX : DAY_HEADER_NEXT_PX,
      });
      for (let i = 0; i < group.items.length; i += 1) {
        rows.push({
          kind: 'listen',
          key: group.items[i].id,
          item: group.items[i],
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
  }, [dayGroups, hasMore]);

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

  const exportRef = useRef<AbortController | null>(null);
  useEffect(() => () => exportRef.current?.abort(), []);
  const handleExport = async () => {
    const controller = new AbortController();
    exportRef.current = controller;
    setExporting(true);
    setExportFailed(false);
    try {
      const selection = { users: usersParam, days, query: debouncedQuery, kind };
      const listens = await fetchWholeHistory(selection, controller.signal);
      if (controller.signal.aborted) return;
      const stamp = new Date().toISOString().slice(0, 10);
      downloadTextFile(`bside-history-${stamp}.csv`, historyCsv(listens), 'text/csv;charset=utf-8');
    } catch {
      if (!controller.signal.aborted) setExportFailed(true);
    } finally {
      if (!controller.signal.aborted) setExporting(false);
    }
  };

  const isFiltered = kind !== 'all';
  const count = total || items.length;
  const countLabel = `${count.toLocaleString()} ${count === 1 ? 'listen' : 'listens'}`;

  return (
    <div className="@container w-full">
      <div className="px-6 pt-1 pb-6 @xl:px-8">
        <div className="flex flex-col gap-x-6 gap-y-1.5 @3xl:flex-row @3xl:items-center @3xl:justify-between">
          <div className="flex h-10 items-center justify-between gap-3 @xl:hidden">
            <span className="text-[13px] text-[var(--ink-secondary)] tabular-nums">
              {!loading && countLabel}
            </span>
            <button
              type="button"
              aria-expanded={showsTools}
              aria-controls={toolsId}
              onClick={() => setShowsTools((shows) => !shows)}
              className={cn(
                '-mr-1 flex h-10 cursor-pointer items-center gap-2 rounded-[4px] px-1 text-[14px] focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
                showsTools || isFiltered || query ? 'text-white' : 'text-[var(--ink-secondary)]',
              )}
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              {isFiltered ? FILTER_OPTIONS.find((it) => it.value === kind)?.label : query || 'Search and filter'}
            </button>
          </div>
          <div
            id={toolsId}
            className={cn(
              'flex-1 flex-wrap items-center gap-x-6 gap-y-1.5 @xl:flex',
              showsTools ? 'flex' : 'hidden',
            )}
          >
            <RebuiltField
              value={query}
              label="Search songs, artists, albums"
              clearLabel="Clear search"
              onChange={setQuery}
              className="w-full @xl:w-72"
            />
            <div role="radiogroup" aria-label="Filter listens" className="flex gap-x-[18px]">
              {FILTER_OPTIONS.map((opt) => {
                const active = kind === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setKind(opt.value)}
                    className={cn(
                      'h-10 cursor-pointer rounded-[4px] text-[14px] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
                      active ? 'text-white' : 'text-[var(--ink-secondary)]',
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div
            className={cn(
              'items-center justify-between gap-3 @xl:flex',
              showsTools ? 'flex' : 'hidden',
            )}
          >
            <span
              role={exportFailed ? 'alert' : undefined}
              className={cn(
                'text-[13px] tabular-nums',
                exportFailed ? 'text-[#ff9ea2]' : 'text-[var(--ink-secondary)] @max-xl:hidden',
              )}
            >
              {exportFailed
                ? 'The export did not work. Try again.'
                : !loading && <RollingNumber value={countLabel} />}
            </span>
            <Button
              variant="secondary"
              size="md"
              onClick={() => void handleExport()}
              disabled={loading || exporting || items.length === 0}
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exporting ? 'Exporting' : 'Export CSV'}</span>
            </Button>
          </div>
        </div>

        {/* Main Content */}
        {loading && items.length === 0 ? (
          <div className="mt-6">
            <EmptySongs count={10} />
          </div>
        ) : !loading && items.length === 0 ? (
          <div className="py-10">
            <EmptyState
              icon={debouncedQuery || isFiltered ? SearchX : HistoryIcon}
              title={
                debouncedQuery || isFiltered
                  ? 'No matching listens'
                  : 'No songs here yet'
              }
              description={
                debouncedQuery
                  ? `No listens matched "${debouncedQuery}" in the current view.`
                  : isFiltered
                    ? KIND_IS_EMPTY[kind]
                    : 'Every song you and your friends play while bside is running lands in this list.'
              }
            />
          </div>
        ) : (
          <div className="mt-4">
            <div
              className={cn(
                HISTORY_GRID_COLS,
                'pb-2 text-[12px] text-[var(--ink-muted)] @max-xl:hidden',
              )}
            >
              <div>Track</div>
              <div className="hidden @xl:block">Listener</div>
              <div className="hidden @3xl:block">Context</div>
              <div className="hidden text-right @xl:block">Status</div>
              <div />
              <div className="hidden text-right @4xl:block">Duration</div>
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
        {items.length > 0 && (
          <div
            ref={sentinelRef}
            className="mt-6 flex flex-wrap items-center justify-between gap-3 pt-2"
          >
            <span className="text-xs text-[var(--ink-muted)] tabular-nums">
              {total > 0
                ? `Showing ${items.length.toLocaleString()} of ${total.toLocaleString()} listens`
                : `Showing ${items.length.toLocaleString()} listens`}
            </span>

            <div className="flex items-center gap-2">
              {loadingMore && (
                <span className="text-xs text-[var(--ink-secondary)]">Loading more</span>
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
    </div>
  );
});
