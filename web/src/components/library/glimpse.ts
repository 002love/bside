import { thingKeyOf } from '@/hooks/useAppRouter';
import {
  allPlaylists,
  isLibrary,
  isSaved,
  LIBRARY_URL,
  SAVED_URL,
} from '@/lib/libraryApi';
import { plainCard } from '@/lib/libraryEdits';
import { cachedResource } from '@/lib/resourceCache';
import {
  LIKED_SONGS_URI,
  type AlbumDetails,
  type ArtistDetails,
  type ListPart,
  type NamedUri,
  type People,
  type PlaylistCard,
  type PlaylistDetails,
} from '@/types/library';

/**
 * What a link to a page already says about it. The page begins with that instead of an empty shape,
 * and the server fills in the rest.
 */
export interface Glimpse {
  name: string;
  imageUrl?: string | null;
  /** Who made it, if it is an album. */
  artists?: readonly NamedUri[];
}

/** More than anybody has pressed since the answers of these pages were last known. */
const MOST = 60;
const noted = new Map<string, Glimpse>();

/** Remembers what a link says about the page it leads to. A name alone does not take a picture away. */
export function noteGlimpse(uri: string, { name, imageUrl, artists }: Glimpse): void {
  const kind = thingKeyOf(uri);
  const person = /^spotify:user:[^:]+$/.test(uri);
  if (name === '' || (!person && kind === null) || kind === 'radio') return;
  const before = noted.get(uri);
  noted.delete(uri);
  noted.set(uri, {
    name,
    imageUrl: imageUrl ?? before?.imageUrl,
    artists: artists?.length ? artists : before?.artists,
  });
  if (noted.size > MOST) noted.delete(noted.keys().next().value as string);
}

/** Forgets everything, e.g. when another account signs in. */
export function clearGlimpses(): void {
  noted.clear();
}

function cardInLibrary(uri: string): PlaylistCard | null {
  const library = cachedResource(LIBRARY_URL, isLibrary);
  if (uri === LIKED_SONGS_URI) {
    return {
      ...plainCard({ uri, name: 'Liked Songs', imageUrl: null }),
      total_songs: library?.liked_total ?? null,
      is_own: true,
    };
  }
  if (!library) return null;
  const isIt = (card: PlaylistCard) => card.uri === uri;
  return allPlaylists(library.entries).find(isIt) ?? library.pins.find(isIt) ?? null;
}

/** What is known of the page of `uri` before it is asked for. */
export function glimpseOf(uri: string): Glimpse | null {
  if (uri.startsWith('spotify:user:')) return noted.get(uri) ?? null;
  const card = cardInLibrary(uri);
  if (card) return { name: card.name, imageUrl: card.image_url };
  const saved = cachedResource(SAVED_URL, isSaved);
  const album = saved?.albums.find((other) => other.uri === uri);
  if (album) return { name: album.name, imageUrl: album.cover_url, artists: album.artists };
  const artist = saved?.artists.find((other) => other.uri === uri);
  if (artist) return { name: artist.name, imageUrl: artist.image_url };
  return noted.get(uri) ?? null;
}

/** Whether the account keeps an album or an artist. `undefined` while nobody has asked. */
export function isInSaved(uri: string): boolean | undefined {
  const saved = cachedResource(SAVED_URL, isSaved);
  return saved ? [...saved.albums, ...saved.artists].some((card) => card.uri === uri) : undefined;
}

const NOBODY: People = { friends: [], own: null };
const NOTHING: ListPart<never> = { items: [], offset: 0, total: 0 };

/** A playlist as far as it is known. What is not known says nothing on the page. */
export function glimpsePlaylist(uri: string): PlaylistDetails | null {
  const glimpse = glimpseOf(uri);
  if (!glimpse) return null;
  const { name, imageUrl = null } = glimpse;
  return {
    ...(cardInLibrary(uri) ?? plainCard({ uri, name, imageUrl })),
    description: null,
    owner_image_url: null,
    is_public: true,
    is_shared: false,
    is_saved: false,
    followers: null,
    is_mixed: null,
    people: NOBODY,
  };
}

export function glimpseAlbum(uri: string): AlbumDetails | null {
  const glimpse = glimpseOf(uri);
  if (!glimpse) return null;
  return {
    uri,
    name: glimpse.name,
    kind: 'album',
    artists: [...(glimpse.artists ?? [])],
    cover_url: glimpse.imageUrl ?? null,
    year: null,
    release_date: null,
    label: null,
    copyright: null,
    artist_image_url: null,
    songs: [],
    total_songs: 0,
    is_saved: false,
    more_by_artist: [],
    people: NOBODY,
  };
}

export function glimpseArtist(uri: string): ArtistDetails | null {
  const glimpse = glimpseOf(uri);
  if (!glimpse) return null;
  return {
    uri,
    name: glimpse.name,
    image_url: glimpse.imageUrl ?? null,
    monthly_listeners: null,
    is_saved: false,
    popular: [],
    albums: NOTHING,
    singles: NOTHING,
    compilations: NOTHING,
    related: [],
    people: NOBODY,
  };
}
