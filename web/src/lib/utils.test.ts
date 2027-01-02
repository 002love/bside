import { describe, expect, it } from 'vitest';
import {
  describePeople,
  escapeCsvCell,
  formatRelativeTime,
  isDjVoiceClip,
  isPersonalPrivateContext,
  matchesSelectedUsers,
} from './utils';

describe('escapeCsvCell', () => {
  it.each([
    ['Daft Punk', 'Daft Punk'],
    ['a,b', '"a,b"'],
    ['line1\nline2', '"line1\nline2"'],
    ['say "hi"', '"say ""hi"""'],
  ])('writes %j as %j', (input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected);
  });
});

describe('isPersonalPrivateContext', () => {
  it('recognizes Liked Songs and the DJ in every form Spotify sends', () => {
    for (const [type, uri, name] of [
      ['liked_songs', null, null],
      [null, 'spotify:collection', null],
      [null, 'spotify:user:bob:collection', null],
      [null, 'spotify:user:bob:collection:tracks', null],
      [null, null, ' Liked Songs '],
      ['DJ', null, null],
      [null, 'spotify:user:bob:dj', null],
      [null, 'spotify:playlist:37i9dQZF1EYkqdzj48dyYq', null],
    ]) {
      expect(isPersonalPrivateContext(type, uri, name), `${type} ${uri} ${name}`).toBe(true);
    }
  });

  it('leaves ordinary playlists with similar names alone', () => {
    expect(isPersonalPrivateContext('playlist', 'spotify:playlist:abc', 'My Liked Songs 2')).toBe(false);
    expect(isPersonalPrivateContext('playlist', 'spotify:playlist:abc', 'DJ Mix')).toBe(false);
    expect(isPersonalPrivateContext(null, 'spotify:playlist:collectionfans')).toBe(false);
  });
});

describe('isDjVoiceClip', () => {
  it('identifies Spotify DJ voice clip URIs', () => {
    expect(isDjVoiceClip('spotify:media:0000000000000000000000')).toBe(true);
    expect(isDjVoiceClip(' SPOTIFY:MEDIA:4WF ')).toBe(true);
    expect(isDjVoiceClip('spotify:track:abc')).toBe(false);
    expect(isDjVoiceClip(null)).toBe(false);
  });
});

describe('matchesSelectedUsers', () => {
  it('matches by URI or display name, and everyone when nothing is selected', () => {
    expect(matchesSelectedUsers([], 'spotify:user:bob', 'Bob')).toBe(true);
    expect(matchesSelectedUsers([' SPOTIFY:USER:BOB '], 'spotify:user:bob', null)).toBe(true);
    expect(matchesSelectedUsers(['x', 'alice'], 'spotify:user:a1', '  Alice ')).toBe(true);
    expect(matchesSelectedUsers(['carol'], 'spotify:user:bob', 'Bob')).toBe(false);
    expect(matchesSelectedUsers(['', '   '], '', '  ')).toBe(false);
  });
});

describe('describePeople', () => {
  it.each([
    [[], 'Everyone'],
    [['Anna'], 'Anna'],
    [['Anna', 'Boris'], 'Anna and Boris'],
    [['Anna', 'Boris', 'Clara'], '3 people'],
  ])('describes %j as %j', (names, expected) => {
    expect(describePeople(names)).toBe(expected);
  });
});

describe('formatRelativeTime', () => {
  it('formats old timestamps identically to Date#toLocaleDateString', () => {
    const oldMs = new Date(2020, 4, 15, 12, 30, 0).getTime();
    expect(formatRelativeTime(oldMs)).toBe(new Date(oldMs).toLocaleDateString());
    expect(formatRelativeTime(null)).toBe('Never');
  });
});
