import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  LayoutGrid,
  Link2,
  ListMusic,
  ChevronLeft,
  Lock,
  PanelLeft,
  Pause,
  Play,
  Search,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AmbientArtGlow } from '@/components/ui/motion';
import { VirtualList } from '@/components/ui/VirtualList';
import { CoverArt } from '@/components/CoverArt';
import { EmptyState } from '@/components/EmptyState';
import { PlaylistCover } from '@/components/PlaylistCover';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { PixelEq } from '@/components/PixelEq';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { usePlayerState } from '@/headless';
import { useCoverAccent, type AccentPalette } from '@/lib/extractColor';
import {
  canonicalLiveContextUri,
  contextsUrl,
  isContextList,
  isTrackList,
  playlistTracksUrl,
} from '@/lib/pageRequests';
import {
  cachedResource,
  DEFAULT_STALE_TIME_MS,
  isResourceFresh,
  loadResource,
  type Validator,
} from '@/lib/resourceCache';
import {
  cn,
  downloadTextFile,
  escapeCsvCell,
  formatContextLabel,
  formatDuration,
  formatRelativeTime,
  formatTotalTime,
  isDjContext,
  isLikedSongsContext,
  isPersonalPrivateContext,
  isSingleTrackContext,
  matchesSelectedUsers,
  spotifyUriToUrl,
} from '@/lib/utils';
import {
  buildUsersParam,
  type AvatarMap,
  type ContextListener,
  type ContextSummary,
  type LiveFriendItem,
  type LiveSnapshot,
  type RebuiltTrack,
} from '@/types/api';

export interface PlaylistsTabProps {
  selectedUsers: string[];
  days: number | null;
  refreshTick: number;
  liveSnapshot: LiveSnapshot | null;
  avatarMap: AvatarMap;
  focusedContextUri?: string | null;
  onClearFocusedContext?: () => void;
  onSelectContextUri?: (contextUri: string) => void;
  onOpenFriend?: (userUri: string) => void;
}

type TypeFilter = 'all' | 'playlist' | 'album' | 'private';
type SortOption = 'plays' | 'recent' | 'tracks' | 'name';
type ViewMode = 'library' | 'gallery';

/** Heights of the rows in the two virtualized lists, each with a 2px gap below. */
const RAIL_ROW_PX = 62;
const RAIL_PADDING_PX = 8;
const TRACK_ROW_PX = 58;

const TYPE_FILTERS: { id: TypeFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'playlist', label: 'Playlists' },
  { id: 'album', label: 'Albums' },
  { id: 'private', label: 'Private' },
];

const SORT_OPTIONS: { id: SortOption; label: string }[] = [
  { id: 'plays', label: 'Most played' },
  { id: 'recent', label: 'Recently played' },
  { id: 'tracks', label: 'Most tracks' },
  { id: 'name', label: 'Name A–Z' },
];

function contextTypeLabel(type?: string | null, uri?: string | null): string {
  if (isLikedSongsContext(type, uri)) return 'Liked Songs';
  if (isDjContext(type, uri)) return 'DJ';
  if (isSingleTrackContext(type, uri)) return 'Single track';
  if (!type && uri) {
    const lower = uri.toLowerCase();
    if (lower.startsWith('spotify:station:') || lower.startsWith('spotify:radio:')) {
      return 'Radio';
    }
    if (lower.startsWith('spotify:search:')) {
      return 'Search';
    }
  }
  return formatContextLabel(type);
}

function contextKey(c: ContextSummary): string {
  return `${c.user_uri}::${c.context_uri || c.context_name || c.context_type}`;
}

function contextDisplayName(c: ContextSummary): string {
  if (isLikedSongsContext(c.context_type, c.context_uri)) {
    return 'Liked Songs';
  }
  if (isDjContext(c.context_type, c.context_uri)) {
    return 'DJ';
  }
  if (isSingleTrackContext(c.context_type, c.context_uri)) {
    return 'Single track';
  }
  if (c.context_name) {
    return c.context_name;
  }
  const typeLabel = contextTypeLabel(c.context_type, c.context_uri);
  if (c.is_private) {
    return `Private ${typeLabel}`;
  }
  const t = (c.context_type ?? '').toLowerCase();
  if (t === 'radio' || t === 'station' || t === 'other' || t === 'search') {
    return typeLabel;
  }
  return c.context_uri || typeLabel;
}

function resolveContextListeners(ctx: ContextSummary): ContextListener[] {
  if (ctx.listeners && ctx.listeners.length > 0) {
    return ctx.listeners;
  }
  return [
    {
      user_uri: ctx.user_uri,
      user_name: ctx.user_name,
      image_url: null,
    },
  ];
}

function isAlbumContext(ctx: ContextSummary): boolean {
  return (ctx.context_type ?? '').toLowerCase() === 'album';
}

function isPlaylistLikeContext(ctx: ContextSummary): boolean {
  const t = (ctx.context_type ?? '').toLowerCase();
  return (
    t === 'playlist' ||
    isLikedSongsContext(ctx.context_type, ctx.context_uri) ||
    isDjContext(ctx.context_type, ctx.context_uri)
  );
}

const collator = new Intl.Collator();
const NO_LISTENERS: LiveFriendItem[] = [];
const NO_TRACKS: RebuiltTrack[] = [];
const NO_CONTEXTS: ContextSummary[] = [];

function sameLiveMembership(
  prev: Map<string, string[]>,
  next: Map<string, LiveFriendItem[]>,
): boolean {
  if (prev.size !== next.size) return false;
  for (const [uri, listeners] of next) {
    const prevUsers = prev.get(uri);
    if (!prevUsers || prevUsers.length !== listeners.length) return false;
    for (let i = 0; i < listeners.length; i += 1) {
      if (prevUsers[i] !== listeners[i].user_uri) return false;
    }
  }
  return true;
}

function useLibraryResource<T>(url: string | null, validate: Validator<T[]>, refreshTick: number) {
  const initial = useMemo(() => ({
    url,
    data: url ? cachedResource(url, validate) : null,
  }), [url, validate]);
  const [result, setResult] = useState(initial);
  const lastRefresh = useRef(refreshTick);
  if (result.url !== url) setResult(initial);

  useEffect(() => {
    if (!url) return;
    const force = lastRefresh.current !== refreshTick;
    lastRefresh.current = refreshTick;
    if (!force && initial.data && isResourceFresh(url)) return;
    const controller = new AbortController();
    const { signal } = controller;
    loadResource(url, validate, signal, { staleTimeMs: force ? 0 : DEFAULT_STALE_TIME_MS })
      .then((data) => {
        if (!signal.aborted) setResult({ url, data });
      })
      .catch(() => {
        if (!signal.aborted) setResult((prev) => prev.data ? prev : { url, data: [] });
      });
    return () => controller.abort();
  }, [url, initial, validate, refreshTick]);

  return result.url === url ? result.data : initial.data;
}

