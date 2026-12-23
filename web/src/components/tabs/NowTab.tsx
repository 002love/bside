import { useCallback, useMemo, type MouseEvent } from 'react';
import { AlertCircle, AudioLines, Loader2, LogIn, QrCode, RefreshCw, Users, WifiOff } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { FriendsGuide } from '@/components/onboarding/FriendsGuide';
import { sameUser } from '@/components/friend/people';
import { EarlierList } from '@/components/now/EarlierList';
import { FeedList } from '@/components/now/FeedList';
import { LIVE_GRID_CLASS, LiveCard, LiveCardSkeleton } from '@/components/now/LiveCard';
import { lookupAvatar } from '@/components/UserAvatar';
import { Button } from '@/components/ui/button';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { useLiveClock, type UseLiveFeedResult } from '@/hooks/useLiveFeed';
import { useStableOrder } from '@/hooks/useStableOrder';
import { getLiveNotice, type LiveNotice } from '@/lib/liveStatus';
import { cn } from '@/lib/utils';
import type { AvatarMap, LiveFriendItem } from '@/types/api';

const friendKey = (friend: LiveFriendItem) => friend.user_uri;

export interface NowTabProps {
  live: UseLiveFeedResult;
  refreshTick: number;
  avatarMap: AvatarMap;
  selfUri: string | null;
  /** Guests in the running party, or null when there is none. */
  partyGuests: number | null;
  /** People who hear the running Jam, or null when there is none. */
  jamListeners: number | null;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist: (contextUri: string) => void;
  onOpenParty: () => void;
  onOpenJam: () => void;
  onConnectSpotify: () => void;
}

