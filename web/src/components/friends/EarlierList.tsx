import { memo, useState, type MouseEvent } from 'react';
import { ListenAlongButton } from '@/components/PlaybackActions';
import { LIST_ROW_CLASS, TEXT_BUTTON_CLASS } from '@/components/friend/parts';
import type { QuietFriend } from '@/components/friends/quietFriends';
import { Section } from '@/components/library/Section';
import { VirtualGrid, type PlaceInList } from '@/components/ui/VirtualGrid';
import { UserAvatar } from '@/components/UserAvatar';
import { cn, formatRelativeTime } from '@/lib/utils';
import type { LiveFriendItem } from '@/types/api';

export interface EarlierListProps {
  friends: readonly QuietFriend[];
  /** Friends who play now stand above it. */
  hasPlaying: boolean;
  onOpenFriend: (userUri: string) => void;
  onMenu: (event: MouseEvent, friend: LiveFriendItem) => void;
}

/** One friend who is not playing, with the last song. The whole row opens their page. */
export const EarlierRow = memo(function EarlierRow({
  friend,
  onOpenFriend,
  onMenu,
  ...place
}: { friend: QuietFriend } & PlaceInList & Pick<EarlierListProps, 'onOpenFriend' | 'onMenu'>) {
  const { uri, name, imageUrl, isSelf, song, atMs, live } = friend;
  return (
    <li
      {...place}
      onContextMenu={live && !isSelf ? (event) => onMenu(event, live) : undefined}
      className={cn(LIST_ROW_CLASS, 'relative min-h-[60px] py-2')}
    >
      <UserAvatar
        name={name}
        imageUrl={imageUrl}
        size="lg"
        isSelf={isSelf}
        disableCrossfade
        className="h-10 w-10"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <button
            type="button"
            onClick={() => onOpenFriend(uri)}
            title={`Open ${name}`}
            className="min-w-0 cursor-pointer truncate text-left text-[14px] font-medium text-white after:absolute after:inset-0 after:rounded-[8px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--border-focus)]"
          >
            {isSelf ? 'You' : name}
          </button>
          {song && (
            <span className="shrink-0 text-[13px] text-[var(--ink-body)] tabular-nums">
              {atMs === null ? 'Now' : formatRelativeTime(atMs)}
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate text-[13px] text-[var(--ink-secondary)]">
          {song ? `${song.name} · ${song.artists}` : 'Nothing seen yet'}
        </p>
      </div>
      {!isSelf && live && (
        <ListenAlongButton
          userUri={uri}
          userName={name}
          variant="icon"
          alwaysVisible
          isIdleTarget
          className="relative z-10 h-10 w-10 rounded-full text-[var(--ink-secondary)] sm:h-9 sm:w-9"
        />
      )}
    </li>
  );
});

const INITIAL_EARLIER_FRIENDS = 20;
const uriOf = (friend: QuietFriend) => friend.uri;

/** Friends who are not playing, with the last thing they had on. */
export const EarlierList = memo(function EarlierList({
  friends,
  hasPlaying,
  ...actions
}: EarlierListProps) {
  const [expanded, setExpanded] = useState(false);
  const canCollapse = friends.length > INITIAL_EARLIER_FRIENDS;
  const visible = canCollapse && !expanded ? friends.slice(0, INITIAL_EARLIER_FRIENDS) : friends;
  return (
    <Section title={hasPlaying ? 'Earlier' : 'Played last'}>
      <VirtualGrid
        items={visible}
        allUpTo={INITIAL_EARLIER_FRIENDS}
        getKey={uriOf}
        renderItem={(friend, place) => <EarlierRow friend={friend} {...actions} {...place} />}
      />
      {canCollapse && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className={TEXT_BUTTON_CLASS}
          >
            {expanded ? 'Show fewer' : `Show all ${friends.length}`}
          </button>
        </div>
      )}
    </Section>
  );
});
