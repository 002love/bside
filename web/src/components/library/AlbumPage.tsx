import { Fragment, useMemo } from 'react';
import { AlbumRow } from '@/components/library/AlbumRow';
import { CoverLabel } from '@/components/library/CoverLabel';
import { FansSection } from '@/components/library/FansSection';
import { glimpseAlbum, isInSaved } from '@/components/library/glimpse';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { fansOf } from '@/components/library/peopleNow';
import { PageLink } from '@/components/library/PageLink';
import { Problem } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { ThingArt } from '@/components/library/ThingArt';
import { useStage } from '@/components/library/stage';
import {
  EmptyArt,
  RowsSkeleton,
  ThingPage,
  ThingTop,
  ThingTopSkeleton,
} from '@/components/library/ThingTop';
import { useAnswer } from '@/components/library/useAnswer';
import {
  albumKind,
  playCount,
  playingNow,
  releaseDay,
  songCount,
  totalLength,
} from '@/components/library/words';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { albumUrl, isAlbumDetails } from '@/lib/libraryApi';
import { cn } from '@/lib/utils';
import type { AlbumDetails } from '@/types/library';

/** The page of an album. Scrolls inside the frame it is put into. */
export function AlbumPage({ uri }: { uri: string }) {
  const { data, error, retry } = useAnswer(albumUrl(uri), isAlbumDetails);
  const isKnown = data !== null || error !== null;
  const glimpse = useMemo(() => (isKnown ? null : glimpseAlbum(uri)), [isKnown, uri]);
  const album = data ?? glimpse;
  if (album) return <Album album={album} isGlimpse={!data} />;
  return (
    <ThingPage>
      {error ? (
        <Problem error={error} thing="album" onRetry={retry} className="pt-6" />
      ) : (
        <ThingTopSkeleton songs={8} />
      )}
    </ThingPage>
  );
}

/** `isGlimpse`: only what the link here said is known so far. */
function Album({ album, isGlimpse }: { album: AlbumDetails; isGlimpse: boolean }) {
  const { open } = useLibraryNav();
  const { liveFriends } = useLibraryPeople();
  const isStage = useStage();
  const { uri, name, artists, people, songs } = album;
  const fans = useMemo(
    () => fansOf({ kind: 'album', uri, name, artists }, people.friends, liveFriends),
    [uri, name, artists, people, liveFriends],
  );
  const length = songs.reduce((sum, song) => sum + song.duration_ms, 0);
  const isKept = isGlimpse ? isInSaved(uri) : album.is_saved;
  const facts = [
    songCount(album.total_songs),
    // Without all songs it would say too little.
    songs.length >= album.total_songs && length > 0 && totalLength(length),
  ];
  const isPlayedNow = playingNow(
    fans.filter((fan) => fan.live).map((fan) => fan.name),
    'album',
  );
  const sentence = isPlayedNow ?? (people.own && `You have ${playCount(people.own.plays)}.`);

  return (
    <ThingPage>
      <ThingTop
        thing={{
          uri,
          name,
          artists,
          imageUrl: album.cover_url,
          isKept,
          isPage: true,
        }}
        front={
          isGlimpse && !album.cover_url ? (
            <EmptyArt />
          ) : (
            <ThingArt kind="album" imageUrl={album.cover_url} className="h-full w-full" />
          )
        }
        label={isGlimpse && !album.cover_url ? null : <CoverLabel imageUrl={album.cover_url} />}
        fans={fans}
        canPlay={isGlimpse || songs.length > 0}
        isGlimpse={isGlimpse}
        line={
          <>
            {!isGlimpse && `${albumKind(album.kind)} · `}
            {artists.map((artist, index) => (
              <Fragment key={artist.uri || artist.name}>
                <span className="text-white">
                  <PageLink uri={artist.uri} onOpen={open}>
                    {artist.name}
                  </PageLink>
                </span>
                {(!isGlimpse || index < artists.length - 1) && ', '}
              </Fragment>
            ))}
            {!isGlimpse && album.year ? (
              <>
                <ReleaseYear year={album.year} date={album.release_date} />
                {', '}
              </>
            ) : null}
            {!isGlimpse && `${facts.filter(Boolean).join(', ')}. `}
            {!isGlimpse && sentence}
          </>
        }
        people={fans.length > 0 && <FansSection fans={fans} few={isStage ? 3 : undefined} />}
      >
        {/* The numbers of the rows go to the left of the name, and the titles below it. */}
        {isGlimpse ? (
          <RowsSkeleton count={8} className="mt-12" />
        ) : (
          <div className={cn('min-w-0', isStage && '-mx-3')}>
            <SongList songs={songs} contextUri={uri} layout="album" />
            <SmallPrint album={album} />
          </div>
        )}
      </ThingTop>
      <AlbumRow
        title={artists[0] ? `More by ${artists[0].name}` : 'More'}
        albums={album.more_by_artist}
        artistName={artists[0]?.name ?? ''}
      />
    </ThingPage>
  );
}

/** The year under the name. Pointed at, it says the day, as far as that is known. */
function ReleaseYear({ year, date }: { year: number; date: string | null }) {
  // With nothing but the year there is nothing to add.
  if (!date?.includes('-')) return year;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time
          dateTime={date}
          tabIndex={0}
          className="cursor-help rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          {year}
        </time>
      </TooltipTrigger>
      <TooltipContent side="top">{releaseDay(date)}</TooltipContent>
    </Tooltip>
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
