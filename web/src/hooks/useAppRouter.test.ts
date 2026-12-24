import { describe, expect, it } from 'vitest';
import {
  buildUrl,
  extractGuestPartyCode,
  parseLocation,
  type AppRouteState,
  type NavKey,
} from './useAppRouter';

const ALL_TABS: NavKey[] = [
  'live',
  'listen-along',
  'party',
  'jam',
  'overview',
  'history',
  'playlists',
  'overlap',
  'profiles',
];

function reload(route: AppRouteState): AppRouteState {
  const url = new URL(buildUrl(route), 'http://localhost');
  return parseLocation(url.pathname, url.search);
}

describe('app routes', () => {
  it('come back unchanged after a reload', () => {
    for (const activeTab of ALL_TABS) {
      const route = { activeTab, focusedContextUri: null, focusedFriendUri: null, jamLink: null };
      expect(reload(route)).toEqual(route);
    }
    for (const uri of ['spotify:user:some user:collection', 'a&b=c?d#e', 'ünïcødé/✓']) {
      const playlist: AppRouteState = {
        activeTab: 'playlists',
        focusedContextUri: uri,
        focusedFriendUri: null,
        jamLink: null,
      };
      expect(reload(playlist)).toEqual(playlist);
      const friend: AppRouteState = {
        activeTab: 'profiles',
        focusedContextUri: null,
        focusedFriendUri: uri,
        jamLink: null,
      };
      expect(reload(friend)).toEqual(friend);
    }
    // Behind the question whether to join is Now, where people land who do not want to.
    const invitation: AppRouteState = {
      activeTab: 'live',
      focusedContextUri: null,
      focusedFriendUri: null,
      jamLink: 'https://relay.example/p/ABCD2345',
    };
    expect(reload(invitation)).toEqual(invitation);
  });

  it.each([
    ['/', '', '/live'],
    ['/profiles', '?friend=bob', '/friends?friend=bob'],
    ['/PLAYLISTS/', '?context=abc&utm_source=x', '/playlists?context=abc'],
    ['/history', '?context=abc', '/history'],
    ['/unknown', '?friend=bob', '/live'],
    ['/jam', '?link=https://example.com/live', '/jam'],
    ['/live', '?link=https://relay.example/p/ABCD2345', '/live'],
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
