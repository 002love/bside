import { describe, expect, it } from 'vitest';
import {
  dropEdit,
  finishEdit,
  NO_READINGS,
  putEdit,
  readFirst,
  readPart,
  songsOf,
  type Readings,
} from '@/components/library/songReadings';
import { testSong } from '@/components/library/testSongs';
import type { ListPart, Song } from '@/types/library';

const PART = 200;
const ids = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => String(from + index));
const part = (all: readonly string[], offset: number): ListPart<Song> => ({
  items: all.slice(offset, offset + PART).map((id) => testSong(id)),
  offset,
  total: all.length,
});
const shownIds = (state: Readings) => songsOf(state)!.map((song) => song?.row_id ?? '.');

/** A list of 250 songs with both parts loaded. */
const before = ids(0, 250);
const loaded = (() => {
  const first = readFirst(NO_READINGS, part(before, 0), 0);
  return readPart(first, first.shown!.id, PART, part(before, PART).items);
})();
/** The same after the row 230 went in front of 210. The first part looks as it did. */
const after = [...before.slice(0, 210), '230', ...before.slice(210, 230), ...before.slice(231)];

describe('readings of a long list', () => {
  it('keeps the old list until all parts of the new one are there', () => {
    const gone = before.slice(1);
    const half = readFirst(loaded, part(gone, 0), 1);
    expect(shownIds(half)).toEqual(before);
    const done = readPart(half, half.next!.id, PART, part(gone, PART).items);
    expect(shownIds(done)).toEqual(gone);
    expect(done.next).toBeNull();
  });

  it('does not wait for parts that are no longer there', () => {
    expect(shownIds(readFirst(loaded, part(before.slice(0, 90), 0), 1))).toHaveLength(90);
  });

  it('keeps later parts when only the first one has news, and forgets answers about old lists', () => {
    const again = readFirst(loaded, part(before, 0), 0);
    expect(shownIds(again)).toEqual(before);
    expect(readPart(again, 'another', PART, [])).toBe(again);
  });

  it('shows a change until a list was read that has it', () => {
    let state = putEdit(loaded, 1, { kind: 'move', rowId: '230', beforeRowId: '210' });
    expect(shownIds(state)).toEqual(after);
    state = finishEdit(state, 1, 1);
    expect(shownIds(state)).toEqual(after);
    state = readFirst(state, part(after, 0), 1);
    state = readPart(state, state.next!.id, PART, part(after, PART).items);
    expect(state).toMatchObject({ next: null, edits: [] });
    expect(shownIds(state)).toEqual(after);
  });

  it('does not take over a list while a later change is on its way', () => {
    let state = putEdit(loaded, 1, { kind: 'move', rowId: '230', beforeRowId: '210' });
    state = putEdit(state, 2, { kind: 'remove', songUri: 'spotify:track:5', rowId: '5' });
    state = finishEdit(state, 1, 1);
    state = readFirst(state, part(after, 0), 1);
    state = readPart(state, state.next!.id, PART, part(after, PART).items);
    const both = after.filter((id) => id !== '5');
    expect(shownIds(state)).toEqual(both);
    expect(state.edits).toHaveLength(2);
    state = readFirst(finishEdit(state, 2, 2), part(both, 0), 2);
    state = readPart(state, state.next!.id, PART, part(both, PART).items);
    expect(state.edits).toHaveLength(0);
    expect(shownIds(state)).toEqual(both);
  });

  it('goes back when a change is refused, and keeps the others', () => {
    let state = putEdit(loaded, 1, { kind: 'move', rowId: '230', beforeRowId: '210' });
    state = putEdit(state, 2, { kind: 'move', rowId: '3', beforeRowId: '1' });
    expect(shownIds(dropEdit(state, 1)).slice(0, 5)).toEqual(['0', '3', '1', '2', '4']);
    expect(shownIds(dropEdit(dropEdit(state, 1), 2))).toEqual(before);
  });
});
