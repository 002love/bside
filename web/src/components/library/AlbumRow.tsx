import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Face } from '@/components/library/Faces';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { LibraryGrid } from '@/components/library/LibraryGrid';
import { whoPlaysAlbum } from '@/components/library/peopleNow';
import { Problem, Section, TextButton } from '@/components/library/Section';
import { Tile } from '@/components/library/Tile';
import { useReleases } from '@/components/library/useReleases';
import type { AlbumCard, ArtistCard, ListPart, ReleaseGroup } from '@/types/library';

/** Whether some of `count` tiles do not fit into the one row that is shown. */
function useIsCut(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [isCut, setIsCut] = useState(false);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const tiles = [...box.querySelectorAll<HTMLElement>('[data-tile]')];
      const top = tiles[0]?.getBoundingClientRect().top ?? 0;
      const last = tiles.at(-1)?.getBoundingClientRect();
      // Left out, hidden, or in a second row that is cut off: all of it means there is more.
      setIsCut(tiles.length < count || !last || last.height === 0 || last.top > top + 4);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [count]);
  return { ref, isCut };
}

function albumDetail(album: AlbumCard): string {
  return [album.year, album.kind === 'ep' && 'EP'].filter(Boolean).join(', ');
}

/** A friend who plays the album right now, on its cover. */
const AlbumListener = memo(function AlbumListener({
  album,
  artistName,
}: {
  album: AlbumCard;
  artistName: string;
}) {
  const { open } = useLibraryNav();
  const people = useLibraryPeople();
  const artists = album.artists.length > 0 ? album.artists : [{ uri: '', name: artistName }];
  const friend = whoPlaysAlbum({ uri: album.uri, name: album.name, artists }, people);
  if (!friend) return null;
  return (
    <span className="pointer-events-none absolute inset-x-0 top-0 aspect-square">
      <button
        type="button"
        title={`${friend.user_name} is playing it right now`}
        onClick={() => open(friend.user_uri)}
        className="pointer-events-auto absolute right-2.5 bottom-2.5 cursor-pointer rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
      >
        <Face
          name={friend.user_name}
          imageUrl={friend.user_image_url}
          live={friend}
          className="h-[34px] w-[34px]"
        />
      </button>
    </span>
  );
});

const uriOf = (album: AlbumCard) => album.uri;

/** Albums side by side, in one row unless it is opened. */
function AlbumGrid({
  albums,
  artistName,
  isOpen = false,
}: {
  albums: readonly AlbumCard[];
  artistName: string;
  isOpen?: boolean;
}) {
  const renderTile = useCallback(
    (album: AlbumCard) => (
      <div data-tile className="relative grid min-w-0">
        <Tile
          uri={album.uri}
          kind="album"
          name={album.name}
          detail={albumDetail(album)}
          imageUrl={album.cover_url}
          artists={album.artists}
        />
        <AlbumListener album={album} artistName={artistName} />
      </div>
    ),
    [artistName],
  );
  return (
    <LibraryGrid
      items={albums}
      getKey={uriOf}
      renderTile={renderTile}
      rows={isOpen ? undefined : 1}
    />
  );
}

/** One row of what an artist released, which opens to all of it. */
export function ReleaseRow({
  title,
  artist,
  group,
  first,
}: {
  title: string;
  artist: ArtistCard;
  group: ReleaseGroup;
  first: ListPart<AlbumCard>;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const { albums, error, retry } = useReleases(artist.uri, group, first, isOpen);
  const { ref, isCut } = useIsCut(first.items.length);
  if (first.items.length === 0) return null;
  const hasMore = isOpen || isCut || first.total > first.items.length;
  return (
    <Section
      title={title}
      className="mt-9"
      action={
        hasMore && (
          <TextButton onClick={() => setIsOpen((was) => !was)}>
            {isOpen ? 'Show less' : 'Show all'}
          </TextButton>
        )
      }
    >
      <div ref={ref}>
        <AlbumGrid
          albums={isOpen ? albums : first.items}
          artistName={artist.name}
          isOpen={isOpen}
        />
      </div>
      {isOpen && error && <Problem error={error} thing="list" onRetry={retry} className="mt-6" />}
    </Section>
  );
}

/** One row of albums. */
export function AlbumRow({
  title,
  albums,
  artistName,
}: {
  title: string;
  albums: readonly AlbumCard[];
  artistName: string;
}) {
  if (albums.length === 0) return null;
  return (
    <Section title={title} className="mt-9">
      <AlbumGrid albums={albums} artistName={artistName} />
    </Section>
  );
}
