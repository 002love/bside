import { ArtistCredit, TrackLink } from '@/components/library/MusicLinks';
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ListMusic, Lock, Pause, Play } from 'lucide-react';
import {
  playsText,
  songsText,
  type RebuiltKind,
  type RebuiltOrder,
  type RebuiltView,
} from '@/components/library/LibraryRebuilt';
import {
  OpenThing,
  RebuiltField,
  RebuiltMenu,
  RebuiltTools,
} from '@/components/library/LibraryRebuiltParts';
import { gridSize } from '@/components/library/LibraryRows';
import { COVER_FOCUS } from '@/components/library/LibraryTileParts';
import { EmptyTile } from '@/components/library/LibraryTiles';
import { EmptySongs } from '@/components/library/SearchParts';
import { Button } from '@/components/ui/button';
import { VirtualList } from '@/components/ui/VirtualList';
import { CoverArt } from '@/components/CoverArt';
import { EmptyState } from '@/components/EmptyState';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { PlaylistCover } from '@/components/PlaylistCover';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { PixelEq } from '@/components/PixelEq';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import {
  useContextPlaybackStatus,
  usePlayerCommands,
  useTrackPlaybackStatus,
} from '@/hooks/usePlayerSelector';
import { thingKeyOf } from '@/hooks/useAppRouter';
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

/** Heights of the rows in the two virtualized lists, each with a 2px gap below. */
const RAIL_ROW_PX = 62;
const RAIL_PADDING_PX = 8;
const TRACK_ROW_PX = 58;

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
    if (!force && initial.data && isResourceFresh(url)) return;
    const controller = new AbortController();
    const { signal } = controller;
    loadResource(url, validate, signal, { staleTimeMs: force ? 0 : DEFAULT_STALE_TIME_MS })
      .then((data) => {
        if (signal.aborted) return;
        lastRefresh.current = refreshTick;
        setResult((prev) => (prev.url === url && prev.data === data ? prev : { url, data }));
      })
      .catch(() => {
        if (!signal.aborted) setResult((prev) => prev.data ? prev : { url, data: [] });
      });
    return () => controller.abort();
  }, [url, initial, validate, refreshTick]);

  return result.url === url ? result.data : initial.data;
}

/** From this width on the list stays beside the open playlist, like the title of the app above it. */
const SPLIT_PX = 768;

