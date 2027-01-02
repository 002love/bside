import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { albumDetail, playlistDetail } from '@/components/library/LibraryItems';
import { LibraryGrid } from '@/components/library/LibraryGrid';
import { useLibraryPeople } from '@/components/library/LibraryNav';
import { LibraryNotice } from '@/components/library/LibraryNotice';
import { EmptyTile } from '@/components/library/LibraryTiles';
import { recallVisit, rememberVisit } from '@/components/library/LibraryVisit';
import { useMoreResults, useSearch, type ResultList, type SearchView } from '@/components/library/SearchAnswers';
import { matchFriends, type FriendMatch } from '@/components/library/SearchFriends';
import {
  EmptyBest,
  EmptySongs,
  SearchBest,
  SearchPeople,
  SearchSection,
} from '@/components/library/SearchParts';
import { PodcastResults } from './Podcasts';
import { useAnswer } from './useAnswer';
import { isPodcasts, podcastUrl } from '@/lib/libraryApi';
import { SongList } from '@/components/library/SongList';
import { Tile, type TileProps } from '@/components/library/Tile';
import { cn } from '@/lib/utils';
import type { AlbumCard, ArtistCard, PlaylistCard, SearchResults } from '@/types/library';

const VIEWS: readonly { value: SearchView; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'songs', label: 'Songs' },
  { value: 'artists', label: 'Artists' },
  { value: 'albums', label: 'Albums' },
  { value: 'playlists', label: 'Playlists' },
  { value: 'podcasts', label: 'Podcasts' },
  { value: 'friends', label: 'Friends' },
];
const VIEW = 'searchView';

type TileList = Exclude<ResultList, 'songs'>;
const TILE_LISTS: readonly { list: TileList; title: string }[] = [
  { list: 'artists', title: 'Artists' },
  { list: 'albums', title: 'Albums' },
  { list: 'playlists', title: 'Playlists' },
];

/** Beside the best match, as high as it is. */
const FIRST_SONGS = 6;
const FIRST_FRIENDS = 6;
/** The narrowest page shows two tiles in a row. */
const FEWEST_TILES = 2;
const SOON = Array.from({ length: 18 }, (_, index) => index);

type Card = ArtistCard | AlbumCard | PlaylistCard;

function tileOf(card: Card): TileProps {
  const { uri, name } = card;
  if ('kind' in card) {
    const detail = albumDetail(card, { isMixed: false });
    const { artists, cover_url: imageUrl } = card;
    return { uri, name, kind: 'album', detail, imageUrl, artists };
  }
  if ('owner' in card) {
    const detail = playlistDetail(card);
    return { uri, name, kind: 'playlist', detail, imageUrl: card.image_url, playlist: card };
  }
  return { uri, name, kind: 'artist', imageUrl: card.image_url };
}

const uriOf = (card: Card) => card.uri;
const renderCard = (card: Card) => <Tile {...tileOf(card)} />;
const itself = (index: number) => index;
const renderSoon = () => <EmptyTile />;
const renderRoundSoon = () => <EmptyTile isRound />;

const isNothing = (results: SearchResults) =>
  results.top === null &&
  [results.songs, results.artists, results.albums, results.playlists].every(
    (list) => list.items.length === 0,
  ) &&
  (results.podcasts?.shows.length ?? 0) === 0 &&
  (results.podcasts?.episodes.length ?? 0) === 0;

function useView(text: string): [SearchView, (view: SearchView) => void] {
  const [view, setView] = useState<SearchView>(() => {
    const known = recallVisit(VIEW);
    return VIEWS.find(({ value }) => value === known)?.value ?? 'all';
  });
  // Every letter typed starts the address anew, and the choice has to stay with it.
  useEffect(() => rememberVisit(VIEW, view), [view, text]);
  return [view, setView];
}

/** What was found for `text`, which is typed into the field at the top of the app. */
export function SearchPage({ text }: { text: string }) {
  const [view, setView] = useView(text);
  const top = useRef<HTMLDivElement>(null);
  const showAll = useCallback(
    (next: SearchView) => {
      setView(next);
      top.current?.scrollIntoView({ block: 'start' });
    },
    [setView],
  );
  return (
    <div ref={top} className="@container">
      <div className="px-6 pt-2 pb-10 @xl:px-8">
        {text.trim() === '' ? (
          <LibraryNotice>Songs, artists, albums, playlists, podcasts and friends. Start typing.</LibraryNotice>
        ) : (
          <>
            <Views view={view} onChange={setView} />
            <Found typed={text} view={view} onShowAll={showAll} />
          </>
        )}
      </div>
    </div>
  );
}

