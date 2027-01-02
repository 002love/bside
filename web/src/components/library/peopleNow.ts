import type { AvatarMap, LiveFriendItem } from '@/types/api';
import type { Listener, NamedUri, Song } from '@/types/library';

/** Somebody who listens to what a page is about. */
export interface Fan {
  uri: string;
  name: string;
  imageUrl: string | null;
  /** 0 for somebody who plays it for the first time right now. */
  plays: number;
  topSong: NamedUri | null;
  /** What they play, if it is from here and right now. */
  live: LiveFriendItem | null;
}

/** What a page is about, as far as it takes to see who plays it. */
export type Playable =
  | { kind: 'artist'; uri: string; name: string }
  | { kind: 'album'; uri: string; name: string; artists: readonly NamedUri[] }
  | { kind: 'playlist'; uri: string };

/** Whether `name` is one of the artists in `all`. Names can have a comma of their own. */
function hasArtist(all: string, name: string): boolean {
  return name !== '' && `, ${all}, `.toLowerCase().includes(`, ${name}, `.toLowerCase());
}

/** Whether a friend's song is by the artist, on the album or from the playlist. */
export function playsFrom(friend: LiveFriendItem, thing: Playable): boolean {
  if (friend.context_uri === thing.uri) return true;
  switch (thing.kind) {
    case 'artist':
      return hasArtist(friend.all_artists, thing.name);
    case 'album':
      // Many albums are called the same, so the artist has to be right as well.
      return (
        friend.album_name?.toLowerCase() === thing.name.toLowerCase() &&
        thing.artists.some((artist) => hasArtist(friend.all_artists, artist.name))
      );
    case 'playlist':
      return false;
  }
}

/** Friends who play right now, as `LibraryProvider` has them by what they play. */
export interface LiveIndex {
  liveFriends: readonly LiveFriendItem[];
  liveByContext: ReadonlyMap<string, readonly LiveFriendItem[]>;
  /** By the name in lower case. */
  liveByAlbumName: ReadonlyMap<string, readonly LiveFriendItem[]>;
}

/** The first friend who plays the album, without going through all of them for every cover. */
export function whoPlaysAlbum(
  album: { uri: string; name: string; artists: readonly NamedUri[] },
  { liveFriends, liveByContext, liveByAlbumName }: LiveIndex,
): LiveFriendItem | undefined {
  const thing: Playable = { ...album, kind: 'album' };
  const isHere = (friend: LiveFriendItem) => playsFrom(friend, thing);
  const from = liveByContext.get(album.uri)?.find(isHere);
  const byName = liveByAlbumName.get(album.name.toLowerCase())?.find(isHere);
  if (!from || !byName || from === byName) return from ?? byName;
  return liveFriends.indexOf(from) < liveFriends.indexOf(byName) ? from : byName;
}

/** Friends who listen to it: whoever plays it right now first, then the ones who play it most. */
export function fansOf(
  thing: Playable,
  listeners: readonly Listener[],
  liveFriends: readonly LiveFriendItem[],
): Fan[] {
  const live = new Map(
    liveFriends.filter((friend) => playsFrom(friend, thing)).map((f) => [f.user_uri, f]),
  );
  const fans = listeners.map((listener): Fan => ({
    uri: listener.user_uri,
    name: listener.user_name,
    imageUrl: listener.image_url,
    plays: listener.plays,
    topSong: listener.top_song,
    live: live.get(listener.user_uri) ?? null,
  }));
  const known = new Set(fans.map((fan) => fan.uri));
  for (const friend of live.values()) {
    if (known.has(friend.user_uri)) continue;
    fans.push({
      uri: friend.user_uri,
      name: friend.user_name,
      imageUrl: friend.user_image_url,
      plays: 0,
      topSong: null,
      live: friend,
    });
  }
  return fans.sort((a, b) => Number(b.live !== null) - Number(a.live !== null) || b.plays - a.plays);
}

export interface SongFace {
  uri: string;
  name: string;
  imageUrl: string | null;
  live: LiveFriendItem | null;
}

/** Faces next to a song: whoever plays it right now, then `listeners` in their order. */
export function songFaces(
  songUri: string,
  listeners: readonly string[],
  liveFriends: readonly LiveFriendItem[],
  avatarMap: AvatarMap,
): SongFace[] {
  const faces: SongFace[] = [];
  for (const friend of liveFriends) {
    if (songUri === '' || friend.track_uri !== songUri) continue;
    faces.push({
      uri: friend.user_uri,
      name: friend.user_name,
      imageUrl: friend.user_image_url,
      live: friend,
    });
  }
  for (const uri of listeners) {
    const person = avatarMap[uri];
    // Without a name there is nobody to show or to open.
    if (!person || faces.some((face) => face.uri === uri)) continue;
    faces.push({ uri, name: person.name, imageUrl: person.imageUrl, live: null });
  }
  return faces;
}

/** Friends who play some of the songs, the ones who play most of them first. */
export function songFans(
  songs: readonly (Pick<Song, 'listeners'> | null)[],
  avatarMap: AvatarMap,
): SongFace[] {
  const known = new Map<string, number>();
  for (const song of songs) {
    for (const uri of song?.listeners ?? []) known.set(uri, (known.get(uri) ?? 0) + 1);
  }
  return [...known.entries()]
    .sort(([, a], [, b]) => b - a)
    .flatMap(([uri]) => {
      const person = avatarMap[uri];
      if (!person || person.isSelf) return [];
      // A ring would say that they play it from here.
      return [{ uri, name: person.name, imageUrl: person.imageUrl, live: null }];
    });
}

/** Degrees between two faces on the rim. */
const RIM_STEP = 32;

/** Places for `count` faces on the right half of the rim, from the top down. 0 is on the right. */
export function rimAngles(count: number): number[] {
  return Array.from({ length: count }, (_, index) => (index - (count - 1) / 2) * RIM_STEP);
}

/** Center of a place on the rim, in parts of the record's diameter from its upper left corner. */
export function rimPlace(degrees: number): { x: number; y: number } {
  const angle = (degrees * Math.PI) / 180;
  return { x: 0.5 + Math.cos(angle) / 2, y: 0.5 + Math.sin(angle) / 2 };
}
