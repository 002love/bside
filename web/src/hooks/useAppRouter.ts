import { useCallback, useEffect, useState } from 'react';

export type NavKey =
  | 'live'
  | 'listen-along'
  | 'party'
  | 'jam'
  | 'overview'
  | 'history'
  | 'playlists'
  | 'overlap'
  | 'profiles';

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
}

export interface UseAppRouterResult extends AppRouteState {
  navigateTab: (tab: NavKey) => void;
  navigatePlaylist: (contextUri: string) => void;
  navigateFriend: (friendUri: string | null) => void;
  clearPlaylistContext: () => void;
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
};

const TAB_TITLES: Record<NavKey, string> = {
  live: 'Now — bside',
  'listen-along': 'Listen along — bside',
  party: 'Party queue — bside',
  jam: 'Jam — bside',
  overview: 'Your stats — bside',
  history: 'History — bside',
  playlists: 'Playlists — bside',
  overlap: 'Taste match — bside',
  profiles: 'Friends — bside',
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
};

export function normalizePathname(rawPathname: string): string {
  const trimmed = rawPathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed.toLowerCase();
}

export function parseLocation(pathname: string, search: string): AppRouteState {
  const normalized = normalizePathname(pathname);
  const activeTab = PATH_TO_TAB[normalized] ?? 'live';
  const params = new URLSearchParams(search);

  const rawContext = activeTab === 'playlists' ? params.get('context') : null;
  const rawFriend = activeTab === 'profiles' ? params.get('friend') : null;

  return {
    activeTab,
    focusedContextUri: rawContext && rawContext.trim() !== '' ? rawContext : null,
    focusedFriendUri: rawFriend && rawFriend.trim() !== '' ? rawFriend : null,
  };
}

export function buildUrl(route: AppRouteState): string {
  const path = TAB_TO_PATH[route.activeTab];
  const params = new URLSearchParams();

  if (route.activeTab === 'playlists' && route.focusedContextUri) {
    params.set('context', route.focusedContextUri);
  } else if (route.activeTab === 'profiles' && route.focusedFriendUri) {
    params.set('friend', route.focusedFriendUri);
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
      return {
        activeTab: 'live',
        focusedContextUri: null,
        focusedFriendUri: null,
      };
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
      pushRoute({
        activeTab: tab,
        focusedContextUri: null,
        focusedFriendUri: null,
      });
    },
    [pushRoute],
  );

  const navigatePlaylist = useCallback(
    (contextUri: string) => {
      pushRoute({
        activeTab: 'playlists',
        focusedContextUri: contextUri,
        focusedFriendUri: null,
      });
    },
    [pushRoute],
  );

  const navigateFriend = useCallback(
    (friendUri: string | null) => {
      pushRoute({
        activeTab: 'profiles',
        focusedContextUri: null,
        focusedFriendUri: friendUri && friendUri.trim() !== '' ? friendUri : null,
      });
    },
    [pushRoute],
  );

  const clearPlaylistContext = useCallback(() => {
    setRoute((prev) => {
      if (prev.activeTab !== 'playlists' || prev.focusedContextUri === null) {
        return prev;
      }
      const next: AppRouteState = {
        activeTab: 'playlists',
        focusedContextUri: null,
        focusedFriendUri: null,
      };
      const nextUrl = buildUrl(next);
      if (typeof window !== 'undefined' && getCurrentUrl() !== nextUrl) {
        window.history.replaceState(null, '', nextUrl);
      }
      return next;
    });
  }, []);

  return {
    activeTab: route.activeTab,
    focusedContextUri: route.focusedContextUri,
    focusedFriendUri: route.focusedFriendUri,
    navigateTab,
    navigatePlaylist,
    navigateFriend,
    clearPlaylistContext,
  };
}
