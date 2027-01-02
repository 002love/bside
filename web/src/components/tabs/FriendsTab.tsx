import { memo, useMemo } from 'react';
import { Users } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { LoadError, SkeletonRows } from '@/components/friend/parts';
import { buildPeople } from '@/components/friend/people';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { EarlierList } from '@/components/friends/EarlierList';
import { FeedList } from '@/components/friends/FeedList';
import { LIVE_GRID_CLASS, LiveCard, LiveCardSkeleton } from '@/components/friends/LiveCard';
import { LiveNoticeStrip } from '@/components/friends/LiveNoticeStrip';
import { quietFriends } from '@/components/friends/quietFriends';
import { useFriendMenu } from '@/components/friends/useFriendMenu';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { useLibraryRefreshTick } from '@/components/library/libraryContexts';
import { FriendsGuide } from '@/components/onboarding/FriendsGuide';
import { lookupAvatar } from '@/components/UserAvatar';
import type { UseLiveFeedResult } from '@/hooks/useLiveFeed';
import { getLiveNotice } from '@/lib/liveStatus';
import { isProfileList, PROFILES_URL } from '@/lib/pageRequests';
import { useServerGone } from '@/lib/serverReach';
import { cn } from '@/lib/utils';
import type { FriendSummary, StoredProfile } from '@/types/api';

const NO_PROFILES: StoredProfile[] = [];

export interface FriendsTabProps {
  live: UseLiveFeedResult;
  /** Everyone in the archive, for those Spotify no longer tells about. */
  summaries: readonly FriendSummary[];
  onConnectSpotify: () => void;
}

/** Every friend at once: who plays right now, what the others had on last, and the latest facts. */
export const FriendsTab = memo(function FriendsTab({ live, summaries, onConnectSpotify }: FriendsTabProps) {
  const { snapshot, loading } = live;
  const { selfUri, open } = useLibraryNav();
  const refreshTick = useLibraryRefreshTick();
  const { liveFriends, avatarMap } = useLibraryPeople();
  const { onMenu, menu } = useFriendMenu();
  const profiles = useScopedResource({
    owner: 'circle',
    url: PROFILES_URL,
    refreshTick,
    isValid: isProfileList,
  });

  const quiet = useMemo(
    () =>
      quietFriends(
        buildPeople({ profiles: profiles.data ?? NO_PROFILES, avatarMap, snapshot, selfUri }),
        summaries,
      ),
    [profiles.data, avatarMap, snapshot, selfUri, summaries],
  );

  const isWaiting = !snapshot && loading;
  const hasFriends = liveFriends.length > 0 || quiet.some((friend) => !friend.isSelf);
  const isEmpty = !isWaiting && !profiles.loading && !hasFriends;
  const slowUpdates =
    snapshot?.transport === 'http_polling' && snapshot.poll_interval_secs > 0
      ? `Updates every ${snapshot.poll_interval_secs} seconds.`
      : null;
  // Without bside nobody knows who plays.
  const isServerGone = useServerGone();
  const isQuiet = !isWaiting && !isServerGone && liveFriends.length === 0 && hasFriends;
  const line = [isQuiet && 'Nobody is playing right now.', slowUpdates].filter(Boolean).join(' ');

  return (
    <div className="w-full pb-12">
      <LiveNoticeStrip live={live} onConnect={onConnectSpotify} />
      <div className="px-6 lg:px-8">
        {line && (
          <p className="mb-6 text-[14px] text-[var(--ink-secondary)] tabular-nums">{line}</p>
        )}
        {isWaiting ? (
          <div aria-busy="true" aria-label="Loading your friends" className={LIVE_GRID_CLASS}>
            {Array.from({ length: 3 }, (_, index) => (
              <LiveCardSkeleton key={index} />
            ))}
          </div>
        ) : (
          liveFriends.length > 0 && (
            <ul aria-label="Playing now" className={LIVE_GRID_CLASS}>
              {liveFriends.map((friend) => (
                <li key={friend.user_uri} className="min-w-0">
                  <LiveCard
                    friend={friend}
                    avatarUrl={
                      friend.user_image_url ??
                      lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
                    }
                    onOpenFriend={open}
                    onContextMenu={onMenu}
                  />
                </li>
              ))}
            </ul>
          )
        )}

        {isEmpty ? (
          profiles.failed ? (
            <LoadError what="your friends" onRetry={profiles.retry} />
          ) : (
            !getLiveNotice(snapshot, loading) && (
              <EmptyState
                icon={Users}
                title="No friends here yet"
                description="They show up here the next time they play something. Two things make that happen:"
              >
                <div className="max-w-[28rem] text-left">
                  <FriendsGuide />
                </div>
              </EmptyState>
            )
          )
        ) : (
          <div
            className={cn(
              'grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]',
              (liveFriends.length > 0 || isWaiting) && 'mt-12',
            )}
          >
            {quiet.length === 0 && profiles.loading ? (
              <SkeletonRows count={5} />
            ) : (
              <EarlierList
                friends={quiet}
                hasPlaying={liveFriends.length > 0}
                onOpenFriend={open}
                onMenu={onMenu}
              />
            )}
            <FeedList
              refreshTick={refreshTick}
              selfUri={selfUri}
              avatarMap={avatarMap}
              onOpenFriend={open}
              onSelectPlaylist={open}
            />
          </div>
        )}
      </div>
      {menu}
    </div>
  );
});
