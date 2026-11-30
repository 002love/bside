import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cn,
  downloadTextFile,
  escapeCsvCell,
  formatContextLabel,
  formatDuration,
  formatMinutesTotal,
  formatRelativeTime,
  formatTotalTime,
  isDjContext,
  isInspectableContext,
  isLikedSongsContext,
  isPersonalPrivateContext,
  isSingleTrackContext,
  matchesSelectedUsers,
  spotifyUriToUrl,
} from './utils';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('cn', () => {
  it('joins truthy class names and skips falsy ones', () => {
    expect(cn('a', false, null, undefined, 0, '', 'b')).toBe('a b');
  });

  it('supports clsx object and array syntax', () => {
    expect(cn('base', { active: true, disabled: false }, ['x', ['y']])).toBe('base active x y');
  });

  it('lets later Tailwind utilities win over conflicting earlier ones', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4');
    expect(cn('text-sm text-zinc-400', 'text-lg')).toBe('text-zinc-400 text-lg');
    expect(cn('bg-red-500', { 'bg-blue-500': true })).toBe('bg-blue-500');
  });

  it('returns an empty string for no input', () => {
    expect(cn()).toBe('');
  });
});

describe('formatDuration', () => {
  it.each([null, undefined, -1, -60_000])('returns a placeholder for %s', (input) => {
    expect(formatDuration(input)).toBe('--:--');
  });

  it.each([
    [0, '00:00'],
    [999, '00:00'],
    [SECOND, '00:01'],
    [61 * SECOND, '01:01'],
    [59 * MINUTE + 59 * SECOND, '59:59'],
    [HOUR, '1:00:00'],
    [3 * HOUR + 2 * MINUTE + 5 * SECOND, '3:02:05'],
    [27 * HOUR, '27:00:00'],
  ])('formats %d ms as %s', (input, expected) => {
    expect(formatDuration(input)).toBe(expected);
  });
});

describe('formatTotalTime', () => {
  it.each([null, undefined, 0, -5])('returns 0m for %s', (input) => {
    expect(formatTotalTime(input)).toBe('0m');
  });

  it.each([
    [59 * SECOND, '0m'],
    [MINUTE, '1m'],
    [59 * MINUTE, '59m'],
    [HOUR, '1h 0m'],
    [90 * MINUTE, '1h 30m'],
    [DAY, '1d 0h 0m'],
    [2 * DAY + 3 * HOUR + 4 * MINUTE + 59 * SECOND, '2d 3h 4m'],
  ])('formats %d ms as %s', (input, expected) => {
    expect(formatTotalTime(input)).toBe(expected);
  });
});

describe('formatMinutesTotal', () => {
  it.each([null, undefined, 0, -1])('returns 0 min for %s', (input) => {
    expect(formatMinutesTotal(input)).toBe('0 min');
  });

  it('floors to whole minutes', () => {
    expect(formatMinutesTotal(59 * SECOND)).toBe('0 min');
    expect(formatMinutesTotal(125 * MINUTE + 30 * SECOND)).toBe('125 min');
  });

  it('groups large totals using the runtime locale', () => {
    expect(formatMinutesTotal(1_234_567 * MINUTE)).toBe(`${(1_234_567).toLocaleString()} min`);
  });
});

