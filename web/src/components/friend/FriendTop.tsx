import type { CSSProperties, MouseEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ExternalLink, Lock, Pause, Play, RefreshCw } from 'lucide-react';
import { playedFrom, showsPrivateLock, trackProgress } from '@/components/friend/friendStats';
import { EmptyNote } from '@/components/friend/parts';
import type { FriendPerson, HeroTrack } from '@/components/friend/people';
import { SaveButton } from '@/components/library/edit/SaveButton';
import { Sleeve, SLEEVE_WIDTH } from '@/components/library/Sleeve';
import { useStage } from '@/components/library/stage';
import { ThingArt } from '@/components/library/ThingArt';
import { nameWidth } from '@/components/library/words';
import { ListenAlongButton, QueueButton } from '@/components/PlaybackActions';
import { PixelEq } from '@/components/PixelEq';
import { PlaylistCover } from '@/components/PlaylistCover';
import type { SocialSubTab } from '@/components/SocialConnectionsSection';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { UserAvatar } from '@/components/UserAvatar';
import { useListenAlongState, usePlayerState } from '@/headless';
import { useLiveClock } from '@/hooks/useLiveFeed';
import type { AccentPalette } from '@/lib/extractColor';
import {
  cn,
  formatDuration,
  formatRelativeTime,
  isInspectableContext,
  spotifyUriToUrl,
} from '@/lib/utils';

const ACTION_CLASS =
  'h-10 rounded-full border-transparent bg-[#1f1f26] px-4 text-[13px] font-medium text-white backdrop-blur-none hover:border-transparent hover:bg-[#2b2b34] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50';
const PRIMARY_ACTION_CLASS = 'bg-white px-5 font-semibold text-[#09090b] hover:bg-white/90';

/** Next to each other, or under each other where the page is narrow. */
const LAYOUT =
  'flex flex-col items-start gap-x-8 gap-y-6 [--gutter:40px] [--most:44px] [--sleeve:min(236px,calc((100cqw-40px)/1.66))] [--taken:var(--gutter)] @min-[640px]/page:flex-row @min-[640px]/page:items-center @min-[640px]/page:[--gutter:64px] @min-[640px]/page:[--taken:calc(var(--sleeve)*var(--with-record)+32px+var(--gutter))]';
const USUAL =
  '@min-[640px]/page:[--most:56px] @min-[640px]/page:[--sleeve:clamp(164px,27cqw,272px)]';
const ON_STAGE =
  'pt-6 @min-[640px]/page:[--most:72px] @min-[640px]/page:[--sleeve:clamp(220px,min(28cqw,42cqh),420px)]';

export interface FriendTopProps {
  person: FriendPerson;
  /** What they play, or the last song we saw. */
  track: HeroTrack | null;
  /** Still finding out what they played last. */
  loadingTrack: boolean;
  /** The colors of the cover. */
  palette: AccentPalette;
  onOpenConnections: (tab: SocialSubTab) => void;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
}

