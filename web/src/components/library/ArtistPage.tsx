import { useMemo, useState } from 'react';
import { ReleaseRow } from '@/components/library/AlbumRow';
import { CoverLabel } from '@/components/library/CoverLabel';
import { FansSection } from '@/components/library/FansSection';
import { glimpseArtist, isInSaved } from '@/components/library/glimpse';
import { useLibraryPeople } from '@/components/library/LibraryNav';
import { fansOf } from '@/components/library/peopleNow';
import { Problem, Section, TextButton } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { useStage } from '@/components/library/stage';
import { ThingArt } from '@/components/library/ThingArt';
import {
  EmptyArt,
  RowsSkeleton,
  ThingPage,
  ThingTop,
  ThingTopSkeleton,
} from '@/components/library/ThingTop';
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
  const isKnown = data !== null || error !== null;
  const glimpse = useMemo(() => (isKnown ? null : glimpseArtist(uri)), [isKnown, uri]);
  const artist = data ?? glimpse;
  if (artist) return <Artist artist={artist} isGlimpse={!data} />;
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

/** `isGlimpse`: only what the link here said is known so far. */
function Artist({ artist, isGlimpse }: { artist: ArtistDetails; isGlimpse: boolean }) {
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
  const isKept = isGlimpse ? isInSaved(uri) : artist.is_saved;
  const songList = isGlimpse ? (
    <RowsSkeleton count={FEW_SONGS} />
  ) : (
    songs.length > 0 && <SongList songs={songs} contextUri={uri} layout="short" />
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
          isKept,
          isPage: true,
        }}
        isGlimpse={isGlimpse}
        front={
          isGlimpse && !artist.image_url ? (
            <EmptyArt />
          ) : artist.image_url ? (
            <ThingArt kind="album" imageUrl={artist.image_url} className="h-full w-full" />
          ) : (
            <ThingArt kind="artist" className="h-full w-full rounded-[4px]" />
          )
        }
        // The photo would only be there until the cover of a song comes.
        label={isGlimpse ? null : <CoverLabel imageUrl={labelUrl ?? artist.image_url} />}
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
