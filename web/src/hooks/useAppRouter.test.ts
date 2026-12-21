import { describe, expect, it } from 'vitest';
import {
  buildUrl,
  extractGuestPartyCode,
  normalizePathname,
  parseLocation,
  type AppRouteState,
  type NavKey,
} from './useAppRouter';

const ALL_TABS: NavKey[] = [
  'live',
  'listen-along',
  'party',
  'overview',
  'history',
  'playlists',
  'overlap',
  'profiles',
];

function route(
  activeTab: NavKey,
  focusedContextUri: string | null = null,
  focusedFriendUri: string | null = null,
): AppRouteState {
  return { activeTab, focusedContextUri, focusedFriendUri };
}

/** Split a URL produced by buildUrl back into the pieces parseLocation takes. */
function splitUrl(url: string): [pathname: string, search: string] {
  const parsed = new URL(url, 'http://localhost');
  return [parsed.pathname, parsed.search];
}

describe('normalizePathname', () => {
  it.each([
    ['', '/'],
    ['/', '/'],
    ['///', '/'],
    ['/live', '/live'],
    ['/live/', '/live'],
    ['/friends//', '/friends'],
    ['/Listen-Along', '/listen-along'],
    ['/PLAYLISTS/', '/playlists'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(normalizePathname(input)).toBe(expected);
  });
});

describe('parseLocation', () => {
  it.each<[string, NavKey]>([
    ['/', 'live'],
    ['/live', 'live'],
    ['/listen-along', 'listen-along'],
    ['/party', 'party'],
    ['/overview', 'overview'],
    ['/history', 'history'],
    ['/playlists', 'playlists'],
    ['/overlap', 'overlap'],
    ['/friends', 'profiles'],
    ['/profiles', 'profiles'],
  ])('maps %s to the %s tab', (pathname, tab) => {
    expect(parseLocation(pathname, '')).toEqual(route(tab));
  });

  it('ignores case and trailing slashes', () => {
    expect(parseLocation('/History/', '').activeTab).toBe('history');
    expect(parseLocation('/FRIENDS//', '').activeTab).toBe('profiles');
  });

  it('falls back to live for unknown or nested paths', () => {
    expect(parseLocation('/does-not-exist', '').activeTab).toBe('live');
    expect(parseLocation('/playlists/extra', '?context=x')).toEqual(route('live'));
    expect(parseLocation('/api/player', '').activeTab).toBe('live');
  });

  it('reads the focused playlist context on the playlists tab', () => {
    expect(parseLocation('/playlists', '?context=spotify%3Aplaylist%3Aabc')).toEqual(
      route('playlists', 'spotify:playlist:abc'),
    );
    // Unencoded values and a missing leading "?" are accepted too.
    expect(parseLocation('/playlists', 'context=spotify:album:xyz').focusedContextUri).toBe(
      'spotify:album:xyz',
    );
  });

  it('reads the focused friend on the friends tab (and its /profiles alias)', () => {
    expect(parseLocation('/friends', '?friend=spotify%3Auser%3Abob')).toEqual(
      route('profiles', null, 'spotify:user:bob'),
    );
    expect(parseLocation('/profiles', '?friend=alice').focusedFriendUri).toBe('alice');
  });

  it('only honours query params that belong to the active tab', () => {
    expect(parseLocation('/history', '?context=a&friend=b')).toEqual(route('history'));
    expect(parseLocation('/playlists', '?friend=b')).toEqual(route('playlists'));
    expect(parseLocation('/friends', '?context=a')).toEqual(route('profiles'));
    expect(parseLocation('/', '?context=a&friend=b')).toEqual(route('live'));
  });

  it('treats empty or whitespace-only params as unset', () => {
    expect(parseLocation('/playlists', '?context=').focusedContextUri).toBeNull();
    expect(parseLocation('/playlists', '?context=%20%20').focusedContextUri).toBeNull();
    expect(parseLocation('/friends', '?friend=+').focusedFriendUri).toBeNull();
  });

  it('uses the first value when a param is repeated', () => {
    expect(parseLocation('/playlists', '?context=first&context=second').focusedContextUri).toBe(
      'first',
    );
  });
});

describe('buildUrl', () => {
  it.each<[NavKey, string]>([
    ['live', '/live'],
    ['listen-along', '/listen-along'],
    ['party', '/party'],
    ['overview', '/overview'],
    ['history', '/history'],
    ['playlists', '/playlists'],
    ['overlap', '/overlap'],
    ['profiles', '/friends'],
  ])('builds a bare path for the %s tab', (tab, expected) => {
    expect(buildUrl(route(tab))).toBe(expected);
  });

  it('encodes the focused playlist context', () => {
    expect(buildUrl(route('playlists', 'spotify:playlist:abc'))).toBe(
      '/playlists?context=spotify%3Aplaylist%3Aabc',
    );
  });

  it('encodes the focused friend', () => {
    expect(buildUrl(route('profiles', null, 'spotify:user:bob'))).toBe(
      '/friends?friend=spotify%3Auser%3Abob',
    );
  });

  it('drops focus fields that do not belong to the tab', () => {
    expect(buildUrl(route('playlists', null, 'spotify:user:bob'))).toBe('/playlists');
    expect(buildUrl(route('profiles', 'spotify:playlist:abc', null))).toBe('/friends');
    expect(buildUrl(route('overview', 'spotify:playlist:abc', 'spotify:user:bob'))).toBe(
      '/overview',
    );
  });

  it('prefers the context param when both focus fields are set on playlists', () => {
    expect(buildUrl(route('playlists', 'ctx', 'friend'))).toBe('/playlists?context=ctx');
  });
});

describe('parseLocation <-> buildUrl', () => {
  const tricky = [
    'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M',
    'spotify:user:some user:collection',
    'a&b=c?d#e',
    'ünïcødé/✓',
  ];

  it.each(ALL_TABS)('round-trips the %s tab without focus', (tab) => {
    const original = route(tab);
    expect(parseLocation(...splitUrl(buildUrl(original)))).toEqual(original);
  });

  it.each(tricky)('round-trips playlist context %j', (uri) => {
    const original = route('playlists', uri);
    expect(parseLocation(...splitUrl(buildUrl(original)))).toEqual(original);
  });

  it.each(tricky)('round-trips friend %j', (uri) => {
    const original = route('profiles', null, uri);
    expect(parseLocation(...splitUrl(buildUrl(original)))).toEqual(original);
  });

  it.each([
    ['/', '', '/live'],
    ['/profiles', '?friend=bob', '/friends?friend=bob'],
    ['/PLAYLISTS/', '?context=abc&utm_source=x', '/playlists?context=abc'],
    ['/history', '?context=abc', '/history'],
    ['/unknown', '?friend=bob', '/live'],
  ])('canonicalizes %s%s to %s', (pathname, search, canonical) => {
    expect(buildUrl(parseLocation(pathname, search))).toBe(canonical);
  });
});

describe('extractGuestPartyCode', () => {
  it('extracts room codes from /party/:code paths', () => {
    expect(extractGuestPartyCode('/party/K7M9P2WX')).toBe('K7M9P2WX');
    expect(extractGuestPartyCode('/party/k7m9-p2wx/')).toBe('k7m9-p2wx');
    expect(extractGuestPartyCode('/PARTY/ABCD1234')).toBe('ABCD1234');
  });

  it('returns null for host /party route and unrelated paths', () => {
    expect(extractGuestPartyCode('/party')).toBeNull();
    expect(extractGuestPartyCode('/party/')).toBeNull();
    expect(extractGuestPartyCode('/party/code/extra')).toBeNull();
    expect(extractGuestPartyCode('/live')).toBeNull();
  });
});
