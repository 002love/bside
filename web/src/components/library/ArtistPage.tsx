import { useMemo, useState } from 'react';
import { ReleaseRow } from '@/components/library/AlbumRow';
import { CoverLabel } from '@/components/library/CoverLabel';
import { FansSection } from '@/components/library/FansSection';
import { useLibraryPeople } from '@/components/library/LibraryNav';
import { fansOf } from '@/components/library/peopleNow';
import { Problem, Section, TextButton } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { ThingArt } from '@/components/library/ThingArt';
import {
  RowsSkeleton,
  ThingHeader,
  ThingHeaderSkeleton,
  ThingPage,
} from '@/components/library/ThingHeader';
import { Tile, TileGrid } from '@/components/library/Tile';
import { useAnswer } from '@/components/library/useAnswer';
import { useThingColor } from '@/components/library/useThingColor';
import { playCount, playingNow } from '@/components/library/words';
import { artistUrl, isArtistDetails } from '@/lib/libraryApi';
import { cn } from '@/lib/utils';
import type { ArtistDetails } from '@/types/library';

const FEW_SONGS = 5;
const MORE_SONGS = 10;

/** The page of an artist. Scrolls inside the frame it is put into. */
export function ArtistPage({ uri }: { uri: string }) {
  const { data, error, retry } = useAnswer(artistUrl(uri), isArtistDetails);
  if (data) return <Artist artist={data} />;
  return (
    <ThingPage accent={null}>
      {error ? (
        <Problem error={error} thing="artist" onRetry={retry} className="pt-6" />
      ) : (
        <>
          <ThingHeaderSkeleton />
          <RowsSkeleton count={FEW_SONGS} className="mt-20" />
        </>
      )}
    </ThingPage>
  );
}

function Artist({ artist }: { artist: ArtistDetails }) {
  const { liveFriends } = useLibraryPeople();
  const { uri, name, people } = artist;
  const fans = useMemo(
    () => fansOf({ kind: 'artist', uri, name }, people.friends, liveFriends),
    [uri, name, people, liveFriends],
  );
  // On the label is what they are known for.
  const labelUrl = artist.popular[0]?.cover_url ?? artist.albums.items[0]?.cover_url ?? null;
  const color = useThingColor(labelUrl ?? artist.image_url, uri);
  const hasSongs = artist.popular.length > 0;

  const line = [
    playingNow(
      fans.filter((fan) => fan.live).map((fan) => fan.name),
      'artist',
    ),
    people.own && `You have ${playCount(people.own.plays)}.`,
    artist.is_saved && 'Following.',
  ];

  return (
    <ThingPage accent={color}>
      <ThingHeader
        uri={uri}
        name={name}
        front={
          artist.image_url ? (
            <ThingArt kind="album" imageUrl={artist.image_url} className="h-full w-full" />
          ) : (
            <ThingArt kind="artist" className="h-full w-full rounded-[4px]" />
          )
        }
        label={<CoverLabel imageUrl={labelUrl ?? artist.image_url} />}
        fans={fans}
        line={line.filter(Boolean).join(' ')}
      />
      <div
        className={cn(
          'mt-9 grid gap-x-12 gap-y-9',
          hasSongs &&
            fans.length > 0 &&
            '@min-[860px]/page:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]',
        )}
      >
        {hasSongs && <Popular artist={artist} />}
        {fans.length > 0 && <FansSection fans={fans} />}
      </div>
      <ReleaseRow title="Albums" artist={artist} group="albums" first={artist.albums} />
      <ReleaseRow title="Singles and EPs" artist={artist} group="singles" first={artist.singles} />
      <ReleaseRow
        title="Compilations"
        artist={artist}
        group="compilations"
        first={artist.compilations}
      />
      {artist.related.length > 0 && (
        <Section title="Similar artists" className="mt-9">
          <TileGrid rows={1}>
            {artist.related.map((other) => (
              <Tile
                key={other.uri}
                uri={other.uri}
                kind="artist"
                name={other.name}
                imageUrl={other.image_url}
              />
            ))}
          </TileGrid>
        </Section>
      )}
    </ThingPage>
  );
}

function Popular({ artist }: { artist: ArtistDetails }) {
  const [isOpen, setIsOpen] = useState(false);
  const songs = useMemo(
    () => artist.popular.slice(0, isOpen ? MORE_SONGS : FEW_SONGS),
    [artist.popular, isOpen],
  );
  return (
    <Section
      title="Popular"
      action={
        artist.popular.length > FEW_SONGS && (
          <TextButton onClick={() => setIsOpen((was) => !was)}>
            {isOpen ? 'Show less' : 'Show more'}
          </TextButton>
        )
      }
    >
      <SongList songs={songs} contextUri={artist.uri} layout="short" />
    </Section>
  );
}