function useSplitView() {
  const ref = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(
    () => window.matchMedia?.(`(min-width: ${SPLIT_PX}px)`).matches ?? true,
  );
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      // A hidden tab has no width.
      if (node.clientWidth > 0) setSplit(node.clientWidth >= SPLIT_PX);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, split] as const;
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
type SelectContext = (entry: LibraryEntry, switchToList?: boolean) => void;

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
  const { ctx, displayName } = entry;
  const isPersonalPrivate = isPersonalPrivateContext(ctx.context_type, ctx.context_uri, displayName);
  const isPrivate = ctx.is_private || isPersonalPrivate;
  const showPrivateLock = isPrivate && !isPersonalPrivate;
  const typeLabel = contextTypeLabel(ctx.context_type, ctx.context_uri);

  return (
    <button
      type="button"
      onClick={() => onSelect(entry)}
      aria-current={isSelected || undefined}
      className={cn(
        'tactile-press flex h-[60px] w-full cursor-pointer items-center gap-3 rounded-[6px] px-2 text-left focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none focus-visible:ring-inset',
        isSelected ? 'bg-[#1b1b21]' : 'hover:bg-white/[0.04]',
      )}
    >
      <PlaylistCover
        imageUrl={ctx.image_url}
        name={displayName}
        contextType={ctx.context_type}
        contextUri={ctx.context_uri}
        isPrivate={isPrivate}
        size="md"
        disableCrossfade
        className="h-11 w-11 rounded-[4px]"
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[14px] leading-5 text-white">{displayName}</span>
          {showPrivateLock && (
            <Lock aria-label="Private" className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
          )}
        </span>
        <span className="block truncate text-[13px] leading-5 text-[var(--ink-secondary)] tabular-nums">
          {[ctx.user_name, typeLabel !== displayName && typeLabel, songsText(ctx.unique_tracks)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      {isLive && <PixelEq className="h-3 shrink-0" />}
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

const FACES = 3;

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
  const listeners = useMemo(
    () =>
      resolveContextListeners(ctx).filter((l) =>
        matchesSelectedUsers(selectedUsers, l.user_uri, l.user_name),
      ),
    [ctx, selectedUsers],
  );
  const people = isLive
    ? liveHere.map((person) => person.user_name).join(', ')
    : listeners.length > 1
      ? `${listeners.length} listeners`
      : listeners[0]?.user_name;

  return (
    <button
      ref={tileRef}
      data-gallery-key={itemKey}
      type="button"
      onClick={() => onSelect(entry, true)}
      className="group/open block w-full min-w-0 cursor-pointer rounded-[4px] text-left focus-visible:outline-none"
    >
      <span className={cn('relative block rounded-[4px]', COVER_FOCUS)}>
        <PlaylistCover
          imageUrl={ctx.image_url}
          name={displayName}
          contextType={ctx.context_type}
          contextUri={ctx.context_uri}
          isPrivate={isPrivate}
          size="fluid"
          className="rounded-[4px]"
          disableCrossfade
        />
        {isLive && (
          <span className="absolute right-2.5 bottom-2.5 flex -space-x-2">
            {liveHere.slice(0, FACES).map((person) => (
              <UserAvatar
                key={person.user_uri}
                name={person.user_name}
                imageUrl={
                  person.user_image_url ?? lookupAvatar(avatarMap, person.user_uri, person.user_name)
                }
                isLive
                ringColor="var(--accent-ember)"
                className="h-[34px] w-[34px]"
                disableCrossfade
              />
            ))}
          </span>
        )}
      </span>

      <span className="mt-3 flex items-center gap-1.5">
        <h3 className="truncate text-[14px] leading-5 font-normal tracking-normal text-white">
          {displayName}
        </h3>
        {showPrivateLock && (
          <Lock aria-label="Private" className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
        )}
      </span>
      <span className="block truncate text-[13px] leading-5 text-[var(--ink-secondary)] tabular-nums">
        {[
          // Whoever stands alone below does not need to be named twice.
          ownerName !== people && ownerName,
          songsText(ctx.unique_tracks),
          playsText(ctx.total_plays),
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
      <span className="mt-1 flex h-5 items-center gap-2 text-[13px] text-[var(--ink-secondary)]">
        {isLive ? (
          <>
            <PixelEq className="h-3 shrink-0" />
            <span className="truncate text-white">{people}</span>
          </>
        ) : (
          listeners.length > 0 && (
            <>
              <span className="flex shrink-0 items-center -space-x-1.5">
                {listeners.slice(0, FACES).map((person) => (
                  <UserAvatar
                    key={person.user_uri}
                    name={person.user_name}
                    imageUrl={
                      person.image_url ?? lookupAvatar(avatarMap, person.user_uri, person.user_name)
                    }
                    size="xs"
                    disableCrossfade
                  />
                ))}
              </span>
              <span className="truncate">{people}</span>
            </>
          )
        )}
      </span>
    </button>
  );
});

/** The three lines below a cover, and the space to the next row. */
const TILE_DETAILS_PX = 76 + 28;

function galleryLayout(width: number) {
  const { gap, columns: most } = gridSize(width);
  let columns = most;
  const rowHeight = () => (width - gap * (columns - 1)) / columns + TILE_DETAILS_PX;
  // Leave room for partial rows and one overscan row on either side on tall displays.
  while (columns > 2 && (Math.ceil(window.innerHeight / rowHeight()) + 3) * columns >= 48) {
    columns--;
  }
  const visibleRows = Math.floor(47 / columns) - 3;
  return {
    columns,
    gap,
    height: Math.max(rowHeight(), Math.ceil(window.innerHeight / visibleRows)),
  };
}

interface GalleryProps extends Omit<GalleryTileProps, 'entry' | 'liveHere' | 'tileRef'> {
  entries: LibraryEntry[];
  listeners: Map<string, LiveFriendItem[]>;
}

const Gallery = memo(function Gallery({ entries, listeners, selectedUsers, avatarMap, onSelect }: GalleryProps) {
  const container = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const restoreFocus = useCallback((tile: HTMLButtonElement | null) => {
    if (!tile || tile.dataset.galleryKey !== pendingFocus.current) return;
    pendingFocus.current = null;
    if (document.activeElement === document.body) tile.focus();
  }, []);
  const [{ columns, gap, height }, setLayout] = useState(() => galleryLayout(window.innerWidth));
  const columnsRef = useRef(columns);
  useLayoutEffect(() => {
    const node = container.current;
    if (!node) return;
    const measure = () => {
      const next = galleryLayout(node.clientWidth || window.innerWidth);
      const focused = document.activeElement;
      if (next.columns !== columnsRef.current && focused instanceof HTMLButtonElement && node.contains(focused)) {
        pendingFocus.current = focused.dataset.galleryKey ?? null;
      }
      columnsRef.current = next.columns;
      setLayout((prev) =>
        prev.columns === next.columns && prev.gap === next.gap && prev.height === next.height
          ? prev
          : next,
      );
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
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
        items={rows}
        rowHeight={height}
        overscanPx={height}
        getKey={(row) => row[0].key}
        renderRow={(row) => (
          <div
            className="grid"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap }}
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
});

/** Number, song, album, the plus, plays and length. Narrow pages leave out the album, phones the length too. */
const SONG_COLUMNS =
  'grid grid-cols-[28px_minmax(0,1fr)_18px_32px] items-center gap-3 @xl:grid-cols-[36px_minmax(0,1fr)_18px_84px_48px] @3xl:grid-cols-[36px_minmax(0,1fr)_minmax(0,0.5fr)_18px_84px_48px]';

function sameLiveListeners(a: LiveFriendItem[] | undefined, b: LiveFriendItem[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.user_uri !== y.user_uri ||
      x.user_name !== y.user_name ||
      x.track_uri !== y.track_uri ||
      x.track_name !== y.track_name ||
      x.user_image_url !== y.user_image_url
    ) {
      return false;
    }
  }
  return true;
}

const CollectionPlayButton = memo(function CollectionPlayButton({
  playableContextUri,
  firstTrackUri,
}: {
  playableContextUri: string | null;
  firstTrackUri: string | null;
}) {
  const status = useContextPlaybackStatus(playableContextUri, null);
  const { play, togglePlay } = usePlayerCommands();
  const isContextActiveInPlayer = status !== 'none';
  const isContextPlayingInPlayer = status === 'playing';
  const canPlayCollection = Boolean(playableContextUri || firstTrackUri);

  const handlePlayCollection = () => {
    if (isContextActiveInPlayer) {
      void togglePlay();
    } else if (playableContextUri) {
      void play({ context_uri: playableContextUri });
    } else if (firstTrackUri) {
      void play({ track_uri: firstTrackUri });
    }
  };

  return (
    <button
      type="button"
      disabled={!canPlayCollection}
      onClick={handlePlayCollection}
      className="tactile-press inline-flex h-10 cursor-pointer items-center gap-2 rounded-full bg-white pr-5 pl-4 text-[14px] font-semibold text-[#09090b] hover:bg-[var(--accent-cta-hover)] focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
    >
      {isContextPlayingInPlayer ? (
        <PauseIcon className="h-[18px] w-[18px]" />
      ) : (
        <PlayIcon className="h-[18px] w-[18px]" />
      )}
      {isContextPlayingInPlayer ? 'Pause' : 'Play'}
    </button>
  );
});

interface PlaylistTrackRowProps {
  track: RebuiltTrack;
  idx: number;
  spinningNow: LiveFriendItem[];
  maxTrackPlays: number;
  playableContextUri: string | null;
  headerContextType: string;
  headerTitle: string;
  avatarMap: AvatarMap;
  openTrackMenu: ReturnType<typeof useTrackContextMenu>['openTrackMenu'];
}

const PlaylistTrackRow = memo(function PlaylistTrackRow({
  track, idx, spinningNow, maxTrackPlays,
  playableContextUri, headerContextType, headerTitle, avatarMap,
  openTrackMenu,
}: PlaylistTrackRowProps) {
  const playbackStatus = useTrackPlaybackStatus(track.track_uri);
  const { play, togglePlay } = usePlayerCommands();
  const isPlayerTrack = playbackStatus !== 'none';
  const isPlayerTrackPlaying = playbackStatus === 'playing';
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
          artistNames: track.all_artists,
          coverUrl: track.cover_url,
          spotifyUrl: trackUrl,
          contextUri: playableContextUri,
          contextType: headerContextType,
          contextLabel: headerTitle,
          album:
            playableContextUri && thingKeyOf(playableContextUri) === 'album'
              ? { uri: playableContextUri, name: headerTitle }
              : null,
        })
      }
      className={cn(
        SONG_COLUMNS,
        'group -mx-2 h-14 rounded-[6px] px-2 transition-colors duration-150 hover:bg-white/[0.04]',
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
          className="tactile-press-icon inline-flex h-10 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
        >
          {isPlayerTrackPlaying ? (
            <>
              <span className="flex items-center justify-center group-hover:hidden">
                <PixelEq className="h-3.5" />
              </span>
              <Pause className="hidden h-3.5 w-3.5 fill-current group-hover:block" />
            </>
          ) : isSpinning ? (
            <>
              <span className="flex items-center justify-center group-hover:hidden">
                <PixelEq className="h-3.5" />
              </span>
              <Play className="hidden h-3.5 w-3.5 translate-x-[0.5px] fill-current group-hover:block" />
            </>
          ) : (
            <>
              <span className="text-[14px] text-[var(--ink-secondary)] tabular-nums group-hover:hidden">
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
          disableCrossfade
          className="h-10 w-10 rounded-[4px]"
        />
        <div className="min-w-0 flex-1">
          <TrackLink track={track} className={cn(
            'block max-w-full cursor-pointer truncate text-[14px] leading-5 hover:underline',
            isHighlighted ? 'text-[var(--accent-ember)]' : 'text-white',
          )} />
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[13px] leading-5 text-[var(--ink-secondary)]">
              <ArtistCredit name={track.artist_name || track.all_artists} uri={track.artist_uri} all={track.all_artists} />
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
                    ringColor="var(--accent-ember)"
                  />
                ))}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Album */}
      <div className="hidden min-w-0 truncate text-[13px] text-[var(--ink-secondary)] @3xl:block">
        {track.album_name || '—'}
      </div>

      <RowSaveButton
        song={{
          uri: track.track_uri,
          name: track.track_name,
          artistNames: track.all_artists,
          coverUrl: track.cover_url,
        }}
      />

      {/* Plays, compared to the most played song */}
      <div className="flex items-center justify-end gap-2">
        <div className="hidden h-[3px] w-12 overflow-hidden rounded-full bg-white/[0.08] @xl:block">
          <div
            className={cn(
              'h-full w-full origin-left rounded-full transition-transform duration-300',
              isHighlighted ? 'bg-[var(--accent-ember)]' : 'bg-white/40',
            )}
            style={{ transform: `scaleX(${playBarPct / 100})` }}
          />
        </div>
        <span
          className={cn(
            'min-w-[22px] text-right text-[13px] tabular-nums',
            isHighlighted ? 'text-[var(--accent-ember)]' : 'text-[var(--ink-secondary)]',
          )}
        >
          {track.play_count}
        </span>
      </div>

      {/* Duration */}
      <div className="hidden text-right text-[13px] text-[var(--ink-secondary)] tabular-nums @xl:block">
        {formatDuration(track.duration_ms)}
      </div>
    </div>
  );
});

/**
 * What friends played from their playlists, albums and Liked Songs, song by song. Also the only
 * place that shows playlists Spotify keeps private.
 */
export const PlaylistsTab = memo(function PlaylistsTab(props: PlaylistsTabProps) {
  const [root, split] = useSplitView();
  return (
    <div ref={root} className="@container h-full w-full">
      <Rebuilt {...props} split={split} />
    </div>
  );
});

function Rebuilt({
  selectedUsers,
  days,
  refreshTick,
  liveSnapshot,
  avatarMap,
  focusedContextUri,
  onClearFocusedContext,
  onSelectContextUri,
  onOpenFriend,
  split,
}: PlaylistsTabProps & { split: boolean }) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const [typeFilter, setTypeFilter] = useState<RebuiltKind>('all');
  const [sortBy, setSortBy] = useState<RebuiltOrder>('plays');
  const [viewMode, setViewMode] = useState<RebuiltView>('list');
  const [playlistQuery, setPlaylistQuery] = useState('');
  const deferredPlaylistQuery = useDeferredValue(playlistQuery);
  const [trackQuery, setTrackQuery] = useState('');
  const deferredTrackQuery = useDeferredValue(trackQuery);
  // Phones show the list or one playlist. The route says which, except for contexts without a URI.
  const [openWithoutUri, setOpenWithoutUri] = useState(false);
  const detailOpen = Boolean(focusedContextUri) || openWithoutUri;
  const showInspector = viewMode === 'list' && (split || detailOpen);
  const [pickedKey, setPickedKey] = useState<string | null>(null);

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
      setViewMode('list');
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

  // Map canonical context_uri -> active live listeners (respecting selectedUsers filter).
  // Preserve per-context array identity when a context's listeners didn't change so
  // memoized GalleryTile and activeLiveListeners consumers avoid redundant re-renders.
  const prevListenersRef = useRef<Map<string, LiveFriendItem[]>>(new Map());
  const listenersByContext = useMemo(() => {
    const map = new Map<string, LiveFriendItem[]>();
    if (liveSnapshot?.friends) {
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
    }
    const prev = prevListenersRef.current;
    let allSame = prev.size === map.size;
    for (const [uri, list] of map) {
      const existing = prev.get(uri);
      if (sameLiveListeners(existing, list)) {
        map.set(uri, existing!);
      } else {
        allSame = false;
      }
    }
    if (allSame) return prev;
    prevListenersRef.current = map;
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
  const railRafRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (railRafRef.current !== null) {
        window.cancelAnimationFrame(railRafRef.current);
        railRafRef.current = null;
      }
    },
    [],
  );
  const scrollRailTo = useCallback((key: string) => {
    if (railRafRef.current !== null) {
      window.cancelAnimationFrame(railRafRef.current);
    }
    railRafRef.current = window.requestAnimationFrame(() => {
      railRafRef.current = null;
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

  // Somebody asked for this one, so it is shown as well if it is not private like the others in the
  // list, or if it was only played before the chosen days.
  const isLeftOut =
    Boolean(focusedContextUri) &&
    !openWithoutUri &&
    !loadingContexts &&
    !contexts.some((context) => context.context_uri === focusedContextUri);
  const publicData = useLibraryResource(
    isLeftOut && privateOnly ? contextsUrl(usersParam, days) : null, isContextList, refreshTick,
  );
  const publicContext = publicData?.find((c) => c.context_uri === focusedContextUri);
  const isOlder = isLeftOut && !publicContext && (!privateOnly || publicData !== null);
  const allTimeData = useLibraryResource(
    isOlder ? contextsUrl(usersParam, null) : null, isContextList, refreshTick,
  );
  const leftOutContext =
    publicContext ?? allTimeData?.find((c) => c.context_uri === focusedContextUri) ?? null;
  const leftOutEntry = useMemo(
    () => (leftOutContext ? indexContext(leftOutContext) : null),
    [leftOutContext],
  );
  const isLookingBack = isLeftOut && !leftOutEntry && (!isOlder || allTimeData === null);

  // Resolve the route before building the track URL. A URI can appear once per listener.
  const selectedEntry = useMemo(() => {
    if (focusedContextUri && !openWithoutUri) {
      let first: LibraryEntry | null = null;
      for (const entry of entries) {
        if (entry.ctx.context_uri !== focusedContextUri) continue;
        if (entry.key === pickedKey) return entry;
        first ??= entry;
      }
      return first ?? leftOutEntry;
    }
    const picked = pickedKey && (openWithoutUri || !onSelectContextUri)
      ? sortedAndFilteredContexts.find((entry) => entry.key === pickedKey)
      : null;
    return picked ?? sortedAndFilteredContexts[0] ?? null;
  }, [focusedContextUri, entries, leftOutEntry, pickedKey, openWithoutUri, onSelectContextUri, sortedAndFilteredContexts]);

  const effectiveSelectedKey = selectedEntry?.key ?? null;
  const selectedContext = selectedEntry?.ctx ?? null;
  const externalContextUri =
    !loadingContexts && !isLookingBack && !selectedContext ? focusedContextUri ?? null : null;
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
    ? playlistTracksUrl(selectedContext, externalContextUri, usersParam, isOlder ? null : days)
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
  const headerContextType =
    selectedContext?.context_type ??
    activeLiveListeners[0]?.context_type ??
    (externalContextUri?.startsWith('spotify:album:') ? 'album' : 'playlist');
  const headerTypeLabel = contextTypeLabel(headerContextType, activeContextUri);
  const headerTitle = useMemo(() => {
    if (selectedEntry) return selectedEntry.displayName;
    if (activeLiveListeners[0]?.context_name) return activeLiveListeners[0].context_name;
    return externalContextUri ? headerTypeLabel : 'Select a playlist';
  }, [selectedEntry, activeLiveListeners, externalContextUri, headerTypeLabel]);

  const headerImageUrl =
    selectedContext?.image_url ?? activeLiveListeners[0]?.context_image_url ?? null;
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

  const playableContextUri = !headerIsPersonalPrivate && activeContextUri ? activeContextUri : null;

  const inspectorKey = activeContextUri || effectiveSelectedKey || 'empty';
  const prevInspectorKeyRef = useRef(inspectorKey);
  // Another playlist starts at its top, also when it was opened from far down the last one.
  useLayoutEffect(() => {
    if (prevInspectorKeyRef.current !== inspectorKey && stageRef.current) stageRef.current.scrollTop = 0;
    prevInspectorKeyRef.current = inspectorKey;
  }, [inspectorKey]);

  const heroTypeEyebrow = headerIsPrivate ? `Private · ${headerTypeLabel}` : headerTypeLabel;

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

  const handleSelectContext = useCallback<SelectContext>(({ ctx, key }, switchToList) => {
    setPickedKey(key);
    setTrackQuery('');
    setOpenWithoutUri(!ctx.context_uri);
    if (ctx.context_uri) {
      onSelectContextUri?.(ctx.context_uri);
    } else {
      onClearFocusedContext?.();
    }
    if (switchToList) {
      setViewMode('list');
      scrollRailTo(key);
    }
  }, [onSelectContextUri, onClearFocusedContext, scrollRailTo]);

  const showGlobalEmpty =
    !loadingContexts && !isLookingBack && !privateOnly && contexts.length === 0 && !activeContextUri;

  if (showGlobalEmpty) {
    return (
      <div className="flex h-full w-full items-center justify-center p-8">
        <EmptyState
          icon={ListMusic}
          title="No playlists yet"
          description="When someone plays from a playlist or an album, it appears here and fills up song by song."
        />
      </div>
    );
  }

  const tools = (
    <RebuiltTools
      query={playlistQuery}
      kind={typeFilter}
      order={sortBy}
      view={viewMode}
      onQuery={setPlaylistQuery}
      onKind={setTypeFilter}
      onOrder={setSortBy}
      onView={setViewMode}
    />
  );

  /* Mode 2: covers only */
  if (viewMode === 'gallery') {
    return (
      <div className="h-full w-full overflow-y-auto px-6 pt-1 pb-6 @xl:px-8">
        {tools}
        <div className="mt-3 mb-5 flex flex-wrap items-center gap-x-5 text-[13px] text-[var(--ink-secondary)] tabular-nums">
          <span>
            {sortedAndFilteredContexts.length}{' '}
            {sortedAndFilteredContexts.length === 1 ? 'collection' : 'collections'}
            {deferredPlaylistQuery.trim() ? ` with "${deferredPlaylistQuery.trim()}"` : ''}
          </span>
          {liveCollectionCount > 0 && (
            <span className="inline-flex items-center gap-2">
              <PixelEq className="h-3" />
              {liveCollectionCount} playing now
            </span>
          )}
        </div>

        {loadingContexts && contexts.length === 0 ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-x-6 gap-y-14">
            {Array.from({ length: 12 }, (_, idx) => (
              <EmptyTile key={idx} />
            ))}
          </div>
        ) : sortedAndFilteredContexts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 text-center">
            <p className="text-[15px] text-[var(--ink-secondary)]">Nothing matches here.</p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => {
                setPlaylistQuery('');
                setTypeFilter('all');
              }}
            >
              Show all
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

  /* Mode 1: the list, and one playlist beside it */
  return (
    <div className="flex h-full w-full overflow-hidden">
      {(split || !detailOpen) && <aside
        className={cn(
          'flex h-full shrink-0 flex-col',
          split ? 'w-[312px] @5xl:w-[336px]' : 'w-full',
        )}
      >
        <div className={cn('shrink-0 pt-1 pr-6 pb-2 pl-6 @xl:pl-8', split && 'pr-3')}>{tools}</div>

        {/* Independently scrollable playlist list */}
        <div ref={railRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-2 @xl:pl-6">
          {loadingContexts && contexts.length === 0 ? (
            <div className="px-2">
              <EmptySongs count={10} />
            </div>
          ) : sortedAndFilteredContexts.length === 0 ? (
            <div className="px-2 py-3 text-[14px]">
              <p className="text-[var(--ink-secondary)]">Nothing matches here.</p>
              <button
                type="button"
                onClick={() => {
                  setPlaylistQuery('');
                  setTypeFilter('all');
                }}
                className="min-h-10 cursor-pointer rounded-[4px] font-medium text-white hover:underline focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
              >
                Show all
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
                  isSelected={split && entry.key === effectiveSelectedKey}
                  isLive={liveByContext.has(entry.ctx.context_uri)}
                  onSelect={handleSelectContext}
                />
              )}
            />
          )}
        </div>
      </aside>}

      {showInspector && <section
        ref={stageRef}
        className="@container h-full min-w-0 flex-1 overflow-y-auto"
      >
        {!split && (
          <button
            type="button"
            onClick={() => {
              setOpenWithoutUri(false);
              onClearFocusedContext?.();
            }}
            className="tactile-press flex h-11 cursor-pointer items-center gap-1 px-4 text-[14px] font-medium text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none focus-visible:ring-inset"
          >
            <ChevronLeft aria-hidden="true" className="h-5 w-5" />
            From friends
          </button>
        )}
        {(loadingContexts && contexts.length === 0 && !externalContextUri) || isLookingBack ? (
          <div aria-hidden="true" className="px-6 pt-2 pb-10 @2xl:px-8">
            <div className="flex flex-col gap-6 @lg:flex-row @lg:items-end">
              <div className="h-44 w-44 shrink-0 rounded-[4px] bg-[#1b1b21]" />
              <div className="min-w-0 flex-1 pb-1">
                <div className="h-2.5 w-20 rounded-full bg-[#131317]" />
                <div className="mt-5 h-7 w-64 max-w-[80%] rounded-full bg-[#1b1b21]" />
                <div className="mt-5 h-2.5 w-52 max-w-[60%] rounded-full bg-[#131317]" />
              </div>
            </div>
            <div className="mt-6 h-10 w-24 rounded-full bg-[#1b1b21]" />
            <div className="mt-12">
              <EmptySongs count={8} />
            </div>
          </div>
        ) : (
          <div className="px-6 pt-2 pb-10 @2xl:px-8">
            <div className="flex flex-col gap-6 @lg:flex-row @lg:items-end">
              <PlaylistCover
                imageUrl={headerImageUrl}
                name={headerTitle}
                contextType={headerContextType}
                contextUri={activeContextUri}
                isPrivate={headerIsPrivate}
                size="fluid"
                className="h-44 w-44 rounded-[4px]"
              />

              <div className="min-w-0 flex-1">
                {heroTypeEyebrow !== headerTitle && (
                  <p className="flex items-center gap-1.5 text-[13px] text-[var(--ink-secondary)]">
                    {headerIsPrivate && <Lock aria-hidden="true" className="h-3 w-3" />}
                    {heroTypeEyebrow}
                  </p>
                )}
                <h2 className="mt-1 line-clamp-2 text-[30px] leading-[1.15] font-bold tracking-[-0.03em] break-words text-white @3xl:text-[36px]">
                  {headerTitle}
                </h2>

                <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[14px] text-[var(--ink-secondary)] tabular-nums">
                  {mergedHeroListeners.length > 0 && (
                    <div className="flex items-center -space-x-1.5">
                      {mergedHeroListeners.slice(0, 6).map((person) => (
                        <button
                          key={person.user_uri}
                          type="button"
                          onClick={() => onOpenFriend?.(person.user_uri)}
                          title={
                            person.isLive && person.trackName
                              ? `${person.user_name} is playing ${person.trackName}`
                              : `Open ${person.user_name}`
                          }
                          className="tactile-press relative inline-flex cursor-pointer rounded-full hover:z-10 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-white/75 focus-visible:outline-none"
                        >
                          <UserAvatar
                            disableCrossfade
                            name={person.user_name}
                            imageUrl={person.image_url}
                            size="sm"
                            isLive={person.isLive}
                            ringColor={person.isLive ? 'var(--accent-ember)' : undefined}
                          />
                        </button>
                      ))}
                    </div>
                  )}
                  <p>
                    {[
                      headerOwnerName,
                      trackData && songsText(tracks.length),
                      selectedContext && playsText(selectedContext.total_plays),
                      totalDurationMs > 0 && formatTotalTime(totalDurationMs),
                      activeLiveListeners.length === 0 &&
                        selectedContext?.last_seen_ms &&
                        `last played ${formatRelativeTime(selectedContext.last_seen_ms)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>

                {activeLiveListeners.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px]">
                    {activeLiveListeners.map((lf) => (
                      <button
                        key={lf.user_uri}
                        type="button"
                        onClick={() => onOpenFriend?.(lf.user_uri)}
                        className="flex max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-[4px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
                      >
                        <PixelEq className="h-3 shrink-0" />
                        <span className="truncate">
                          <span className="text-white">{lf.user_name}</span> is playing {lf.track_name}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-3">
              <CollectionPlayButton
                playableContextUri={playableContextUri}
                firstTrackUri={filteredTracks[0]?.track_uri ?? null}
              />
              {/* Only the app has pages to open. */}
              {onSelectContextUri && activeContextUri && (
                <OpenThing uri={activeContextUri} isPrivate={headerIsPrivate} />
              )}
              <RebuiltMenu
                key={inspectorKey}
                title={headerTitle}
                fileName={exportBaseName}
                contextUri={activeContextUri}
                spotifyUrl={headerSpotifyUrl}
                tracks={tracks}
                shownTracks={filteredTracks}
              />
              <div className="flex w-full items-center gap-3 @3xl:ml-auto @3xl:w-auto">
                {trackQuery.trim() && (
                  <span className="order-last shrink-0 text-[13px] text-[var(--ink-secondary)] tabular-nums @3xl:order-first">
                    {filteredTracks.length} of {tracks.length}
                  </span>
                )}
                <RebuiltField
                  value={trackQuery}
                  label="Search in it"
                  clearLabel="Clear song search"
                  onChange={setTrackQuery}
                  className="w-full max-w-sm @3xl:w-56"
                />
              </div>
            </div>

            <div className="mt-6">
              {loadingTracks ? (
                <EmptySongs count={8} />
              ) : filteredTracks.length === 0 ? (
                <p className="py-3 text-[15px] text-[var(--ink-secondary)]">
                  {deferredTrackQuery.trim()
                    ? `No song with "${deferredTrackQuery.trim()}" in it.`
                    : 'Nobody played a song from it yet.'}
                </p>
              ) : (
                <div>
                  <div
                    className={cn(
                      SONG_COLUMNS,
                      'sticky top-0 z-20 h-10 bg-[var(--bg-canvas)] text-[13px] text-[var(--ink-muted)]',
                    )}
                  >
                    <span className="text-center">#</span>
                    <span>Song</span>
                    <span className="hidden @3xl:block">Album</span>
                    <span />
                    <span className="text-right">Plays</span>
                    <span className="hidden text-right @xl:block">Time</span>
                  </div>

                  {/* Track rows */}
                  <div className="pt-1">
                    <VirtualList
                      resetKey={inspectorKey}
                      items={filteredTracks}
                      rowHeight={TRACK_ROW_PX}
                      getKey={(track) => track.track_uri}
                      renderRow={(track, idx) => (
                        <PlaylistTrackRow
                          track={track}
                          idx={idx}
                          spinningNow={liveByTrackUri.get(track.track_uri) ?? NO_LISTENERS}
                          maxTrackPlays={maxTrackPlays}
                          playableContextUri={playableContextUri}
                          headerContextType={headerContextType}
                          headerTitle={headerTitle}
                          avatarMap={avatarMap}
                          openTrackMenu={openTrackMenu}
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
}
