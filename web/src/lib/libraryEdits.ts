import {
  changePlaylist,
  moveEntry as moveInEntries,
  pinCard,
  removeEntry,
  renameEntry,
} from '@/lib/arrange';
import {
  albumUrl,
  allPlaylists,
  artistUrl,
  isAlbumDetails,
  isArtistDetails,
  isLibrary,
  isPodcasts,
  isSearchResults,
  PODCASTS_URL,
  isPlaylistDetails,
  isSaved,
  LIBRARY_URL,
  playlistSongsUrl,
  playlistUrl,
  SAVED_URL,
} from '@/lib/libraryApi';
import {
  changeResource,
  forgetResource,
  holdResource,
  knownAnswers,
  putResource,
  sendChange,
  touchResources,
} from '@/lib/resourceCache';
import { askAllHeldAgain, askHeldAgain, noteHeld } from '@/lib/heldSongs';
import { beginSaving, endSaving, lookAgain, noteSaved, savedSong } from '@/lib/savedSongs';
import {
  LIKED_SONGS_URI,
  type Library,
  type NamedUri,
  type PlaylistCard,
  type Saved,
} from '@/types/library';

/*
 * Every change of Liked Songs, playlists, folders and pins, and of the albums, artists and playlists
 * of others that the account keeps. All of them show in the whole app at
 * once, and what the server refuses goes back to what is true. They reject then, so whoever calls
 * one ends it with `.catch(tellProblem)` or says it in place.
 */

/** Songs one request can add. */
export const MOST_SONGS_ADDED = 100;

const HOLDING_URL = '/api/library/holding';

// A second desktop window has its own resource cache. Forward completed edits only.
const edits = typeof window !== 'undefined' && window.__bsideWindow && typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('bside:library')
  : null;
if (edits) {
  edits.onmessage = ({ data }: MessageEvent<{ playlist: string; songs: string[]; saved?: boolean }>) => {
    const { playlist, songs, saved } = data;
    if (typeof saved === 'boolean') noteSaved(songs, saved);
    if (!saved) askHeldAgain(songs);
    touchPlaylist(playlist);
    touchResources(HOLDING_URL);
    refreshLibrary();
  };
}

/** The page of a playlist and all parts of its songs. */
function touchPlaylist(uri: string): void {
  const address = new URLSearchParams({ uri }).toString();
  touchResources(playlistUrl(uri));
  touchResources(`/api/playlist/songs?${address}`);
}

let line: Promise<unknown> = Promise.resolve();
/** Changes that are running or waiting for their turn. */
let pending = 0;
let isLibraryDue = false;
let isSavedDue = false;

/** Runs changes one after another, in the order they were made. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  pending += 1;
  // Whoever asks in the meantime hears of the library without this change.
  holdResource(LIBRARY_URL, true);
  const result = line.then(run).finally(() => {
    pending -= 1;
    if (pending > 0) return;
    holdResource(LIBRARY_URL, false);
    if (isLibraryDue) refreshLibrary();
    if (isSavedDue) refreshSaved();
  });
  line = result.catch(() => {});
  return result;
}

/**
 * Asks for the library again, after the last change that waits: an answer from before that lacks
 * what is on the screen already.
 */
function refreshLibrary(): void {
  isLibraryDue = pending > 0;
  if (!isLibraryDue) touchResources(LIBRARY_URL);
}

/** The same for saved albums and followed artists. */
function refreshSaved(): void {
  isSavedDue = pending > 0;
  if (!isSavedDue) touchResources(SAVED_URL);
}

const changeLibrary = (change: (library: Library) => Library): void =>
  changeResource(LIBRARY_URL, isLibrary, change);

/** A change that is answered with the whole library. `ahead` shows it before that. */
async function arrange<T>(
  path: string,
  body: unknown,
  libraryOf: (answer: T) => Library | null,
  ahead?: (library: Library) => Library,
): Promise<T> {
  if (ahead) changeLibrary(ahead);
  return inTurn(async () => {
    try {
      const answer = await sendChange<T>(path, body);
      const library = libraryOf(answer);
      if (library) {
        // While another change waits, the answer lacks that one, so the library is asked for later.
        isLibraryDue = pending > 1;
        if (!isLibraryDue) putResource(LIBRARY_URL, library);
      } else {
        refreshLibrary();
      }
      return answer;
    } catch (err) {
      refreshLibrary();
      throw err;
    }
  });
}