function useSplitView() {
  const [query] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia?.('(min-width: 768px)') : undefined,
  );
  const [split, setSplit] = useState(() => query?.matches ?? true);
  useLayoutEffect(() => {
    if (!query) return;
    const update = () => setSplit(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return split;
}

function indexContext(ctx: ContextSummary) {
  const displayName = contextDisplayName(ctx);
  const type = contextTypeLabel(ctx.context_type, ctx.context_uri);
  return {
    ctx,
    key: contextKey(ctx),
    displayName,
    search: [displayName, ctx.user_name, ctx.context_owner, type].join('\n').toLowerCase(),
  };
}

type LibraryEntry = ReturnType<typeof indexContext>;
type SelectContext = (entry: LibraryEntry, switchToLibrary?: boolean) => void;

interface PlaylistRailItemProps {
  entry: LibraryEntry;
  isSelected: boolean;
  isLive: boolean;
  onSelect: SelectContext;
}

const PlaylistRailItem = memo(function PlaylistRailItem({
  entry,
  isSelected,
  isLive,
  onSelect,
}: PlaylistRailItemProps) {
  const { ctx, key: itemKey, displayName } = entry;
  const isPersonalPrivate = isPersonalPrivateContext(ctx.context_type, ctx.context_uri, displayName);
  const isPrivate = ctx.is_private || isPersonalPrivate;
  const showPrivateLock = isPrivate && !isPersonalPrivate;
  const typeLabel = contextTypeLabel(ctx.context_type, ctx.context_uri);
  const itemPalette = useCoverAccent(isLive ? ctx.image_url : null, isLive ? itemKey : null);

  return (
    <button
      type="button"
      onClick={() => onSelect(entry)}
      className={cn(
        'group tactile-press relative flex h-[60px] w-full items-center gap-3 rounded-[8px] px-2.5 text-left transition-colors duration-150 cursor-pointer',
        isSelected ? 'z-0 bg-white/[0.1]' : 'z-10 hover:bg-white/[0.055]',
      )}
    >
      <div className="relative z-10 shrink-0">
        <PlaylistCover
          imageUrl={ctx.image_url}
          name={displayName}
          contextType={ctx.context_type}
          contextUri={ctx.context_uri}
          isPrivate={isPrivate}
          size="md"
          disableCrossfade
          hoverZoom
          className="h-11 w-11 rounded-[7px]"
        />
      </div>

      <div className="relative z-10 min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                'truncate text-[13px] font-medium leading-snug tracking-[-0.01em]',
                isSelected ? 'text-white' : 'text-[var(--ink-primary)]',
              )}
            >
              {displayName}
            </span>
            {showPrivateLock && (
              <Lock
                aria-label="Private"
                className="h-3 w-3 shrink-0 text-[var(--ink-muted)]"
              />
            )}
          </div>
          {isLive && <PixelEq active color={itemPalette.accent} className="h-3 shrink-0" />}
        </div>

        <p className="mt-0.5 truncate text-xs text-[var(--ink-muted)] tabular-nums">
          <span className="text-[var(--ink-secondary)]">{ctx.user_name}</span>
          {typeLabel === displayName ? '' : ` · ${typeLabel}`}
          {' · '}
          {ctx.unique_tracks} {ctx.unique_tracks === 1 ? 'track' : 'tracks'}
        </p>
      </div>
    </button>
  );
});

interface GalleryTileProps {
  entry: LibraryEntry;
  tileRef: (node: HTMLButtonElement | null) => void;
  liveHere: LiveFriendItem[];
  selectedUsers: string[];
  avatarMap: AvatarMap;
  onSelect: SelectContext;
}

const GalleryTile = memo(function GalleryTile({
  entry,
  tileRef,
  liveHere,
  selectedUsers,
  avatarMap,
  onSelect,
}: GalleryTileProps) {
  const { ctx, key: itemKey, displayName } = entry;
  const isPersonalPrivate = isPersonalPrivateContext(ctx.context_type, ctx.context_uri, displayName);
  const isPrivate = ctx.is_private || isPersonalPrivate;
  const showPrivateLock = isPrivate && !isPersonalPrivate;
  const ownerName = ctx.context_owner || ctx.user_name;
  const isLive = liveHere.length > 0;
  const listeners = resolveContextListeners(ctx).filter((l) =>
    matchesSelectedUsers(selectedUsers, l.user_uri, l.user_name),
  );
  const tilePalette = useCoverAccent(isLive ? ctx.image_url : null, isLive ? itemKey : null);

  return (
    <button
      ref={tileRef}
      data-gallery-key={itemKey}
      type="button"
      onClick={() => onSelect(entry, true)}
      className="group tactile-press flex min-w-0 w-full flex-col rounded-[10px] text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ember)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090b]"
    >
      <div className="relative w-full">
        <PlaylistCover
          imageUrl={ctx.image_url}
          name={displayName}
          contextType={ctx.context_type}
          contextUri={ctx.context_uri}
          isPrivate={isPrivate}
          size="fluid"
          hoverZoom
          disableCrossfade
        />

        {isLive && (
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full bg-black/80 px-2.5 py-1 text-[12px] font-medium text-white ring-1 ring-white/15">
            <PixelEq active color={tilePalette.accent} className="h-2.5" />
            <span>Live</span>
          </div>
        )}

        {showPrivateLock && !isLive && (
          <div
            title="Private collection"
            className="pointer-events-none absolute top-2.5 right-2.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/80 text-[var(--ink-secondary)] ring-1 ring-white/12"
          >
            <Lock className="h-3 w-3" />
          </div>
        )}
      </div>

      <div className="mt-2.5 w-full space-y-1 px-0.5">
        <h3 className="line-clamp-1 text-[13.5px] font-medium leading-snug tracking-[-0.01em] text-white transition-colors group-hover:text-white">
          {displayName}
        </h3>
        <p className="truncate text-xs text-[var(--ink-secondary)] tabular-nums">
          {ownerName || contextTypeLabel(ctx.context_type, ctx.context_uri)}
          {' · '}
          {ctx.unique_tracks} {ctx.unique_tracks === 1 ? 'track' : 'tracks'}
          {' · '}
          {ctx.total_plays} {ctx.total_plays === 1 ? 'play' : 'plays'}
        </p>
        {listeners.length > 0 && (
          <div className="flex items-center gap-1.5 pt-0.5">
            <div className="flex items-center -space-x-1.5">
              {(isLive ? liveHere : listeners).slice(0, 3).map((person) => {
                const uri = person.user_uri;
                const name = person.user_name;
                const img =
                  ('user_image_url' in person ? person.user_image_url : person.image_url) ??
                  lookupAvatar(avatarMap, uri, name);
                return (
                  <UserAvatar
                    disableCrossfade
                    key={uri}
                    name={name}
                    imageUrl={img}
                    size="xs"
                    isLive={isLive}
                    ringColor={isLive ? tilePalette.accent : undefined}
                  />
                );
              })}
            </div>
            <span className="truncate text-[12px] text-[var(--ink-muted)]">
              {isLive
                ? liveHere.map((l) => l.user_name).join(', ')
                : listeners.length > 1
                  ? `${listeners.length} listeners`
                  : listeners[0]?.user_name}
            </span>
          </div>
        )}
      </div>
    </button>
  );
});

const GALLERY_GAP = 24;
const TILE_DETAILS_HEIGHT = 76;

function galleryLayout(width: number) {
  const viewport = window.innerWidth;
  let columns = viewport >= 1280 ? 5 : viewport >= 768 ? 4 : viewport >= 640 ? 3 : 2;
  const rowHeight = () => (width + GALLERY_GAP) / columns + TILE_DETAILS_HEIGHT;
  // Leave room for partial rows and one overscan row on either side on tall displays.
  while (columns > 2 && (Math.ceil(window.innerHeight / rowHeight()) + 3) * columns >= 48) {
    columns--;
  }
  const visibleRows = Math.floor(47 / columns) - 3;
  return { columns, height: Math.max(rowHeight(), Math.ceil(window.innerHeight / visibleRows)) };
}

interface GalleryProps extends Omit<GalleryTileProps, 'entry' | 'liveHere' | 'tileRef'> {
  entries: LibraryEntry[];
  listeners: Map<string, LiveFriendItem[]>;
}

