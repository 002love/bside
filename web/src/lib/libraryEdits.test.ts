import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  albumUrl,
  allPlaylists,
  artistUrl,
  isLibrary,
  isSaved,
  LIBRARY_URL,
  playlistUrl,
  SAVED_URL,
} from '@/lib/libraryApi';
import { keepThing } from '@/lib/libraryEdits';
import {
  cachedResource,
  clearResourceCache,
  isResourceFresh,
  putResource,
  type Validator,
} from '@/lib/resourceCache';
import type { Library, LibraryPlaylist, Saved } from '@/types/library';

const list = (id: string): LibraryPlaylist => ({
  type: 'playlist',
  uri: `spotify:playlist:${id}`,
  name: id,
  image_url: null,
  owner: { uri: 'spotify:user:maya', name: 'maya' },
  total_songs: 3,
  is_own: false,
  can_edit: false,
  added_at_ms: null,
});
const LIBRARY: Library = {
  entries: [{ type: 'folder', id: 'F', name: 'F', entries: [list('in')] }],
  liked_total: 1,
  pins: [],
  is_current: true,
};
const SAVED: Saved = {
  albums: [
    { uri: 'spotify:album:old', name: 'old', kind: 'ep', artists: [], cover_url: null, year: 2001 },
  ],
  artists: [{ uri: 'spotify:artist:old', name: 'old', image_url: null }],
};
const page = { uri: '', is_saved: false, people: { friends: [] } };

const anything: Validator<{ is_saved: boolean }> = (value): value is { is_saved: boolean } =>
  Boolean(value);
const isMarked = (url: string) => cachedResource(url, anything)?.is_saved;
const playlists = () =>
  allPlaylists(cachedResource(LIBRARY_URL, isLibrary)!.entries).map(({ name }) => name);
const saved = () => cachedResource(SAVED_URL, isSaved)!;

let sent: unknown[];
/** Lets the server answer the change that waits. */
let answer: (body: unknown, status?: number) => void;

beforeEach(() => {
  clearResourceCache();
  sent = [];
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    sent.push([path, JSON.parse(String(init?.body))]);
    return new Promise<Response>((done) => {
      answer = (body, status = 200) => done(Response.json(body, { status }));
    });
  });
  putResource(LIBRARY_URL, LIBRARY);
  putResource(SAVED_URL, SAVED);
});
afterEach(() => vi.unstubAllGlobals());

/** Until the change has been sent. */
const sending = () => vi.waitFor(() => expect(sent).not.toHaveLength(0));

describe('keeping something in the library', () => {
  it('shows a playlist right away, and then what the server makes of it', async () => {
    const { uri, name } = list('new');
    putResource(playlistUrl(uri), { ...page, uri });
    const done = keepThing({ uri, name, imageUrl: null }, true);
    expect(playlists()).toEqual(['new', 'in']);
    expect(isMarked(playlistUrl(uri))).toBe(true);
    await sending();
    expect(sent).toEqual([['/api/library/keep', { uri, kept: true }]]);
    answer({ library: { ...LIBRARY, entries: [...LIBRARY.entries, list('new')] } });
    await done;
    expect(playlists()).toEqual(['in', 'new']);
  });

  it('takes a playlist out, also from a folder', async () => {
    const { uri, name } = list('in');
    const done = keepThing({ uri, name, imageUrl: null }, false);
    expect(playlists()).toEqual([]);
    await sending();
    answer({ library: { ...LIBRARY, entries: [] } });
    await done;
    expect(playlists()).toEqual([]);
  });

  it('has saved albums and followed artists on top, and once', async () => {
    const album = {
      uri: 'spotify:album:new',
      name: 'new',
      imageUrl: 'new.jpg',
      artists: [{ uri: 'spotify:artist:old', name: 'old' }],
    };
    putResource(albumUrl(album.uri), { ...page, songs: [], more_by_artist: [] });
    const done = keepThing(album, true);
    expect(saved().albums.map(({ name }) => name)).toEqual(['new', 'old']);
    expect(saved().albums[0]).toMatchObject({ cover_url: 'new.jpg', artists: album.artists });
    expect(isMarked(albumUrl(album.uri))).toBe(true);
    await sending();
    answer({ library: null });
    await done;
    // What is not known here comes with the next answer.
    expect(isResourceFresh(SAVED_URL)).toBe(false);

    sent = [];
    const again = keepThing({ uri: 'spotify:artist:old', name: 'old', imageUrl: null }, true);
    expect(saved().artists).toHaveLength(1);
    await sending();
    answer({ library: null });
    await again;
  });

  it('asks for what is true when Spotify refuses it', async () => {
    const uri = 'spotify:artist:old';
    putResource(artistUrl(uri), {
      ...page,
      is_saved: true,
      popular: [],
      related: [],
      albums: { items: [] },
    });
    const done = keepThing({ uri, name: 'old', imageUrl: null }, false);
    expect(saved().artists).toEqual([]);
    expect(isMarked(artistUrl(uri))).toBe(false);
    await sending();
    answer({ code: 'busy' }, 429);
    await expect(done).rejects.toThrow();
    expect(isResourceFresh(SAVED_URL)).toBe(false);
    expect(isResourceFresh(artistUrl(uri))).toBe(false);
  });
});
