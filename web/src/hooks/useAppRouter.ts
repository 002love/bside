import { useCallback, useEffect, useRef, useState } from 'react';
import { isJamLink } from '@/lib/jamLink';
import { LIKED_SONGS_URI } from '@/types/library';

export type ProfileTab = 'overview' | 'listening' | 'taste' | 'connections';

export type NavKey =
  | 'home'
  | 'party'
  | 'jam'
  | ProfileTab
  | 'history'
  | 'playlists'
  | 'friend-stats'
  | 'overlap'
  | 'profiles'
  | 'activity'
  | 'podcasts'
  | LibraryKey
  | 'search'
  | ThingKey;

/** The pages of the library with what the account keeps. "From friends" is `playlists`. */
export type LibraryKey = 'library' | 'library-playlists' | 'library-albums' | 'library-artists';

/** Pages about one thing. Which one is in `thingUri`. */
export type ThingKey = 'show' | 'artist' | 'album' | 'playlist' | 'radio';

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
  friendTab?: ProfileTab;
  /** The Jam somebody was invited to: `/jam?link=…`. The page behind the question is Home. */
  jamLink: string | null;
  /** The artist, album or playlist on the page: `/artist/<id>`, `/playlist/liked`. */
  thingUri: string | null;
  /** What was searched for: `/search?q=…`. */
  searchText: string;
}

export interface UseAppRouterResult extends AppRouteState {
  navigateTab: (tab: NavKey, visit?: Record<string, unknown>) => void;
  /** Replaces the room with Home if this visit is still current when the request finishes. */
  returnHomeFromRoom: () => void;
  /** Goes to what friends played from a playlist, for the ones Spotify does not show. */
  navigatePlaylist: (contextUri: string) => void;
  /** The same instead of the page one is on, so that going back does not end up there again. */
  replaceWithPlaylist: (contextUri: string) => void;
  navigateFriend: (friendUri: string | null, tab?: ProfileTab) => void;
  /** Goes to the page of an artist, an album or a playlist. Any other address does nothing. */
  navigateThing: (uri: string) => void;
  /** Every word typed changes the address, but going back leaves the search at once. */
  navigateSearch: (text: string) => void;
  clearPlaylistContext: () => void;
  /** Goes on without the link: on the page behind it, or on `tab`. */
  clearJamLink: (tab?: NavKey) => void;
  /** Names the visit to a page. It is the same one again after going back to it. */
  stepKey: string;
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => void;
  goForward: () => void;
}

const TAB_TO_PATH: Record<NavKey, string> = {
  home: '/',
  party: '/party',
  jam: '/jam',
  overview: '/you',
  listening: '/you/listening',
  connections: '/you/connections',
  'friend-stats': '/friends/stats',
  history: '/history',
  playlists: '/playlists',
  taste: '/you/taste',
  overlap: '/friends/taste-match',
  profiles: '/friends',
  activity: '/friends/activity',
  library: '/library',
  'library-playlists': '/library/playlists',
  'library-albums': '/library/albums',
  'library-artists': '/library/artists',
  search: '/search',
  artist: '/artist',
  podcasts: '/library/podcasts',
  show: '/show',
  album: '/album',
  playlist: '/playlist',
  radio: '/radio',
};

const TAB_TITLES: Record<NavKey, string> = {
  home: 'bside',
  party: 'Party queue — bside',
  jam: 'Jam — bside',
  overview: 'Your profile — bside',
  listening: 'Your listening — bside',
  connections: 'Your connections — bside',
  'friend-stats': 'Friends’ stats — bside',
  history: 'History — bside',
  playlists: 'From friends — bside',
  taste: 'Your taste — bside',
  overlap: 'Taste match — bside',
  profiles: 'Friends — bside',
  activity: 'Activity — bside',
  library: 'Library — bside',
  'library-playlists': 'Playlists — bside',
  'library-albums': 'Albums — bside',
  'library-artists': 'Artists — bside',
  search: 'Search — bside',
  artist: 'Artist — bside',
  podcasts: 'Podcasts — bside',
  show: 'Podcast — bside',
  album: 'Album — bside',
  playlist: 'Playlist — bside',
  radio: 'Radio — bside',
};

const PATH_TO_TAB: Record<string, NavKey> = {
  '/': 'home',
  '/party': 'party',
  '/jam': 'jam',
  '/you': 'overview',
  '/you/listening': 'listening',
  '/you/taste': 'taste',
  '/you/taste-match': 'overlap',
  '/friends/taste-match': 'overlap',
  '/you/connections': 'connections',
  '/friends/stats': 'friend-stats',
  '/overview': 'listening',
  '/history': 'history',
  '/playlists': 'playlists',
  '/overlap': 'overlap',
  '/friends': 'profiles',
  '/friends/activity': 'activity',
  // Addresses from before Home, when who is playing or Listen along had pages of their own.
  '/live': 'profiles',
  '/profiles': 'profiles',
  '/listen-along': 'profiles',
  '/library': 'library',
  '/library/playlists': 'library-playlists',
  '/library/albums': 'library-albums',
  '/library/podcasts': 'podcasts',
  '/library/artists': 'library-artists',
  '/search': 'search',
};

