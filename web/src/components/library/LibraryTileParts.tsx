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

/** Sits above the cover button. A touch on the hidden control still opens the tile. */
export function TilePlay({
  name,
  isPlaying,
  onPlay,
  className,
}: {
  name: string;
  isPlaying: boolean;
  onPlay: () => void;
  /** For covers smaller than a tile. */
  className?: string;
}) {
  const label = `${isPlaying ? 'Pause' : 'Play'} ${name}`;
  const Icon = isPlaying ? PauseIcon : PlayIcon;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onPlay}
      className={cn(
        'pointer-events-none absolute right-3 bottom-3 flex size-12 cursor-pointer items-center justify-center rounded-full bg-white text-black shadow-lg',
        'translate-y-2 opacity-0 transition-[opacity,translate] duration-150 ease-out motion-reduce:translate-y-0 motion-reduce:transition-none',
        'group-hover/tile:pointer-events-auto group-hover/tile:translate-y-0 group-hover/tile:opacity-100',
        'focus-visible:translate-y-0 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black focus-visible:outline-none',
        className,
      )}
    >
      <Icon className="size-1/2" />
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
  return <LiveFaces uri={uri} className="absolute top-2.5 left-2.5" />;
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
