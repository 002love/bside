import { useAnswer } from '@/components/library/useAnswer';
import { artistUrl, isArtistDetails } from '@/lib/libraryApi';

/** The page of an artist. Scrolls inside the frame it is put into. */
export function ArtistPage({ uri }: { uri: string }) {
  const artist = useAnswer(artistUrl(uri), isArtistDetails);
  return <h1 className="px-8 font-display text-[60px] font-bold">{artist.data?.name}</h1>;
}
