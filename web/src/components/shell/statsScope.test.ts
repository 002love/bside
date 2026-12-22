import { describe, expect, it } from 'vitest';
import { scopeFromUsers, scopeUsers } from './statsScope';

const ME = 'spotify:user:me';
const ANNA = 'spotify:user:anna';
const BORIS = 'spotify:user:boris';

describe('scopeUsers', () => {
  it('limits the numbers to you, to nobody in particular, or to the people picked', () => {
    expect(scopeUsers('me', ME)).toEqual([ME]);
    expect(scopeUsers('everyone', ME)).toEqual([]);
    expect(scopeUsers([ANNA, BORIS], ME)).toEqual([ANNA, BORIS]);
  });

  it('shows everyone while it is not known who you are', () => {
    expect(scopeUsers('me', null)).toEqual([]);
  });
});

describe('scopeFromUsers', () => {
  it('turns an empty pick into everyone and a pick of only you into you', () => {
    expect(scopeFromUsers([], ME)).toBe('everyone');
    expect(scopeFromUsers([ME], ME)).toBe('me');
  });

  it('keeps any other pick as it is', () => {
    expect(scopeFromUsers([ANNA], ME)).toEqual([ANNA]);
    expect(scopeFromUsers([ME, ANNA], ME)).toEqual([ME, ANNA]);
    expect(scopeFromUsers([ANNA], null)).toEqual([ANNA]);
  });
});
