import type { MouseEvent, ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Lock, MoreHorizontal, RefreshCw } from 'lucide-react';
import { playedFrom, showsPrivateLock, trackProgress } from '@/components/friend/friendStats';
import { askAhead } from '@/components/library/askAhead';
import { CoverLabel } from '@/components/library/CoverLabel';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { TILE, TilePlay } from '@/components/library/LibraryTileParts';
import { ArtistCredit, TrackLink } from '@/components/library/MusicLinks';
import { ArtistLinks, ThingLink } from '@/components/side/ThingLink';
import type { FriendPerson, HeroTrack } from '@/components/friend/people';
import { Sleeve } from '@/components/library/Sleeve';
import { ThingMenu } from '@/components/library/ThingMenu';
import { CoverArt } from '@/components/CoverArt';
import { ListenAlongButton } from '@/components/PlaybackActions';
import { PixelEq } from '@/components/PixelEq';
import { PlaylistCover } from '@/components/PlaylistCover';
import type { SocialSubTab } from '@/components/SocialConnectionsSection';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { UserAvatar } from '@/components/UserAvatar';
import { useListenAlongState } from '@/headless';
import { useIsBehindFullscreen } from '@/hooks/behindFullscreen';
import { useLiveClock } from '@/hooks/useLiveFeed';
import { usePlayerCommands, useTrackPlaybackStatus } from '@/hooks/usePlayerSelector';
import type { AccentPalette } from '@/lib/extractColor';
import { cn, formatDuration, formatRelativeTime, isInspectableContext } from '@/lib/utils';

export interface FriendTopProps {
  person: FriendPerson;
  /** What they play, or the last song we saw. */
  track: HeroTrack | null;
  /** The colors of the cover. */
  palette: AccentPalette;
  onOpenConnections: (tab: SocialSubTab) => void;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
}

