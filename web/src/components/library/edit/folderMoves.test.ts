import { describe, expect, it } from 'vitest';
import type { Library, LibraryEntry, LibraryPlaylist } from '@/types/library';
import { folderChoices, isLeftOut } from './folderMoves';

const list = (uri: string, isOwn = true): LibraryPlaylist => ({
  type: 'playlist',
  uri,
  name: uri,
  image_url: null,
  owner: null,
  total_songs: 1,
  is_own: isOwn,
  can_edit: isOwn,
  added_at_ms: null,
});
const folder = (id: string, ...entries: LibraryEntry[]): LibraryEntry => ({
  type: 'folder',
  id,
  name: id,
  entries,
});
const ENTRIES = [
  list('a'),
  folder('F', list('b'), folder('G', list('theirs', false))),
  folder('H'),
];

describe('folderChoices', () => {
  const brief = (item: string) =>
    folderChoices(ENTRIES, item).map(
      ({ id, name, depth, isHere }) => `${'  '.repeat(depth)}${id === null ? `(${name})` : name}${isHere ? ' *' : ''}`,
    );

  it('has every folder as in the tree and a way out of all of them', () => {
    expect(brief('theirs')).toEqual(['(No folder)', 'F', '  G *', 'H']);
    expect(brief('a')).toEqual(['(No folder) *', 'F', '  G', 'H']);
  });

  it('leaves out a folder and what is in it for the folder itself', () => {
    expect(brief('F')).toEqual(['(No folder) *', 'H']);
    expect(brief('G')).toEqual(['(No folder)', 'F *', 'H']);
  });
});

describe('isLeftOut', () => {
  it('returns false for kept playlists now that the panel shows all playlists', () => {
    const library: Library = { entries: ENTRIES, liked_total: 0, pins: [], is_current: true };
    expect(isLeftOut(library, 'theirs', null)).toBe(false);
    expect(isLeftOut(library, 'theirs', 'F')).toBe(false);
    expect(isLeftOut(library, 'b', null)).toBe(false);
    expect(isLeftOut(library, 'G', null)).toBe(false);
    expect(isLeftOut({ ...library, pins: [list('theirs', false)] }, 'theirs', null)).toBe(false);
  });
});