/** The first screen: who is playing right now, and what they have been up to. */
export function NowTab({
  live,
  refreshTick,
  avatarMap,
  selfUri,
  partyGuests,
  jamListeners,
  onOpenFriend,
  onSelectPlaylist,
  onOpenParty,
  onOpenJam,
  onConnectSpotify,
}: NowTabProps) {
  const { snapshot, loading, polling, pollNow } = live;
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  const { playingNow, earlier } = useMemo(() => {
    const friends = (snapshot?.friends ?? []).filter(
      (friend) => !friend.is_self && !sameUser(friend.user_uri, selfUri),
    );
    return {
      playingNow: friends.filter((friend) => friend.playing),
      earlier: friends
        .filter((friend) => !friend.playing)
        .sort((a, b) => b.timestamp_ms - a.timestamp_ms),
    };
  }, [snapshot, selfUri]);
  const playing = useStableOrder(playingNow, friendKey);

  const now = useLiveClock(playing.length > 0);
  const notice = getLiveNotice(snapshot, loading);
  const waiting = !snapshot && loading;

  const handleContextMenu = useCallback(
    (event: MouseEvent, friend: LiveFriendItem) => {
      openTrackMenu(event, {
        trackUri: friend.track_uri,
        trackName: friend.track_name,
        spotifyUrl: friend.spotify_url,
        userUri: friend.user_uri,
        userName: friend.user_name,
        isSelf: false,
        contextUri: friend.context_uri,
        contextType: friend.context_type,
        contextLabel: friend.context_name,
        onOpenFriend,
        onSelectPlaylist,
      });
    },
    [openTrackMenu, onOpenFriend, onSelectPlaylist],
  );

  const slowUpdates =
    snapshot?.transport === 'http_polling' && snapshot.poll_interval_secs > 0
      ? `Updates every ${snapshot.poll_interval_secs} seconds`
      : null;

  const summary =
    playing.length > 0
      ? `${playing.length} ${playing.length === 1 ? 'friend' : 'friends'} playing`
      : notice
        ? null
        : 'Nobody is playing right now';

  return (
    <div className="w-full pb-12">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-6 pt-6 pb-5 lg:px-8">
        <div className="min-w-0">
          <h1 className="font-display text-[26px] leading-tight font-bold tracking-[-0.03em] text-white">
            Listening now
          </h1>
          {(summary || slowUpdates) && (
            <p className="mt-1 text-[14px] text-[var(--ink-secondary)] tabular-nums">
              {[summary, slowUpdates].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {partyGuests == null && (
            <Button
              variant="secondary"
              onClick={onOpenJam}
              className="h-10 gap-2 px-3.5 text-[13px] sm:h-9"
            >
              <AudioLines className="h-4 w-4" />
              {jamListeners == null
                ? 'Start a Jam'
                : `Jam: ${jamListeners} ${jamListeners === 1 ? 'person' : 'people'}`}
            </Button>
          )}
          {jamListeners == null && (
            <Button
              variant="secondary"
              onClick={onOpenParty}
              className="h-10 gap-2 px-3.5 text-[13px] sm:h-9"
            >
              <QrCode className="h-4 w-4" />
              {partyGuests == null
                ? 'Start a party'
                : `Party: ${partyGuests} ${partyGuests === 1 ? 'guest' : 'guests'}`}
            </Button>
          )}
        </div>
      </header>

      {notice && !waiting && (
        <NoticeStrip
          notice={notice}
          busy={polling}
          onRetry={() => void pollNow()}
          onConnect={onConnectSpotify}
        />
      )}

      <div className="px-6 lg:px-8">
        {waiting ? (
          <div aria-busy="true" aria-label="Loading live activity" className={LIVE_GRID_CLASS}>
            {Array.from({ length: 3 }).map((_, i) => (
              <LiveCardSkeleton key={i} />
            ))}
          </div>
        ) : (
          playing.length > 0 && (
            <ul className={LIVE_GRID_CLASS}>
              {playing.map((friend) => (
                <li key={friend.user_uri} className="min-w-0">
                  <LiveCard
                    friend={friend}
                    avatarUrl={
                      friend.user_image_url ??
                      lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
                    }
                    now={now}
                    onOpenFriend={onOpenFriend}
                    onContextMenu={handleContextMenu}
                  />
                </li>
              ))}
            </ul>
          )
        )}

        {!waiting && !notice && playing.length === 0 && earlier.length === 0 && (
          <EmptyState
            icon={Users}
            title="No friends here yet"
            description="They show up here the next time they play something. Two things make that happen:"
          >
            <div className="max-w-[28rem] text-left">
              <FriendsGuide />
            </div>
          </EmptyState>
        )}

        <div
          className={cn(
            'grid gap-x-12 gap-y-9',
            (playing.length > 0 || waiting) && 'mt-12',
            earlier.length > 0 && 'lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]',
          )}
        >
          <FeedList
            refreshTick={refreshTick}
            selfUri={selfUri}
            avatarMap={avatarMap}
            onOpenFriend={onOpenFriend}
            onSelectPlaylist={onSelectPlaylist}
          />
          {earlier.length > 0 && (
            <EarlierList
              friends={earlier}
              avatarMap={avatarMap}
              onOpenFriend={onOpenFriend}
              onContextMenu={handleContextMenu}
            />
          )}
        </div>
      </div>

      {contextMenu}
    </div>
  );
}

const NOTICE_ICONS: Record<LiveNotice['kind'], typeof WifiOff> = {
  connecting: Loader2,
  auth: LogIn,
  error: AlertCircle,
  offline: WifiOff,
};

function NoticeStrip({
  notice,
  busy,
  onRetry,
  onConnect,
}: {
  notice: LiveNotice;
  busy: boolean;
  onRetry: () => void;
  onConnect: () => void;
}) {
  const Icon = NOTICE_ICONS[notice.kind];
  return (
    <div
      role="status"
      className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y border-white/[0.07] bg-white/[0.025] px-6 py-4 lg:px-8"
    >
      <div className="flex min-w-0 items-start gap-3">
        <Icon
          aria-hidden="true"
          className={cn(
            'mt-0.5 h-4 w-4 shrink-0 text-[var(--ink-secondary)]',
            notice.kind === 'connecting' && 'animate-spin',
            notice.kind === 'error' && 'text-[var(--warning)]',
          )}
        />
        <div className="min-w-0">
          <p className="text-[14px] font-medium text-white">{notice.title}</p>
          <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">{notice.text}</p>
        </div>
      </div>
      {notice.kind === 'auth' ? (
        <Button
          onClick={onConnect}
          className="h-10 border-transparent bg-[#1db954] px-4 text-[13px] text-[#051209] hover:bg-[#22cc5e] sm:h-9"
        >
          Connect Spotify
        </Button>
      ) : (
        notice.kind !== 'connecting' && (
          <Button
            variant="secondary"
            onClick={onRetry}
            disabled={busy}
            className="h-10 gap-2 px-3.5 text-[13px] sm:h-9"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />
            Try again
          </Button>
        )
      )}
    </div>
  );
}