/** Who the page is about: the song they play as a sleeve, and their record with them on the label. */
export function FriendTop({
  person,
  track,
  loadingTrack,
  palette,
  onOpenConnections,
  onOpenFriend,
  onSelectPlaylist,
}: FriendTopProps) {
  const isStage = useStage();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const sizes = { '--with-record': SLEEVE_WIDTH, '--em': nameWidth(person.name) } as CSSProperties;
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
      contextUri: track.contextUri,
      contextType: track.contextType,
      contextLabel,
      onOpenFriend,
      onSelectPlaylist,
    });
  };

  return (
    <header
      onContextMenu={handleContextMenu}
      className={cn(LAYOUT, isStage ? ON_STAGE : USUAL)}
      style={sizes}
    >
      <Sleeve
        front={
          <ThingArt
            kind="album"
            imageUrl={track ? track.coverUrl : person.imageUrl}
            className="h-full w-full"
          />
        }
        label={
          <UserAvatar
            name={person.name}
            imageUrl={person.imageUrl}
            size="2xl"
            className="h-full w-full"
          />
        }
        isTurning={track?.playing ?? false}
        fans={[]}
        onOpenFan={onOpenFriend}
      />

      <div className="w-full min-w-0 @min-[640px]/page:w-auto @min-[640px]/page:flex-1">
        <h1
          title={person.name}
          className="line-clamp-2 font-display text-[length:clamp(28px,calc((100cqw-var(--taken))/var(--em)),var(--most))] leading-[1.15] font-bold [overflow-wrap:anywhere] text-white"
        >
          {person.name}
        </h1>
        <Counts person={person} onOpenConnections={onOpenConnections} />

        {track ? (
          <>
            <Song track={track} albumName={track.albumName !== contextLabel ? track.albumName : null} palette={palette} />
            {contextLabel && (
              <PlayedFrom track={track} label={contextLabel} onSelectPlaylist={onSelectPlaylist} />
            )}
            {track.playing && <LiveProgress track={track} palette={palette} />}
            <Actions person={person} track={track} palette={palette} />
          </>
        ) : loadingTrack ? (
          <div aria-hidden="true" className="mt-4 space-y-3">
            <div className="h-3 w-28 rounded bg-white/[0.06]" />
            <div className="h-5 w-52 rounded bg-white/[0.08]" />
            <div className="h-3 w-36 rounded bg-white/[0.06]" />
          </div>
        ) : (
          <EmptyNote className="mt-3">
            {person.isSelf
              ? 'Nothing you played has been recorded yet.'
              : `Nothing ${person.name} played has been recorded yet. It shows up here the next time they listen with sharing turned on in Spotify.`}
          </EmptyNote>
        )}
      </div>
      {contextMenu}
    </header>
  );
}

