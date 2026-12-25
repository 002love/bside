import type { MouseEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Lock, Pause, Play, RefreshCw } from 'lucide-react';
import { playedFrom, showsPrivateLock, trackProgress } from '@/components/friend/friendStats';
import type { FriendPerson, HeroTrack } from '@/components/friend/people';
import { CoverArt } from '@/components/CoverArt';
import { SaveButton } from '@/components/library/edit/SaveButton';
import { ListenAlongButton, QueueButton } from '@/components/PlaybackActions';
import { PixelEq } from '@/components/PixelEq';
import { PlaylistCover } from '@/components/PlaylistCover';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { useListenAlongState, usePlayerState } from '@/headless';
import { useLiveClock } from '@/hooks/useLiveFeed';
import type { AccentPalette } from '@/lib/extractColor';
import { cn, formatDuration, formatRelativeTime, isInspectableContext } from '@/lib/utils';

const ACTION_CLASS =
  'h-10 rounded-full border-transparent bg-white/[0.1] px-4 text-[13px] font-medium text-white backdrop-blur-none hover:border-transparent hover:bg-white/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 sm:h-9';
const PRIMARY_ACTION_CLASS =
  'bg-white px-5 font-semibold text-[#09090b] hover:bg-white/90';

export interface FriendNowPlayingProps {
  person: FriendPerson;
  track: HeroTrack;
  palette: AccentPalette;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
}

/** The hero's answer to "what are they playing": the live track, or the last one we saw. */
export function FriendNowPlaying({
  person,
  track,
  palette,
  onOpenFriend,
  onSelectPlaylist,
}: FriendNowPlayingProps) {
  const player = usePlayerState();
  const listenAlong = useListenAlongState();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  const isPlayerTrack = Boolean(track.trackUri && player.track?.uri === track.trackUri);
  const isPlayerPlaying = isPlayerTrack && player.isPlaying && !player.isPaused;
  const following = !person.isSelf && listenAlong.isFollowing(person.uri);
  const needsResync = following && (listenAlong.diverged || listenAlong.status === 'error');
  const contextLabel = playedFrom({
    type: track.contextType,
    uri: track.contextUri,
    name: track.contextName,
    isPrivate: track.contextIsPrivate,
  });

  const handlePlay = () => {
    if (isPlayerTrack) void player.togglePlay();
    else void player.play({ track_uri: track.trackUri });
  };

  const handleContextMenu = (event: MouseEvent) =>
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

  const TextTag = track.spotifyUrl ? 'a' : 'div';

  return (
    <div
      onContextMenu={handleContextMenu}
      className={cn(
        'group mt-5 grid gap-x-4 gap-y-4 sm:gap-x-6',
        track.playing
          ? 'grid-cols-[104px_minmax(0,1fr)] sm:mt-6 sm:grid-cols-[176px_minmax(0,1fr)] sm:grid-rows-[1fr_auto] sm:gap-y-3'
          : 'grid-cols-[72px_minmax(0,1fr)] sm:grid-cols-[88px_minmax(0,1fr)_auto] sm:items-center',
      )}
    >
      <CoverArt
        src={track.coverUrl}
        alt={track.albumName ?? track.trackName}
        size="fluid"
        className={cn(
          'self-start shadow-[var(--shadow-art)]',
          track.playing ? 'rounded-[12px] sm:row-span-2' : 'rounded-[8px]',
        )}
      />

      <div className="min-w-0 self-center">
        <p className="flex items-center gap-2 text-[13px] text-white/80">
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
              className="group/link mt-1 block w-fit max-w-full rounded-[4px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
            >
              <span
                className={cn(
                  'line-clamp-2 break-words font-bold leading-[1.15] tracking-[-0.03em] text-white',
                  track.spotifyUrl && 'group-hover/link:underline',
                  track.playing ? 'text-[22px] sm:text-[32px]' : 'text-[17px] sm:text-[20px]',
                )}
              >
                {track.trackName}
              </span>
              <span className="mt-1 line-clamp-2 text-[14px] text-white/85">
                {track.artists}
                {track.albumName && track.albumName !== contextLabel && (
                  <span className="hidden text-white/70 sm:inline"> · {track.albumName}</span>
                )}
              </span>
            </TextTag>
          </motion.div>
        </AnimatePresence>

        {contextLabel && (
          <PlayedFrom track={track} label={contextLabel} onSelectPlaylist={onSelectPlaylist} />
        )}
      </div>

      <div
        className={cn(
          'col-span-2 min-w-0 space-y-4',
          track.playing ? 'sm:col-span-1 sm:col-start-2' : 'sm:col-span-1',
        )}
      >
        {track.playing && <LiveProgress track={track} palette={palette} />}

        <div className="flex flex-wrap items-center gap-2">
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
                className={cn(
                  'h-3.5 w-3.5',
                  listenAlong.pendingAction === 'resync' && 'animate-spin',
                )}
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
                className="h-10 w-10 rounded-full bg-white/[0.1] text-white hover:bg-white/[0.16] sm:h-9 sm:w-9"
              />
              <SaveButton
                song={{
                  uri: track.trackUri,
                  name: track.trackName,
                  artistNames: track.artists,
                  coverUrl: track.coverUrl,
                }}
                className="ml-2 [&_svg]:h-[22px] [&_svg]:w-[22px]"
                plusClassName="text-white/85"
              />
            </>
          )}
        </div>
      </div>
      {contextMenu}
    </div>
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
    '-mb-1.5 -ml-1.5 inline-flex sm:mt-1.5 sm:mb-0 min-h-10 max-w-full items-center gap-2 rounded-[6px] px-1.5 text-[13px] text-white/85 sm:min-h-8';

  if (!canOpen || !uri) return <span className={className}>{content}</span>;
  return (
    <button
      type="button"
      onClick={() => onSelectPlaylist?.(uri)}
      title={`Open ${label}`}
      className={cn(
        className,
        'tactile-press cursor-pointer hover:bg-white/[0.1] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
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
    <div className="flex max-w-2xl items-center gap-3 font-mono text-[12px] tabular-nums text-white/80">
      <span>{formatDuration(progress.elapsedMs)}</span>
      <div className="h-[3px] min-w-0 flex-1 overflow-hidden rounded-full bg-white/[0.14]">
        <div
          className="h-full w-full origin-left rounded-full transition-[transform,background-color] duration-1000 ease-linear"
          style={{
            transform: `scaleX(${progress.percent / 100})`,
            backgroundColor: palette.accent,
            boxShadow: `0 0 12px ${palette.soft}`,
          }}
        />
      </div>
      <span>{formatDuration(track.durationMs)}</span>
    </div>
  );
}
