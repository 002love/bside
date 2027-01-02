import { memo, useMemo } from 'react';
import { buildPeople } from '@/components/friend/people';
import { EarlierRow } from '@/components/friends/EarlierList';
import { LiveCard, LiveCardSkeleton } from '@/components/friends/LiveCard';
import { quietFriends } from '@/components/friends/quietFriends';
import { useFriendMenu } from '@/components/friends/useFriendMenu';
import { useFit } from '@/components/home/useFit';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { Section, TextButton } from '@/components/library/Section';
import { lookupAvatar } from '@/components/UserAvatar';
import type { FriendSummary, LiveSnapshot } from '@/types/api';

const CARD = 224;
const GAP = 36;
/** Names below each other are as high as a record with its words. */
const ROWS = 4;
/** With nobody playing they stand alone, and fewer are enough. */
const ROWS_ALONE = 2;
const ON_PHONES = 3;

/**
 * Friends in one row: the records of those who play, and next to them who played last. So the row is
 * full whether one friend plays, ten, or none.
 */
export const FriendsRow = memo(function FriendsRow({
  snapshot,
  isWaiting,
  summaries,
  onOpenAll,
}: {
  snapshot: LiveSnapshot | null;
  isWaiting: boolean;
  summaries: readonly FriendSummary[];
  onOpenAll: () => void;
}) {
  const { selfUri, open } = useLibraryNav();
  const { liveFriends, avatarMap } = useLibraryPeople();
  const { onMenu, menu } = useFriendMenu();
  const [ref, columns] = useFit<HTMLDivElement>(CARD, GAP);

  const quiet = useMemo(
    () =>
      quietFriends(buildPeople({ profiles: [], avatarMap, snapshot, selfUri }), summaries).filter(
        (friend) => !friend.isSelf && friend.song !== null,
      ),
    [avatarMap, snapshot, selfUri, summaries],
  );

  const isOneColumn = columns === 1;
  const cards = liveFriends.slice(0, isOneColumn ? ON_PHONES : columns);
  const free = isOneColumn ? 1 : columns - cards.length;
  const rows = isOneColumn
    ? ON_PHONES - cards.length
    : free * (cards.length === 0 ? ROWS_ALONE : ROWS);
  const earlier = quiet.slice(0, Math.max(0, rows));
  const isEmpty = !isWaiting && liveFriends.length === 0 && quiet.length === 0;
  if (isEmpty) return null;

  const count = liveFriends.length;
  return (
    <Section
      title={count > 0 || isWaiting ? 'Friends playing now' : 'Friends played last'}
      action={
        <TextButton onClick={onOpenAll}>
          {count > cards.length ? `See all ${count}` : 'All friends'}
        </TextButton>
      }
    >
      <div
        ref={ref}
        className="grid gap-y-6"
        style={{ gridTemplateColumns: `repeat(${columns || 1}, minmax(0, 1fr))`, columnGap: GAP }}
      >
        {columns > 0 &&
          isWaiting &&
          Array.from({ length: Math.min(columns, 3) }, (_, index) => <LiveCardSkeleton key={index} />)}
        {columns > 0 &&
          !isWaiting &&
          cards.map((friend) => (
            <LiveCard
              key={friend.user_uri}
              friend={friend}
              avatarUrl={
                friend.user_image_url ?? lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
              }
              isShort
              onOpenFriend={open}
              onContextMenu={onMenu}
            />
          ))}
        {columns > 0 && !isWaiting && earlier.length > 0 && (
          <ul
            aria-label="Played last"
            className="grid content-start"
            style={{
              gridColumn: `span ${free}`,
              gridTemplateColumns: `repeat(${free}, minmax(0, 1fr))`,
              columnGap: GAP,
            }}
          >
            {earlier.map((friend) => (
              <EarlierRow key={friend.uri} friend={friend} onOpenFriend={open} onMenu={onMenu} />
            ))}
          </ul>
        )}
      </div>
      {menu}
    </Section>
  );
});
