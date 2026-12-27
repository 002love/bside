import { describe, expect, it } from 'vitest';
import { applyEdit, landing } from '@/components/library/songEdits';
import { testSong } from '@/components/library/testSongs';
import type { Song } from '@/types/library';

/** `a b` for two rows, `.` for one that is not loaded. */
const list = (text: string) => text.split(' ').map((id) => (id === '.' ? null : testSong(id)));
const text = (songs: readonly (Song | null)[]) => songs.map((song) => song?.row_id ?? '.').join(' ');
const move = (songs: string, rowId: string, beforeRowId: string | null) =>
  text(applyEdit(list(songs), { kind: 'move', rowId, beforeRowId }));

describe('applyEdit', () => {
  it('moves a row in front of another one or to the end, past rows that are not loaded', () => {
    expect(move('a b c d', 'a', 'd')).toBe('b c a d');
    expect(move('a b c d', 'd', 'b')).toBe('a d b c');
    expect(move('a b . .', 'a', null)).toBe('b . . a');
  });

  it('leaves a list alone that has the change already, or does not know the rows', () => {
    expect(move('b c a d', 'a', 'd')).toBe('b c a d');
    expect(move('a b c', 'a', 'x')).toBe('a b c');
    expect(move('a b c', 'x', 'a')).toBe('a b c');
    expect(move('a b c', 'b', 'b')).toBe('a b c');
  });

  it('puts all rows into an order, and new ones behind them', () => {
    const arranged = applyEdit(list('a new b c'), { kind: 'arrange', rowIds: ['c', 'gone', 'a', 'b'] });
    expect(text(arranged)).toBe('c a b new');
  });

  it('takes out one copy of a song, or all of them if the row has no id', () => {
    const uri = 'spotify:track:twice';
    const songs = [testSong('a', { uri }), null, testSong('b'), testSong('c', { uri })];
    const remove = (rowId: string | null) =>
      text(applyEdit(songs, { kind: 'remove', songUri: uri, rowId }));
    expect(remove('c')).toBe('a . b');
    expect(remove(null)).toBe('. b');
  });
});

describe('landing', () => {
  const at = (songs: string, rowId: string, gap: number) => landing(list(songs), rowId, gap);

  it('names the row that comes after it', () => {
    expect(at('a b c d', 'a', 2)).toEqual({ before: 'c' });
    expect(at('a b c d', 'c', 0)).toEqual({ before: 'a' });
    expect(at('a b c d', 'a', 4)).toEqual({ before: null });
  });

  it('is nowhere if the row would stay, or if the next one is not loaded', () => {
    expect([at('a b c', 'b', 1), at('a b c', 'b', 2)]).toEqual([null, null]);
    expect([at('a b c', 'a', -1), at('a b c', 'c', 4)]).toEqual([null, null]);
    expect(at('a b . .', 'a', 3)).toBeNull();
    expect(at('a b . .', 'a', 4)).toEqual({ before: null });
  });
});
