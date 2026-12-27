import { Radio } from 'lucide-react';
import { Problem } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { ThingArt } from '@/components/library/ThingArt';
import { ThingPage, ThingTop, ThingTopSkeleton } from '@/components/library/ThingTop';
import { useAnswer } from '@/components/library/useAnswer';
import { songCount } from '@/components/library/words';
import { isRadio, radioUrl } from '@/lib/libraryApi';

export function RadioPage({ uri }: { uri: string }) {
  const { data, error, retry } = useAnswer(radioUrl(uri), isRadio);
  return (
    <ThingPage>
      {data ? (
        <ThingTop
          thing={{ uri, name: data.name, imageUrl: data.image_url, isPage: true }}
          front={<ThingArt kind="album" imageUrl={data.image_url} className="h-full w-full" />}
          label={
            <span className="grid size-full place-items-center bg-[var(--accent-ember)] text-black">
              <Radio aria-hidden="true" className="size-1/2" />
            </span>
          }
          fans={[]}
          line={`Based on this ${uri.startsWith('spotify:station:track:') ? 'song' : 'playlist'} · ${songCount(data.songs.length)}`}
          canPlay={data.songs.length > 0}
        >
          <SongList songs={data.songs} contextUri={uri} layout="short" hasArtists />
        </ThingTop>
      ) : error ? (
        <Problem error={error} thing="radio station" onRetry={retry} className="pt-6" />
      ) : (
        <ThingTopSkeleton songs={8} />
      )}
    </ThingPage>
  );
}