const change = (path: string, body: unknown, ahead?: (library: Library) => Library) =>
  arrange<Library>(path, body, (library) => library, ahead).then(() => {});

/** Puts songs into Liked Songs or takes them out. */
export async function saveSongs(uris: readonly string[], isSaved: boolean): Promise<void> {
  const before = new Map(uris.map((uri) => [uri, savedSong(uri) ?? !isSaved]));
  const number = beginSaving(uris, isSaved);
  const changed = uris.filter((uri) => before.get(uri) !== isSaved).length;
  changeLibrary((library) => ({
    ...library,
    liked_total:
      library.liked_total === null
        ? null
        : Math.max(0, library.liked_total + (isSaved ? changed : -changed)),
  }));
  try {
    await inTurn(() => sendChange('/api/library/liked', { uris, saved: isSaved }));
    // Once more, for answers that were given before the server had it.
    const finished = endSaving(uris, number);
    noteSaved(finished, isSaved);
    edits?.postMessage({ playlist: LIKED_SONGS_URI, songs: finished, saved: isSaved });
  } catch (err) {
    const last = endSaving(uris, number);
    for (const uri of last) noteSaved([uri], before.get(uri)!);
    // What was there before may have been refused as well.
    lookAgain(last);
    throw err;
  } finally {
    // Out of Liked Songs, a song can still be in a playlist.
    if (!isSaved) askHeldAgain(uris);
    touchPlaylist(LIKED_SONGS_URI);
    refreshLibrary();
  }
}

export const saveSong = (uri: string, isSaved: boolean): Promise<void> => saveSongs([uri], isSaved);

/** Makes an empty playlist, in a folder or on top of the library. */
export async function createPlaylist(
  name: string,
  folder: string | null = null,
): Promise<PlaylistCard> {
  const answer = await arrange<{ playlist: PlaylistCard; library: Library | null }>(
    '/api/playlist/create',
    { name, folder },
    ({ library }) => library,
  );
  return answer.playlist;
}

/** Saves a radio station as a new playlist in the library with its songs. */
export async function saveRadioAsPlaylist(
  name: string,
  songs: readonly string[],
): Promise<PlaylistCard> {
  const playlist = await createPlaylist(name);
  for (let offset = 0; offset < songs.length; offset += MOST_SONGS_ADDED) {
    await addSongs(playlist.uri, songs.slice(offset, offset + MOST_SONGS_ADDED));
  }
  return playlist;
}

export async function renamePlaylist(uri: string, name: string): Promise<void> {
  try {
    await change('/api/playlist/rename', { uri, name }, (library) =>
      changePlaylist(library, uri, () => ({ name })),
    );
  } finally {
    touchResources(playlistUrl(uri));
  }
}

/** Which press of the switch was the last one of a playlist. */
const lastMix = new Map<string, number>();
let mixes = 0;

/** Lets the songs of a playlist flow into each other, or no longer. */
export async function mixPlaylist(uri: string, isMixed: boolean): Promise<void> {
  const url = playlistUrl(uri);
  const number = (mixes += 1);
  lastMix.set(uri, number);
  // What the server says in the meantime is from before the last press.
  holdResource(url, true);
  changeResource(url, isPlaylistDetails, (page) => ({ ...page, is_mixed: isMixed }));
  try {
    await inTurn(() => sendChange('/api/playlist/mix', { uri, mixed: isMixed }));
  } finally {
    if (lastMix.get(uri) === number) {
      lastMix.delete(uri);
      holdResource(url, false);
      touchResources(url);
    }
  }
}

/** Takes an own playlist out of the account. Spotify keeps it for a while, bside does not show it. */
export async function deletePlaylist(uri: string): Promise<void> {
  await change('/api/playlist/delete', { uri }, (library) => ({
    ...library,
    entries: removeEntry(library.entries, uri),
    pins: library.pins.filter((pin) => pin.uri !== uri),
  }));
  forgetResource(playlistUrl(uri));
  forgetResource(playlistSongsUrl(uri, 0));
  askAllHeldAgain();
}

