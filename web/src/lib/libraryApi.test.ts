import { describe, expect, it } from 'vitest';
import type { LibraryEntry, LibraryPlaylist } from '@/types/library';
import { allPlaylists, isArtistDetails, panelEntries, playlistSongsUrl, searchUrl } from './libraryApi';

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

  it('keeps playlists of others out of the panel unless they are in a folder', () => {
    expect(panelEntries(entries).map((entry) => entry.name)).toEqual([
      'own',
      'together',
      'late night',
    ]);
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
});
