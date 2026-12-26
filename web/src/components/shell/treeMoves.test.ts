import { describe, expect, it } from 'vitest';
import type { Library, LibraryEntry, LibraryPlaylist } from '@/types/library';
import { entryId } from '@/lib/arrange';
import { panelRows, type PanelRow } from './leftPanel';
import { arranged, dropAt, moveWithKey, placeText, scrollSpeed, type TreeMove } from './treeMoves';

const list = (name: string, isOwn = true): LibraryPlaylist => ({
  type: 'playlist',
  uri: name,
  name,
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
const library = (entries: LibraryEntry[], pins: LibraryPlaylist[] = []): Library => ({
  entries,
  liked_total: 1,
  pins,
  is_current: true,
});

const draw = (entries: readonly LibraryEntry[]): string =>
  entries.map((e) => (e.type === 'folder' ? `${e.id}(${draw(e.entries)})` : entryId(e))).join(' ');
/** `pin pin | the library`, playlists that the panel leaves out as well. */
const drawAll = ({ pins, entries }: Library): string =>
  `${pins.map((pin) => pin.uri).join(' ')} | ${draw(entries)}`.trim();

const OPEN = new Set(['F', 'G', 'E']);

/** The rows: Liked Songs, DJ, x, a, y, F, b, G, c, z, d, w. Others made x, y, z and w. */
const plain = () =>
  library([
    list('x', false),
    list('a'),
    list('y', false),
    folder('F', list('b'), folder('G', list('c'), list('z', false))),
    list('d'),
    list('w', false),
  ]);
/** The rows: Liked Songs, DJ, p, a, x, y, F, b, G, c, z, d, w. */
const pinned = () => ({ ...plain(), pins: [list('p', false), list('a')] });

const rowOf = (rows: readonly PanelRow[], name: string) => rows.find((row) => row.name === name)!;

interface Over {
  /** How far down on the row, from 0 to 1. */
  part: number;
  /** How many steps to the right. */
  pull?: number;
  open?: ReadonlySet<string>;
}

function dropOn(from: Library, held: string, over: string | null, { part, pull = 0, open = OPEN }: Over) {
  const rows = panelRows(from, open);
  const index = over === null ? rows.length : rows.indexOf(rowOf(rows, over));
  return dropAt(rows, from.entries, rowOf(rows, held), { index, part, pull });
}

function after(from: Library, held: string, over: string | null, pointer: Over): string | null {
  const drop = dropOn(from, held, over, pointer);
  const row = rowOf(panelRows(from, OPEN), held);
  return drop && drawAll(arranged(from, row, drop.move));
}

const UPPER = 0.1;
const LOWER = 0.9;
const MIDDLE = 0.5;

describe('dropAt', () => {
  it.each([
    // In front of what one points at.
    ['d', 'a', UPPER, 0, '| x d a y F(b G(c z)) w'],
    ['d', 'F', UPPER, 0, '| x a y d F(b G(c z)) w'],
    // Behind a row or at the end of the panel.
    ['a', 'd', LOWER, 0, '| x y F(b G(c z)) d a w'],
    ['a', null, 0, 0, '| x y F(b G(c z)) d w a'],
    // Below an open folder is inside of it, on top.
    ['d', 'F', LOWER, 0, '| x a y F(d b G(c z)) w'],
    ['d', 'b', LOWER, 0, '| x a y F(b d G(c z)) w'],
    // The middle of a folder takes it in, at the end.
    ['a', 'F', MIDDLE, 0, '| x y F(b G(c z) a) d w'],
    ['d', 'G', MIDDLE, 0, '| x a y F(b G(c z d)) w'],
    // Folders as well.
    ['G', 'a', UPPER, 0, '| x G(c z) a y F(b) d w'],
    ['F', 'd', LOWER, 0, '| x a y d F(b G(c z)) w'],
  ])('puts %s on %s at %d, %d to the right', (held, over, part, pull, expected) => {
    expect(after(plain(), held, over, { part, pull })).toBe(expected);
  });

  it('goes as deep as the row it points at, and further in or out with a pull to the side', () => {
    const at = (over: string, part: number, pull: number) =>
      dropOn(plain(), 'a', over, { part, pull })?.line?.depth;
    // Behind z, the last one in a folder in a folder.
    expect(at('z', LOWER, 0)).toBe(2);
    expect(at('z', LOWER, -1)).toBe(1);
    expect(at('z', LOWER, -9)).toBe(0);
    expect(at('d', UPPER, 0)).toBe(0);
    expect(at('d', UPPER, 1)).toBe(1);
    expect(at('d', UPPER, 9)).toBe(2);
    // In the middle of a folder there is only one depth.
    expect(at('b', LOWER, -1)).toBe(1);

    expect(after(plain(), 'a', 'z', { part: LOWER, pull: -1 })).toBe('| x y F(b G(c z) a) d w');
    expect(after(plain(), 'a', 'd', { part: UPPER, pull: 1 })).toBe('| x y F(b G(c z) a) d w');
    expect(after(plain(), 'a', 'z', { part: LOWER, pull: -2 })).toBe('| x y F(b G(c z)) a d w');
  });

  it('takes the last one out of its folder with a pull to the left', () => {
    expect(after(plain(), 'z', 'z', { part: MIDDLE, pull: -2 })).toBe('| x a y F(b G(c)) z d w');
    expect(after(plain(), 'G', 'c', { part: MIDDLE, pull: -1 })).toBe('| x a y F(b) G(c z) d w');
    expect(after(plain(), 'd', 'd', { part: MIDDLE, pull: 1 })).toBe('| x a y F(b G(c z) d) w');
  });

  it('does nothing where it stands already', () => {
    for (const [held, over, part] of [
      ['d', 'd', MIDDLE],
      ['y', 'F', UPPER],
      ['b', 'F', LOWER],
      ['b', 'G', UPPER],
      ['z', 'G', MIDDLE],
      ['z', 'c', LOWER],
    ] as const) {
      expect(dropOn(plain(), held, over, { part }), `${held} on ${over}`).toBeNull();
    }
  });

  it('never puts a folder into itself', () => {
    for (const over of ['F', 'b', 'G', 'c', 'z']) {
      for (const part of [UPPER, MIDDLE, LOWER]) {
        expect(dropOn(plain(), 'F', over, { part })).toBeNull();
      }
    }
    expect(dropOn(plain(), 'F', 'd', { part: UPPER, pull: 5 })).toBeNull();
  });

  it('marks the folder that takes it in, or draws a line', () => {
    const closed = new Set<string>();
    const into = dropOn(plain(), 'a', 'F', { part: MIDDLE, open: closed });
    expect(into).toMatchObject({ intoKey: '/F', line: null, move: { folder: 'F', before: null } });
    const below = dropOn(plain(), 'a', 'F', { part: LOWER, open: closed });
    // Rows (closed): Liked Songs, DJ, x, a, y, F, d, w
    expect(below).toMatchObject({ intoKey: null, line: { index: 6, depth: 0 } });
    expect(below?.move).toEqual({ kind: 'move', folder: null, before: 'd' });
    // Rows (open): Liked Songs, DJ, x, a, y, F, b, G, c, z, d, w
    expect(dropOn(plain(), 'a', 'z', { part: LOWER })?.line).toEqual({ index: 10, depth: 2 });
    expect(dropOn(plain(), 'a', 'd', { part: UPPER })?.line).toEqual({ index: 10, depth: 0 });
    expect(dropOn(plain(), 'a', null, { part: 0 })?.line).toEqual({ index: 12, depth: 0 });
  });

  it('fills an open folder that has nothing in it', () => {
    const from = library([list('a'), folder('E'), list('b')]);
    expect(after(from, 'a', 'E', { part: LOWER, pull: 1 })).toBe('| E(a) b');
    expect(after(from, 'a', 'E', { part: LOWER })).toBe('| E() a b');
    expect(after(from, 'b', 'E', { part: MIDDLE })).toBe('| a E(b)');
  });

  it('pins a playlist dropped into the pinned section, and moves to top when no pins exist', () => {
    expect(after(pinned(), 'd', 'p', { part: UPPER })).toMatch(/^d p a \|/);
    expect(after(pinned(), 'd', 'p', { part: LOWER })).toMatch(/^p d a \|/);
    expect(after(pinned(), 'd', 'a', { part: LOWER })).toMatch(/^p a d \|/);
    expect(after(pinned(), 'd', 'Liked Songs', { part: UPPER })).toMatch(/^d p a \|/);
    expect(dropOn(pinned(), 'd', 'a', { part: LOWER })?.line).toEqual({ index: 4, depth: 0 });
    // With no pinned section, dragging past the first row onto DJ moves to top without pinning.
    expect(after(plain(), 'z', 'DJ', { part: LOWER })).toBe('| z x a y F(b G(c)) d w');
    expect(dropOn(plain(), 'x', 'DJ', { part: LOWER })).toBeNull();
  });

  it('puts a folder below the pins', () => {
    expect(after(pinned(), 'G', 'p', { part: UPPER })).toBe('p a | G(c z) x a y F(b) d w');
  });

  it('moves a pin among the pins, even when all rows are pinned', () => {
    expect(after(pinned(), 'a', 'p', { part: UPPER })).toBe('a p | x a y F(b G(c z)) d w');
    expect(after(pinned(), 'p', 'a', { part: LOWER })).toBe('a p | x a y F(b G(c z)) d w');
    expect(dropOn(pinned(), 'p', 'a', { part: UPPER })).toBeNull();
    expect(dropOn(pinned(), 'p', 'DJ', { part: LOWER })).toBeNull();
    expect(dropOn(pinned(), 'a', 'a', { part: LOWER })).toBeNull();

    const allPinned = library([list('a'), list('b')], [list('a'), list('b')]);
    expect(after(allPinned, 'a', null, { part: 0 })).toBe('b a | a b');
    expect(dropOn(allPinned, 'b', null, { part: 0 })).toBeNull();
  });

  it('takes the pin off what is pulled out of the pins or dragged from a folder to top level', () => {
    expect(after(pinned(), 'a', 'd', { part: LOWER })).toBe('p | x y F(b G(c z)) d a w');
    expect(after(pinned(), 'a', 'G', { part: MIDDLE })).toBe('p | x y F(b G(c z a)) d w');
    // Only pinned and not in the library: there is no place for it.
    expect(dropOn(pinned(), 'p', 'd', { part: LOWER })).toBeNull();

    const twice = { ...plain(), pins: [list('b')] };
    expect(after(twice, 'b', 'G', { part: UPPER })).toBe('| x a y F(b G(c z)) d w');
    // A pinned playlist that is already last in a folder can still be dropped onto that folder to unpin it.
    const lastInFolder = { ...plain(), pins: [list('z', false)] };
    expect(after(lastInFolder, 'z', 'G', { part: MIDDLE })).toBe('| x a y F(b G(c z)) d w');
    // Dragging an already-pinned playlist from inside a folder out to top level unpins it so it stays visible.
    const rows = panelRows(twice, OPEN);
    const inFolder = rows.find((r) => !r.isPinned && r.uri === 'b')!;
    const drop = dropAt(rows, twice.entries, inFolder, { index: rows.length, part: 0, pull: 0 });
    expect(drop && drawAll(arranged(twice, inFolder, drop.move))).toBe('| x a y F(G(c z)) d w b');
  });
});

describe('moveWithKey', () => {
  const press = (from: Library, name: string, key: string): string | null => {
    const rows = panelRows(from, OPEN);
    const row = rowOf(rows, name);
    const move: TreeMove | null = moveWithKey(rows, from.entries, row, key);
    return move && drawAll(arranged(from, row, move));
  };

  it.each([
    ['d', 'ArrowUp', '| x a y d F(b G(c z)) w'],
    ['a', 'ArrowDown', '| x y a F(b G(c z)) d w'],
    ['F', 'ArrowDown', '| x a y d F(b G(c z)) w'],
    // Out of the folder at its ends.
    ['b', 'ArrowUp', '| x a y b F(G(c z)) d w'],
    ['z', 'ArrowDown', '| x a y F(b G(c) z) d w'],
    ['c', 'ArrowLeft', '| x a y F(b G(z) c) d w'],
    ['b', 'ArrowLeft', '| x a y F(G(c z)) b d w'],
    // Into the folder right above.
    ['d', 'ArrowRight', '| x a y F(b G(c z) d) w'],
  ])('moves %s with %s', (name, key, expected) => {
    expect(press(plain(), name, key)).toBe(expected);
  });

  it('stops where there is nowhere to go', () => {
    expect(press(plain(), 'x', 'ArrowUp')).toBeNull();
    expect(press(plain(), 'w', 'ArrowDown')).toBeNull();
    expect(press(plain(), 'a', 'ArrowLeft')).toBeNull();
    expect(press(plain(), 'G', 'ArrowRight')).toBeNull();
    expect(press(plain(), 'DJ', 'ArrowDown')).toBeNull();
    expect(press(plain(), 'a', 'Home')).toBeNull();
  });

  it('moves pins among themselves', () => {
    expect(press(pinned(), 'p', 'ArrowDown')).toMatch(/^a p \|/);
    expect(press(pinned(), 'a', 'ArrowUp')).toMatch(/^a p \|/);
    expect(press(pinned(), 'p', 'ArrowUp')).toBeNull();
    expect(press(pinned(), 'a', 'ArrowDown')).toBeNull();
    expect(press(pinned(), 'a', 'ArrowRight')).toBeNull();
  });
});

describe('placeText', () => {
  it('says where something stands now, as far as one can see it', () => {
    const say = (from: Library, name: string) => {
      const rows = panelRows(from, OPEN);
      return placeText(rows, rowOf(rows, name));
    };
    expect(say(plain(), 'd')).toBe('d is 5 of 6');
    expect(say(plain(), 'z')).toBe('z is 2 of 2 in G');
    expect(say(pinned(), 'a')).toBe('a is 2 of 2 pinned');
  });
});

describe('scrollSpeed', () => {
  it('scrolls faster the nearer the pointer is to an edge', () => {
    expect(scrollSpeed(300, 0, 600)).toBe(0);
    expect(scrollSpeed(30, 0, 600)).toBeLessThan(0);
    expect(scrollSpeed(5, 0, 600)).toBeLessThan(scrollSpeed(30, 0, 600));
    expect(scrollSpeed(595, 0, 600)).toBe(-scrollSpeed(5, 0, 600));
    expect(scrollSpeed(-500, 0, 600)).toBe(scrollSpeed(0, 0, 600));
  });
});
