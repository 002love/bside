import { memo, useCallback, useId, useMemo, type MouseEvent } from 'react';
import { HeadphonesIcon } from '@/components/playerIcons';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { useAgo } from '@/components/side/ago';
import { earlierFriends } from '@/components/side/friendGroups';
import { Caption, EmptyLine, ROW, Scroller } from '@/components/side/parts';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { VirtualList } from '@/components/ui/VirtualList';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { useListenAlongState } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';
import type { LiveFriendItem } from '@/types/api';

const EARLIER_ROW_PX = 54;

const friendKey = (friend: LiveFriendItem) => friend.user_uri;

interface FriendRowProps {
  friend: LiveFriendItem;
  imageUrl: string | null;
  onOpen: (userUri: string) => void;
  onMenu: (event: MouseEvent, friend: LiveFriendItem) => void;
}

/** Who plays right now, and what the others played last. */
export function FriendsPanel() {
  const { open } = useLibraryNav();
  const { liveFriends, friends, avatarMap } = useLibraryPeople();
  const listenAlong = useListenAlongState();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const earlier = useMemo(() => earlierFriends(friends), [friends]);
  const earlierId = useId();

  const openMenu = useCallback(
    (event: MouseEvent, friend: LiveFriendItem) =>
      openTrackMenu(event, {
        trackUri: friend.track_uri,
        trackName: friend.track_name,
        artistNames: friend.all_artists,
        coverUrl: friend.cover_url,
        spotifyUrl: friend.spotify_url,
        userUri: friend.user_uri,
        userName: friend.user_name,
        isSelf: false,
        contextUri: friend.context_uri,
        contextType: friend.context_type,
        contextLabel: friend.context_name,
        onOpenFriend: open,
        onSelectPlaylist: open,
      }),
    [openTrackMenu, open],
  );
  const rowOf = (friend: LiveFriendItem): FriendRowProps => ({
    friend,
    imageUrl:
      friend.user_image_url ?? lookupAvatar(avatarMap, friend.user_uri, friend.user_name),
    onOpen: open,
    onMenu: openMenu,
  });

  return (
    <>
      <Scroller>
        {liveFriends.length === 0 && earlier.length === 0 && (
          <EmptyLine>None of your friends are here yet.</EmptyLine>
        )}
        {liveFriends.length > 0 && (
          <ul aria-label="Playing now" className="pt-1">
            {liveFriends.map((friend) => (
              <li key={friend.user_uri}>
                <PlayingFriend
                  {...rowOf(friend)}
                  isFollowed={listenAlong.isFollowing(friend.user_uri)}
                />
              </li>
            ))}
          </ul>
        )}
        {earlier.length > 0 && (
          <section aria-labelledby={earlierId} className="first:-mt-3">
            <Caption id={earlierId}>Earlier</Caption>
            <VirtualList
              items={earlier}
              rowHeight={EARLIER_ROW_PX}
              getKey={friendKey}
              renderRow={(friend) => <EarlierFriend {...rowOf(friend)} />}
            />
          </section>
        )}
      </Scroller>
      {contextMenu}
    </>
  );
}

const PlayingFriend = memo(function PlayingFriend({
  friend,
  imageUrl,
  isFollowed,
  onOpen,
  onMenu,
}: FriendRowProps & { isFollowed: boolean }) {
  const { accent } = useCoverAccent(friend.cover_url, friend.track_uri || friend.track_name);
  const song = [friend.track_name, friend.all_artists].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      title={`${friend.user_name}: ${song}`}
      onClick={() => onOpen(friend.user_uri)}
      onContextMenu={(event) => onMenu(event, friend)}
      className={cn(ROW, 'h-[58px]')}
    >
      <UserAvatar
        name={friend.user_name}
        imageUrl={imageUrl}
        isLive
        ringColor={accent}
        className="h-[38px] w-[38px]"
      />
      <FriendText name={friend.user_name} line={song} />
      {isFollowed && (
        <span role="img" aria-label="You listen along" className="shrink-0" style={{ color: accent }}>
          <HeadphonesIcon className="h-[18px] w-[18px]" />
        </span>
      )}
    </button>
  );
});

const EarlierFriend = memo(function EarlierFriend({
  friend,
  imageUrl,
  onOpen,
  onMenu,
}: FriendRowProps) {
  const ago = useAgo(friend.timestamp_ms, true);
  return (
    <button
      type="button"
      title={`${friend.user_name}: ${[friend.track_name, friend.all_artists].filter(Boolean).join(', ')}`}
      onClick={() => onOpen(friend.user_uri)}
      onContextMenu={(event) => onMenu(event, friend)}
      className={cn(ROW, 'h-[54px] opacity-70 hover:opacity-100 focus-visible:opacity-100')}
    >
      <UserAvatar
        name={friend.user_name}
        imageUrl={imageUrl}
        disableCrossfade
        className="h-[38px] w-[38px]"
      />
      <FriendText name={friend.user_name} line={friend.track_name} end={ago} />
    </button>
  );
});

function FriendText({ name, line, end }: { name: string; line: string; end?: string }) {
  return (
    <span className="min-w-0 flex-1 text-[14px] leading-[1.35]">
      <span className="block truncate text-white">{name}</span>
      <span className="flex text-[13px] text-[var(--ink-body)]">
        {/* A long title is cut together with its comma, never the time. */}
        <span className="truncate">
          {line}
          {line && end && ','}
        </span>
        {end && <span className="shrink-0 whitespace-pre"> {end}</span>}
      </span>
    </span>
  );
}