/** An album, an artist or a playlist of somebody, with what is known of it where it was shown. */
export interface Keepable {
  uri: string;
  name: string;
  imageUrl: string | null;
  /** Who made it, if it is an album. */
  artists?: readonly NamedUri[];
  playlist?: PlaylistCard;
}

/** A playlist of somebody, as far as it is known. Nobody asks for one's own like that. */
export const plainCard = ({ uri, name, imageUrl }: Keepable): PlaylistCard => ({
  uri,
  name,
  image_url: imageUrl,
  owner: null,
  total_songs: null,
  is_own: false,
  can_edit: false,
  added_at_ms: null,
});

/** Puts an album, an artist or a playlist of somebody into the library, or takes it out. */
export const keepThing = (thing: Keepable, isKept: boolean): Promise<void> =>
  thing.uri.startsWith('spotify:show:') || thing.uri.startsWith('spotify:episode:')
    ? keepPodcast(thing.uri, isKept)
    : thing.uri.startsWith('spotify:playlist:')
      ? keepPlaylist(thing, isKept)
      : keepInSaved(thing, isKept);

async function keepPodcast(uri: string, kept: boolean) {
  function mark(is_saved: boolean) {
    const update = <T extends { uri: string }>(item: T) =>
      item.uri === uri ? { ...item, is_saved } : item;
    for (const { url } of knownAnswers()) {
      if (url.startsWith(PODCASTS_URL)) {
        changeResource(url, isPodcasts, (page) => ({
          ...page,
          shows: page.shows.map(update),
          episodes: page.episodes.map(update),
        }));
      } else if (url.startsWith('/api/search?')) {
        changeResource(url, isSearchResults, (page) =>
          page.podcasts
            ? {
                ...page,
                podcasts: {
                  ...page.podcasts,
                  shows: page.podcasts.shows.map(update),
                  episodes: page.podcasts.episodes.map(update),
                },
              }
            : page,
        );
      }
    }
  }
  mark(kept);
  try {
    await inTurn(() => sendChange('/api/library/keep', { uri, kept }));
  } catch (error) {
    mark(!kept);
    throw error;
  } finally {
    touchResources(PODCASTS_URL);
  }
}

async function keepPlaylist(thing: Keepable, isKept: boolean): Promise<void> {
  const { uri } = thing;
  changeResource(playlistUrl(uri), isPlaylistDetails, (page) => ({ ...page, is_saved: isKept }));
  try {
    await arrange<{ library: Library | null }>(
      '/api/library/keep',
      { uri, kept: isKept },
      ({ library }) => library,
      (library) => {
        if (!isKept) return { ...library, entries: removeEntry(library.entries, uri) };
        if (allPlaylists(library.entries).some((card) => card.uri === uri)) return library;
        const card = thing.playlist ?? plainCard(thing);
        return { ...library, entries: [{ ...card, type: 'playlist' }, ...library.entries] };
      },
    );
  } finally {
    touchResources(playlistUrl(uri));
  }
}

async function keepInSaved(thing: Keepable, isKept: boolean): Promise<void> {
  const { uri } = thing;
  const isArtist = uri.startsWith('spotify:artist:');
  const pageUrl = isArtist ? artistUrl(uri) : albumUrl(uri);
  if (isArtist) {
    changeResource(pageUrl, isArtistDetails, (page) => ({ ...page, is_saved: isKept }));
  } else {
    changeResource(pageUrl, isAlbumDetails, (page) => ({ ...page, is_saved: isKept }));
  }
  changeResource(SAVED_URL, isSaved, (saved) => withThing(saved, thing, isKept));
  try {
    await inTurn(() => sendChange('/api/library/keep', { uri, kept: isKept }));
  } finally {
    touchResources(pageUrl);
    refreshSaved();
  }
}

/** What was saved last comes first. */
function withThing(saved: Saved, thing: Keepable, isKept: boolean): Saved {
  const { uri, name, imageUrl, artists = [] } = thing;
  if (uri.startsWith('spotify:artist:')) {
    const others = saved.artists.filter((card) => card.uri !== uri);
    const card = { uri, name, image_url: imageUrl };
    return { ...saved, artists: isKept ? [card, ...others] : others };
  }
  const others = saved.albums.filter((card) => card.uri !== uri);
  // The rest comes with the next answer.
  const card = {
    uri,
    name,
    kind: 'album' as const,
    artists: [...artists],
    cover_url: imageUrl,
    year: null,
  };
  return { ...saved, albums: isKept ? [card, ...others] : others };
}

