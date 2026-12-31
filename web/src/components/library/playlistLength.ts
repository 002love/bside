import { isSongList, playlistSongsUrl } from '@/lib/libraryApi';
import { cachedResource, touchedTimes } from '@/lib/resourceCache';
import type { ListPart, Song } from '@/types/library';

// Later pages live only while the playlist is open. Keep their sum for as long
// as the same first page is cached, without retaining any songs ourselves.
export const playlistLengths = new WeakMap<ListPart<Song>, { ms: number; touched: number }>();

export function cachedPlaylistLength(uri: string, total: number): number | null {
  const url = playlistSongsUrl(uri, 0);
  const first = cachedResource(url, isSongList);
  if (!first || first.total !== total) return null;
  const length = playlistLengths.get(first);
  return length && length.touched === touchedTimes(url) ? length.ms : null;
}
