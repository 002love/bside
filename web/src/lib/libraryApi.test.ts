import { describe, expect, it } from 'vitest';
import type { LibraryEntry, LibraryPlaylist } from '@/types/library';
import { DJ_URI, LIKED_SONGS_URI } from '@/types/library';
import {
  allPlaylists,
  isArtistDetails,
  libraryErrorOf,
  panelEntries,
  playlistSongsUrl,
  retryAfterOf,
  samePlace,
  searchUrl,
} from './libraryApi';
import { ResourceError } from './resourceCache';

function playlist(name: string, over: Partial<LibraryPlaylist> = {}): LibraryPlaylist {
  return {
    type: 'playlist',
    uri: `spotify:playlist:${name}`,
    name,
    image_url: null,
    owner: null,
    total_songs: 1,
    is_own: true,
    can_edit: true,
    added_at_ms: null,
    ...over,
  };
}

const entries: LibraryEntry[] = [
  playlist('own'),
  playlist('theirs', { is_own: false, can_edit: false }),
  playlist('together', { is_own: false }),
  {
    type: 'folder',
    id: 'f',
    name: 'late night',
    entries: [
      playlist('inside', { is_own: false, can_edit: false }),
      { type: 'folder', id: 'g', name: 'deeper', entries: [playlist('deep')] },
    ],
  },
];

describe('libraryApi', () => {
  it('finds playlists in folders of folders', () => {
    expect(allPlaylists(entries).map((entry) => entry.name)).toEqual([
      'own',
      'theirs',
      'together',
      'inside',
      'deep',
    ]);
  });

  it('shows all library playlists and folders in the panel, without the DJ', () => {
    expect(
      panelEntries([...entries, playlist('DJ', { uri: DJ_URI, is_own: false, can_edit: false })]).map(
        (entry) => entry.name,
      ),
    ).toEqual(['own', 'theirs', 'together', 'late night']);
  });

  it('escapes what goes into an address', () => {
    expect(searchUrl('rock & roll')).toBe('/api/search?q=rock+%26+roll&kind=all&offset=0&limit=10');
    expect(playlistSongsUrl('spotify:playlist:x', 200)).toBe(
      '/api/playlist/songs?uri=spotify%3Aplaylist%3Ax&offset=200&limit=200',
    );
  });

  it('does not take any object for an artist', () => {
    expect(isArtistDetails({ popular: [], related: [] })).toBe(false);
    expect(
      isArtistDetails({
        popular: [],
        related: [],
        albums: { items: [] },
        people: { friends: [], own: null },
      }),
    ).toBe(true);
  });

  it('knows own Liked Songs and the own DJ by the address the player has for them', () => {
    const me = 'spotify:user:robin';
    expect(samePlace(LIKED_SONGS_URI, 'spotify:user:robin:collection', me)).toBe(true);
    expect(samePlace(LIKED_SONGS_URI, 'spotify:user:maya:collection', me)).toBe(false);
    expect(samePlace('spotify:album:1', 'spotify:album:1', null)).toBe(true);
    expect(samePlace(DJ_URI, 'spotify:user:robin:dj', me)).toBe(true);
    expect(samePlace(DJ_URI, 'spotify:user:maya:dj', me)).toBe(false);
  });

  it('says why there is no answer', () => {
    expect(libraryErrorOf(new ResourceError(404, 'not_found'))).toBe('not_found');
    expect(libraryErrorOf(new ResourceError(403, 'dj_unavailable'))).toBe('dj_unavailable');
    expect(libraryErrorOf(new ResourceError(500, 'something_new'))).toBe('spotify_failed');
    expect(libraryErrorOf(new TypeError('Failed to fetch'))).toBe('no_answer');
    expect(retryAfterOf(new ResourceError(429, 'busy', 'Slow down', 8))).toBe(8);
    expect(retryAfterOf(new ResourceError(429, 'busy', 'Slow down'))).toBeUndefined();
    expect(retryAfterOf(new TypeError('Failed to fetch'))).toBeUndefined();
  });
});
