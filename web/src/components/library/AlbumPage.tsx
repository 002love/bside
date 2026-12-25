import { Fragment, useMemo } from 'react';
import { AlbumRow } from '@/components/library/AlbumRow';
import { CoverLabel } from '@/components/library/CoverLabel';
import { FansSection } from '@/components/library/FansSection';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { fansOf } from '@/components/library/peopleNow';
import { PageLink } from '@/components/library/PageLink';
import { Problem } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { ThingArt } from '@/components/library/ThingArt';
import {
  RowsSkeleton,
  ThingHeader,
  ThingHeaderSkeleton,
  ThingPage,
} from '@/components/library/ThingHeader';
import { useAnswer } from '@/components/library/useAnswer';
import { useThingColor } from '@/components/library/useThingColor';
import {
  playCount,
  playingNow,
  releaseDay,
  songCount,
  totalLength,
} from '@/components/library/words';
import { albumUrl, isAlbumDetails } from '@/lib/libraryApi';
import { cn } from '@/lib/utils';
import type { AlbumDetails } from '@/types/library';

/** The page of an album. Scrolls inside the frame it is put into. */
export function AlbumPage({ uri }: { uri: string }) {
  const { data, error, retry } = useAnswer(albumUrl(uri), isAlbumDetails);
  if (data) return <Album album={data} />;
  return (
    <ThingPage accent={null}>
      {error ? (
        <Problem error={error} thing="album" onRetry={retry} className="pt-6" />
      ) : (
        <>
          <ThingHeaderSkeleton />
          <RowsSkeleton count={8} className="mt-16" />
        </>
      )}
    </ThingPage>
  );
}

function Album({ album }: { album: AlbumDetails }) {
  const { open } = useLibraryNav();
  const { liveFriends } = useLibraryPeople();
  const { uri, name, artists, people, songs } = album;
  const fans = useMemo(
    () => fansOf({ kind: 'album', uri, name, artists }, people.friends, liveFriends),
    [uri, name, artists, people, liveFriends],
  );
  const color = useThingColor(album.cover_url, uri);
  const length = songs.reduce((sum, song) => sum + song.duration_ms, 0);
  const facts = [
    album.year,
    songCount(album.total_songs),
    // Without all songs it would say too little.
    songs.length >= album.total_songs && length > 0 && totalLength(length),
  ];
  const isPlayedNow = playingNow(
    fans.filter((fan) => fan.live).map((fan) => fan.name),
    'album',
  );
  const sentences = [
    isPlayedNow ?? (people.own && `You have ${playCount(people.own.plays)}.`),
    album.is_saved && 'In your library.',
  ];

  return (
    <ThingPage accent={color}>
      <ThingHeader
        uri={uri}
        name={name}
        front={<ThingArt kind="album" imageUrl={album.cover_url} className="h-full w-full" />}
        label={<CoverLabel imageUrl={album.cover_url} />}
        fans={fans}
        canPlay={songs.length > 0}
        line={
          <>
            {artists.map((artist) => (
              <Fragment key={artist.uri || artist.name}>
                <span className="text-white">
                  <PageLink uri={artist.uri} onOpen={open}>
                    {artist.name}
                  </PageLink>
                </span>
                {', '}
              </Fragment>
            ))}
            {facts.filter(Boolean).join(', ')}. {sentences.filter(Boolean).join(' ')}
          </>
        }
      />
      <div
        className={cn(
          'mt-7 grid gap-x-12 gap-y-9',
          fans.length > 0 && '@min-[860px]/page:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]',
        )}
      >
        <div className="min-w-0">
          <SongList songs={songs} contextUri={uri} layout="album" />
          <SmallPrint album={album} />
        </div>
        {fans.length > 0 && <FansSection fans={fans} />}
      </div>
      <AlbumRow
        title={artists[0] ? `More by ${artists[0].name}` : 'More'}
        albums={album.more_by_artist}
        artistName={artists[0]?.name ?? ''}
      />
    </ThingPage>
  );
}

/** Release date, label and copyright. The label is left out where the copyright names it. */
function SmallPrint({ album }: { album: AlbumDetails }) {
  const rights = album.copyright?.split('\n').filter(Boolean) ?? [];
  const label = album.label;
  const lines = [
    album.release_date && releaseDay(album.release_date),
    label && !rights.some((right) => right.includes(label)) && label,
    ...rights,
  ].filter((line): line is string => Boolean(line));
  if (lines.length === 0) return null;
  return (
    <div className="mt-6 text-[13px] leading-5 text-[var(--ink-muted)] @min-[600px]/page:px-3">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
