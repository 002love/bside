import { describe, expect, it } from 'vitest';
import type { LibraryItem } from './LibraryItems';
import { inOrder, playedAtOf, readLibraryOrder } from './LibraryOrder';
import type { ContextSummary } from '@/types/api';
import { LIKED_SONGS_URI, type LibraryPlaylist } from '@/types/library';

const thing = (name: string, addedAtMs: number | null = null): LibraryItem => ({
  type: 'thing',
  key: `spotify:playlist:${name}`,
  kind: 'playlist',
  name,
  detail: '',
  imageUrl: null,
  addedAtMs,
  card: null,
});
const folder = (name: string, playlists: [string, number | null][]): LibraryItem => ({
  type: 'folder',
  key: `folder:${name}`,
  name,
  folder: {
    type: 'folder',
    id: name,
    name,
    entries: playlists.map(
      ([id, added_at_ms]) =>
        ({ type: 'playlist', uri: `spotify:playlist:${id}`, added_at_ms }) as LibraryPlaylist,
    ),
  },
});
const context = (uri: string, last_seen_ms: number) =>
  ({ context_uri: uri, last_seen_ms }) as ContextSummary;
const names = (items: LibraryItem[]) => items.map((item) => item.name);

describe('inOrder', () => {
  const items = [
    thing('b', 10),
    folder('Night', [
      ['n1', 5],
      ['n2', 40],
    ]),
    thing('Älbum'),
    thing('a10', 30),
    thing('a2'),
  ];
  const playedAt = playedAtOf(
    [context('spotify:playlist:a10', 3), context('spotify:playlist:n1', 9)],
    null,
  );

  it('puts what was played last first and leaves the rest in their own order', () => {
    expect(names(inOrder(items, 'played', playedAt))).toEqual(['Night', 'a10', 'b', 'Älbum', 'a2']);
  });

  it('counts a folder as added with the last of its playlists', () => {
    expect(names(inOrder(items, 'added', playedAt))).toEqual(['Night', 'a10', 'b', 'Älbum', 'a2']);
  });

  it('has empty folders on top, where a new one is found', () => {
    const withNew = [...items, folder('New', []), folder('Newer', [])];
    expect(names(inOrder(withNew, 'played', playedAt)).slice(0, 2)).toEqual(['New', 'Newer']);
    expect(names(inOrder(withNew, 'added', playedAt))[0]).toBe('New');
    expect(names(inOrder(withNew, 'name', playedAt)).at(-3)).toBe('New');
  });

  it('sorts names like a person would', () => {
    expect(names(inOrder(items, 'name', playedAt))).toEqual(['a2', 'a10', 'Älbum', 'b', 'Night']);
  });

  it('keeps the order of the library, also in the list it was given', () => {
    const given = names(items);
    inOrder(items, 'name', playedAt);
    expect(names(items)).toEqual(given);
    expect(names(inOrder(items, 'own', playedAt))).toEqual(given);
  });
});

describe('playedAtOf', () => {
  it('knows own Liked Songs under the address the library has for them', () => {
    const playedAt = playedAtOf(
      [
        context('spotify:user:me:collection', 7),
        context('spotify:user:maya:collection', 9),
        context('spotify:playlist:a', 4),
        context('spotify:playlist:a', 2),
      ],
      'spotify:user:me',
    );
    expect(playedAt.get(LIKED_SONGS_URI)).toBe(7);
    expect(playedAt.get('spotify:playlist:a')).toBe(4);
  });
});

describe('readLibraryOrder', () => {
  it('falls back to what was played last', () => {
    expect(readLibraryOrder('name')).toBe('name');
    expect(readLibraryOrder('own')).toBe('own');
    // What it was called before folders and their order were bside's own.
    expect(readLibraryOrder('spotify')).toBe('own');
    expect(readLibraryOrder('size')).toBe('played');
    expect(readLibraryOrder(null)).toBe('played');
  });
});
