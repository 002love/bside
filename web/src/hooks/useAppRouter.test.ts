import { describe, expect, it } from 'vitest';
import {
  buildUrl,
  extractGuestPartyCode,
  parseLocation,
  thingKeyOf,
  type AppRouteState,
  type NavKey,
} from './useAppRouter';
import { LIKED_SONGS_URI } from '@/types/library';

const ALL_TABS: NavKey[] = [
  'home',
  'party',
  'jam',
  'overview',
  'listening',
  'taste',
  'connections',
  'friend-stats',
  'history',
  'playlists',
  'overlap',
  'profiles',
  'activity',
  'library',
  'search',
];

const NOWHERE = {
  focusedContextUri: null,
  focusedFriendUri: null,
  jamLink: null,
  thingUri: null,
  searchText: '',
};

function reload(route: AppRouteState): AppRouteState {
  const url = new URL(buildUrl(route), 'http://localhost');
  return parseLocation(url.pathname, url.search);
}

describe('app routes', () => {
  it('come back unchanged after a reload', () => {
    for (const activeTab of ALL_TABS) {
      const route = { ...NOWHERE, activeTab };
      expect(reload(route)).toEqual(route);
    }
    for (const uri of ['spotify:user:some user:collection', 'a&b=c?d#e', 'ünïcødé/✓']) {
      const playlist: AppRouteState = {
        ...NOWHERE,
        activeTab: 'playlists',
        focusedContextUri: uri,
      };
      expect(reload(playlist)).toEqual(playlist);
      const friend: AppRouteState = {
        ...NOWHERE,
        activeTab: 'profiles',
        focusedFriendUri: uri,
      };
      expect(reload(friend)).toEqual(friend);
    }
    // Behind the question whether to join is Home, where people land who do not want to.
    const invitation: AppRouteState = {
      ...NOWHERE,
      activeTab: 'home',
      jamLink: 'https://relay.example/p/ABCD2345',
    };
    expect(reload(invitation)).toEqual(invitation);
    const search: AppRouteState = { ...NOWHERE, activeTab: 'search', searchText: 'rock & röll?' };
    expect(reload(search)).toEqual(search);
  });

  it.each([
    ['spotify:artist:5INjqkS1o8h1imAzPqGZBb', 'artist', '/artist/5INjqkS1o8h1imAzPqGZBb'],
    ['spotify:album:79dL7FLiJFOO0EoehUHQBv', 'album', '/album/79dL7FLiJFOO0EoehUHQBv'],
    ['spotify:playlist:37i9dQZF1DXcBWIGoYBM5M', 'playlist', '/playlist/37i9dQZF1DXcBWIGoYBM5M'],
    ['spotify:show:Talk123', 'show', '/show/Talk123'],
    ['spotify:station:track:song1', 'radio', '/radio/track/song1'],
    ['spotify:station:playlist:mix2', 'radio', '/radio/playlist/mix2'],
    [LIKED_SONGS_URI, 'playlist', '/playlist/liked'],
  ] as const)('%s has a page of its own', (thingUri, activeTab, path) => {
    const route: AppRouteState = { ...NOWHERE, activeTab, thingUri };
    expect(thingKeyOf(thingUri)).toBe(activeTab);
    expect(buildUrl(route)).toBe(path);
    expect(reload(route)).toEqual(route);
  });

  it('does not take other addresses for pages', () => {
    expect(thingKeyOf('spotify:user:sam:collection')).toBeNull();
    expect(thingKeyOf('spotify:track:1')).toBeNull();
    expect(parseLocation('/artist/../x', '').activeTab).toBe('home');
  });

  it.each([
    ['/', '', '/'],
    ['/live', '', '/friends'],
    ['/overview', '', '/you/listening'],
    ['/overlap', '', '/friends/taste-match'],
    ['/you/taste-match', '', '/friends/taste-match'],
    ['/friends', '?friend=bob&tab=taste', '/friends?friend=bob&tab=taste'],
    ['/friends', '?friend=bob&tab=unknown', '/friends?friend=bob'],
    ['/friends', '?tab=taste', '/friends'],
    ['/listen-along', '', '/friends'],
    ['/profiles', '?friend=bob', '/friends?friend=bob'],
    ['/PLAYLISTS/', '?context=abc&utm_source=x', '/playlists?context=abc'],
    ['/history', '?context=abc', '/history'],
    ['/unknown', '?friend=bob', '/'],
    ['/jam', '?link=https://example.com/live', '/jam'],
    ['/friends', '?link=https://relay.example/p/ABCD2345', '/friends'],
  ])('opens old or sloppy links: %s%s as %s', (pathname, search, canonical) => {
    expect(buildUrl(parseLocation(pathname, search))).toBe(canonical);
  });
});

describe('extractGuestPartyCode', () => {
  it('finds the room code in guest links and nowhere else', () => {
    expect(extractGuestPartyCode('/party/K7M9P2WX')).toBe('K7M9P2WX');
    expect(extractGuestPartyCode('/party/k7m9-p2wx/')).toBe('k7m9-p2wx');
    expect(extractGuestPartyCode('/party')).toBeNull();
    expect(extractGuestPartyCode('/party/')).toBeNull();
    expect(extractGuestPartyCode('/party/code/extra')).toBeNull();
    expect(extractGuestPartyCode('/live')).toBeNull();
  });
});
