import { memo, type ReactNode } from 'react';
import { Pin } from 'lucide-react';
import { useLibraryPeople } from '@/components/library/LibraryNav';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { PixelEq } from '@/components/PixelEq';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { canonicalLiveContextUri } from '@/lib/pageRequests';
import { cn } from '@/lib/utils';
import type { LiveFriendItem } from '@/types/api';

const NO_LIVE_FRIENDS: readonly LiveFriendItem[] = [];

/** Around the button that opens a tile: it reacts to the pointer and to the keyboard as a whole. */
export const TILE = 'group/tile relative min-w-0';

export const TILE_OPEN =
  'group/open block w-full cursor-pointer rounded-[4px] text-left focus-visible:outline-none';

/** The ring of the keyboard goes around the cover, not around the words below it. */
export const COVER_FOCUS =
  'group-focus-visible/open:ring-2 group-focus-visible/open:ring-white/75 group-focus-visible/open:ring-offset-2 group-focus-visible/open:ring-offset-[var(--bg-canvas)]';

const SHOWN =
  'opacity-0 transition-opacity duration-150 group-hover/tile:opacity-100 group-has-[[data-tile-play]:focus-visible]/tile:opacity-100';

/** Darkens the cover below the play sign. */
export function TileShade({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('absolute inset-0 rounded-[4px] bg-black/50', SHOWN, className)}
    />
  );
}

/**
 * The play sign in the middle of a cover. It lies over the button that opens the tile instead of
 * inside it. Without a pointer it is not there for the finger, so the first press opens.
 */
export function TilePlay({
  name,
  isPlaying,
  onPlay,
}: {
  name: string;
  isPlaying: boolean;
  onPlay: () => void;
}) {
  const label = `${isPlaying ? 'Pause' : 'Play'} ${name}`;
  const Icon = isPlaying ? PauseIcon : PlayIcon;
  return (
    <button
      type="button"
      data-tile-play=""
      aria-label={label}
      title={label}
      onClick={onPlay}
      className={cn(
        'pointer-events-none flex h-16 w-16 cursor-pointer items-center justify-center rounded-full text-white group-hover/tile:pointer-events-auto focus-visible:ring-2 focus-visible:ring-white/75 focus-visible:outline-none',
        SHOWN,
      )}
    >
      <Icon className="h-11 w-11" />
    </button>
  );
}

const FACES = 3;

/** Friends who play from `uri` right now. */
export const LiveFaces = memo(function LiveFaces({
  uri,
  className,
  faceClassName,
}: {
  uri: string;
  className?: string;
  faceClassName?: string;
}) {
  const { liveFriends, liveByContext, avatarMap } = useLibraryPeople();
  const here = liveByContext
    ? (liveByContext.get(uri) ?? NO_LIVE_FRIENDS)
    : liveFriends.filter((friend) => canonicalLiveContextUri(friend) === uri);
  if (here.length === 0) return null;
  const names = here.map((friend) => friend.user_name).join(', ');
  return (
    <span
      title={`${names} ${here.length === 1 ? 'is' : 'are'} playing this now`}
      className={cn('flex -space-x-2', className)}
    >
      {here.slice(0, FACES).map((friend) => (
        <UserAvatar
          key={friend.user_uri}
          name={friend.user_name}
          imageUrl={
            friend.user_image_url ?? lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
          }
          isLive
          ringColor="var(--accent-ember)"
          className={cn('h-[34px] w-[34px]', faceClassName)}
          disableCrossfade
        />
      ))}
    </span>
  );
});

/** The same in the corner of a cover. */
export const TileFaces = memo(function TileFaces({ uri }: { uri: string }) {
  return <LiveFaces uri={uri} className="absolute right-2.5 bottom-2.5" />;
});

/** Stands behind the name of a pinned playlist. */
export function PinSign() {
  return (
    <>
      <Pin
        aria-hidden="true"
        fill="currentColor"
        className="h-3.5 w-3.5 shrink-0 rotate-45 text-[var(--ink-body)]"
      />
      <span className="sr-only">, pinned</span>
    </>
  );
}

/** Two lines, also when there is nothing to say in the second: the next row has to stay in place. */
export function TileCaption({
  name,
  detail,
  isPlaying,
  isPinned = false,
  accent,
}: {
  name: string;
  detail?: ReactNode;
  isPlaying: boolean;
  isPinned?: boolean;
  accent?: string;
}) {
  return (
    <>
      <span className="mt-3 flex h-5 items-center gap-2 text-[14px] leading-5 text-white">
        <span className="truncate">{name}</span>
        {isPinned && <PinSign />}
        {isPlaying && <PixelEq className="h-3 shrink-0" color={accent} />}
      </span>
      <span className="block h-5 truncate text-[13px] leading-5 text-[var(--ink-secondary)]">
        {detail}
      </span>
    </>
  );
}