function Gallery({ entries, listeners, selectedUsers, avatarMap, onSelect }: GalleryProps) {
  const container = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const restoreFocus = useCallback((tile: HTMLButtonElement | null) => {
    if (!tile || tile.dataset.galleryKey !== pendingFocus.current) return;
    pendingFocus.current = null;
    if (document.activeElement === document.body) tile.focus();
  }, []);
  const [{ columns, height }, setLayout] = useState(() => galleryLayout(window.innerWidth));
  useLayoutEffect(() => {
    const node = container.current;
    if (!node) return;
    const measure = () => {
      const next = galleryLayout(node.clientWidth || window.innerWidth);
      const focused = document.activeElement;
      if (next.columns !== columns && focused instanceof HTMLButtonElement && node.contains(focused)) {
        pendingFocus.current = focused.dataset.galleryKey ?? null;
      }
      setLayout((prev) => prev.columns === next.columns && prev.height === next.height ? prev : next);
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [columns]);
  // A deep row may be outside the virtual window after reflow. Bring it into
  // range first, then restore focus when its button mounts.
  useLayoutEffect(() => {
    const node = container.current;
    const scroller = node?.parentElement;
    if (!node || !scroller || pendingFocus.current === null) return;
    const index = entries.findIndex((entry) => entry.key === pendingFocus.current);
    if (index < 0 || document.activeElement !== document.body) {
      pendingFocus.current = null;
      return;
    }
    const top = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollBy({ top: top + Math.floor(index / columns) * height, behavior: 'instant' });
  }, [columns, entries, height]);
  const rows = useMemo(() => {
    const result: LibraryEntry[][] = [];
    for (let i = 0; i < entries.length; i += columns) result.push(entries.slice(i, i + columns));
    return result;
  }, [entries, columns]);

  return (
    <div ref={container} className="pb-8">
      <VirtualList
        key={columns}
        items={rows}
        rowHeight={height}
        overscanPx={height}
        getKey={(row) => row[0].key}
        renderRow={(row) => (
          <div
            className="grid"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: GALLERY_GAP }}
          >
            {row.map((entry) => (
              <GalleryTile
                key={entry.key}
                tileRef={restoreFocus}
                entry={entry}
                liveHere={listeners.get(entry.ctx.context_uri) ?? NO_LISTENERS}
                selectedUsers={selectedUsers}
                avatarMap={avatarMap}
                onSelect={onSelect}
              />
            ))}
          </div>
        )}
      />
    </div>
  );
}

interface PlaylistTrackRowProps {
  track: RebuiltTrack;
  idx: number;
  spinningNow: LiveFriendItem[];
  isPlayerTrack: boolean;
  isPlayerTrackPlaying: boolean;
  maxTrackPlays: number;
  playableContextUri: string | null;
  headerContextType: string;
  headerTitle: string;
  selectedPalette: AccentPalette;
  avatarMap: AvatarMap;
  openTrackMenu: ReturnType<typeof useTrackContextMenu>['openTrackMenu'];
  play: ReturnType<typeof usePlayerState>['play'];
  togglePlay: ReturnType<typeof usePlayerState>['togglePlay'];
}

