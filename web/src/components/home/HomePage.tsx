import { useMemo } from 'react';
import { LiveNoticeStrip } from '@/components/friends/LiveNoticeStrip';
import { FriendsRow } from '@/components/home/FriendsRow';
import { recentThings, type RecentThing } from '@/components/home/recentThings';
import { LibraryGrid } from '@/components/library/LibraryGrid';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useOwnContexts } from '@/components/library/LibraryPlayed';
import { DjTile, EmptyTile } from '@/components/library/LibraryTiles';
import { Section, TextButton } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { ThingArt } from '@/components/library/ThingArt';
import { Tile, TileGrid } from '@/components/library/Tile';
import { useAnswer } from '@/components/library/useAnswer';
import { useLibrary, useSaved } from '@/components/library/useLibrary';
import { usePlay } from '@/components/library/usePlay';
import { FriendsGuide } from '@/components/onboarding/FriendsGuide';
import { PixelEq } from '@/components/PixelEq';
import { useIsPhone } from '@/hooks/useIsPhone';
import type { UseLiveFeedResult } from '@/hooks/useLiveFeed';
import { friendsSongsUrl, isSongList } from '@/lib/libraryApi';
import { cn } from '@/lib/utils';
import type { FriendSummary } from '@/types/api';

/** More than fit into one row on any screen. */
const MOST_THINGS = 16;
const ON_PHONES = 6;
const SONGS = 10;
const SOON = Array.from({ length: MOST_THINGS }, (_, index) => index);
const itself = (index: number) => index;

export interface HomePageProps {
  live: UseLiveFeedResult;
  summaries: readonly FriendSummary[];
  onOpenFriends: () => void;
  onOpenLibrary: () => void;
  onConnectSpotify: () => void;
}

/** The first page: one's own music to go on with, the friends who play, and their songs of the week. */
export function HomePage({
  live,
  summaries,
  onOpenFriends,
  onOpenLibrary,
  onConnectSpotify,
}: HomePageProps) {
  const { snapshot, loading } = live;
  const isWaiting = !snapshot && loading;
  const hasFriends =
    isWaiting ||
    summaries.some((friend) => !friend.is_self) ||
    snapshot?.friends.some((friend) => !friend.is_self);
  return (
    <div className="w-full pb-12">
      <LiveNoticeStrip live={live} onConnect={onConnectSpotify} />
      <div className="space-y-10 px-6 max-sm:px-5 lg:px-8">
        <JumpBackIn onOpenLibrary={onOpenLibrary} />
        <FriendsRow
          snapshot={snapshot}
          isWaiting={isWaiting}
          summaries={summaries}
          onOpenAll={onOpenFriends}
        />
        <SongsOfTheWeek />
        {!hasFriends && snapshot?.status === 'live' && (
          <Section title="Your friends">
            <p className="mb-4 text-[14px] text-[var(--ink-secondary)]">
              They show up here the next time they play something. Two things make that happen:
            </p>
            <div className="max-w-[28rem]">
              <FriendsGuide />
            </div>
          </Section>
        )}
      </div>
    </div>
  );
}

function JumpBackIn({ onOpenLibrary }: { onOpenLibrary: () => void }) {
  const { selfUri } = useLibraryNav();
  const isPhone = useIsPhone();
  const contexts = useOwnContexts();
  const library = useLibrary();
  const saved = useSaved();
  const things = useMemo(
    () =>
      recentThings(
        { contexts: contexts ?? [], library: library.data, saved: saved.data, selfUri },
        MOST_THINGS,
      ),
    [contexts, library.data, saved.data, selfUri],
  );
  // What the library adds stands behind the rest, so only the names and pictures have to be waited for.
  const isLoading = contexts === null || library.isLoading;
  if (!isLoading && things.length === 0) return null;
  return (
    <Section
      title="Jump back in"
      action={<TextButton onClick={onOpenLibrary}>Library</TextButton>}
    >
      {isPhone ? (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-2">
          {isLoading
            ? SOON.slice(0, ON_PHONES).map((index) => (
                <li key={index} className="h-14 rounded-[6px] bg-[#131317]" />
              ))
            : things.slice(0, ON_PHONES).map((thing) => <SmallThing key={thing.uri} {...thing} />)}
        </ul>
      ) : isLoading ? (
        <LibraryGrid items={SOON} getKey={itself} renderTile={() => <EmptyTile />} rows={1} />
      ) : (
        <TileGrid rows={1}>
          {things.map(({ uri, kind, name, detail, imageUrl }) =>
            kind === 'dj' ? (
              <DjTile key={uri} />
            ) : (
              <Tile key={uri} uri={uri} kind={kind} name={name} detail={detail} imageUrl={imageUrl} />
            ),
          )}
        </TileGrid>
      )}
    </Section>
  );
}

/** On a phone: as much as fits next to the friends, with just the name. */
function SmallThing({ uri, kind, name, imageUrl }: RecentThing) {
  const { open } = useLibraryNav();
  const { isFrom, isPlaying, playThing } = usePlay();
  const isDj = kind === 'dj';
  return (
    <li className="min-w-0">
      <button
        type="button"
        // The DJ has no page.
        onClick={() => (isDj ? playThing(uri) : open(uri))}
        aria-label={isDj ? 'Play DJ' : undefined}
        className="tactile-press flex h-14 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-[6px] bg-[#16161b] pr-2.5 text-left focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none"
      >
        <ThingArt kind={kind} imageUrl={imageUrl} isStill className="h-14 w-14 rounded-none" />
        <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-[17px] font-medium break-words text-white">
          {name}
        </span>
        {isPlaying && isFrom(uri) && <PixelEq className="h-3 shrink-0" />}
      </button>
    </li>
  );
}

function SongsOfTheWeek() {
  const songs = useAnswer(friendsSongsUrl(SONGS), isSongList).data?.items ?? [];
  if (songs.length === 0) return null;
  const half = Math.ceil(songs.length / 2);
  const isLong = songs.length >= 6;
  return (
    <Section title="What friends play this week">
      <div className={cn('grid gap-x-10', isLong && '@4xl/page:grid-cols-2')}>
        <SongList songs={isLong ? songs.slice(0, half) : songs} contextUri={null} layout="short" hasArtists />
        {isLong && (
          <SongList songs={songs.slice(half)} contextUri={null} layout="short" hasArtists />
        )}
      </div>
    </Section>
  );
}
