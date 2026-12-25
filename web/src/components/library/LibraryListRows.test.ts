import { expect, it } from 'vitest';
import { entryItems } from './LibraryItems';
import { listRows } from './LibraryListRows';
import type { LibraryEntry, LibraryPlaylist } from '@/types/library';

const list = (uri: string): LibraryPlaylist => ({
  type: 'playlist',
  uri,
  name: uri,
  image_url: null,
  owner: null,
  total_songs: 1,
  is_own: true,
  can_edit: true,
  added_at_ms: null,
});
const folder = (id: string, ...entries: LibraryEntry[]): LibraryEntry => ({
  type: 'folder',
  id,
  name: id,
  entries,
});

const ENTRIES = [list('b'), folder('F', list('d'), folder('G', list('e')), list('b')), list('a')];
const rows = (open: string[], pins: string[] = [], hasLiked = true) =>
  listRows({
    items: entryItems(ENTRIES),
    pins: pins.map(list),
    openFolders: new Set(open),
    hasLiked,
    sort: (items) => [...items].sort((x, y) => x.name.localeCompare(y.name)),
  }).map((row) => {
    const name = 'name' in row.item ? row.item.name : row.item.type;
    return `${'-'.repeat(row.depth)}${name}${row.isPinned ? '*' : ''}`;
  });

it('has Liked Songs and the DJ on top, and folders that open in place', () => {
  expect(rows([])).toEqual(['liked', 'dj', 'a', 'b', 'F']);
  expect(rows(['F'], [], false)).toEqual(['a', 'b', 'F', '-b', '-d', '-G']);
  expect(rows(['F', 'G'], [], false)).toEqual(['a', 'b', 'F', '-b', '-d', '-G', '--e']);
});

it('shows a pinned playlist on top and in its folder, but not twice on the top level', () => {
  expect(rows(['F'], ['x', 'b'])).toEqual(['liked', 'dj', 'x*', 'b*', 'a', 'F', '-b', '-d', '-G']);
});