/** The portrait stays whole. Only the song gets a record on wider pages. */
export function FriendTop({
  person,
  track,
  palette,
  onOpenConnections,
  onOpenFriend,
  onSelectPlaylist,
}: FriendTopProps) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const contextLabel =
    track &&
    playedFrom({
      type: track.contextType,
      uri: track.contextUri,
      name: track.contextName,
      isPrivate: track.contextIsPrivate,
    });

  const handleContextMenu = (event: MouseEvent) => {
    if (!track) return;
    openTrackMenu(event, {
      trackUri: track.trackUri,
      trackName: track.trackName,
      artistNames: track.artists,
      coverUrl: track.coverUrl,
      spotifyUrl: track.spotifyUrl,
      userUri: person.uri,
      userName: person.name,
      isSelf: person.isSelf,
      ...track.places,
      contextUri: track.contextUri,
      contextType: track.contextType,
      contextLabel,
      onOpenFriend,
      onSelectPlaylist,
    });
  };

  return (
    <header className="flex flex-col gap-5 pt-4 @min-[640px]/page:flex-row @min-[640px]/page:items-center @min-[640px]/page:justify-between @min-[900px]/page:py-5">
      <div className="flex min-w-0 flex-1 items-center gap-[clamp(16px,3cqw,42px)]">
        <UserAvatar
          name={person.name}
          imageUrl={person.imageUrl}
          size="2xl"
          className="h-[clamp(76px,23cqw,208px)] w-[clamp(76px,23cqw,208px)] rounded-full shadow-xl @min-[640px]/page:h-[clamp(120px,20cqw,208px)] @min-[640px]/page:w-[clamp(120px,20cqw,208px)]"
        />
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <h1
              title={person.name}
              className="line-clamp-2 min-w-0 font-display text-[clamp(32px,8cqw,84px)] leading-[1.1] font-bold tracking-[-0.055em] [overflow-wrap:anywhere] text-white"
            >
              {person.name}
            </h1>
            <ThingMenu
              thing={{
                uri: person.uri,
                name: person.name,
                imageUrl: person.imageUrl,
                isPage: true,
              }}
              art={
                <UserAvatar
                  name={person.name}
                  imageUrl={person.imageUrl}
                  size="lg"
                  className="h-full w-full"
                />
              }
            />
          </div>
          <Counts person={person} onOpenConnections={onOpenConnections} />
        </div>
      </div>
      {track && (
        <div
          onContextMenu={handleContextMenu}
          className="flex min-w-0 items-center gap-3 @min-[640px]/page:w-[44%] @min-[640px]/page:flex-col @min-[640px]/page:items-start @min-[640px]/page:[--sleeve:88px] @min-[900px]/page:flex-row @min-[900px]/page:items-center @min-[900px]/page:[--sleeve:clamp(108px,13cqw,158px)]"
        >
          <div className="hidden shrink-0 @min-[640px]/page:block">
            <Sleeve
              front={
                <SongSleeve
                  track={track}
                  className="h-full w-full"
                  playClassName="@max-[900px]/page:right-2 @max-[900px]/page:bottom-2 @max-[900px]/page:size-10"
                />
              }
              label={<CoverLabel imageUrl={track.coverUrl} />}
              isTurning={track.playing}
              rim={track.playing && <RimProgress track={track} color={palette.accent} />}
            />
          </div>
          <SongSleeve
            track={track}
            className="h-12 w-12 shrink-0 @min-[640px]/page:hidden"
            playClassName="right-1 bottom-1 size-6"
          />
          <div className="flex min-w-0 max-w-full flex-1 items-center gap-1 @min-[640px]/page:block">
            <div className="min-w-0 flex-1">
              <Status track={track} palette={palette}>
                {contextLabel && (
                  <PlayedFrom
                    track={track}
                    label={contextLabel}
                    onSelectPlaylist={onSelectPlaylist}
                  />
                )}
              </Status>
              <Song
                track={track}
                albumName={track.albumName !== contextLabel ? track.albumName : null}
              />
            </div>
            <Actions person={person} track={track} palette={palette} onMenu={handleContextMenu} />
          </div>
        </div>
      )}
      {contextMenu}
    </header>
  );
}

/** Their song's cover, like a tile on Home: it opens the album, the button in its corner plays. */
function SongSleeve({
  track,
  className,
  playClassName,
}: {
  track: HeroTrack;
  className: string;
  playClassName: string;
}) {
  const { open } = useLibraryNav();
  const status = useTrackPlaybackStatus(track.trackUri);
  const { play, togglePlay } = usePlayerCommands();
  const { album } = track.places;
  const art = (
    <CoverArt
      src={track.coverUrl}
      alt={track.trackName}
      size="fluid"
      className="h-full w-full rounded-[4px]"
    />
  );
  const handlePlay = () => {
    if (status !== 'none') void togglePlay();
    else void play({ track_uri: track.trackUri });
  };

  return (
    <div className={cn(TILE, className)}>
      {album ? (
        <button
          type="button"
          onPointerDown={(event) =>
            askAhead(album.uri, event, { name: album.name, imageUrl: track.coverUrl })
          }
          onClick={() => open(album.uri)}
          aria-label={`Open ${album.name}`}
          className="block h-full w-full cursor-pointer rounded-[4px] focus-visible:ring-2 focus-visible:ring-white/75 focus-visible:outline-none"
        >
          {art}
        </button>
      ) : (
        art
      )}
      {track.trackUri && (
        <TilePlay
          name={track.trackName}
          isPlaying={status === 'playing'}
          onPlay={handlePlay}
          className={playClassName}
        />
      )}
    </div>
  );
}

