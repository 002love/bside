import { useCallback, useEffect, useState } from 'react';
import { isJamLink } from '@/lib/jamLink';
import { LIKED_SONGS_URI } from '@/types/library';

export type NavKey =
  | 'live'
  | 'listen-along'
  | 'party'
  | 'jam'
  | 'overview'
  | 'history'
  | 'playlists'
  | 'overlap'
  | 'profiles'
  | LibraryKey
  | 'search'
  | ThingKey;

/** The pages of the library with what the account keeps. "From friends" is `playlists`. */
export type LibraryKey = 'library' | 'library-playlists' | 'library-albums' | 'library-artists';

/** Pages about one thing. Which one is in `thingUri`. */
export type ThingKey = 'artist' | 'album' | 'playlist';

/**
 * Extracts a guest Party Queue room code from `/party/:code` (returns null for `/party` or other routes).
 */
export function extractGuestPartyCode(rawPathname: string): string | null {
  const trimmed = rawPathname.replace(/\/+$/, '');
  const match = /^\/party\/([^/]+)$/i.exec(trimmed);
  if (!match) return null;
  try {
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return match[1].trim() || null;
  }
}

export interface AppRouteState {
  activeTab: NavKey;
  focusedContextUri: string | null;
  focusedFriendUri: string | null;
  /** The Jam somebody was invited to: `/jam?link=…`. The page behind the question is Now. */
  jamLink: string | null;
  /** The artist, album or playlist on the page: `/artist/<id>`, `/playlist/liked`. */
  thingUri: string | null;
  /** What was searched for: `/search?q=…`. */
  searchText: string;
}

export interface UseAppRouterResult extends AppRouteState {
  navigateTab: (tab: NavKey) => void;
  /** Goes to what friends played from a playlist, for the ones Spotify does not show. */
  navigatePlaylist: (contextUri: string) => void;
  /** The same instead of the page one is on, so that going back does not end up there again. */
  replaceWithPlaylist: (contextUri: string) => void;
  navigateFriend: (friendUri: string | null) => void;
  /** Goes to the page of an artist, an album or a playlist. Any other address does nothing. */
  navigateThing: (uri: string) => void;
  /** Every word typed changes the address, but going back leaves the search at once. */
  navigateSearch: (text: string) => void;
  clearPlaylistContext: () => void;
  /** Goes on without the link: on the page behind it, or on `tab`. */
  clearJamLink: (tab?: NavKey) => void;
}

const TAB_TO_PATH: Record<NavKey, string> = {
  live: '/live',
  'listen-along': '/listen-along',
  party: '/party',
  jam: '/jam',
  overview: '/overview',
  history: '/history',
  playlists: '/playlists',
  overlap: '/overlap',
  profiles: '/friends',
  library: '/library',
  'library-playlists': '/library/playlists',
  'library-albums': '/library/albums',
  'library-artists': '/library/artists',
  search: '/search',
  artist: '/artist',
  album: '/album',
  playlist: '/playlist',
};

const TAB_TITLES: Record<NavKey, string> = {
  live: 'Now — bside',
  'listen-along': 'Listen along — bside',
  party: 'Party queue — bside',
  jam: 'Jam — bside',
  overview: 'Your stats — bside',
  history: 'History — bside',
  playlists: 'From friends — bside',
  overlap: 'Taste match — bside',
  profiles: 'Friends — bside',
  library: 'Library — bside',
  'library-playlists': 'Playlists — bside',
  'library-albums': 'Albums — bside',
  'library-artists': 'Artists — bside',
  search: 'Search — bside',
  artist: 'Artist — bside',
  album: 'Album — bside',
  playlist: 'Playlist — bside',
};

const PATH_TO_TAB: Record<string, NavKey> = {
  '/': 'live',
  '/live': 'live',
  '/listen-along': 'listen-along',
  '/party': 'party',
  '/jam': 'jam',
  '/overview': 'overview',
  '/history': 'history',
  '/playlists': 'playlists',
  '/overlap': 'overlap',
  '/friends': 'profiles',
  '/profiles': 'profiles',
  '/library': 'library',
  '/library/playlists': 'library-playlists',
  '/library/albums': 'library-albums',
  '/library/artists': 'library-artists',
  '/search': 'search',
};

