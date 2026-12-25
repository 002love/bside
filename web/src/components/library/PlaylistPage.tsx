import { useAnswer } from '@/components/library/useAnswer';
import { isPlaylistDetails, playlistUrl } from '@/lib/libraryApi';

/** The page of a playlist, and of Liked Songs. Scrolls inside the frame it is put into. */
export function PlaylistPage({ uri }: { uri: string }) {
  const playlist = useAnswer(playlistUrl(uri), isPlaylistDetails);
  return <h1 className="px-8 font-display text-[60px] font-bold">{playlist.data?.name}</h1>;
}
