import { describe, expect, it } from 'vitest';
import {
  findFriendPair,
  findUsualHours,
  formatListeningTime,
  formatNameList,
  formatPeriod,
  formatUsualHours,
  isUsualHour,
  playedFrom,
  showsPrivateLock,
  trackProgress,
} from './friendStats';
import type { FriendPairOverlap } from '@/types/api';

function hours(plays: Record<number, number>): number[] {
  return Array.from({ length: 24 }, (_, hour) => plays[hour] ?? 0);
}

describe('findUsualHours', () => {
  it('finds the shortest stretch with half of the plays', () => {
    const usual = findUsualHours(hours({ 8: 2, 19: 10, 20: 12, 21: 9, 13: 4 }));
    expect(usual).toEqual({ start: 19, end: 21, hours: 2 });
  });

  it('crosses midnight', () => {
    const usual = findUsualHours(hours({ 23: 12, 0: 10, 1: 4, 12: 6 }));
    expect(usual).toEqual({ start: 23, end: 1, hours: 2 });
    expect([22, 23, 0, 1].map((hour) => isUsualHour(usual, hour))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it('says nothing about a handful of plays, an even spread or no data', () => {
    expect(findUsualHours(hours({ 9: 7 }))).toBeNull();
    expect(findUsualHours(Array.from({ length: 24 }, () => 5))).toBeNull();
    expect(findUsualHours(hours({}))).toBeNull();
    expect(findUsualHours([])).toBeNull();
    expect(isUsualHour(null, 9)).toBe(false);
  });
});

describe('formatting', () => {
  it('words the usual hours', () => {
    expect(formatUsualHours({ start: 19, end: 0, hours: 5 })).toBe('between 19:00 and midnight');
    expect(formatUsualHours({ start: 9, end: 14, hours: 5 })).toBe('between 09:00 and 14:00');
  });

  it('rounds listening time', () => {
    expect(formatListeningTime(60_000)).toBe('1 minute');
    expect(formatListeningTime(42 * 60_000)).toBe('42 minutes');
    expect(formatListeningTime(60 * 60_000)).toBe('1 hour');
    expect(formatListeningTime(6.4 * 3_600_000)).toBe('6.5 hours');
    expect(formatListeningTime(35.2 * 3_600_000)).toBe('35 hours');
  });

  it('names the period', () => {
    expect(formatPeriod(1)).toBe('in the last day');
    expect(formatPeriod(30)).toBe('in the last 30 days');
    expect(formatPeriod(null)).toBe('so far');
    expect(formatPeriod(null, Date.UTC(2026, 2, 14, 12))).toMatch(/^since .*2026/);
  });

  it('joins names', () => {
    expect(formatNameList([])).toBe('');
    expect(formatNameList(['A'])).toBe('A');
    expect(formatNameList(['A', 'B'])).toBe('A and B');
    expect(formatNameList(['A', 'B', 'C'])).toBe('A, B and C');
  });
});

describe('trackProgress', () => {
  it('stays within the track', () => {
    expect(trackProgress(1_000, 4_000, 2_000)).toEqual({ elapsedMs: 1_000, percent: 25 });
    expect(trackProgress(1_000, 4_000, 90_000)).toEqual({ elapsedMs: 4_000, percent: 100 });
    // A clock that runs behind the server's
    expect(trackProgress(1_000, 4_000, 0)).toEqual({ elapsedMs: 0, percent: 0 });
  });

  it('is unknown without a duration', () => {
    expect(trackProgress(0, null, 5)).toBeNull();
    expect(trackProgress(0, 0, 5)).toBeNull();
  });
});

describe('contexts', () => {
  it('names where a track was played from', () => {
    expect(playedFrom({ type: 'playlist', uri: 'spotify:playlist:1', name: 'Rainy' })).toBe('Rainy');
    expect(playedFrom({ type: 'playlist', uri: 'spotify:playlist:1', isPrivate: true })).toBe(
      'Private playlist',
    );
    expect(playedFrom({ type: 'other' })).toBeNull();
    expect(playedFrom({})).toBeNull();
  });

  it('locks private playlists but not Liked Songs or DJ', () => {
    expect(showsPrivateLock(true, 'playlist')).toBe(true);
    expect(showsPrivateLock(true, 'liked_songs')).toBe(false);
    expect(showsPrivateLock(true, 'dj')).toBe(false);
    expect(showsPrivateLock(false, 'playlist')).toBe(false);
  });
});

describe('findFriendPair', () => {
  const pair = (friend_a: string, friend_b: string) =>
    ({ friend_a, friend_b }) as unknown as FriendPairOverlap;
  const me = { uri: 'spotify:user:me', names: ['robin'] };
  const mira = { uri: 'spotify:user:mira', names: ['mira'] };

  it('knows which side is you', () => {
    expect(findFriendPair([pair('mira', 'robin')], me, mira)?.selfSide).toBe('b');
    expect(findFriendPair([pair('Robin', 'mira')], me, mira)?.selfSide).toBe('a');
  });

  it('skips pairs with other people that the user filter let through', () => {
    const wanted = pair('mira', 'robin');
    const pairs = [pair('mira', 'miranda'), pair('miranda', 'robin'), wanted];
    expect(findFriendPair(pairs, me, mira)?.pair).toBe(wanted);
    expect(findFriendPair(pairs.slice(0, 2), me, mira)).toBeNull();
  });

  it('settles two people with the same name by URI, like the server does', () => {
    const twin = { uri: 'spotify:user:aaa', names: ['robin'] };
    expect(findFriendPair([pair('robin', 'robin')], me, twin)?.selfSide).toBe('b');
  });

  it('trusts account IDs when names change or coincide', () => {
    const ours = { ...pair('old', 'old'), friend_a_uri: mira.uri, friend_b_uri: me.uri };
    const other = { ...pair('mira', 'robin'), friend_a_uri: 'spotify:user:other', friend_b_uri: me.uri };
    expect(findFriendPair([other, ours], me, mira)).toEqual({ pair: ours, selfSide: 'b' });
    expect(findFriendPair([other], me, mira)).toBeNull();
  });

  it('accepts a lone pair when one side was renamed', () => {
    expect(findFriendPair([pair('mira (old)', 'robin')], me, mira)?.selfSide).toBe('b');
    expect(findFriendPair([pair('kim', 'lee')], me, mira)).toBeNull();
    expect(findFriendPair([], me, mira)).toBeNull();
  });
});
