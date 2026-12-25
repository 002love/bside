import { expect, it } from 'vitest';
import type { ContextSummary } from '@/types/api';
import { DJ_URI, LIKED_SONGS_URI, type Library, type LibraryPlaylist } from '@/types/library';
import { recentThings } from './recentThings';

const ME = 'spotify:user:me';

const context = (uri: string, name: string, last_seen_ms: number): ContextSummary => ({
  user_uri: ME,
  user_name: 'me',
  context_uri: uri,
  context_name: name,
  context_type: 'playlist',
  context_owner: null,
  is_private: false,
  image_url: `https://example.com/${name}.jpg`,
  unique_tracks: 1,
  total_plays: 1,
  first_seen_ms: 0,
  last_seen_ms,
});

const playlist = (id: string, added_at_ms: number): LibraryPlaylist => ({
  type: 'playlist',
  uri: `spotify:playlist:${id}`,
  name: `${id} in the library`,
  image_url: null,
  owner: null,
  total_songs: 12,
  is_own: true,
  can_edit: true,
  added_at_ms,
});

const library: Library = {
  entries: [
    playlist('old', 1),
    { type: 'folder', id: 'f', name: 'Folder', entries: [playlist('new', 9), playlist('played', 5)] },
  ],
  liked_total: 3,
  pins: [],
  is_current: true,
} as Library;

it('starts with what was played last and goes on with what the account keeps', () => {
  const things = recentThings(
    {
      contexts: [
        context('spotify:playlist:played', 'its old name', 50),
        context(`${ME}:collection`, 'Liked Songs', 70),
        context(`${ME}:dj`, 'DJ', 40),
        context('spotify:album:a1', 'An album', 60),
        // Neither has a page, and nobody goes back to a search.
        context('spotify:search:rain', 'Search', 90),
        context('spotify:playlist:nameless', '', 80),
      ],
      library,
      saved: null,
      selfUri: ME,
    },
    10,
  );
  expect(things.map(({ uri, name }) => [uri, name])).toEqual([
    [LIKED_SONGS_URI, 'Liked Songs'],
    ['spotify:album:a1', 'An album'],
    ['spotify:playlist:played', 'played in the library'],
    [DJ_URI, 'DJ'],
    ['spotify:playlist:new', 'new in the library'],
    ['spotify:playlist:old', 'old in the library'],
  ]);
  // Without a picture in the library, the one it was played with has to do.
  expect(things[2].imageUrl).toBe('https://example.com/its old name.jpg');
});

it('has something for somebody who has not played anything yet, and no more than asked for', () => {
  const things = recentThings({ contexts: [], library, saved: null, selfUri: ME }, 2);
  expect(things.map(({ name }) => name)).toEqual(['new in the library', 'played in the library']);
});
