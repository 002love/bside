import { describe, expect, it } from 'vitest';
import { allFolders, entryId, folderOf, moveEntry, pinCard, removeEntry } from './arrange';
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
const draw = (entries: readonly LibraryEntry[]): string =>
  entries
    .map((e) => (e.type === 'folder' ? `${e.id}(${draw(e.entries)})` : entryId(e)))
    .join(' ');

const library = () => [list('a'), folder('F', list('b'), folder('G', list('c'))), list('d')];

describe('arrange', () => {
  it.each([
    ['d', null, 'a', 'd a F(b G(c))'],
    ['a', null, null, 'F(b G(c)) d a'],
    ['a', 'F', 'b', 'F(a b G(c)) d'],
    ['a', 'G', null, 'F(b G(c a)) d'],
    ['c', null, 'F', 'a c F(b G()) d'],
    ['G', null, null, 'a F(b) d G(c)'],
    ['F', null, 'a', 'F(b G(c)) a d'],
    // Not possible, so nothing changes.
    ['F', 'G', null, 'a F(b G(c)) d'],
    ['F', 'F', null, 'a F(b G(c)) d'],
    ['a', null, 'a', 'a F(b G(c)) d'],
    ['a', 'F', 'd', 'a F(b G(c)) d'],
    ['x', null, null, 'a F(b G(c)) d'],
  ])('moves %s into %s before %s', (item, into, before, expected) => {
    expect(draw(moveEntry(library(), item, into, before))).toBe(expected);
  });

  it('keeps what was in a folder that is deleted', () => {
    expect(draw(removeEntry(library(), 'F'))).toBe('a b G(c) d');
    expect(draw(removeEntry(library(), 'c'))).toBe('a F(b G()) d');
  });

  it('knows the folders and what is in them', () => {
    expect(allFolders(library()).map((f) => [f.folder.id, f.parent?.id])).toEqual([
      ['F', undefined],
      ['G', 'F'],
    ]);
    expect(folderOf(library(), 'c')).toBe('G');
    expect(folderOf(library(), 'd')).toBeNull();
    expect(folderOf(library(), 'x')).toBeUndefined();
  });

  it('pins below the others or in front of one', () => {
    const uris = (pins: { uri: string }[]) => pins.map((pin) => pin.uri).join(' ');
    const pins = [list('a'), list('b')];
    expect(uris(pinCard(pins, list('c'), null))).toBe('a b c');
    expect(uris(pinCard(pins, list('b'), 'a'))).toBe('b a');
    expect(uris(pinCard(pins, list('a'), 'a'))).toBe('a b');
    expect(uris(pinCard(pins, list('a'), null))).toBe('b a');
  });
});
