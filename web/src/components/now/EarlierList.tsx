import { memo, type MouseEvent } from 'react';
import { ListenAlongButton } from '@/components/PlaybackActions';
import { LIST_ROW_CLASS, SectionHeading } from '@/components/friend/parts';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { cn, formatRelativeTime } from '@/lib/utils';
import type { AvatarMap, LiveFriendItem } from '@/types/api';

export interface EarlierListProps {
  friends: LiveFriendItem[];
  avatarMap: AvatarMap;
  onOpenFriend: (userUri: string) => void;
  onContextMenu: (event: MouseEvent, friend: LiveFriendItem) => void;
}

/** Friends who are not playing, with the last thing they had on. */
export const EarlierList = memo(function EarlierList({ friends, avatarMap, onOpenFriend, onContextMenu }: EarlierListProps) {
  return (
    <section className="min-w-0">
      <SectionHeading title="Earlier" />
      <ul className="mt-2">
        {friends.map((friend) => (
          <li
            key={friend.user_uri}
            onContextMenu={(event) => onContextMenu(event, friend)}
            className={cn(LIST_ROW_CLASS, 'relative py-2')}
          >
            <UserAvatar
              name={friend.user_name}
              imageUrl={
                friend.user_image_url ?? lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
              }
              size="md"
              disableCrossfade
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <button
                  type="button"
                  onClick={() => onOpenFriend(friend.user_uri)}
                  title={`Open ${friend.user_name}`}
                  className="min-w-0 cursor-pointer truncate text-left text-[14px] font-medium text-white after:absolute after:inset-0 after:rounded-[8px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--border-focus)]"
                >
                  {friend.user_name}
                </button>
                <span className="shrink-0 text-[13px] text-[var(--ink-muted)] tabular-nums">
                  {formatRelativeTime(friend.timestamp_ms)}
                </span>
              </div>
              <p className="mt-0.5 truncate text-[13px] text-[var(--ink-secondary)]">
                {friend.track_name} · {friend.all_artists}
              </p>
            </div>
            <ListenAlongButton
              userUri={friend.user_uri}
              userName={friend.user_name}
              variant="icon"
              alwaysVisible
              isIdleTarget
              className="relative z-10 h-10 w-10 rounded-full text-[var(--ink-secondary)] sm:h-9 sm:w-9"
            />
          </li>
        ))}
      </ul>
    </section>
  );
});
