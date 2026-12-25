import { useAnswer } from '@/components/library/useAnswer';
import { albumUrl, isAlbumDetails } from '@/lib/libraryApi';

/** The page of an album. Scrolls inside the frame it is put into. */
export function AlbumPage({ uri }: { uri: string }) {
  const album = useAnswer(albumUrl(uri), isAlbumDetails);
  return <h1 className="px-8 font-display text-[60px] font-bold">{album.data?.name}</h1>;
}