const THING_PATH = /^\/(artist|album|playlist|show)\/([A-Za-z0-9]+)$/;
const THING_URI = /^spotify:(artist|album|playlist|show):([A-Za-z0-9]+)$/;
const STATION_URI = /^spotify:station:(track|playlist):([A-Za-z0-9]+)$/;
const STATION_PATH = /^\/radio\/(track|playlist)\/([A-Za-z0-9]+)$/;
const LIKED_SONGS_ID = 'liked';

/** `/album/<id>` to its page and Spotify address. */
function thingFromPath(rawPathname: string): { key: ThingKey; uri: string } | null {
  const path = rawPathname.replace(/\/+$/, '');
  const station = STATION_PATH.exec(path);
  if (station) return { key: 'radio', uri: `spotify:station:${station[1]}:${station[2]}` };
  const match = THING_PATH.exec(path);
  if (!match) return null;
  const key = match[1] as ThingKey;
  const isLiked = key === 'playlist' && match[2] === LIKED_SONGS_ID;
  return { key, uri: isLiked ? LIKED_SONGS_URI : `spotify:${key}:${match[2]}` };
}

/** Which page shows `uri`, if there is one. */
export function thingKeyOf(uri: string): ThingKey | null {
  if (STATION_URI.test(uri)) return 'radio';
  if (uri === LIKED_SONGS_URI) return 'playlist';
  return (THING_URI.exec(uri)?.[1] as ThingKey | undefined) ?? null;
}

