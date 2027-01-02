import { describe, expect, it } from 'vitest';
import { isSame, keepSame } from '@/lib/steady';

describe('isSame', () => {
  it('compares what answers of the server are made of', () => {
    const friend = { name: 'maya', songs: ['a', 'b'], at: 5, song: { uri: 'x', cover: null } };
    expect(isSame(friend, structuredClone(friend))).toBe(true);
    expect(isSame([friend], [structuredClone(friend)])).toBe(true);
    expect(isSame(friend, { ...friend, at: 6 })).toBe(false);
    expect(isSame(friend, { ...friend, songs: ['a'] })).toBe(false);
    expect(isSame(friend, { ...friend, songs: ['b', 'a'] })).toBe(false);
    expect(isSame(friend, { ...friend, song: { uri: 'x', cover: 'y' } })).toBe(false);
  });

  it('tells a missing key from one more, nothing from empty, and a list from an object', () => {
    expect(isSame({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(isSame({ a: 1, b: 2 }, { a: 1 })).toBe(false);
    expect(isSame({ a: undefined }, { b: undefined })).toBe(false);
    expect(isSame({}, null)).toBe(false);
    expect(isSame(null, undefined)).toBe(false);
    expect(isSame([], {})).toBe(false);
    expect(isSame(Number.NaN, Number.NaN)).toBe(true);
  });

  it('does not mind the order of the keys', () => {
    expect(isSame({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
  });
});

describe('keepSame', () => {
  const keyOf = (item: { id: string }) => item.id;
  const before = [
    { id: 'maya', song: 1 },
    { id: 'lou', song: 1 },
  ];

  it('gives the list from before if it says the same', () => {
    expect(keepSame(before, structuredClone(before), keyOf)).toBe(before);
    expect(keepSame([], [], keyOf)).toEqual([]);
  });

  it('keeps everybody who did not change, also in another place', () => {
    const next = keepSame(before, [{ id: 'lou', song: 1 }, { id: 'maya', song: 2 }], keyOf);
    expect(next).toEqual([{ id: 'lou', song: 1 }, { id: 'maya', song: 2 }]);
    expect(next[0]).toBe(before[1]);
  });

  it('tells apart lists that only have another order or length', () => {
    expect(keepSame(before, [before[1], before[0]], keyOf)).toEqual([before[1], before[0]]);
    expect(keepSame(before, [before[0]], keyOf)).toEqual([before[0]]);
  });
});
