import { describe, expect, it } from 'vitest';
import { albumDetail, entryItems, folderDetail, foldersAt, playlistDetail } from './LibraryItems';
import type { AlbumCard, LibraryFolder, LibraryPlaylist } from '@/types/library';

const playlist = (id: string, over: Partial<LibraryPlaylist> = {}): LibraryPlaylist => ({
  type: 'playlist',
  uri: `spotify:playlist:${id}`,
  name: id,
  image_url: null,
  owner: { uri: 'spotify:user:maya', name: 'maya' },
  total_songs: 28,
  is_own: true,
  can_edit: true,
  added_at_ms: null,
  ...over,
});
const folder = (id: string, entries: LibraryFolder['entries']): LibraryFolder => ({
  type: 'folder',
  id,
  name: id,
  entries,
});
const album = (over: Partial<AlbumCard> = {}): AlbumCard => ({
  uri: 'spotify:album:1',
  name: 'In Rainbows',
  kind: 'album',
  artists: [{ uri: 'spotify:artist:1', name: 'Radiohead' }],
  cover_url: null,
  year: 2007,
  ...over,
});

describe('the second line of a tile', () => {
  it('counts the songs of own playlists and names the owner of the others', () => {
    expect(playlistDetail(playlist('a'))).toBe('28 songs');
    expect(playlistDetail(playlist('a', { total_songs: 1 }))).toBe('1 song');
    expect(playlistDetail(playlist('a', { is_own: false }))).toBe('by maya');
    expect(playlistDetail(playlist('a', { is_own: false, owner: null }))).toBe('28 songs');
    expect(playlistDetail(playlist('a', { total_songs: null }))).toBe('Playlist');
  });

  it('says that something is an album only among other things', () => {
    expect(albumDetail(album(), { isMixed: true })).toBe('Album, Radiohead');
    expect(albumDetail(album(), { isMixed: false })).toBe('Radiohead');
    expect(albumDetail(album({ kind: 'ep' }), { isMixed: false })).toBe('EP, Radiohead');
    expect(albumDetail(album({ artists: [] }), { isMixed: false })).toBe('Album, 2007');
  });

  it('counts the playlists of a folder with those in the folders inside it', () => {
    expect(folderDetail(folder('f', [playlist('a'), folder('g', [playlist('b')])]))).toBe('2 playlists');
    expect(folderDetail(folder('f', [playlist('a')]))).toBe('1 playlist');
    expect(folderDetail(folder('f', []))).toBe('Empty');
  });
});

describe('foldersAt', () => {
  const inner = folder('inner', [playlist('b')]);
  const outer = folder('outer', [playlist('a'), inner]);
  const entries = [playlist('c'), outer];

  it('walks into folders that are in folders', () => {
    expect(foldersAt(entries, ['outer', 'inner'])).toEqual([outer, inner]);
    expect(foldersAt(entries, [])).toEqual([]);
  });

  it('stops where a folder was deleted or moved away', () => {
    expect(foldersAt(entries, ['outer', 'gone', 'inner'])).toEqual([outer]);
    expect(foldersAt(entries, ['inner'])).toEqual([]);
  });

  it('keeps folders and playlists apart that have the same name', () => {
    const keys = entryItems([playlist('x'), folder('x', [])]).map((item) => item.key);
    expect(new Set(keys).size).toBe(2);
  });
});