function thingPath(uri: string): string | null {
  if (uri === LIKED_SONGS_URI) return `/playlist/${LIKED_SONGS_ID}`;
  const station = STATION_URI.exec(uri);
  if (station) return `/radio/${station[1]}/${station[2]}`;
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
  const activeTab = jamLink ? 'home' : (PATH_TO_TAB[normalized] ?? 'home');

  const rawContext = activeTab === 'playlists' ? params.get('context') : null;
  const rawFriend = activeTab === 'profiles' ? params.get('friend') : null;
  const tab = rawFriend?.trim() ? params.get('tab') : null;

  return {
    activeTab,
    focusedContextUri: rawContext && rawContext.trim() !== '' ? rawContext : null,
    focusedFriendUri: rawFriend && rawFriend.trim() !== '' ? rawFriend : null,
    ...(tab === 'taste' || tab === 'listening' || tab === 'connections' ? { friendTab: tab } : {}),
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
    if (route.friendTab && route.friendTab !== 'overview') params.set('tab', route.friendTab);
  } else if (route.activeTab === 'search' && route.searchText) {
    params.set('q', route.searchText);
  }

  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function getCurrentUrl(): string {
  if (typeof window === 'undefined') return TAB_TO_PATH.home;
  return `${window.location.pathname}${window.location.search}`;
}

/** Puts another address on the page one is on. It stays the same step. */
function replaceUrl(route: AppRouteState): void {
  const nextUrl = buildUrl(route);
  if (typeof window !== 'undefined' && getCurrentUrl() !== nextUrl) {
    window.history.replaceState(window.history.state, '', nextUrl);
  }
}

/** A visit to a page. The browser keeps it with the entry in its history, also over a reload. */
interface Step {
  /** How many pages of bside one can go back from here. */
  index: number;
  key: string;
}

interface Steps extends Step {
  /** The index of the last step one can go forward to. The browser does not tell. */
  last: number;
}

const LAST_STEP_KEY = 'bside:last-step';

function newStep(index: number): Step {
  return { index, key: Math.random().toString(36).slice(2) };
}

function stepOf(state: unknown): Step | null {
  const { index, key } = (state ?? {}) as Partial<Step>;
  return typeof index === 'number' && typeof key === 'string' ? { index, key } : null;
}

function readLastStep(): number {
  try {
    return Number(window.sessionStorage.getItem(LAST_STEP_KEY)) || 0;
  } catch {
    return 0;
  }
}

function readSteps(): Steps {
  const step = typeof window === 'undefined' ? null : stepOf(window.history.state);
  // Opened from outside: whatever lies behind and ahead of it is not bside.
  if (!step) return { ...newStep(0), last: 0 };
  return { ...step, last: Math.max(step.index, readLastStep()) };
}

export function useAppRouter(): UseAppRouterResult {
  const [route, setRoute] = useState<AppRouteState>(() => {
    if (typeof window === 'undefined') {
      return { ...NO_DETAILS, activeTab: 'home' };
    }
    return parseLocation(window.location.pathname, window.location.search);
  });
  const [steps, setSteps] = useState(readSteps);
  const stepsRef = useRef(steps);
  const goToStep = useCallback((next: Steps) => {
    stepsRef.current = next;
    setSteps(next);
    try {
      window.sessionStorage.setItem(LAST_STEP_KEY, String(next.last));
    } catch {
      // Without storage only the way forward after a reload is lost.
    }
  }, []);

  // Normalize aliases (e.g. "/live" or "/profiles" -> "/friends") on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const parsed = parseLocation(window.location.pathname, window.location.search);
    const canonicalUrl = buildUrl(parsed);
    const { index, key } = stepsRef.current;
    if (getCurrentUrl() !== canonicalUrl) {
      window.history.replaceState({ index, key }, '', canonicalUrl);
    } else if (stepOf(window.history.state)?.key !== key) {
      window.history.replaceState({ index, key }, '');
    }
    goToStep(stepsRef.current);
  }, [goToStep]);

  // Sync browser / mouse Back & Forward navigation
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const { index, last } = stepsRef.current;
      const known = stepOf(window.history.state);
      if (known) {
        goToStep({ ...known, last: Math.max(last, known.index) });
      } else {
        // An anchor typed into the address: the browser went a step on by itself.
        const step = newStep(index + 1);
        window.history.replaceState(step, '');
        goToStep({ ...step, last: step.index });
      }
      setRoute(parseLocation(window.location.pathname, window.location.search));
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [goToStep]);

  // Keep document.title synchronized with the active route
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = TAB_TITLES[route.activeTab];
  }, [route.activeTab]);

  const pushRoute = useCallback((next: AppRouteState, visit?: Record<string, unknown>) => {
    const nextUrl = buildUrl(next);
    // A folder has the address of the library, but needs its own entry for Back.
    if (typeof window !== 'undefined' && (visit || getCurrentUrl() !== nextUrl)) {
      const step = newStep(stepsRef.current.index + 1);
      window.history.pushState({ ...visit, ...step }, '', nextUrl);
      goToStep({ ...step, last: step.index });
    }
    setRoute(next);
  }, [goToStep]);

  const navigateTab = useCallback(
    (tab: NavKey, visit?: Record<string, unknown>) => {
      pushRoute({ ...NO_DETAILS, activeTab: tab }, visit);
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
    (friendUri: string | null, tab?: ProfileTab) => {
      pushRoute({
        ...NO_DETAILS,
        activeTab: 'profiles',
        ...(friendUri && tab && tab !== 'overview' ? { friendTab: tab } : {}),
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
      replaceUrl(next);
      return next;
    });
  }, []);

  const replaceWithPlaylist = useCallback(
    (contextUri: string) =>
      replaceRoute(() => ({ ...NO_DETAILS, activeTab: 'playlists', focusedContextUri: contextUri })),
    [replaceRoute],
  );

  const returnHomeFromRoom = useCallback(() => {
    if (stepsRef.current.key !== steps.key) return;
    replaceRoute((prev) =>
      prev.activeTab === 'jam' || prev.activeTab === 'party'
        ? { ...NO_DETAILS, activeTab: 'home' }
        : prev,
    );
  }, [replaceRoute, steps.key]);

  const navigateThing = useCallback(
    (uri: string) => {
      const key = thingKeyOf(uri);
      if (key) pushRoute({ ...NO_DETAILS, activeTab: key, thingUri: uri });
    },
    [pushRoute],
  );

  const navigateSearch = useCallback(
    (text: string) => {
      const next: AppRouteState = { ...NO_DETAILS, activeTab: 'search', searchText: text };
      // The address knows before React does, so fast typing does not make a step for each letter.
      if (normalizePathname(window.location.pathname) !== TAB_TO_PATH.search) {
        pushRoute(next);
        return;
      }
      replaceUrl(next);
      setRoute(next);
    },
    [pushRoute],
  );

  const goBack = useCallback(() => window.history.back(), []);
  const goForward = useCallback(() => window.history.forward(), []);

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
    friendTab: route.friendTab,
    jamLink: route.jamLink,
    thingUri: route.thingUri,
    searchText: route.searchText,
    navigateTab,
    returnHomeFromRoom,
    navigatePlaylist,
    replaceWithPlaylist,
    navigateFriend,
    navigateThing,
    navigateSearch,
    clearPlaylistContext,
    clearJamLink,
    stepKey: steps.key,
    canGoBack: steps.index > 0,
    canGoForward: steps.index < steps.last,
    goBack,
    goForward,
  };
}
