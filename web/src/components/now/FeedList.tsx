import { memo, useMemo } from 'react';
import { CoverArt } from '@/components/CoverArt';
import { EmptyNote, LIST_ROW_CLASS, LoadError, SectionHeading, SkeletonRows } from '@/components/friend/parts';
import { sameUser } from '@/components/friend/people';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { describeFeedItem } from '@/lib/feed';
import { isArrayOf } from '@/lib/pageRequests';
import { cn, formatRelativeTime } from '@/lib/utils';
import type { AvatarMap } from '@/types/api';
import type { FeedItem } from '@/types/feed';

const VISIBLE = 8;
/** The app refreshes at least every 30 s; facts about days and weeks need it far less often. */
const TICKS_PER_REFRESH = 10;

const isFeed = isArrayOf<FeedItem>;

export interface FeedListProps {
  refreshTick: number;
  selfUri: string | null;
  avatarMap: AvatarMap;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist: (contextUri: string) => void;
}

/** What friends have been up to lately, one fact per row. */
export const FeedList = memo(function FeedList({
  refreshTick,
  selfUri,
  avatarMap,
  onOpenFriend,
  onSelectPlaylist,
}: FeedListProps) {
  // The server compares friends with the signed-in account, so a new account means new facts.
  const feed = useScopedResource({
    owner: selfUri ?? 'signed-out',
    url: '/api/feed?limit=12',
    refreshTick: Math.floor(refreshTick / TICKS_PER_REFRESH),
    isValid: isFeed,
  });

  const rows = useMemo(
    () =>
      (feed.data ?? [])
        .filter((item) => !sameUser(item.user_uri, selfUri))
        .flatMap((item) => {
          const sentence = describeFeedItem(item);
          return sentence ? [{ item, sentence }] : [];
        })
        .slice(0, VISIBLE),
    [feed.data, selfUri],
  );

  return (
    <section className="min-w-0">
      <SectionHeading title="Lately" />
      {feed.loading ? (
        <div className="mt-2">
          <SkeletonRows count={5} />
        </div>
      ) : feed.failed ? (
        <LoadError what="the latest from your friends" onRetry={feed.retry} />
      ) : rows.length === 0 ? (
        <EmptyNote>
          Streaks, repeats and new favorites show up here after your friends have played a few days
          of music.
        </EmptyNote>
      ) : (
        <ul className="mt-2">
          {rows.map(({ item, sentence }) => {
            const playlistUri = item.kind === 'playlist_added' ? item.context_uri : null;
            return (
              <li key={`${item.kind}:${item.user_uri}:${item.track_uri ?? item.artist_name ?? item.context_uri ?? ''}`}>
                <button
                  type="button"
                  onClick={() =>
                    playlistUri ? onSelectPlaylist(playlistUri) : onOpenFriend(item.user_uri)
                  }
                  title={
                    playlistUri && item.context_name
                      ? `Open ${item.context_name}`
                      : `Open ${item.user_name}`
                  }
                  className={cn(
                    LIST_ROW_CLASS,
                    'w-[calc(100%+20px)] cursor-pointer py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
                  )}
                >
                  <UserAvatar
                    name={item.user_name}
                    imageUrl={
                      item.user_image_url ?? lookupAvatar(avatarMap, item.user_uri, item.user_name)
                    }
                    size="md"
                    disableCrossfade
                  />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-[14px] leading-snug text-[var(--ink-secondary)]">
                      {sentence.parts.map((part, i) =>
                        part.strong ? (
                          <span key={i} className="font-medium text-white">
                            {part.text}
                          </span>
                        ) : (
                          part.text
                        ),
                      )}
                    </span>
                    {(sentence.detail || item.at_ms > 0) && (
                      <span className="mt-0.5 block truncate text-[13px] text-[var(--ink-muted)]">
                        {[sentence.detail, item.at_ms > 0 ? formatRelativeTime(item.at_ms) : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}
                  </span>
                  {item.cover_url && (
                    <CoverArt
                      src={item.cover_url}
                      alt=""
                      size="sm"
                      disableCrossfade
                      className="h-10 w-10 shrink-0 rounded-[6px]"
                    />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
});