const THING_PATH = /^\/(artist|album|playlist)\/([A-Za-z0-9]+)$/;
const THING_URI = /^spotify:(artist|album|playlist):([A-Za-z0-9]+)$/;
const LIKED_SONGS_ID = 'liked';

/** `/album/<id>` to its page and Spotify address. */
function thingFromPath(rawPathname: string): { key: ThingKey; uri: string } | null {
  const match = THING_PATH.exec(rawPathname.replace(/\/+$/, ''));
  if (!match) return null;
  const key = match[1] as ThingKey;
  const isLiked = key === 'playlist' && match[2] === LIKED_SONGS_ID;
  return { key, uri: isLiked ? LIKED_SONGS_URI : `spotify:${key}:${match[2]}` };
}

/** Which page shows `uri`, if there is one. */
export function thingKeyOf(uri: string): ThingKey | null {
  if (uri === LIKED_SONGS_URI) return 'playlist';
  return (THING_URI.exec(uri)?.[1] as ThingKey | undefined) ?? null;
}

function thingPath(uri: string): string | null {
  if (uri === LIKED_SONGS_URI) return `/playlist/${LIKED_SONGS_ID}`;
  const match = THING_URI.exec(uri);
  return match ? `/${match[1]}/${match[2]}` : null;
}

const NO_DETAILS = {
  focusedContextUri: null,
  focusedFriendUri: null,
  jamLink: null,
  thingUri: null,
  searchText: '',
} satisfies Omit<AppRouteState, 'activeTab'>;

export function normalizePathname(rawPathname: string): string {
  const trimmed = rawPathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed.toLowerCase();
}

export function parseLocation(pathname: string, search: string): AppRouteState {
  // Ids know upper and lower case, so this comes before the path is made lower case.
  const thing = thingFromPath(pathname);
  if (thing) return { ...NO_DETAILS, activeTab: thing.key, thingUri: thing.uri };

  const normalized = normalizePathname(pathname);
  const params = new URLSearchParams(search);
  const rawJamLink = normalized === TAB_TO_PATH.jam ? params.get('link') : null;
  const jamLink = rawJamLink && isJamLink(rawJamLink) ? rawJamLink.trim() : null;
  const activeTab = jamLink ? 'live' : (PATH_TO_TAB[normalized] ?? 'live');

  const rawContext = activeTab === 'playlists' ? params.get('context') : null;
  const rawFriend = activeTab === 'profiles' ? params.get('friend') : null;

  return {
    activeTab,
    focusedContextUri: rawContext && rawContext.trim() !== '' ? rawContext : null,
    focusedFriendUri: rawFriend && rawFriend.trim() !== '' ? rawFriend : null,
    jamLink,
    thingUri: null,
    searchText: activeTab === 'search' ? (params.get('q') ?? '') : '',
  };
}