describe('formatRelativeTime', () => {
  const NOW = Date.UTC(2025, 5, 15, 12, 0, 0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([null, undefined, 0, -1])('returns Never for %s', (input) => {
    expect(formatRelativeTime(input)).toBe('Never');
  });

  it.each([
    [0, 'Just now'],
    [59 * SECOND, 'Just now'],
    [MINUTE, '1m ago'],
    [59 * MINUTE + 59 * SECOND, '59m ago'],
    [HOUR, '1h ago'],
    [23 * HOUR + 59 * MINUTE, '23h ago'],
    [DAY, '1d ago'],
    [29 * DAY, '29d ago'],
  ])('formats %d ms ago as %s', (ago, expected) => {
    expect(formatRelativeTime(NOW - ago)).toBe(expected);
  });

  it('treats future timestamps as just now', () => {
    expect(formatRelativeTime(NOW + HOUR)).toBe('Just now');
  });

  it('switches to an absolute date from 30 days ago', () => {
    const ts = NOW - 30 * DAY;
    expect(formatRelativeTime(ts)).toBe(new Date(ts).toLocaleDateString());
  });
});

describe('spotifyUriToUrl', () => {
  it.each(['track', 'episode', 'album', 'artist', 'playlist', 'show', 'user'])(
    'converts spotify:%s URIs to open.spotify.com links',
    (kind) => {
      expect(spotifyUriToUrl(`spotify:${kind}:abc123`)).toBe(
        `https://open.spotify.com/${kind}/abc123`,
      );
    },
  );

  it('passes https URLs through unchanged', () => {
    const url = 'https://open.spotify.com/track/abc?si=1';
    expect(spotifyUriToUrl(url)).toBe(url);
  });

  it.each([
    null,
    undefined,
    '',
    'spotify:collection',
    'spotify:local:artist:album:title:123',
    'spotify:user:bob:playlist:xyz',
    'spotify:track:',
    'spotify:search:foo',
    'notspotify:track:abc',
    'http://open.spotify.com/track/abc',
  ])('returns null for %j', (input) => {
    expect(spotifyUriToUrl(input)).toBeNull();
  });
});

describe('escapeCsvCell', () => {
  it('leaves plain values untouched', () => {
    expect(escapeCsvCell('')).toBe('');
    expect(escapeCsvCell('Daft Punk')).toBe('Daft Punk');
  });

  it.each([
    ['a,b', '"a,b"'],
    ['line1\nline2', '"line1\nline2"'],
    ['cr\rhere', '"cr\rhere"'],
    ['say "hi"', '"say ""hi"""'],
    ['"', '""""'],
  ])('quotes %j as %j', (input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected);
  });
});

describe('downloadTextFile', () => {
  it('creates, clicks and cleans up a temporary object-URL link', async () => {
    const link = { href: '', download: '', click: vi.fn() };
    const body = { appendChild: vi.fn(), removeChild: vi.fn() };
    vi.stubGlobal('document', {
      body,
      createElement: vi.fn(() => link),
    });
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake-url');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    downloadTextFile('history.csv', 'a,b\n1,2', 'text/csv');

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('text/csv');
    expect(await blob.text()).toBe('a,b\n1,2');
    expect(link.href).toBe('blob:fake-url');
    expect(link.download).toBe('history.csv');
    expect(body.appendChild).toHaveBeenCalledWith(link);
    expect(link.click).toHaveBeenCalledTimes(1);
    expect(body.removeChild).toHaveBeenCalledWith(link);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake-url');
  });
});

describe('formatContextLabel', () => {
  it.each([
    ['liked_songs', 'Liked Songs'],
    ['dj', 'DJ'],
    ['playlist', 'Playlist'],
    ['album', 'Album'],
    ['artist', 'Artist'],
    ['station', 'Radio'],
    ['radio', 'Radio'],
    ['show', 'Podcast'],
    ['track', 'Single track'],
    ['search', 'Search'],
    ['other', 'Direct play'],
  ])('labels %s as %s', (type, label) => {
    expect(formatContextLabel(type)).toBe(label);
  });

  it('matches known types case-insensitively', () => {
    expect(formatContextLabel('PLAYLIST')).toBe('Playlist');
    expect(formatContextLabel('Liked_Songs')).toBe('Liked Songs');
  });

  it.each([null, undefined, ''])('returns Unknown for %j', (input) => {
    expect(formatContextLabel(input)).toBe('Unknown');
  });

  it('humanizes unknown types', () => {
    expect(formatContextLabel('user_collection')).toBe('User collection');
    expect(formatContextLabel('mixtape')).toBe('Mixtape');
  });
});

describe('isLikedSongsContext', () => {
  it.each([
    ['liked_songs', null, null],
    ['  Collection ', null, null],
    [null, 'spotify:collection', null],
    [null, 'spotify:user:bob:collection', null],
    [null, 'spotify:user:bob:collection:tracks', null],
    [null, null, ' Liked Songs '],
  ])('detects type=%j uri=%j name=%j', (type, uri, name) => {
    expect(isLikedSongsContext(type, uri, name)).toBe(true);
  });

  it.each([
    [null, null, null],
    ['playlist', 'spotify:playlist:abc', 'My Liked Songs 2'],
    [null, 'spotify:playlist:collectionfans', null],
  ])('rejects type=%j uri=%j name=%j', (type, uri, name) => {
    expect(isLikedSongsContext(type, uri, name)).toBe(false);
  });
});

