import type {
  AlbumDetails,
  AlbumCard,
  ArtistDetails,
  Blend,
  Discovery,
  Library,
  LibraryEntry,
  LibraryErrorCode,
  ListPart,
  PlaylistDetails,
  Podcasts,
  RadioDetails,
  LibraryPlaylist,
  ReleaseGroup,
  Saved,
  SearchKind,
  SearchResults,
  Song,
} from '@/types/library';
import { isNoAnswer } from '@/lib/noAnswer';
import { ResourceError } from '@/lib/resourceCache';
import { DJ_URI, LIKED_SONGS_URI } from '@/types/library';

/** Songs asked for at once. The server gives up to 500. */
export const SONGS_PER_REQUEST = 200;

export const DISCOVERY_URL = '/api/discovery';
export const LIBRARY_URL = '/api/library';
export const SAVED_URL = '/api/library/saved';
/** Which of these songs are in Liked Songs. Up to 200 at once. */
export const likedUrl = (uris: readonly string[]) => url('/api/library/liked', { uris: uris.join() });
/** Which of these songs are in Liked Songs or in a playlist one can change. Up to 200 at once. */
export const heldUrl = (uris: readonly string[]) => url('/api/library/held', { uris: uris.join() });
/** Which own playlists have the song. */
export const holdingUrl = (songUri: string) => url('/api/library/holding', { uri: songUri });

type Params = Record<string, string | number>;

function url(path: string, params: Params): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) query.set(key, String(value));
  return `${path}?${query}`;
}

export const radioUrl = (uri: string) => url('/api/radio', { uri });
export const playlistUrl = (uri: string) => url('/api/playlist', { uri });
export const playlistSongsUrl = (uri: string, offset: number, limit = SONGS_PER_REQUEST) =>
  url('/api/playlist/songs', { uri, offset, limit });
/** Whose taste a blend is made of, and what Spotify says about it. */
export const blendUrl = (uri: string) => url('/api/playlist/blend', { uri });
export const artistUrl = (uri: string) => url('/api/artist', { uri });
export const albumUrl = (uri: string) => url('/api/album', { uri });
export const releasesUrl = (uri: string, group: ReleaseGroup, offset = 0) =>
  url('/api/artist/releases', { uri, group, offset });
/** What friends played in the last seven days, and the account did not. */
export const friendsSongsUrl = (limit: number) => url('/api/friends/songs', { limit });
export const searchUrl = (text: string, kind: SearchKind = 'all', offset = 0, limit = 10) =>
  url('/api/search', { q: text, kind, offset, limit });

function has(value: unknown, ...lists: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  return lists.every((key) => Array.isArray((value as Record<string, unknown>)[key]));
}

export const isLibrary = (value: unknown): value is Library => has(value, 'entries', 'pins');
export const isDiscovery = (value: unknown): value is Discovery =>
  has(value, 'made_for_you', 'new_releases');
export const isSaved = (value: unknown): value is Saved => has(value, 'albums', 'artists');
const hasPeople = (value: Record<string, unknown>) => has(value.people, 'friends');
export const isRadio = (value: unknown): value is RadioDetails =>
  has(value, 'songs') && typeof value.name === 'string';
export const isPlaylistDetails = (value: unknown): value is PlaylistDetails =>
  has(value) && typeof value.uri === 'string' && hasPeople(value);
export const isBlend = (value: unknown): value is Blend => has(value, 'people', 'stories');
export const isAlbumDetails = (value: unknown): value is AlbumDetails =>
  has(value, 'songs', 'more_by_artist') && hasPeople(value);
export const isArtistDetails = (value: unknown): value is ArtistDetails =>
  has(value, 'popular', 'related') && has(value.albums, 'items') && hasPeople(value);
export const isSongList = (value: unknown): value is ListPart<Song> => has(value, 'items');
export const isAlbumList = (value: unknown): value is ListPart<AlbumCard> => has(value, 'items');
export const isSearchResults = (value: unknown): value is SearchResults =>
  has(value) && ['songs', 'artists', 'albums', 'playlists'].every((key) => has(value[key], 'items'));

export interface Holding {
  /** Addresses of playlists the account may change. */
  playlists: string[];
}
export const isHolding = (value: unknown): value is Holding => has(value, 'playlists');

/** Every playlist of `entries`, the ones in folders as well. */
export function allPlaylists(entries: readonly LibraryEntry[]): LibraryPlaylist[] {
  return entries.flatMap((entry) =>
    entry.type === 'playlist' ? [entry] : allPlaylists(entry.entries),
  );
}

/** What the panel on the left shows: folders and all playlists in the library, without the DJ. */
export function panelEntries(entries: readonly LibraryEntry[]): LibraryEntry[] {
  return entries.filter((entry) => entry.type === 'folder' || entry.uri !== DJ_URI);
}

const ERROR_CODES: readonly string[] = [
  'unauthenticated',
  'invalid_input',
  'not_found',
  'busy',
  'outdated',
  'spotify_failed',
  'not_allowed',
  'dj_unavailable',
  'not_kept',
] satisfies LibraryErrorCode[];

/** Why a request to the library failed. */
export function libraryErrorOf(err: unknown): LibraryErrorCode {
  if (isNoAnswer(err)) return 'no_answer';
  const code = err instanceof ResourceError ? err.code : null;
  return code !== null && ERROR_CODES.includes(code) ? (code as LibraryErrorCode) : 'spotify_failed';
}

/** Seconds Spotify asked to wait before retrying, when the server reported one. */
export function retryAfterOf(err: unknown): number | undefined {
  if (!(err instanceof ResourceError)) return undefined;
  return typeof err.retryAfterSecs === 'number' && err.retryAfterSecs > 0
    ? err.retryAfterSecs
    : undefined;
}

/**
 * The address the library has for what a player or a friend plays from. Spotify's players have one
 * for Liked Songs that says whose they are; only one's own have a page. The same goes for the DJ.
 */
export function libraryUri(contextUri: string, selfUri: string | null): string {
  if (selfUri !== null && contextUri === `${selfUri}:dj`) return DJ_URI;
  const isOwnLiked = selfUri !== null && contextUri === `${selfUri}:collection`;
  return isOwnLiked || contextUri === 'spotify:collection' ? LIKED_SONGS_URI : contextUri;
}

/** Whether a page is about what the player plays from. */
export function samePlace(uri: string, contextUri: string, selfUri: string | null): boolean {
  return libraryUri(uri, selfUri) === libraryUri(contextUri, selfUri);
}

export const PODCASTS_URL = '/api/library/podcasts';
export const podcastUrl = (list: 'shows' | 'episodes' | 'show' | 'search', value = '') =>
  url(PODCASTS_URL, list === 'show' ? { list, uri: value } : list === 'search' ? { list, q: value } : { list });
export const isPodcasts = (value: unknown): value is Podcasts =>
  has(value, 'shows', 'episodes') && (value.next_offset === null || typeof value.next_offset === 'number');