export function buildUrl(route: AppRouteState): string {
  if (route.jamLink) {
    return `${TAB_TO_PATH.jam}?${new URLSearchParams({ link: route.jamLink })}`;
  }
  const ownPath = route.thingUri === null ? null : thingPath(route.thingUri);
  if (ownPath) return ownPath;
  const path = TAB_TO_PATH[route.activeTab];
  const params = new URLSearchParams();

  if (route.activeTab === 'playlists' && route.focusedContextUri) {
    params.set('context', route.focusedContextUri);
  } else if (route.activeTab === 'profiles' && route.focusedFriendUri) {
    params.set('friend', route.focusedFriendUri);
  } else if (route.activeTab === 'search' && route.searchText) {
    params.set('q', route.searchText);
  }

  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function getCurrentUrl(): string {
  if (typeof window === 'undefined') return '/live';
  return `${window.location.pathname}${window.location.search}`;
}

export function useAppRouter(): UseAppRouterResult {
  const [route, setRoute] = useState<AppRouteState>(() => {
    if (typeof window === 'undefined') {
      return { ...NO_DETAILS, activeTab: 'live' };
    }
    return parseLocation(window.location.pathname, window.location.search);
  });

  // Normalize aliases (e.g. "/" -> "/live", "/profiles" -> "/friends") on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const parsed = parseLocation(window.location.pathname, window.location.search);
    const canonicalUrl = buildUrl(parsed);
    if (getCurrentUrl() !== canonicalUrl) {
      window.history.replaceState(null, '', canonicalUrl);
    }
  }, []);

  // Sync browser / mouse Back & Forward navigation
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      setRoute(parseLocation(window.location.pathname, window.location.search));
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Keep document.title synchronized with the active route
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = TAB_TITLES[route.activeTab];
  }, [route.activeTab]);

  const pushRoute = useCallback((next: AppRouteState) => {
    const nextUrl = buildUrl(next);
    if (typeof window !== 'undefined' && getCurrentUrl() !== nextUrl) {
      window.history.pushState(null, '', nextUrl);
    }
    setRoute(next);
  }, []);

  const navigateTab = useCallback(
    (tab: NavKey) => {
      pushRoute({ ...NO_DETAILS, activeTab: tab });
    },
    [pushRoute],
  );

  const navigatePlaylist = useCallback(
    (contextUri: string) => {
      pushRoute({ ...NO_DETAILS, activeTab: 'playlists', focusedContextUri: contextUri });
    },
    [pushRoute],
  );

  const navigateFriend = useCallback(
    (friendUri: string | null) => {
      pushRoute({
        ...NO_DETAILS,
        activeTab: 'profiles',
        focusedFriendUri: friendUri && friendUri.trim() !== '' ? friendUri : null,
      });
    },
    [pushRoute],
  );

  /** Changes the address without a step to go back to. */
  const replaceRoute = useCallback((change: (prev: AppRouteState) => AppRouteState) => {
    setRoute((prev) => {
      const next = change(prev);
      if (next === prev) return prev;
      const nextUrl = buildUrl(next);
      if (typeof window !== 'undefined' && getCurrentUrl() !== nextUrl) {
        window.history.replaceState(null, '', nextUrl);
      }
      return next;
    });
  }, []);

  const replaceWithPlaylist = useCallback(
    (contextUri: string) =>
      replaceRoute(() => ({ ...NO_DETAILS, activeTab: 'playlists', focusedContextUri: contextUri })),
    [replaceRoute],
  );

  const navigateThing = useCallback(
    (uri: string) => {
      const key = thingKeyOf(uri);
      if (key) pushRoute({ ...NO_DETAILS, activeTab: key, thingUri: uri });
    },
    [pushRoute],
  );

  const isSearching = route.activeTab === 'search';
  const navigateSearch = useCallback(
    (text: string) => {
      const next: AppRouteState = { ...NO_DETAILS, activeTab: 'search', searchText: text };
      if (isSearching) replaceRoute(() => next);
      else pushRoute(next);
    },
    [isSearching, pushRoute, replaceRoute],
  );

  const clearPlaylistContext = useCallback(
    () =>
      replaceRoute((prev) =>
        prev.activeTab === 'playlists' && prev.focusedContextUri !== null
          ? { ...prev, focusedContextUri: null }
          : prev,
      ),
    [replaceRoute],
  );

  const clearJamLink = useCallback(
    (tab?: NavKey) =>
      replaceRoute((prev) =>
        prev.jamLink === null
          ? prev
          : { ...prev, activeTab: tab ?? prev.activeTab, jamLink: null },
      ),
    [replaceRoute],
  );

  return {
    activeTab: route.activeTab,
    focusedContextUri: route.focusedContextUri,
    focusedFriendUri: route.focusedFriendUri,
    jamLink: route.jamLink,
    thingUri: route.thingUri,
    searchText: route.searchText,
    navigateTab,
    navigatePlaylist,
    replaceWithPlaylist,
    navigateFriend,
    navigateThing,
    navigateSearch,
    clearPlaylistContext,
    clearJamLink,
  };
}
