import { beforeEach, expect, it } from 'vitest';
import {
  clearGlimpses,
  glimpseAlbum,
  glimpseOf,
  glimpsePlaylist,
  isInSaved,
  noteGlimpse,
} from '@/components/library/glimpse';
import { LIBRARY_URL, SAVED_URL } from '@/lib/libraryApi';
import { plainCard } from '@/lib/libraryEdits';
import { clearResourceCache, putResource } from '@/lib/resourceCache';
import { LIKED_SONGS_URI, type Library, type Saved } from '@/types/library';

const ID = '4uLU6hMCjMI75M1A2tKUQC';
const ALBUM = `spotify:album:${ID}`;
const ARTIST = `spotify:artist:${ID}`;
const PLAYLIST = `spotify:playlist:${ID}`;

beforeEach(() => {
  clearResourceCache();
  clearGlimpses();
});

it('keeps the picture and the makers when another link only says the name', () => {
  const artists = [{ uri: ARTIST, name: 'Daft Punk' }];
  noteGlimpse(ALBUM, { name: 'Discovery', imageUrl: 'cover', artists });
  noteGlimpse(ALBUM, { name: 'Discovery (Deluxe)' });
  expect(glimpseOf(ALBUM)).toEqual({ name: 'Discovery (Deluxe)', imageUrl: 'cover', artists });
  expect(glimpseAlbum(ALBUM)).toMatchObject({ uri: ALBUM, cover_url: 'cover', artists, songs: [] });
});

it('keeps the name and picture from a social link until the account changes', () => {
  const uri = 'spotify:user:123';
  noteGlimpse(uri, { name: 'kiki', imageUrl: 'portrait' });
  expect(glimpseOf(uri)).toMatchObject({ name: 'kiki', imageUrl: 'portrait' });
  expect(glimpseOf('spotify:user:1234')).toBeNull();
  clearGlimpses();
  expect(glimpseOf(uri)).toBeNull();
});

it('ignores unnamed links, unsupported addresses and radio', () => {
  noteGlimpse('spotify:user:kiki:other', { name: 'kiki' });
  noteGlimpse(`spotify:station:track:${ID}`, { name: 'Radio' });
  noteGlimpse(ALBUM, { name: '' });
  for (const uri of ['spotify:user:kiki:other', `spotify:station:track:${ID}`, ALBUM, PLAYLIST]) {
    expect(glimpseOf(uri)).toBeNull();
  }
});

it('believes the library more than a link', () => {
  const card = { ...plainCard({ uri: PLAYLIST, name: 'New name', imageUrl: 'new' }), is_own: true };
  const library: Library = {
    entries: [{ type: 'folder', id: 'f', name: 'F', entries: [{ ...card, type: 'playlist' }] }],
    liked_total: 214,
    pins: [],
    is_current: true,
  };
  putResource(LIBRARY_URL, library);
  noteGlimpse(PLAYLIST, { name: 'Old name', imageUrl: 'old' });
  expect(glimpseOf(PLAYLIST)).toEqual({ name: 'New name', imageUrl: 'new' });
  expect(glimpsePlaylist(PLAYLIST)).toMatchObject({ name: 'New name', is_own: true });
  expect(glimpsePlaylist(LIKED_SONGS_URI)).toMatchObject({ name: 'Liked Songs', total_songs: 214 });
});

it('knows whether an album is kept only once the list is there', () => {
  expect(isInSaved(ALBUM)).toBeUndefined();
  const saved: Saved = { albums: [], artists: [{ uri: ARTIST, name: 'Daft Punk', image_url: 'photo' }] };
  putResource(SAVED_URL, saved);
  expect(isInSaved(ALBUM)).toBe(false);
  expect(isInSaved(ARTIST)).toBe(true);
  expect(glimpseOf(ARTIST)).toEqual({ name: 'Daft Punk', imageUrl: 'photo' });
});

it('forgets the oldest links', () => {
  const at = (n: number) => `spotify:album:${String(n).padStart(22, '0')}`;
  for (let n = 0; n < 61; n += 1) noteGlimpse(at(n), { name: `Album ${n}` });
  expect(glimpseOf(at(0))).toBeNull();
  expect(glimpseOf(at(1))).not.toBeNull();
});
