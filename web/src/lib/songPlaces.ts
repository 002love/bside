import type { ListenRecord, LiveFriendItem } from '@/types/api';
import type { NamedUri } from '@/types/library';

/** The pages the menu of a song leads to. */
export interface SongPlaces {
  artists: readonly NamedUri[];
  album: NamedUri | null;
}

const albumOf = (uri: string | null | undefined, name: string | null): NamedUri | null =>
  uri && name ? { uri, name } : null;

/** Of a song in the history, which knows the address of its first artist only. */
export const placesOfRecord = (
  record: Pick<ListenRecord, 'artist_uri' | 'artist_name' | 'album_uri' | 'album_name'>,
): SongPlaces => ({
  artists: record.artist_uri ? [{ uri: record.artist_uri, name: record.artist_name }] : [],
  album: albumOf(record.album_uri, record.album_name),
});

/** Of the song a friend plays or played last. */
export const placesOfFriend = (
  friend: Pick<LiveFriendItem, 'artists' | 'album_uri' | 'album_name'>,
): SongPlaces => ({
  artists: friend.artists ?? [],
  album: albumOf(friend.album_uri, friend.album_name),
});
