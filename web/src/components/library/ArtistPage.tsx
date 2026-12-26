import { useMemo, useState } from 'react';
import { ReleaseRow } from '@/components/library/AlbumRow';
import { CoverLabel } from '@/components/library/CoverLabel';
import { FansSection } from '@/components/library/FansSection';
import { useLibraryPeople } from '@/components/library/LibraryNav';
import { fansOf } from '@/components/library/peopleNow';
import { Problem, Section, TextButton } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { useStage } from '@/components/library/stage';
import { ThingArt } from '@/components/library/ThingArt';
import { ThingPage, ThingTop, ThingTopSkeleton } from '@/components/library/ThingTop';
import { Tile, TileGrid } from '@/components/library/Tile';
import { useAnswer } from '@/components/library/useAnswer';
import { monthlyListeners, playCount, playingNow } from '@/components/library/words';
import { artistUrl, isArtistDetails } from '@/lib/libraryApi';
import type { ArtistDetails } from '@/types/library';

const FEW_SONGS = 5;
const MORE_SONGS = 10;

/** The page of an artist. Scrolls inside the frame it is put into. */
export function ArtistPage({ uri }: { uri: string }) {
  const { data, error, retry } = useAnswer(artistUrl(uri), isArtistDetails);
  if (data) return <Artist artist={data} />;
  return (
    <ThingPage>
      {error ? (
        <Problem error={error} thing="artist" onRetry={retry} className="pt-6" />
      ) : (
        <ThingTopSkeleton songs={FEW_SONGS} className="mt-20" />
      )}
    </ThingPage>
  );
}

function Artist({ artist }: { artist: ArtistDetails }) {
  const { liveFriends } = useLibraryPeople();
  const isStage = useStage();
  const [hasAllSongs, setHasAllSongs] = useState(false);
  const { uri, name, people } = artist;
  const fans = useMemo(
    () => fansOf({ kind: 'artist', uri, name }, people.friends, liveFriends),
    [uri, name, people, liveFriends],
  );
  // On the label is what they are known for.
  const labelUrl = artist.popular[0]?.cover_url ?? artist.albums.items[0]?.cover_url ?? null;
  const songs = useMemo(
    () => artist.popular.slice(0, hasAllSongs ? MORE_SONGS : FEW_SONGS),
    [artist.popular, hasAllSongs],
  );
  const songList = songs.length > 0 && (
    <SongList songs={songs} contextUri={uri} layout="short" />
  );
  const moreSongs = artist.popular.length > FEW_SONGS && (
    <TextButton onClick={() => setHasAllSongs((was) => !was)}>
      {hasAllSongs ? 'Show less' : 'Show more'}
    </TextButton>
  );

  const line = [
    artist.monthly_listeners !== null &&
      artist.monthly_listeners > 0 &&
      `${monthlyListeners(artist.monthly_listeners)}.`,
    playingNow(
      fans.filter((fan) => fan.live).map((fan) => fan.name),
      'artist',
    ),
    people.own && `You have ${playCount(people.own.plays)}.`,
  ];

  return (
    <ThingPage>
      <ThingTop
        thing={{
          uri,
          name,
          imageUrl: artist.image_url,
          isKept: artist.is_saved,
          isPage: true,
        }}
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
        end={isStage && moreSongs}
        people={!isStage && fans.length > 0 && <FansSection fans={fans} />}
        className="mt-9"
      >
        {isStage ? (
          songList && (
            <section>
              <h2 className="mb-2 text-[15px] text-[var(--ink-secondary)]">Popular</h2>
              {songList}
            </section>
          )
        ) : (
          songList && (
            <Section title="Popular" action={moreSongs}>
              {songList}
            </Section>
          )
        )}
      </ThingTop>
      <ReleaseRow title="Albums" artist={artist} group="albums" first={artist.albums} />
      {isStage && fans.length > 0 && <FansSection fans={fans} few={6} isWide className="mt-9" />}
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