function Views({ view, onChange }: { view: SearchView; onChange: (view: SearchView) => void }) {
  return (
    <div
      role="group"
      aria-label="What to show"
      className="-mx-6 mb-3 flex gap-4 overflow-x-auto px-6 [scrollbar-width:none] @xl:mx-0 @xl:gap-6 @xl:px-0"
    >
      {VIEWS.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === view}
          onClick={() => onChange(value)}
          className={cn(
            'h-10 shrink-0 cursor-pointer rounded-[4px] text-[14px] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none focus-visible:ring-inset',
            value === view ? 'text-white' : 'text-[var(--ink-secondary)]',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Friends who are called like that. Draws again with every song a friend starts. */
function useFoundFriends(text: string): readonly FriendMatch[] {
  const { friends, avatarMap } = useLibraryPeople();
  return useMemo(() => matchFriends(text, friends, avatarMap), [text, friends, avatarMap]);
}

function AllFriends({ text }: { text: string }) {
  const people = useFoundFriends(text);
  if (people.length > 0) return <SearchPeople people={people} />;
  return text !== '' && <LibraryNotice>None of your friends is called “{text}”.</LibraryNotice>;
}

/** Above everything else if a name starts with what was typed, and otherwise below it. */
function FriendsFound({
  text,
  at,
  onShowAll,
}: {
  text: string;
  at: 'top' | 'end';
  onShowAll: (view: SearchView) => void;
}) {
  const people = useFoundFriends(text);
  const isFirst = people[0]?.isStart ?? false;
  if (people.length === 0 || isFirst !== (at === 'top')) return null;
  return (
    <SearchSection
      title="Friends"
      onShowAll={people.length > FIRST_FRIENDS && (() => onShowAll('friends'))}
    >
      <SearchPeople people={people.slice(0, FIRST_FRIENDS)} />
    </SearchSection>
  );
}

/** Says that nothing was found, unless it was a friend. */
function NothingButFriends({
  typed,
  text,
  isCurrent,
}: {
  typed: string;
  text: string;
  isCurrent: boolean;
}) {
  const people = useFoundFriends(typed);
  return !(isCurrent && people.length > 0) && <Nothing text={text} />;
}

function Found({
  typed,
  view,
  onShowAll,
}: {
  typed: string;
  view: SearchView;
  onShowAll: (view: SearchView) => void;
}) {
  const { text, results, resultsText, isCurrent, error, retryAfterSecs, retry } = useSearch(
    typed,
    view,
  );

  // Only ask the dedicated podcast search endpoint on the Podcasts tab.
  // The "All" view renders podcasts from the unified `/api/search?kind=all` response, avoiding a
  // second Spotify request per query.
  const podcasts = useAnswer(
    text && view === 'podcasts' ? podcastUrl('search', text) : null,
    isPodcasts,
  );
  if (view === 'podcasts') return <PodcastResults answer={podcasts} text={text} />;
  const allPodcasts = results?.podcasts;
  const foundPodcasts =
    allPodcasts !== undefined &&
    (allPodcasts.shows.length > 0 || allPodcasts.episodes.length > 0);
  if (view === 'friends') return <AllFriends text={text} />;

  if (view !== 'all') {
    if (error !== null) {
      return <LibraryNotice error={error} retryAfterSecs={retryAfterSecs} onRetry={retry} />;
    }
    if (results === null) return <Soon view={view} />;
    return (
      <Everything
        key={`${view} ${resultsText}`}
        text={resultsText}
        list={view}
        results={results}
        isCurrent={isCurrent}
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <FriendsFound text={text} at="top" onShowAll={onShowAll} />
      {error !== null ? (
        <LibraryNotice error={error} retryAfterSecs={retryAfterSecs} onRetry={retry} />
      ) : results === null ? (
        <Soon view="all" />
      ) : !isNothing(results) ? (
        <Overview results={results} onShowAll={onShowAll} />
      ) : (
        <NothingButFriends typed={text} text={resultsText} isCurrent={isCurrent} />
      )}
      {error === null && foundPodcasts && (
        <SearchSection title="Podcasts" onShowAll={() => onShowAll('podcasts')}>
          <PodcastResults page={allPodcasts} text={resultsText} preview />
        </SearchSection>
      )}
      <FriendsFound text={text} at="end" onShowAll={onShowAll} />
    </div>
  );
}

function Nothing({ text }: { text: string }) {
  return <LibraryNotice>Nothing found for “{text}”.</LibraryNotice>;
}

/** The best match and the first of every kind. */
const Overview = memo(function Overview({
  results,
  onShowAll,
}: {
  results: SearchResults;
  onShowAll: (view: SearchView) => void;
}) {
  const { top, songs } = results;
  const firstSongs = useMemo(() => songs.items.slice(0, FIRST_SONGS), [songs]);
  return (
    <>
      <div className={cn('grid gap-x-10 gap-y-8', top && songs.items.length > 0 && BESIDE)}>
        {top && (
          <SearchSection title="Best match">
            <SearchBest hit={top} />
          </SearchSection>
        )}
        {songs.items.length > 0 && (
          <SearchSection
            title="Songs"
            onShowAll={songs.total > FIRST_SONGS && (() => onShowAll('songs'))}
          >
            <SongList
              songs={firstSongs}
              contextUri={null}
              layout="short"
              hasArtists
            />
          </SearchSection>
        )}
      </div>
      {TILE_LISTS.map(({ list, title }) => {
        const { items, total } = results[list];
        // Often the best match is the only one of its kind.
        const isTopAlone = items.length === 1 && items[0].uri === top?.uri;
        return (
          items.length > 0 &&
          !isTopAlone && (
            <SearchSection
              key={list}
              title={title}
              onShowAll={total > FEWEST_TILES && (() => onShowAll(list))}
            >
              <LibraryGrid<Card> items={items} getKey={uriOf} renderTile={renderCard} rows={1} />
            </SearchSection>
          )
        );
      })}
    </>
  );
});

const BESIDE = '@4xl:grid-cols-[minmax(0,300px)_minmax(0,1fr)]';

/** All of one kind. The next part comes before one gets to the end. */
const Everything = memo(function Everything({
  text,
  list,
  results,
  isCurrent,
}: {
  text: string;
  list: ResultList;
  results: SearchResults;
  isCurrent: boolean;
}) {
  const more = useMoreResults(text, list, results[list], isCurrent);
  if (more.items.length === 0) return isCurrent ? <Nothing text={text} /> : <Soon view={list} />;
  return (
    <>
      {list === 'songs' ? (
        <SongList
          songs={more.items as SearchResults['songs']['items']}
          contextUri={null}
          layout="short"
          hasArtists
        />
      ) : (
        <LibraryGrid items={more.items as Card[]} getKey={uriOf} renderTile={renderCard} />
      )}
      {more.canLoad && <NearEnd key={more.items.length} onReach={more.load} />}
      {more.hasFailed && (
        <div className="mt-6">
          <LibraryNotice
            error={more.error === 'busy' ? 'busy' : undefined}
            retryAfterSecs={more.retryAfterSecs}
            onRetry={more.load}
          >
            The rest did not load.
          </LibraryNotice>
        </div>
      )}
    </>
  );
});

/** Calls `onReach` once the end of the page is less than about two screens away. */
function NearEnd({ onReach }: { onReach: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onReach();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [onReach]);
  // Reaches up from the end: a margin around the window would not count inside a scrolling page.
  return (
    <div className="pointer-events-none relative" aria-hidden="true">
      <div ref={ref} className="absolute bottom-0 h-[1600px] w-px" />
    </div>
  );
}

/** The shape of the results while the first ones are on their way. */
function Soon({ view }: { view: Exclude<SearchView, 'friends'> }): ReactNode {
  if (view === 'songs') return <EmptySongs count={10} />;
  if (view !== 'all') {
    return (
      <LibraryGrid
        items={SOON}
        getKey={itself}
        renderTile={view === 'artists' ? renderRoundSoon : renderSoon}
      />
    );
  }
  return (
    <>
      <div className={cn('grid gap-x-10 gap-y-8 pt-12', BESIDE)}>
        <EmptyBest />
        <EmptySongs count={FIRST_SONGS} />
      </div>
      <LibraryGrid items={SOON} getKey={itself} renderTile={renderSoon} rows={1} />
    </>
  );
}