function Counts({
  person,
  onOpenConnections,
}: Pick<FriendTopProps, 'person' | 'onOpenConnections'>) {
  const { profile } = person;
  const profileUrl = spotifyUriToUrl(person.uri);
  const followers = profile?.followers_count ?? null;
  const following = profile?.following_count ?? null;
  return (
    <div className="mt-1 -ml-1.5 flex min-h-8 flex-wrap items-center gap-x-2 text-[14px] text-[var(--ink-secondary)]">
      {person.isSelf && <span className="px-1.5">This is you</span>}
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
      {profileUrl && (
        <a
          href={profileUrl}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${person.name} in Spotify`}
          title="Open in Spotify"
          className="tactile-press-icon inline-flex h-10 w-10 items-center justify-center rounded-[6px] text-[var(--ink-body)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none sm:h-8 sm:w-8"
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
        </a>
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
      className="tactile-press inline-flex min-h-10 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 tabular-nums hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none sm:min-h-8"
    >
      <span className="font-semibold text-white">{count.toLocaleString()}</span>
      {label}
    </button>
  );
}

function Song({
  track,
  albumName,
  palette,
}: {
  track: HeroTrack;
  albumName: string | null;
  palette: AccentPalette;
}) {
  const TextTag = track.spotifyUrl ? 'a' : 'div';
  return (
    <>
      <p className="mt-3 flex items-center gap-2 text-[13px] text-[var(--ink-secondary)]">
        {track.playing ? (
          <>
            <PixelEq active color={palette.accent} />
            Playing now
          </>
        ) : (
          <span>
            Last played{' '}
            <time dateTime={new Date(track.startedMs).toISOString()}>
              {formatRelativeTime(track.startedMs).toLowerCase()}
            </time>
          </span>
        )}
      </p>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={track.trackUri || track.trackName}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT }}
        >
          <TextTag
            {...(track.spotifyUrl
              ? {
                  href: track.spotifyUrl,
                  target: '_blank',
                  rel: 'noreferrer',
                  title: `Open ${track.trackName} in Spotify`,
                }
              : {})}
            className="group/link mt-1 block w-fit max-w-full rounded-[4px] focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
          >
            <span
              className={cn(
                'line-clamp-2 text-[20px] leading-[1.25] font-semibold tracking-[-0.025em] break-words text-white @min-[900px]/page:text-[24px]',
                track.spotifyUrl && 'group-hover/link:underline',
              )}
            >
              {track.trackName}
            </span>
            <span className="mt-0.5 line-clamp-2 text-[14px] text-[var(--ink-secondary)]">
              {track.artists}
              {albumName && ` · ${albumName}`}
            </span>
          </TextTag>
        </motion.div>
      </AnimatePresence>
    </>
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
    'mt-1.5 -ml-1.5 inline-flex min-h-10 max-w-full items-center gap-2 rounded-[6px] px-1.5 text-[13px] text-[var(--ink-secondary)] sm:min-h-8';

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

/** Ticks once a second on its own, so the rest of the page doesn't re-render with it. */
function LiveProgress({ track, palette }: { track: HeroTrack; palette: AccentPalette }) {
  const now = useLiveClock(true);
  const progress = trackProgress(track.startedMs, track.durationMs, now);
  if (!progress) return null;

  return (
    <div className="mt-3 flex max-w-xl items-center gap-3 font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
      <span>{formatDuration(progress.elapsedMs)}</span>
      <div className="h-[3px] min-w-0 flex-1 overflow-hidden rounded-full bg-white/[0.14]">
        <div
          className="h-full w-full origin-left rounded-full transition-[transform,background-color] duration-1000 ease-linear"
          style={{
            transform: `scaleX(${progress.percent / 100})`,
            backgroundColor: palette.accent,
          }}
        />
      </div>
      <span>{formatDuration(track.durationMs)}</span>
    </div>
  );
}

function Actions({
  person,
  track,
  palette,
}: {
  person: FriendPerson;
  track: HeroTrack;
  palette: AccentPalette;
}) {
  const player = usePlayerState();
  const listenAlong = useListenAlongState();
  const isPlayerTrack = Boolean(track.trackUri && player.track?.uri === track.trackUri);
  const isPlayerPlaying = isPlayerTrack && player.isPlaying && !player.isPaused;
  const following = !person.isSelf && listenAlong.isFollowing(person.uri);
  const needsResync = following && (listenAlong.diverged || listenAlong.status === 'error');

  const handlePlay = () => {
    if (isPlayerTrack) void player.togglePlay();
    else void player.play({ track_uri: track.trackUri });
  };

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {!person.isSelf && (
        <ListenAlongButton
          userUri={person.uri}
          userName={person.name}
          accentColor={palette.accent}
          isIdleTarget={!track.playing}
          className={cn(ACTION_CLASS, track.playing && !following && PRIMARY_ACTION_CLASS)}
        />
      )}
      {needsResync && (
        <button
          type="button"
          onClick={() => void listenAlong.resync()}
          disabled={listenAlong.pendingAction === 'resync'}
          className={cn(
            'tactile-press inline-flex cursor-pointer items-center gap-1.5 border disabled:opacity-50',
            ACTION_CLASS,
          )}
        >
          <RefreshCw
            aria-hidden="true"
            className={cn('h-3.5 w-3.5', listenAlong.pendingAction === 'resync' && 'animate-spin')}
          />
          Resync
        </button>
      )}
      {track.trackUri && (
        <>
          <button
            type="button"
            onClick={handlePlay}
            aria-label={`${isPlayerPlaying ? 'Pause' : 'Play'} ${track.trackName}`}
            className={cn(
              'tactile-press inline-flex cursor-pointer items-center gap-1.5 border',
              ACTION_CLASS,
            )}
          >
            {isPlayerPlaying ? (
              <Pause className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            )}
            {isPlayerPlaying ? 'Pause' : 'Play'}
          </button>
          <QueueButton
            trackUri={track.trackUri}
            trackName={track.trackName}
            alwaysVisible
            className="h-10 w-10 rounded-full text-[var(--ink-secondary)] hover:text-white"
          />
          <SaveButton
            song={{
              uri: track.trackUri,
              name: track.trackName,
              artistNames: track.artists,
              coverUrl: track.coverUrl,
            }}
            className="ml-1 [&_svg]:h-[22px] [&_svg]:w-[22px]"
            plusClassName="text-[var(--ink-secondary)]"
          />
        </>
      )}
    </div>
  );
}
