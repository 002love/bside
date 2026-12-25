import { describe, expect, it } from 'vitest';
import {
  foldersWith,
  foundRows,
  noteHeight,
  pickerRows,
  rowsAtMost,
  type PickerRow,
} from '@/components/library/edit/pickerRows';
import { LIKED_SONGS_URI, type LibraryEntry, type LibraryPlaylist } from '@/types/library';

const list = (name: string, more: Partial<LibraryPlaylist> = {}): LibraryPlaylist => ({
  type: 'playlist',
  uri: `spotify:playlist:${name}`,
  name,
  image_url: null,
  owner: null,
  total_songs: 1,
  is_own: true,
  can_edit: true,
  added_at_ms: null,
  ...more,
});
const folder = (id: string, ...entries: LibraryEntry[]): LibraryEntry => ({
  type: 'folder',
  id,
  name: `${id} folder`,
  entries,
});
const theirs = (name: string) => list(name, { is_own: false, can_edit: false });

const LIBRARY: LibraryEntry[] = [
  folder('night', list('3am drive'), theirs('brat'), folder('deep', list('walk home'))),
  folder('others', theirs('warehouse')),
  list('golden hour'),
  theirs('vinyl'),
  list('shared', { is_own: false }),
];
const line = (row: PickerRow) => `${'  '.repeat(row.depth)}${row.name}`;

describe('pickerRows', () => {
  it('has Liked Songs and what the account may change, in the order of the library', () => {
    const rows = pickerRows(LIBRARY, new Set(['night', 'deep']));
    expect(rows.map(line)).toEqual([
      'Liked Songs',
      'night folder',
      '  3am drive',
      '  deep folder',
      '    walk home',
      'golden hour',
      'shared',
    ]);
    expect(rows[0].uri).toBe(LIKED_SONGS_URI);
    expect(rows[1]).toMatchObject({ kind: 'folder-open', folderId: 'night', uri: null });
  });

  it('leaves out what is in a closed folder', () => {
    const rows = pickerRows(LIBRARY, new Set(['deep']));
    expect(rows.map(line)).toEqual(['Liked Songs', 'night folder', 'golden hour', 'shared']);
    expect(rows[1].kind).toBe('folder');
  });

  it('gives a playlist that is there twice two keys', () => {
    const rows = pickerRows([folder('a', list('x')), list('x')], new Set(['a']));
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });
});

describe('foundRows', () => {
  it('shows matches as a flat list with their folder', () => {
    const rows = foundRows(LIBRARY, 'H');
    expect(rows.map((row) => [row.name, row.depth, row.detail])).toEqual([
      ['walk home', 0, 'deep folder'],
      ['golden hour', 0, null],
      ['shared', 0, null],
    ]);
  });

  it('finds Liked Songs, and names without their accents', () => {
    expect(foundRows(LIBRARY, ' liked ').map((row) => row.name)).toEqual(['Liked Songs']);
    expect(foundRows([list('Café del Mar')], 'cafe').map((row) => row.name)).toEqual([
      'Café del Mar',
    ]);
  });
});

it('finds every folder around the playlists that have the song', () => {
  const has = (uri: string) => uri === 'spotify:playlist:walk home';
  expect(foldersWith(LIBRARY, has)).toEqual(['night', 'deep']);
  expect(foldersWith(LIBRARY, (uri) => uri === 'spotify:playlist:golden hour')).toEqual([]);
});

it('counts the rows there are with every folder open', () => {
  expect(rowsAtMost(LIBRARY)).toBe(7);
});

it('gives a note as many lines as its words need', () => {
  expect(noteHeight(null)).toBe(0);
  expect(noteHeight('Spotify does not let you change this.')).toBeLessThan(
    noteHeight('Spotify changed something. A new version of bside will fix this.'),
  );
});