const PlaylistTrackRow = memo(function PlaylistTrackRow({
  track, idx, spinningNow, isPlayerTrack, isPlayerTrackPlaying, maxTrackPlays,
  playableContextUri, headerContextType, headerTitle, selectedPalette, avatarMap,
  openTrackMenu, play, togglePlay,
}: PlaylistTrackRowProps) {
  const trackUrl =
    (track.spotify_url && track.spotify_url.startsWith('https://')
      ? track.spotify_url
      : spotifyUriToUrl(track.track_uri)) ?? null;
  const isSpinning = spinningNow.length > 0;
  const isHighlighted = isSpinning || isPlayerTrack;
  const playBarPct =
    track.play_count > 0
      ? Math.max(8, Math.round((track.play_count / maxTrackPlays) * 100))
      : 0;

  const handlePlayRow = () => {
    if (isPlayerTrack) {
      void togglePlay();
    } else if (playableContextUri) {
      void play({
        context_uri: playableContextUri,
        skip_to_uri: track.track_uri,
      });
    } else {
      void play({ track_uri: track.track_uri });
    }
  };

  return (
    <div
      onContextMenu={(e) =>
        openTrackMenu(e, {
          trackUri: track.track_uri,
          trackName: track.track_name,
          spotifyUrl: trackUrl,
          contextUri: playableContextUri,
          contextType: headerContextType,
          contextLabel: headerTitle,
        })
      }
      style={
        isHighlighted
          ? { backgroundColor: `rgba(${selectedPalette.rgb}, 0.12)` }
          : undefined
      }
      className={cn(
        'group grid grid-cols-[24px_minmax(0,1fr)_40px] sm:grid-cols-[36px_minmax(0,1fr)_96px_64px] xl:grid-cols-[36px_minmax(0,1fr)_minmax(0,0.45fr)_96px_64px] h-14 items-center gap-3 rounded-[7px] px-2 -mx-2 transition-colors duration-150',
        !isHighlighted && 'hover:bg-white/[0.06]',
      )}
    >
      {/* # Index / Play Toggle / Live EQ */}
      <div className="flex items-center justify-center">
        <button
          type="button"
          onClick={handlePlayRow}
          title={
            isPlayerTrackPlaying
              ? `Pause ${track.track_name}`
              : `Play ${track.track_name}`
          }
          aria-label={
            isPlayerTrackPlaying
              ? `Pause ${track.track_name}`
              : `Play ${track.track_name}`
          }
          className="tactile-press-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] text-white transition-colors hover:bg-white/[0.1]"
        >
          {isPlayerTrackPlaying ? (
            <>
              <span className="flex items-center justify-center group-hover:hidden">
                <PixelEq active color={selectedPalette.accent} className="h-3.5" />
              </span>
              <Pause className="hidden h-3.5 w-3.5 fill-current group-hover:block" />
            </>
          ) : isSpinning ? (
            <>
              <span className="flex items-center justify-center group-hover:hidden">
                <PixelEq active color={selectedPalette.accent} className="h-3.5" />
              </span>
              <Play className="hidden h-3.5 w-3.5 translate-x-[0.5px] fill-current group-hover:block" />
            </>
          ) : (
            <>
              <span className="text-xs text-[var(--ink-muted)] tabular-nums group-hover:hidden">
                {idx + 1}
              </span>
              <Play className="hidden h-3.5 w-3.5 translate-x-[0.5px] fill-current group-hover:block" />
            </>
          )}
        </button>
      </div>

      {/* 40x40 Cover + Title + Artist */}
      <div className="flex min-w-0 items-center gap-3">
        <CoverArt
          src={track.cover_url}
          alt={track.track_name}
          size="sm"
          kind="track"
          hoverZoom
          disableCrossfade
          className="h-10 w-10 rounded-[6px]"
        />
        <div className="min-w-0 flex-1">
          {trackUrl ? (
            <a
              href={trackUrl}
              target="_blank"
              rel="noreferrer"
              style={isHighlighted ? { color: selectedPalette.accent } : undefined}
              className={cn(
                'block truncate text-[13.5px] font-medium leading-snug transition-colors hover:underline',
                !isHighlighted && 'text-white',
              )}
            >
              {track.track_name}
            </a>
          ) : (
            <div
              style={isHighlighted ? { color: selectedPalette.accent } : undefined}
              className={cn(
                'truncate text-[13.5px] font-medium leading-snug',
                !isHighlighted && 'text-white',
              )}
            >
              {track.track_name}
            </div>
          )}
          <div className="mt-0.5 flex items-center gap-1.5">
            <span className="truncate text-xs text-[var(--ink-secondary)]">
              {track.all_artists}
            </span>
            {isSpinning && (
              <span className="inline-flex shrink-0 items-center -space-x-1">
                {spinningNow.map((lf) => (
                  <UserAvatar
                    disableCrossfade
                    key={lf.user_uri}
                    name={lf.user_name}
                    imageUrl={
                      lf.user_image_url ??
                      lookupAvatar(avatarMap, lf.user_uri, lf.user_name)
                    }
                    size="xs"
                    isLive
                    ringColor={selectedPalette.accent}
                  />
                ))}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Album */}
      <div className="hidden xl:block min-w-0 truncate text-xs text-[var(--ink-secondary)]">
        {track.album_name || '—'}
      </div>

      {/* Proportional Accent Play Bar + Count */}
      <div className="flex items-center justify-end gap-2">
        <div className="h-1 w-12 overflow-hidden rounded-full bg-white/[0.08] max-sm:hidden">
          <div
            className="h-full w-full origin-left rounded-full transition-[transform,background-color] duration-300"
            style={{
              transform: `scaleX(${playBarPct / 100})`,
              backgroundColor: selectedPalette.accent,
            }}
          />
        </div>
        <span
          style={isHighlighted ? { color: selectedPalette.accent } : undefined}
          className={cn(
            'min-w-[22px] text-right text-xs font-medium tabular-nums',
            !isHighlighted && 'text-[var(--ink-primary)]',
          )}
        >
          {track.play_count}
        </span>
      </div>

      {/* Duration */}
      <div className="hidden text-right font-mono text-xs text-[var(--ink-muted)] tabular-nums sm:block">
        {formatDuration(track.duration_ms)}
      </div>
    </div>
  );
});

export const PlaylistsTab = memo(function PlaylistsTab({
  selectedUsers,
  days,
  refreshTick,
  liveSnapshot,
  avatarMap,
  focusedContextUri,
  onClearFocusedContext,
  onSelectContextUri,
  onOpenFriend,
}: PlaylistsTabProps) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('plays');
  const [viewMode, setViewMode] = useState<ViewMode>('library');
  const [playlistQuery, setPlaylistQuery] = useState('');
  const deferredPlaylistQuery = useDeferredValue(playlistQuery);
  const [trackQuery, setTrackQuery] = useState('');
  const deferredTrackQuery = useDeferredValue(trackQuery);
  // Phones show the list or one playlist. The route says which, except for contexts without a URI.
  const [openWithoutUri, setOpenWithoutUri] = useState(false);
  const detailOpen = Boolean(focusedContextUri) || openWithoutUri;
  const split = useSplitView();
  const showInspector = viewMode === 'library' && (split || detailOpen);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [copiedUrls, setCopiedUrls] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);

  const railRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const [previousFocus, setPreviousFocus] = useState(focusedContextUri);

  // Reset route-specific filters before committing a request for a new deep link.
  if (previousFocus !== focusedContextUri) {
    setPreviousFocus(focusedContextUri);
    if (focusedContextUri) {
      setOpenWithoutUri(false);
      setTypeFilter('all');
      setPlaylistQuery('');
      setTrackQuery('');
      setViewMode('library');
    }
  }

  const privateOnly = typeFilter === 'private';
  const usersParam = useMemo(() => buildUsersParam(selectedUsers), [selectedUsers]);

  const contextData = useLibraryResource(
    contextsUrl(usersParam, days, { privateOnly }), isContextList, refreshTick,
  );
  const loadingContexts = contextData === null;
  const contexts = contextData ?? NO_CONTEXTS;
  const entries = useMemo(() => contexts.map(indexContext), [contexts]);

  // Map canonical context_uri -> active live listeners (respecting selectedUsers filter)
  const listenersByContext = useMemo(() => {
    const map = new Map<string, LiveFriendItem[]>();
    if (!liveSnapshot?.friends) return map;
    for (const f of liveSnapshot.friends) {
      if (!f.playing) continue;
      if (!matchesSelectedUsers(selectedUsers, f.user_uri, f.user_name)) continue;
      const uri = canonicalLiveContextUri(f);
      if (!uri) continue;
      const list = map.get(uri);
      if (list) {
        list.push(f);
      } else {
        map.set(uri, [f]);
      }
    }
    return map;
  }, [liveSnapshot, selectedUsers]);

  // Track details change independently of the live membership used for ordering.
  const [liveByContext, setLiveByContext] = useState<Map<string, string[]>>(() => {
    const map = new Map<string, string[]>();
    for (const [uri, listeners] of listenersByContext) {
      map.set(uri, listeners.map((f) => f.user_uri));
    }
    return map;
  });
  if (!sameLiveMembership(liveByContext, listenersByContext)) {
    const next = new Map<string, string[]>();
    for (const [uri, listeners] of listenersByContext) {
      next.set(uri, listeners.map((f) => f.user_uri));
    }
    setLiveByContext(next);
  }

  const sortedAndFilteredContexts = useMemo(() => {
    const q = deferredPlaylistQuery.trim().toLowerCase();
    const filtered = entries.filter(({ ctx: c, search }) => {
      if (typeFilter === 'playlist' && !isPlaylistLikeContext(c)) return false;
      if (typeFilter === 'album' && !isAlbumContext(c)) return false;
      if (
        typeFilter === 'private' &&
        !c.is_private &&
        !isPersonalPrivateContext(c.context_type, c.context_uri)
      ) {
        return false;
      }

      return !q || search.includes(q);
    });

    return filtered.sort(({ ctx: a, displayName: aName }, { ctx: b, displayName: bName }) => {
      const aLive = liveByContext.get(a.context_uri)?.length ?? 0;
      const bLive = liveByContext.get(b.context_uri)?.length ?? 0;
      if (aLive !== bLive) return bLive - aLive;

      switch (sortBy) {
        case 'recent':
          return (b.last_seen_ms ?? 0) - (a.last_seen_ms ?? 0);
        case 'tracks':
          if (b.unique_tracks !== a.unique_tracks) return b.unique_tracks - a.unique_tracks;
          return b.total_plays - a.total_plays;
        case 'name':
          return collator.compare(aName, bName);
        case 'plays':
        default:
          if (b.total_plays !== a.total_plays) return b.total_plays - a.total_plays;
          return (b.last_seen_ms ?? 0) - (a.last_seen_ms ?? 0);
      }
    });
  }, [entries, typeFilter, deferredPlaylistQuery, sortBy, liveByContext]);

  // The rail only renders the rows on screen, so a selected one is scrolled to by its position.
  const railEntries = useRef(sortedAndFilteredContexts);
  useEffect(() => {
    railEntries.current = sortedAndFilteredContexts;
  }, [sortedAndFilteredContexts]);
  const scrollRailTo = useCallback((key: string) => {
    window.requestAnimationFrame(() => {
      const rail = railRef.current;
      if (!rail?.clientHeight) return;
      const index = railEntries.current.findIndex((entry) => entry.key === key);
      if (index < 0) return;
      const top = index * RAIL_ROW_PX;
      const bottom = top + RAIL_ROW_PX + RAIL_PADDING_PX * 2;
      if (top < rail.scrollTop) {
        rail.scrollTo({ top, behavior: 'smooth' });
      } else if (bottom > rail.scrollTop + rail.clientHeight) {
        rail.scrollTo({ top: bottom - rail.clientHeight, behavior: 'smooth' });
      }
    });
  }, []);

  // Resolve the route before building the track URL. A URI can appear once per listener.
  const selectedEntry = useMemo(() => {
    if (focusedContextUri && !openWithoutUri) {
      let first: LibraryEntry | null = null;
      for (const entry of entries) {
        if (entry.ctx.context_uri !== focusedContextUri) continue;
        if (entry.key === pickedKey) return entry;
        first ??= entry;
      }
      return first;
    }
    const picked = pickedKey && (openWithoutUri || !onSelectContextUri)
      ? sortedAndFilteredContexts.find((entry) => entry.key === pickedKey)
      : null;
    return picked ?? sortedAndFilteredContexts[0] ?? null;
  }, [focusedContextUri, entries, pickedKey, openWithoutUri, onSelectContextUri, sortedAndFilteredContexts]);

  const effectiveSelectedKey = selectedEntry?.key ?? null;
  const selectedContext = selectedEntry?.ctx ?? null;
  const externalContextUri = !loadingContexts && !selectedContext ? focusedContextUri ?? null : null;
  const activeContextUri = selectedContext?.context_uri || externalContextUri || null;
  const activeLiveListeners = (activeContextUri && listenersByContext.get(activeContextUri)) || NO_LISTENERS;

  useEffect(() => {
    if (focusedContextUri && effectiveSelectedKey) scrollRailTo(effectiveSelectedKey);
  }, [focusedContextUri, effectiveSelectedKey, scrollRailTo]);

  // Map track_uri -> live listeners spinning that track in this context
  const liveByTrackUri = useMemo(() => {
    const map = new Map<string, LiveFriendItem[]>();
    for (const f of activeLiveListeners) {
      if (!f.track_uri) continue;
      const list = map.get(f.track_uri);
      if (list) {
        list.push(f);
      } else {
        map.set(f.track_uri, [f]);
      }
    }
    return map;
  }, [activeLiveListeners]);

  const tracksUrl = showInspector && !loadingContexts
    ? playlistTracksUrl(selectedContext, externalContextUri, usersParam, days)
    : null;
  const trackData = useLibraryResource(tracksUrl, isTrackList, refreshTick);
  const tracks = trackData ?? NO_TRACKS;
  const loadingTracks = tracksUrl !== null && trackData === null;

  // Filter tracks by inline search
  const filteredTracks = useMemo(() => {
    const q = deferredTrackQuery.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.track_name.toLowerCase().includes(q) ||
        t.all_artists.toLowerCase().includes(q) ||
        (t.album_name ?? '').toLowerCase().includes(q),
    );
  }, [tracks, deferredTrackQuery]);

  const { maxTrackPlays, totalDurationMs } = useMemo(() => {
    let maxTrackPlays = 1;
    let totalDurationMs = 0;
    for (const track of tracks) {
      maxTrackPlays = Math.max(maxTrackPlays, track.play_count);
      totalDurationMs += track.duration_ms ?? 0;
    }
    return { maxTrackPlays, totalDurationMs };
  }, [tracks]);

  const liveCollectionCount = useMemo(
    () =>
      sortedAndFilteredContexts.reduce(
        (count, { ctx }) => count + (liveByContext.has(ctx.context_uri) ? 1 : 0),
        0,
      ),
    [sortedAndFilteredContexts, liveByContext],
  );

  // Resolve header details (works for both selectedContext and externalContextUri)
  const headerTitle = useMemo(() => {
    if (selectedEntry) return selectedEntry.displayName;
    if (activeLiveListeners[0]?.context_name) return activeLiveListeners[0].context_name;
    if (externalContextUri) return externalContextUri;
    return 'Select a playlist';
  }, [selectedEntry, activeLiveListeners, externalContextUri]);

  const headerImageUrl =
    selectedContext?.image_url ?? activeLiveListeners[0]?.context_image_url ?? null;
  const headerContextType =
    selectedContext?.context_type ?? activeLiveListeners[0]?.context_type ?? 'playlist';
  const headerIsLikedSongs = isLikedSongsContext(headerContextType, activeContextUri);
  const headerIsDj = isDjContext(headerContextType, activeContextUri);
  const headerIsPersonalPrivate = headerIsLikedSongs || headerIsDj;
  const headerIsPrivate =
    headerIsPersonalPrivate ||
    (selectedContext?.is_private ?? activeLiveListeners[0]?.context_is_private ?? false);
  const headerSpotifyUrl = headerIsPersonalPrivate ? null : spotifyUriToUrl(activeContextUri);
  const headerListeners = useMemo(
    () =>
      selectedContext
        ? resolveContextListeners(selectedContext).filter((l) =>
            matchesSelectedUsers(selectedUsers, l.user_uri, l.user_name),
          )
        : [],
    [selectedContext, selectedUsers],
  );
  const headerOwnerName =
    selectedContext?.context_owner ||
    selectedContext?.user_name ||
    activeLiveListeners[0]?.user_name ||
    null;
  const exportBaseName =
    headerIsPersonalPrivate && headerOwnerName ? `${headerTitle}-${headerOwnerName}` : headerTitle;

  const selectedPalette = useCoverAccent(
    showInspector ? headerImageUrl : null,
    selectedContext?.context_uri || activeContextUri || headerTitle,
  );
  const player = usePlayerState();
  const playableContextUri = !headerIsPersonalPrivate && activeContextUri ? activeContextUri : null;
  const isContextActiveInPlayer = Boolean(
    playableContextUri && player.context?.uri === playableContextUri,
  );
  const isContextPlayingInPlayer =
    isContextActiveInPlayer && player.isPlaying && !player.isPaused;
  const canPlayCollection = Boolean(playableContextUri || filteredTracks[0]?.track_uri);

  const handlePlayCollection = () => {
    if (isContextActiveInPlayer) {
      void player.togglePlay();
    } else if (playableContextUri) {
      void player.play({ context_uri: playableContextUri });
    } else if (filteredTracks[0]?.track_uri) {
      void player.play({ track_uri: filteredTracks[0].track_uri });
    }
  };

  const inspectorKey = activeContextUri || effectiveSelectedKey || 'empty';
  const prevInspectorKeyRef = useRef(inspectorKey);
  // Another playlist starts at its top, also when it was opened from far down the last one.
  useLayoutEffect(() => {
    if (prevInspectorKeyRef.current !== inspectorKey && stageRef.current) stageRef.current.scrollTop = 0;
    prevInspectorKeyRef.current = inspectorKey;
  }, [inspectorKey]);

  const heroTypeEyebrow = headerIsPrivate
    ? `Private · ${contextTypeLabel(headerContextType, activeContextUri)}`
    : contextTypeLabel(headerContextType, activeContextUri);

  // Combine live listeners first, then remaining historical listeners (deduped by user_uri)
  const mergedHeroListeners = useMemo(() => {
    const seen = new Set<string>();
    const result: Array<{
      user_uri: string;
      user_name: string;
      image_url: string | null;
      isLive: boolean;
      trackName?: string;
    }> = [];

    for (const lf of activeLiveListeners) {
      if (seen.has(lf.user_uri)) continue;
      seen.add(lf.user_uri);
      result.push({
        user_uri: lf.user_uri,
        user_name: lf.user_name,
        image_url: lf.user_image_url ?? lookupAvatar(avatarMap, lf.user_uri, lf.user_name),
        isLive: true,
        trackName: lf.track_name,
      });
    }

    for (const l of headerListeners) {
      if (seen.has(l.user_uri)) continue;
      seen.add(l.user_uri);
      result.push({
        user_uri: l.user_uri,
        user_name: l.user_name,
        image_url: l.image_url ?? lookupAvatar(avatarMap, l.user_uri, l.user_name),
        isLive: false,
      });
    }

    return result;
  }, [activeLiveListeners, headerListeners, avatarMap]);

  const handleSelectContext = useCallback<SelectContext>(({ ctx, key }, switchToLibrary) => {
    setPickedKey(key);
    setTrackQuery('');
    setOpenWithoutUri(!ctx.context_uri);
    if (ctx.context_uri) {
      onSelectContextUri?.(ctx.context_uri);
    } else {
      onClearFocusedContext?.();
    }
    if (switchToLibrary) {
      setViewMode('library');
      scrollRailTo(key);
    }
  }, [onSelectContextUri, onClearFocusedContext, scrollRailTo]);

  const handleCopyUrls = async () => {
    const urls = filteredTracks.map((t) => t.spotify_url).filter(Boolean).join('\n');
    if (!urls) return;
    try {
      await navigator.clipboard.writeText(urls);
      setCopiedUrls(true);
      window.setTimeout(() => setCopiedUrls(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleCopyUri = async () => {
    if (!activeContextUri) return;
    try {
      await navigator.clipboard.writeText(activeContextUri);
      setCopiedUri(true);
      window.setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const safeSlug = (name: string) =>
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'playlist';

  const handleExportM3u8 = () => {
    if (tracks.length === 0) return;
    const lines = ['#EXTM3U', `#PLAYLIST:${headerTitle}`];
    for (const t of tracks) {
      const secs = t.duration_ms ? Math.round(t.duration_ms / 1000) : -1;
      lines.push(`#EXTINF:${secs},${t.all_artists} - ${t.track_name}`);
      lines.push(t.spotify_url);
    }
    downloadTextFile(`${safeSlug(exportBaseName)}.m3u8`, `${lines.join('\n')}\n`, 'audio/x-mpegurl');
  };

  const handleExportCsv = () => {
    if (tracks.length === 0) return;
    const header = [
      'track_name',
      'artists',
      'album',
      'play_count',
      'duration_ms',
      'release_date',
      'popularity',
      'spotify_url',
    ].join(',');
    const rows = tracks.map((t) =>
      [
        escapeCsvCell(t.track_name),
        escapeCsvCell(t.all_artists),
        escapeCsvCell(t.album_name ?? ''),
        String(t.play_count),
        t.duration_ms != null ? String(t.duration_ms) : '',
        escapeCsvCell(t.release_date ?? ''),
        t.popularity != null ? String(t.popularity) : '',
        escapeCsvCell(t.spotify_url),
      ].join(','),
    );
    downloadTextFile(`${safeSlug(exportBaseName)}.csv`, `${[header, ...rows].join('\n')}\n`, 'text/csv');
  };

  const showGlobalEmpty = !loadingContexts && !privateOnly && contexts.length === 0 && !externalContextUri;

  if (showGlobalEmpty) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#09090b] p-8">
        <EmptyState
          icon={ListMusic}
          title="No playlists yet"
          description="When someone plays from a playlist or an album, it appears here and fills up song by song."
        />
      </div>
    );
  }

  /* Mode 2: Full-bleed Gallery Cover Grid */
  if (viewMode === 'gallery') {
    return (
      <div className="h-full w-full overflow-y-auto bg-[#09090b] px-6 lg:px-8 py-6">
        {/* Clean single top bar */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
          <div className="flex flex-1 flex-wrap items-center gap-2.5 min-w-[240px]">
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <Input
                value={playlistQuery}
                onChange={(e) => setPlaylistQuery(e.target.value)}
                placeholder="Search playlists, albums, owners..."
                className="h-8 bg-white/[0.04] border-white/[0.08] pl-8 pr-7 text-xs"
              />
              {playlistQuery && (
                <button
                  type="button"
                  onClick={() => setPlaylistQuery('')}
                  aria-label="Clear playlist search"
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] transition-colors hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div
              role="tablist"
              aria-label="Filter collection type"
              className="inline-flex h-8 items-center rounded-[8px] border border-white/[0.08] bg-white/[0.03] p-0.5"
            >
              {TYPE_FILTERS.map((item) => {
                const active = typeFilter === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTypeFilter(item.id)}
                    className={cn(
                      'relative inline-flex h-full items-center gap-1 rounded-[6px] px-2.5 text-xs font-medium transition-colors cursor-pointer select-none',
                      active ? 'bg-white/[0.12] text-white' : 'text-[var(--ink-secondary)] hover:text-white',
                    )}
                  >
                    <span className="relative z-10 inline-flex items-center gap-1">
                      {item.id === 'private' && <Lock className="h-3 w-3 opacity-75" />}
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative inline-flex items-center">
              <ArrowUpDown className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--ink-muted)]" />
              <select
                aria-label="Sort playlists"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="h-8 appearance-none rounded-[8px] border border-white/[0.08] bg-white/[0.03] pl-8 pr-7 text-xs font-medium text-white transition-colors hover:border-white/[0.16] focus-visible:border-white/30 focus-visible:outline-none cursor-pointer"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id} className="bg-[#121216] text-white">
                    {opt.label}
                  </option>
                ))}
              </select>
              <svg
                aria-hidden="true"
                viewBox="0 0 12 12"
                className="pointer-events-none absolute right-2 h-3 w-3 text-[var(--ink-muted)]"
                fill="none"
              >
                <path
                  d="M3 4.5L6 7.5L9 4.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

            <div
              role="group"
              aria-label="View mode"
              className="inline-flex h-8 items-center rounded-[8px] border border-white/[0.08] bg-white/[0.03] p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewMode('library')}
                aria-pressed={false}
                title="Split library view"
                className="relative inline-flex h-full items-center gap-1.5 rounded-[6px] px-2.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:text-white cursor-pointer select-none"
              >
                <PanelLeft className="relative z-10 h-3.5 w-3.5" />
                <span className="relative z-10 hidden sm:inline">Library</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('gallery')}
                aria-pressed={true}
                title="Artwork gallery grid"
                className="bg-white/[0.12] relative inline-flex h-full items-center gap-1.5 rounded-[6px] px-2.5 text-xs font-medium text-white transition-colors cursor-pointer select-none"
              >
                <LayoutGrid className="relative z-10 h-3.5 w-3.5" />
                <span className="relative z-10 hidden sm:inline">Gallery</span>
              </button>
            </div>
          </div>
        </div>

        {/* Summary strip */}
        <div className="mb-5 flex items-center justify-between text-xs text-[var(--ink-muted)] tabular-nums">
          <span>
            {sortedAndFilteredContexts.length}{' '}
            {sortedAndFilteredContexts.length === 1 ? 'collection' : 'collections'}
            {deferredPlaylistQuery.trim() ? ` matching "${deferredPlaylistQuery.trim()}"` : ''}
          </span>
          {liveCollectionCount > 0 && (
            <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
              <PixelEq active color={selectedPalette.accent} className="h-2.5" />
              <span>{liveCollectionCount} playing now</span>
            </span>
          )}
        </div>

        {loadingContexts && contexts.length === 0 ? (
          <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
            {Array.from({ length: 12 }).map((_, idx) => (
              <div key={idx} className="space-y-2.5">
                <div className="aspect-square w-full rounded-[10px] bg-white/[0.04]" />
                <div className="h-3.5 w-3/4 rounded bg-white/[0.05]" />
                <div className="h-3 w-1/2 rounded bg-white/[0.03]" />
              </div>
            ))}
          </div>
        ) : sortedAndFilteredContexts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 text-center">
            <p className="text-sm font-medium text-white">No matching collections</p>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              Try adjusting your search or type filter.
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => {
                setPlaylistQuery('');
                setTypeFilter('all');
              }}
            >
              Reset filters
            </Button>
          </div>
        ) : (
          <Gallery
            entries={sortedAndFilteredContexts}
            listeners={listenersByContext}
            selectedUsers={selectedUsers}
            avatarMap={avatarMap}
            onSelect={handleSelectContext}
          />
        )}
      </div>
    );
  }

  /* Mode 1: Split Library Mode */
  return (
    <div className="flex h-full w-full overflow-hidden bg-[#09090b]">
      {/* Left Library Rail */}
      {(split || !detailOpen) && <aside
        className="flex h-full w-full shrink-0 flex-col border-white/[0.07] bg-[#060608] md:w-[290px] md:border-r xl:w-[320px]"
      >
        {/* Sticky top compact header */}
        <div className="shrink-0 space-y-2.5 border-b border-white/[0.06] p-3.5">
          {/* Search input */}
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <Input
              value={playlistQuery}
              onChange={(e) => setPlaylistQuery(e.target.value)}
              placeholder="Search library..."
              className="h-8 bg-white/[0.04] border-white/[0.07] pl-8 pr-7 text-xs"
            />
            {playlistQuery && (
              <button
                type="button"
                onClick={() => setPlaylistQuery('')}
                aria-label="Clear playlist search"
                className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] transition-colors hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Collection type filters */}
          <div
            role="tablist"
            aria-label="Filter collection type"
            className="grid grid-cols-4 h-7 items-center rounded-[7px] bg-white/[0.04] p-0.5"
          >
            {TYPE_FILTERS.map((item) => {
              const active = typeFilter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTypeFilter(item.id)}
                  className={cn(
                    'relative inline-flex h-full items-center justify-center rounded-[5px] px-1 text-[12px] font-medium transition-colors cursor-pointer select-none',
                    active ? 'bg-white/[0.12] text-white' : 'text-[var(--ink-secondary)] hover:text-white',
                  )}
                >
                  <span className="relative z-10 truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Sort select + Library/Gallery toggle */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <ArrowUpDown className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <select
                aria-label="Sort playlists"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="h-7 w-full appearance-none rounded-[7px] border border-white/[0.07] bg-white/[0.03] pl-8 pr-6 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:border-white/[0.15] focus-visible:border-white/30 focus-visible:outline-none cursor-pointer"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id} className="bg-[#121216] text-white">
                    {opt.label}
                  </option>
                ))}
              </select>
              <svg
                aria-hidden="true"
                viewBox="0 0 12 12"
                className="pointer-events-none absolute top-1/2 right-2 h-3 w-3 -translate-y-1/2 text-[var(--ink-muted)]"
                fill="none"
              >
                <path
                  d="M3 4.5L6 7.5L9 4.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

            <div
              role="group"
              aria-label="View mode"
              className="inline-flex h-7 shrink-0 items-center rounded-[7px] border border-white/[0.07] bg-white/[0.03] p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewMode('library')}
                aria-pressed={true}
                title="Split library view"
                className="bg-white/[0.12] relative inline-flex h-full w-7 items-center justify-center rounded-[5px] text-white cursor-pointer"
              >
                <PanelLeft className="relative z-10 h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('gallery')}
                aria-pressed={false}
                title="Switch to gallery cover grid"
                className="relative inline-flex h-full w-7 items-center justify-center rounded-[5px] text-[var(--ink-secondary)] transition-colors hover:text-white cursor-pointer"
              >
                <LayoutGrid className="relative z-10 h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Independently scrollable playlist list */}
        <div ref={railRef} className="isolate flex-1 min-h-0 overflow-y-auto p-2">
          {loadingContexts && contexts.length === 0 ? (
            <div className="space-y-1 p-1">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div key={idx} className="flex items-center gap-3 rounded-[8px] px-2 py-2">
                  <div className="h-11 w-11 shrink-0 rounded-[7px] bg-white/[0.05]" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 w-3/4 rounded bg-white/[0.06]" />
                    <div className="h-3 w-1/2 rounded bg-white/[0.035]" />
                  </div>
                </div>
              ))}
            </div>
          ) : sortedAndFilteredContexts.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-14 text-center">
              <p className="text-xs font-medium text-[var(--ink-secondary)]">
                No matching playlists
              </p>
              <button
                type="button"
                onClick={() => {
                  setPlaylistQuery('');
                  setTypeFilter('all');
                }}
                className="mt-2 text-xs text-white/80 hover:text-white hover:underline cursor-pointer"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <VirtualList
              items={sortedAndFilteredContexts}
              rowHeight={RAIL_ROW_PX}
              getKey={(entry) => entry.key}
              renderRow={(entry) => (
                <PlaylistRailItem
                  entry={entry}
                  isSelected={entry.key === effectiveSelectedKey}
                  isLive={liveByContext.has(entry.ctx.context_uri)}
                  onSelect={handleSelectContext}
                />
              )}
            />
          )}
        </div>
      </aside>}

      {/* Right Full-Bleed Playlist Stage */}
      {showInspector && <section
        ref={stageRef}
        className="h-full min-w-0 flex-1 overflow-y-auto bg-[#09090b]"
      >
        <button
          type="button"
          onClick={() => {
            setOpenWithoutUri(false);
            onClearFocusedContext?.();
          }}
          className="tactile-press flex h-11 w-full cursor-pointer items-center gap-1.5 px-5 text-left text-[14px] font-medium text-white md:hidden"
        >
          <ChevronLeft className="h-4 w-4" />
          Library
        </button>
        {loadingContexts && contexts.length === 0 && !externalContextUri ? (
          <div className="min-h-full">
            <div className="relative w-full px-6 lg:px-8 pt-8 pb-7">
              <div className="flex flex-col gap-6 sm:flex-row sm:items-end">
                <div className="h-44 w-44 shrink-0 rounded-[10px] bg-white/[0.05] ring-1 ring-inset ring-white/[0.06]" />
                <div className="min-w-0 flex-1 space-y-3 pb-1">
                  <div className="h-3 w-20 rounded bg-white/[0.05]" />
                  <div className="h-9 w-64 max-w-[80%] rounded-md bg-white/[0.07]" />
                  <div className="flex items-center gap-2.5 pt-1">
                    <div className="h-4 w-24 rounded bg-white/[0.05]" />
                    <div className="h-4 w-16 rounded bg-white/[0.04]" />
                    <div className="h-4 w-20 rounded bg-white/[0.04]" />
                  </div>
                </div>
              </div>
              <div className="mt-6 flex items-center gap-2">
                <div className="h-8 w-20 rounded-full bg-white/[0.08]" />
                <div className="h-8 w-32 rounded-full bg-white/[0.05]" />
                <div className="h-8 w-16 rounded-[7px] bg-white/[0.04]" />
                <div className="h-8 w-16 rounded-[7px] bg-white/[0.04]" />
              </div>
            </div>
            <div className="px-6 lg:px-8 pb-10 space-y-2.5">
              <div className="h-7 w-full border-b border-white/[0.06]" />
              {Array.from({ length: 8 }).map((_, idx) => (
                <div key={idx} className="flex items-center gap-3 py-1.5">
                  <div className="h-4 w-6 rounded bg-white/[0.04]" />
                  <div className="h-10 w-10 shrink-0 rounded-[6px] bg-white/[0.05]" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 w-48 max-w-[60%] rounded bg-white/[0.06]" />
                    <div className="h-3 w-32 max-w-[40%] rounded bg-white/[0.035]" />
                  </div>
                  <div className="h-3 w-12 rounded bg-white/[0.04]" />
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="min-h-full">
            {/* Full-Bleed Spotify-Grade Hero */}
            <div className="relative w-full overflow-hidden px-6 lg:px-8 pt-8 pb-7">
              <AmbientArtGlow palette={selectedPalette} intensity="vivid" />

              <div className="relative z-10 flex flex-col gap-6 sm:flex-row sm:items-end">
                <PlaylistCover
                  imageUrl={headerImageUrl}
                  name={headerTitle}
                  contextType={headerContextType}
                  contextUri={activeContextUri}
                  isPrivate={headerIsPrivate}
                  size="fluid"
                  className="h-44 w-44 rounded-[10px] shadow-[var(--shadow-art)]"
                />

                <div className="min-w-0 flex-1 pb-0.5">
                  {/* Quiet type label */}
                  <div className="flex items-center gap-1.5 text-xs font-medium text-white/75">
                    {headerIsPrivate && <Lock className="h-3 w-3 opacity-80" />}
                    <span>{heroTypeEyebrow}</span>
                  </div>

                  {/* Hero Title */}
                  <div className="mt-1.5">
                    {headerSpotifyUrl ? (
                      <a
                        href={headerSpotifyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="group inline-flex max-w-full items-center gap-2.5 text-3xl xl:text-4xl font-bold tracking-[-0.03em] text-white leading-tight hover:underline decoration-white/30 underline-offset-4"
                      >
                        <span className="truncate">{headerTitle}</span>
                        <ExternalLink className="h-4 w-4 shrink-0 text-white/50 opacity-0 transition-opacity group-hover:opacity-100" />
                      </a>
                    ) : (
                      <h1 className="truncate text-3xl xl:text-4xl font-bold tracking-[-0.03em] text-white leading-tight">
                        {headerTitle}
                      </h1>
                    )}
                  </div>

                  {/* Listeners + clean dot-separated stats */}
                  <div className="mt-3.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-[var(--ink-secondary)] tabular-nums">
                    {mergedHeroListeners.length > 0 && (
                      <div className="flex items-center -space-x-1.5 mr-0.5">
                        {mergedHeroListeners.slice(0, 6).map((person) => (
                          <button
                            key={person.user_uri}
                            type="button"
                            onClick={() => onOpenFriend?.(person.user_uri)}
                            title={
                              person.isLive && person.trackName
                                ? `Listening now: ${person.user_name} — ${person.trackName}`
                                : `Open ${person.user_name}`
                            }
                            className="tactile-press relative inline-flex rounded-full transition-transform hover:z-10 hover:scale-110 cursor-pointer focus-visible:outline-none"
                          >
                            <UserAvatar
                              disableCrossfade
                              name={person.user_name}
                              imageUrl={person.image_url}
                              size="xs"
                              isLive={person.isLive}
                              ringColor={person.isLive ? selectedPalette.accent : undefined}
                            />
                          </button>
                        ))}
                      </div>
                    )}

                    {headerOwnerName && (
                      <>
                        <span className="font-medium text-white">{headerOwnerName}</span>
                        <span className="text-white/35">·</span>
                      </>
                    )}

                    <span>
                      {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
                    </span>

                    {selectedContext && (
                      <>
                        <span className="text-white/35">·</span>
                        <span>
                          {selectedContext.total_plays}{' '}
                          {selectedContext.total_plays === 1 ? 'play' : 'plays'}
                        </span>
                      </>
                    )}

                    {totalDurationMs > 0 && (
                      <>
                        <span className="text-white/35">·</span>
                        <span>{formatTotalTime(totalDurationMs)}</span>
                      </>
                    )}

                    {selectedContext?.last_seen_ms ? (
                      <>
                        <span className="text-white/35">·</span>
                        <span>Last played {formatRelativeTime(selectedContext.last_seen_ms)}</span>
                      </>
                    ) : null}
                  </div>

                  {/* Subtle inline live-spinning line when active */}
                  {activeLiveListeners.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-white/85">
                      <PixelEq active color={selectedPalette.accent} className="h-3" />
                      {activeLiveListeners.map((lf, idx) => (
                        <button
                          key={lf.user_uri}
                          type="button"
                          onClick={() => onOpenFriend?.(lf.user_uri)}
                          className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                        >
                          <span className="font-medium text-white">{lf.user_name}</span>
                          <span className="text-white/50">listening to</span>
                          <span
                            className="max-w-[220px] truncate font-medium"
                            style={{ color: selectedPalette.accent }}
                          >
                            {lf.track_name}
                          </span>
                          {idx < activeLiveListeners.length - 1 && (
                            <span className="text-white/35">·</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Clean Action Row & Right-Aligned Inline Track Filter */}
              <div className="relative z-10 mt-6 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!canPlayCollection}
                    onClick={handlePlayCollection}
                    className="tactile-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-white px-4 text-xs font-semibold tracking-[-0.01em] text-[#09090b] shadow-[0_4px_16px_rgba(0,0,0,0.35)] transition-colors hover:bg-white/90 disabled:pointer-events-none disabled:opacity-40"
                  >
                    {isContextPlayingInPlayer ? (
                      <>
                        <Pause className="h-3.5 w-3.5 fill-current" />
                        <span>Pause</span>
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5 translate-x-[0.5px] fill-current" />
                        <span>Play</span>
                      </>
                    )}
                  </button>

                  {headerIsPersonalPrivate ? (
                    <span
                      title={
                        headerIsDj
                          ? 'Private DJ sessions cannot be opened directly on Spotify'
                          : 'Private Liked Songs cannot be opened directly on Spotify'
                      }
                      className="inline-flex"
                    >
                      <button
                        type="button"
                        disabled
                        className="inline-flex h-8 items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3.5 text-xs font-medium text-white/45 cursor-not-allowed"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        Open in Spotify
                      </button>
                    </span>
                  ) : headerSpotifyUrl ? (
                    <a
                      href={headerSpotifyUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-black/30 px-3.5 text-xs font-medium tracking-[-0.01em] text-white transition-colors hover:border-white/30 hover:bg-black/50"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open in Spotify
                    </a>
                  ) : null}

                  <button
                    type="button"
                    disabled={tracks.length === 0}
                    onClick={handleExportM3u8}
                    className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-[7px] px-2.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.08] hover:text-white disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    .m3u8
                  </button>

                  <button
                    type="button"
                    disabled={tracks.length === 0}
                    onClick={handleExportCsv}
                    className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-[7px] px-2.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.08] hover:text-white disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    .csv
                  </button>

                  <button
                    type="button"
                    disabled={filteredTracks.length === 0}
                    onClick={handleCopyUrls}
                    className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-[7px] px-2.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.08] hover:text-white disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
                  >
                    {copiedUrls ? (
                      <Check className="h-3.5 w-3.5" style={{ color: selectedPalette.accent }} />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedUrls ? 'Copied URLs' : 'Copy URLs'}
                  </button>

                  {activeContextUri && (
                    <button
                      type="button"
                      onClick={handleCopyUri}
                      className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-[7px] px-2.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.08] hover:text-white cursor-pointer"
                    >
                      {copiedUri ? (
                        <Check className="h-3.5 w-3.5" style={{ color: selectedPalette.accent }} />
                      ) : (
                        <Link2 className="h-3.5 w-3.5" />
                      )}
                      {copiedUri ? 'Copied URI' : 'Copy URI'}
                    </button>
                  )}
                </div>

                {/* Right-aligned inline track filter */}
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <div className="relative flex-1 sm:w-56">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                    <Input
                      value={trackQuery}
                      onChange={(e) => setTrackQuery(e.target.value)}
                      placeholder="Filter tracks..."
                      className="h-8 bg-black/35 border-white/[0.08] pl-8 pr-7 text-xs"
                    />
                    {trackQuery && (
                      <button
                        type="button"
                        onClick={() => setTrackQuery('')}
                        aria-label="Clear track search"
                        className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-white cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {trackQuery.trim() && (
                    <span className="shrink-0 text-xs text-[var(--ink-muted)] tabular-nums">
                      {filteredTracks.length} / {tracks.length}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Full-Width Aligned Spotify Tracklist */}
            <div className="px-6 lg:px-8 pb-10">
              {loadingTracks ? (
                <div className="flex flex-col items-center justify-center gap-2 py-24 text-xs text-[var(--ink-muted)]">
                  <ListMusic className="h-5 w-5 text-[var(--ink-muted)]" />
                  <span>Loading tracklist…</span>
                </div>
              ) : filteredTracks.length === 0 ? (
                <div className="py-24 text-center text-xs text-[var(--ink-muted)]">
                  {deferredTrackQuery.trim()
                    ? `No tracks matched "${deferredTrackQuery.trim()}".`
                    : 'No tracks captured for this collection yet.'}
                </div>
              ) : (
                <div>
                  {/* Sticky subtle column header */}
                  <div className="sticky top-0 z-20 mb-1 grid grid-cols-[24px_minmax(0,1fr)_40px] sm:grid-cols-[36px_minmax(0,1fr)_96px_64px] xl:grid-cols-[36px_minmax(0,1fr)_minmax(0,0.45fr)_96px_64px] items-center gap-3 border-b border-white/[0.07] bg-[#09090b] py-2 text-xs text-[var(--ink-muted)]">
                    <span className="text-center">#</span>
                    <span>Title</span>
                    <span className="hidden xl:block">Album</span>
                    <span className="text-right">Plays</span>
                    <span className="hidden text-right sm:block">Time</span>
                  </div>

                  {/* Track rows */}
                  <div className="pt-1">
                    <VirtualList
                      key={inspectorKey}
                      items={filteredTracks}
                      rowHeight={TRACK_ROW_PX}
                      getKey={(track) => track.track_uri}
                      renderRow={(track, idx) => (
                        <PlaylistTrackRow
                          track={track}
                          idx={idx}
                          spinningNow={liveByTrackUri.get(track.track_uri) ?? NO_LISTENERS}
                          isPlayerTrack={player.track?.uri === track.track_uri}
                          isPlayerTrackPlaying={
                            player.track?.uri === track.track_uri && player.isPlaying && !player.isPaused
                          }
                          maxTrackPlays={maxTrackPlays}
                          playableContextUri={playableContextUri}
                          headerContextType={headerContextType}
                          headerTitle={headerTitle}
                          selectedPalette={selectedPalette}
                          avatarMap={avatarMap}
                          openTrackMenu={openTrackMenu}
                          play={player.play}
                          togglePlay={player.togglePlay}
                        />
                      )}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>}
      {contextMenu}
    </div>
  );
});
