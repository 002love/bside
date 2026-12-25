import { describe, expect, it } from 'vitest';
import { gridRows, gridSize } from './LibraryRows';

const upTo = (count: number) => Array.from({ length: count }, (_, index) => index);

describe('gridSize', () => {
  it('fits as many tiles as there is room for and fills the width with them', () => {
    expect(gridSize(1128)).toEqual({ columns: 6, gap: 24, tile: 168 });
    expect(gridSize(342)).toEqual({ columns: 2, gap: 16, tile: 163 });
    expect(gridSize(200).columns).toBe(2);
  });
});

describe('gridRows', () => {
  it('fills row after row', () => {
    expect(gridRows(upTo(7), 3).map((row) => row.items)).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
    expect(gridRows([], 3)).toEqual([]);
  });

  it('leaves room for something wide before the first tile', () => {
    expect(gridRows(upTo(5), 4, { leadColumns: 2 }).map((row) => row.items)).toEqual([
      [0, 1],
      [2, 3, 4],
    ]);
    // On a phone it has the first row for itself, and it is there without any tile.
    expect(gridRows(upTo(2), 2, { leadColumns: 2 }).map((row) => row.items)).toEqual([[], [0, 1]]);
    expect(gridRows([], 2, { leadColumns: 2 })).toHaveLength(1);
  });

  it('stops after the rows that are asked for', () => {
    expect(gridRows(upTo(9), 4, { most: 1 }).map((row) => row.items)).toEqual([[0, 1, 2, 3]]);
  });
});
