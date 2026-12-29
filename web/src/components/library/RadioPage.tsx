import { Fragment, useMemo, useState } from 'react';
import { Radio } from 'lucide-react';
import { tell, tellProblem } from '@/components/library/edit/notice';
import { CheckSign, PlusSign } from '@/components/library/edit/SaveButton';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { PageLink } from '@/components/library/PageLink';
import { Problem } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { ThingArt } from '@/components/library/ThingArt';
import { ThingPage, ThingTop, ThingTopSkeleton } from '@/components/library/ThingTop';
import { useAnswer } from '@/components/library/useAnswer';
import { songCount, totalLength } from '@/components/library/words';
import { isRadio, radioUrl } from '@/lib/libraryApi';
import { saveRadioAsPlaylist } from '@/lib/libraryEdits';
import { cn } from '@/lib/utils';
import type { NamedUri, RadioDetails, Song } from '@/types/library';

const FEATURED_ARTISTS = 3;

function featuredArtists(songs: readonly Song[]): { artists: NamedUri[]; hasMore: boolean } {
  const seen = new Set<string>();
  const artists: NamedUri[] = [];
  let hasMore = false;
  for (const song of songs) {
    for (const artist of song.artists) {
      const key = artist.uri || artist.name;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (artists.length < FEATURED_ARTISTS) {
        artists.push(artist);
      } else {
        hasMore = true;
        return { artists, hasMore };
      }
    }
  }
  return { artists, hasMore };
}

export function RadioPage({ uri }: { uri: string }) {
  const { data, error, retry } = useAnswer(radioUrl(uri), isRadio);
  return (
    <ThingPage>
      {data ? (
        <RadioStation key={uri} uri={uri} data={data} />
      ) : error ? (
        <Problem error={error} thing="radio station" onRetry={retry} className="pt-6" />
      ) : (
        <ThingTopSkeleton songs={8} />
      )}
    </ThingPage>
  );
}

function RadioStation({ uri, data }: { uri: string; data: RadioDetails }) {
  const { open } = useLibraryNav();
  const [saving, setSaving] = useState(false);
  const [savedUri, setSavedUri] = useState<string | null>(null);

  const playableUris = useMemo(
    () => data.songs.filter((song) => song.playable && song.uri !== '').map((song) => song.uri),
    [data.songs],
  );
  const length = useMemo(
    () => data.songs.reduce((sum, song) => sum + song.duration_ms, 0),
    [data.songs],
  );
  const { artists, hasMore } = useMemo(() => featuredArtists(data.songs), [data.songs]);

  const isTrackSeed = uri.startsWith('spotify:station:track:');
  const seedPlaylistUri = uri.startsWith('spotify:station:playlist:')
    ? uri.replace('spotify:station:', 'spotify:')
    : null;
  const facts = [songCount(data.songs.length), length > 0 && totalLength(length)].filter(Boolean);

  const handleSave = () => {
    if (savedUri) {
      open(savedUri);
      return;
    }
    if (saving || playableUris.length === 0) return;
    setSaving(true);
    void saveRadioAsPlaylist(data.name, playableUris)
      .then((playlist) => {
        setSavedUri(playlist.uri);
        tell(`Saved ${data.name} to your library`);
      }, tellProblem)
      .finally(() => setSaving(false));
  };

  const Sign = savedUri ? CheckSign : PlusSign;
  const saveLabel = savedUri ? 'Open saved playlist in library' : 'Save to your library';

  return (
    <ThingTop
      thing={{ uri, name: data.name, imageUrl: data.image_url, isPage: true }}
      front={<ThingArt kind="album" imageUrl={data.image_url} className="h-full w-full" />}
      label={
        <span className="grid size-full place-items-center bg-[var(--accent-ember)] text-black">
          <Radio aria-hidden="true" className="size-1/2" />
        </span>
      }
      fans={[]}
      line={
        <>
          Based on{' '}
          {seedPlaylistUri ? (
            <span className="text-white">
              <PageLink uri={seedPlaylistUri} onOpen={open}>
                this playlist
              </PageLink>
            </span>
          ) : isTrackSeed ? (
            'this song'
          ) : (
            'this station'
          )}
          {` · ${facts.join(', ')}.`}
          {artists.length > 0 && (
            <>
              {' With '}
              {artists.map((artist, index) => (
                <Fragment key={artist.uri || artist.name}>
                  {index > 0 && (index === artists.length - 1 && !hasMore ? ' and ' : ', ')}
                  <span className="text-white">
                    <PageLink uri={artist.uri} known={artist} onOpen={open}>
                      {artist.name}
                    </PageLink>
                  </span>
                </Fragment>
              ))}
              {hasMore ? ' and more.' : '.'}
            </>
          )}
        </>
      }
      canPlay={data.songs.length > 0}
      actions={
        playableUris.length > 0 && (
          <button
            type="button"
            disabled={saving}
            aria-busy={saving || undefined}
            aria-label={saveLabel}
            title={saveLabel}
            onClick={handleSave}
            className={cn(
              'tactile-press inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center focus-visible:rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40',
              savedUri
                ? 'text-[var(--accent-ember)]'
                : 'text-[var(--ink-secondary)] hover:text-white',
            )}
          >
            <Sign className="h-6 w-6" />
          </button>
        )
      }
    >
      <SongList songs={data.songs} contextUri={uri} layout="radio" />
    </ThingTop>
  );
}