describe('isDjContext', () => {
  it.each([
    ['DJ', null, null],
    [null, 'spotify:dj', null],
    [null, 'spotify:user:bob:dj', null],
    [null, 'spotify:dj:session:1', null],
    [null, 'spotify:playlist:37i9dQZF1EYkqdzj48dyYq', null],
    [null, 'https://open.spotify.com/playlist/37i9dQZF1EYkqdzj48dyYq', null],
    [null, null, ' dj '],
  ])('detects type=%j uri=%j name=%j', (type, uri, name) => {
    expect(isDjContext(type, uri, name)).toBe(true);
  });

  it.each([
    [null, null, null],
    ['playlist', 'spotify:playlist:abc', 'DJ Mix'],
    ['artist', 'spotify:artist:djembe', 'Djembe'],
  ])('rejects type=%j uri=%j name=%j', (type, uri, name) => {
    expect(isDjContext(type, uri, name)).toBe(false);
  });
});

describe('isPersonalPrivateContext', () => {
  it('is true for liked songs or DJ and false otherwise', () => {
    expect(isPersonalPrivateContext('liked_songs')).toBe(true);
    expect(isPersonalPrivateContext(null, 'spotify:dj')).toBe(true);
    expect(isPersonalPrivateContext('playlist', 'spotify:playlist:abc', 'Road trip')).toBe(false);
    expect(isPersonalPrivateContext()).toBe(false);
  });
});

describe('isSingleTrackContext', () => {
  it('detects track contexts by type or URI, case-insensitively', () => {
    expect(isSingleTrackContext('track')).toBe(true);
    expect(isSingleTrackContext('TRACK', null)).toBe(true);
    expect(isSingleTrackContext(null, 'spotify:track:abc')).toBe(true);
    expect(isSingleTrackContext(null, 'SPOTIFY:TRACK:ABC')).toBe(true);
  });

  it('rejects everything else', () => {
    expect(isSingleTrackContext()).toBe(false);
    expect(isSingleTrackContext('album', 'spotify:album:abc')).toBe(false);
    expect(isSingleTrackContext('tracklist', 'spotify:playlist:track')).toBe(false);
  });
});

describe('isInspectableContext', () => {
  it('requires a context URI', () => {
    expect(isInspectableContext('playlist', null)).toBe(false);
    expect(isInspectableContext('playlist', '')).toBe(false);
  });

  it('excludes single tracks and searches', () => {
    expect(isInspectableContext('track', 'spotify:track:abc')).toBe(false);
    expect(isInspectableContext(null, 'spotify:track:abc')).toBe(false);
    expect(isInspectableContext('search', 'spotify:playlist:abc')).toBe(false);
    expect(isInspectableContext(null, 'spotify:search:daft+punk')).toBe(false);
  });

  it('allows playlists, albums, artists and unknown context types', () => {
    expect(isInspectableContext('playlist', 'spotify:playlist:abc')).toBe(true);
    expect(isInspectableContext('album', 'spotify:album:abc')).toBe(true);
    expect(isInspectableContext(null, 'spotify:artist:abc')).toBe(true);
  });
});

describe('matchesSelectedUsers', () => {
  it('matches everyone when nothing is selected', () => {
    expect(matchesSelectedUsers([], 'spotify:user:bob', 'Bob')).toBe(true);
    expect(matchesSelectedUsers([], null, null)).toBe(true);
  });

  it('matches by URI or display name, ignoring case and surrounding whitespace', () => {
    expect(matchesSelectedUsers([' SPOTIFY:USER:BOB '], 'spotify:user:bob', null)).toBe(true);
    expect(matchesSelectedUsers(['alice'], 'spotify:user:a1', '  Alice ')).toBe(true);
    expect(matchesSelectedUsers(['x', 'alice'], null, 'ALICE')).toBe(true);
  });

  it('returns false when no selected entry matches', () => {
    expect(matchesSelectedUsers(['carol'], 'spotify:user:bob', 'Bob')).toBe(false);
    expect(matchesSelectedUsers(['bob'], null, null)).toBe(false);
  });

  it('never matches blank selections against blank user fields', () => {
    expect(matchesSelectedUsers(['', '   '], '', '  ')).toBe(false);
  });
});
