import { describe, expect, it } from 'vitest';
import { keepOrder } from './useStableOrder';

describe('keepOrder', () => {
  it('keeps places when the source reorders', () => {
    expect(keepOrder(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['a', 'b', 'c']);
  });

  it('adds newcomers at the end and closes the gap of those who left', () => {
    expect(keepOrder(['a', 'b', 'c'], ['d', 'c', 'a'])).toEqual(['a', 'c', 'd']);
  });

  it('starts with the order it is given', () => {
    expect(keepOrder([], ['b', 'a'])).toEqual(['b', 'a']);
  });
});