/** Says how many were added: songs the playlist has are left out. */
export async function addSongs(uri: string, songs: readonly string[]): Promise<number> {
  try {
    const { added, total_songs } = await inTurn(() =>
      sendChange<{ added: number; total_songs: number }>('/api/playlist/songs/add', { uri, songs }),
    );
    changeLibrary((library) => changePlaylist(library, uri, () => ({ total_songs })));
    noteHeld(songs);
    edits?.postMessage({ playlist: uri, songs });
    return added;
  } finally {
    touchPlaylist(uri);
    touchResources(HOLDING_URL);
    refreshLibrary();
  }
}

/** Takes a song out of a playlist: the row with `rowId`, or every copy of the song without one. */
export async function removeSong(
  uri: string,
  songUri: string,
  rowId: string | null = null,
): Promise<void> {
  try {
    const { total_songs } = await inTurn(() =>
      sendChange<{ total_songs: number }>('/api/playlist/songs/remove', {
        uri,
        song_uri: songUri,
        row_id: rowId,
      }),
    );
    changeLibrary((library) => changePlaylist(library, uri, () => ({ total_songs })));
    edits?.postMessage({ playlist: uri, songs: [songUri] });
  } finally {
    askHeldAgain([songUri]);
    touchPlaylist(uri);
    touchResources(HOLDING_URL);
    refreshLibrary();
  }
}

/** Moves a row of a playlist in front of another one, or to the end. */
export async function moveSong(
  uri: string,
  rowId: string,
  beforeRowId: string | null,
): Promise<void> {
  try {
    await inTurn(() =>
      sendChange('/api/playlist/songs/move', { uri, row_id: rowId, before_row_id: beforeRowId }),
    );
  } finally {
    touchPlaylist(uri);
  }
}

/** Puts all rows of a playlist into another order. */
export async function arrangeSongs(
  uri: string,
  expected: readonly string[],
  rowIds: readonly string[],
): Promise<void> {
  try {
    await inTurn(() => sendChange('/api/playlist/songs/arrange', { uri, expected, row_ids: rowIds }));
  } finally {
    touchPlaylist(uri);
  }
}

/** Makes an empty folder on top of the library, or in front of something. Its id is the answer. */
export async function createFolder(name: string, before: string | null = null): Promise<string> {
  const answer = await arrange<{ id: string; library: Library }>(
    '/api/library/folders/create',
    { name, before },
    ({ library }) => library,
  );
  return answer.id;
}

export const renameFolder = (id: string, name: string): Promise<void> =>
  change('/api/library/folders/rename', { id, name }, (library) => ({
    ...library,
    entries: renameEntry(library.entries, id, name),
  }));

/** What is in the folder stays, where the folder was. */
export const deleteFolder = (id: string): Promise<void> =>
  change('/api/library/folders/delete', { id }, (library) => ({
    ...library,
    entries: removeEntry(library.entries, id),
  }));

/** Puts a playlist or a folder into `folder`, null is the top level, before something or last. */
export const moveEntry = (
  item: string,
  folder: string | null,
  before: string | null,
  unpin = false,
): Promise<void> =>
  change(
    '/api/library/move',
    unpin ? { item, folder, before, unpin: true } : { item, folder, before },
    (library) => ({
      ...library,
      entries: moveInEntries(library.entries, item, folder, before),
      pins: unpin ? library.pins.filter((pin) => pin.uri !== item) : library.pins,
    }),
  );

/** Pins anyone's playlist to the panel on the left. One that is pinned moves in front of `before`. */
export const pinPlaylist = (card: PlaylistCard, before: string | null = null): Promise<void> =>
  change(
    '/api/library/pin',
    { uri: card.uri, before, name: card.name, image_url: card.image_url },
    (library) => ({ ...library, pins: pinCard(library.pins, card, before) }),
  );

export const unpinPlaylist = (uri: string): Promise<void> =>
  change('/api/library/unpin', { uri }, (library) => ({
    ...library,
    pins: library.pins.filter((pin) => pin.uri !== uri),
  }));