/** Nothing at all for people who keep both to themselves. */
function Counts({
  person,
  onOpenConnections,
}: Pick<FriendTopProps, 'person' | 'onOpenConnections'>) {
  const followers = person.profile?.followers_count ?? null;
  const following = person.profile?.following_count ?? null;
  const playlists =
    person.profile?.total_public_playlists_count ?? person.profile?.public_playlists?.length;
  if (!playlists && followers === null && following === null) return null;
  return (
    <div className="mt-1 -ml-1.5 flex min-h-8 flex-wrap items-center gap-x-0 text-[13px] text-[var(--ink-secondary)]">
      {!!playlists && (
        <span className="w-full px-1.5 @min-[1000px]/page:w-auto">
          <b className="font-semibold text-white">{playlists}</b>{' '}
          {playlists === 1 ? 'playlist' : 'playlists'}
        </span>
      )}
      {followers !== null && (
        <CountButton
          count={followers}
          label={followers === 1 ? 'follower' : 'followers'}
          onClick={() => onOpenConnections('followers')}
        />
      )}
      {following !== null && (
        <CountButton
          count={following}
          label="following"
          onClick={() => onOpenConnections('following')}
        />
      )}
    </div>
  );
}

function CountButton({
  count,
  label,
  onClick,
}: {
  count: number;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tactile-press inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 tabular-nums hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
    >
      <span className="font-semibold text-white">{count.toLocaleString()}</span>
      {label}
    </button>
  );
}

/** Whether they play it now, and what from. */
function Status({
  track,
  palette,
  children,
}: {
  track: HeroTrack;
  palette: AccentPalette;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-[12px] text-[var(--ink-secondary)]">
      {track.playing && <PixelEq active color={palette.accent} />}
      <span className="shrink-0">
        {track.playing ? (
          'Playing now'
        ) : (
          <>
            Last played{' '}
            <time dateTime={new Date(track.startedMs).toISOString()}>
              {formatRelativeTime(track.startedMs).toLowerCase()}
            </time>
          </>
        )}
        {children && <span className="hidden @min-[640px]/page:inline"> from</span>}
      </span>
      {children && (
        <div className="hidden min-w-0 max-w-full @min-[640px]/page:flex">{children}</div>
      )}
    </div>
  );
}

function Song({ track, albumName }: { track: HeroTrack; albumName: string | null }) {
  const { open } = useLibraryNav();
  const { artists, album } = track.places;
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={track.trackUri || track.trackName}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={{ duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT }}
      >
        <TrackLink
          className="mt-0.5 block max-w-full cursor-pointer truncate text-left text-[15px] leading-tight font-semibold tracking-[-0.025em] text-white hover:underline @min-[640px]/page:text-[21px]"
          track={{
            track_name: track.trackName,
            track_uri: track.trackUri,
            artist_name: track.artists,
            album_uri: album?.uri,
            album_name: album?.name,
            cover_url: track.coverUrl,
            artists,
          }}
        />
        <p className="mt-0.5 line-clamp-2 text-[13px] text-[var(--ink-secondary)]">
          {artists.length === 1 ? (
            <ArtistCredit name={artists[0].name} uri={artists[0].uri} all={track.artists} />
          ) : (
            <ArtistLinks
              track={{ artists: [...artists], all_artists: track.artists }}
              onOpen={open}
            />
          )}
          {albumName && (
            <span className="hidden @min-[640px]/page:inline">
              {' '}
              ·{' '}
              <ThingLink uri={album?.uri} onOpen={open}>
                {albumName}
              </ThingLink>
            </span>
          )}
          {track.playing && (
            <span className="hidden @min-[640px]/page:inline">
              <PlayedTime track={track} />
            </span>
          )}
        </p>
      </motion.div>
    </AnimatePresence>
  );
}

