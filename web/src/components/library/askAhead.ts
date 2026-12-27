import type { PointerEvent } from 'react';
import { thingKeyOf } from '@/hooks/useAppRouter';
import {
  albumUrl,
  artistUrl,
  isAlbumDetails,
  isArtistDetails,
  isPlaylistDetails,
  isSongList,
  playlistSongsUrl,
  playlistUrl,
} from '@/lib/libraryApi';
import { DEFAULT_STALE_TIME_MS, prefetchResource, type Validator } from '@/lib/resourceCache';
import { DJ_URI } from '@/types/library';

const ask = <T>(url: string, isValid: Validator<T>) =>
  void prefetchResource(url, isValid, DEFAULT_STALE_TIME_MS);

/**
 * Asks for what the page of `uri` shows as soon as the mouse goes down. The page opens when it goes
 * up, about a tenth of a second later, and joins the question. A finger may only want to scroll.
 */
export function askAhead(uri: string, event: PointerEvent) {
  if (event.pointerType !== 'mouse' || event.button !== 0 || uri === DJ_URI) return;
  const kind = thingKeyOf(uri);
  if (kind === 'artist') ask(artistUrl(uri), isArtistDetails);
  else if (kind === 'album') ask(albumUrl(uri), isAlbumDetails);
  else if (kind === 'playlist') {
    ask(playlistUrl(uri), isPlaylistDetails);
    ask(playlistSongsUrl(uri, 0), isSongList);
  }
}