function PlayedFrom({
  track,
  label,
  onSelectPlaylist,
}: {
  track: HeroTrack;
  label: string;
  onSelectPlaylist?: (contextUri: string) => void;
}) {
  const uri = track.contextUri;
  const canOpen = Boolean(onSelectPlaylist && isInspectableContext(track.contextType, uri));
  const content = (
    <>
      <PlaylistCover
        name={label}
        imageUrl={track.contextImageUrl}
        contextType={track.contextType}
        contextUri={uri}
        size="xs"
      />
      {showsPrivateLock(track.contextIsPrivate, track.contextType) && (
        <Lock aria-label="Private" className="h-3 w-3 shrink-0 text-[var(--warning)]" />
      )}
      <span className="truncate">{label}</span>
    </>
  );
  const className =
    '-mx-1 inline-flex min-h-10 min-w-0 items-center gap-2 rounded-[6px] px-1 text-white/90 sm:min-h-8';

  if (!canOpen || !uri) return <span className={className}>{content}</span>;
  return (
    <button
      type="button"
      onClick={() => onSelectPlaylist?.(uri)}
      title={`Open ${label}`}
      className={cn(
        className,
        'tactile-press cursor-pointer hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
      )}
    >
      {content}
    </button>
  );
}

/** These two tick once a second on their own, so the rest of the page doesn't re-render with them. */
function PlayedTime({ track }: { track: HeroTrack }) {
  const isBehindFullscreen = useIsBehindFullscreen();
  const progress = trackProgress(track.startedMs, track.durationMs, useLiveClock(!isBehindFullscreen));
  if (!progress) return null;
  return (
    <>
      {' · '}
      <span className="whitespace-nowrap tabular-nums">
        {formatDuration(progress.elapsedMs)} / {formatDuration(track.durationMs)}
      </span>
    </>
  );
}

/** The half of the rim that the sleeve leaves free, from top to bottom. */
const RIM = 'M50 .75a49.25 49.25 0 0 1 0 98.5';

function RimProgress({ track, color }: { track: HeroTrack; color: string }) {
  const isBehindFullscreen = useIsBehindFullscreen();
  const progress = trackProgress(track.startedMs, track.durationMs, useLiveClock(!isBehindFullscreen));
  if (!progress) return null;
  return (
    <svg viewBox="0 0 100 100" fill="none" strokeWidth="1.5" aria-hidden="true">
      <path d={RIM} stroke="rgba(255,255,255,0.14)" />
      {/* No transition: it would paint the record again on every frame. */}
      <path
        d={RIM}
        pathLength={100}
        stroke={color}
        strokeDasharray="100"
        strokeDashoffset={100 - progress.percent}
      />
    </svg>
  );
}

function Actions({
  person,
  track,
  palette,
  onMenu,
}: {
  person: FriendPerson;
  track: HeroTrack;
  palette: AccentPalette;
  onMenu: (event: MouseEvent) => void;
}) {
  const listenAlong = useListenAlongState();
  const following = !person.isSelf && listenAlong.isFollowing(person.uri);
  const needsResync = following && (listenAlong.diverged || listenAlong.status === 'error');
  return (
    <div className="flex shrink-0 items-center gap-1 @min-[640px]/page:mt-2 @min-[640px]/page:flex-wrap">
      {!person.isSelf && (
        <ListenAlongButton
          userUri={person.uri}
          userName={person.name}
          accentColor={palette.accent}
          isIdleTarget={!track.playing}
          variant="compact"
          className="h-9 w-9 justify-center rounded-full border-transparent bg-white/[0.09] px-0 text-white @min-[640px]/page:w-auto @min-[640px]/page:px-3 [&_span]:sr-only @min-[640px]/page:[&_span]:not-sr-only"
        />
      )}
      {needsResync && (
        <button
          type="button"
          onClick={() => void listenAlong.resync()}
          disabled={listenAlong.pendingAction === 'resync'}
          aria-label="Resync"
          className="cursor-pointer rounded-full p-2 text-white hover:bg-white/10"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      )}
      <button
        type="button"
        onClick={onMenu}
        aria-label={`Track options for ${track.trackName}`}
        className="cursor-pointer rounded-full p-2 text-[var(--ink-secondary)] hover:bg-white/10 hover:text-white"
      >
        <MoreHorizontal className="h-5 w-5" />
      </button>
    </div>
  );
}
