import {
  Suspense,
  lazy,
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MotionConfig } from 'motion/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { PageTransition } from '@/components/ui/motion';
import { AccountBadge } from '@/components/AccountBadge';
import { BrandMark } from '@/components/BrandMark';
import { DemoStrip } from '@/components/demo/DemoStrip';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useDjNews } from '@/components/dj/useDj';
import { HomePage } from '@/components/home/HomePage';
import { StartButtons } from '@/components/home/StartButtons';
import { isFramed } from '@/components/jam/framed';
import type { JamInvite } from '@/components/jam/JamDoor';
import { useMatches } from '@/components/jam/useMatches';
import { PlaybackInvitation } from '@/components/PlaybackInvitation';
import type { PlaybackSetup } from '@/lib/playbackSetup';
import { PasswordGate } from '@/components/password/PasswordGate';
import { EditLayer } from '@/components/library/edit/EditLayer';
import { clearGlimpses } from '@/components/library/glimpse';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { LIBRARY_FOLDER_PATH_KEY, LibrarySort } from '@/components/library/LibrarySort';
import { startAnew } from '@/components/library/LibraryVisit';
import { NowPlayingSide, SIDE_BESIDE_COVER } from '@/components/side/NowPlayingSide';
import { LaterSidePanel } from '@/components/side/LaterSidePanel';
import { CommandPalette } from '@/components/shell/CommandPalette';
import { GoneStrip } from '@/components/shell/GoneStrip';
import { KeptTab } from '@/components/shell/KeptTab';
import { LibraryFilterButton } from '@/components/shell/LibraryFilterButton';
import { loadLaterParts, sidePanel as sidePanelFile } from '@/components/shell/laterParts';
import { useLeftPanel } from '@/components/shell/leftPanel';
import { MobileTabBar, MobileTopBar } from '@/components/shell/MobileNav';
import { PagePlace } from '@/components/shell/PagePlace';
import { PanelFrame } from '@/components/shell/PanelFrame';
import { sameUser } from '@/components/friend/people';
import { SectionBar } from '@/components/shell/SectionBar';
import { isSearchFieldShortcut, isSearchShortcut } from '@/components/shell/searchShortcut';
import { Sidebar, type SidebarLayout } from '@/components/shell/Sidebar';
import { TopBar } from '@/components/shell/TopBar';
import { TopRow } from '@/components/shell/TopRow';
import { WideFrame } from '@/components/shell/WideFrame';
import { UpdateNotice } from '@/components/shell/UpdateNotice';
import {
  isProfileTab,
  isRoomPage,
  SECTIONS,
  sectionOf,
  tabBarSection,
  type SectionKey,
} from '@/components/shell/sections';
import { DEFAULT_TIMEFRAME, TimeControl } from '@/components/shell/TimeControl';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { PlayerBar } from '@/components/PlayerBar';
import { AppAccent } from '@/components/shell/AppAccent';
import { PlaybackProvider } from '@/headless';
import {
  extractGuestPartyCode,
  thingKeyOf,
  useAppRouter,
  type ProfileTab,
  type LibraryKey,
  type NavKey,
} from '@/hooks/useAppRouter';
import { BehindFullscreenProvider } from '@/hooks/behindFullscreen';
import { JamStateProvider } from '@/hooks/JamStateProvider';
import { useJam } from '@/hooks/useJam';
import { useLiveFeed } from '@/hooks/useLiveFeed';
import { usePartyHost } from '@/hooks/usePartyHost';
import { usePreloadCovers } from '@/hooks/usePreloadCovers';
import { useLookQuestion } from '@/hooks/useLookQuestion';
import { useAutoWhatsNew } from '@/hooks/useAutoWhatsNew';
import { usePublicDemo } from '@/hooks/usePublicDemo';
import { SoloistProvider } from '@/hooks/useSoloist';
import { useSidePanel, wasSidePanelOpen } from '@/hooks/useSidePanel';
import { useStableOrder } from '@/hooks/useStableOrder';
import { useSteady } from '@/hooks/useSteady';
import { UpdatesProvider, useUpdates } from '@/hooks/useUpdates';
import { compareVersions } from '@/lib/releaseNotes';
import { useWarmPages } from '@/hooks/useWarmPages';
import { DESKTOP, useAppLook } from '@/lib/appLook';
import { hasSeenDemoWelcome, rememberDemoWelcome } from '@/lib/demo';
import { detectSystem, isDownloadLink } from '@/lib/download';
import {
  activeJamProtocol,
  canStartProtocol,
  countListeners,
  jamButtons,
  preferredJamProtocol,
} from '@/lib/jamApi';
import { whenIdle } from '@/lib/idle';
import { isJamLink } from '@/lib/jamLink';
import { libraryUri } from '@/lib/libraryApi';
import { canOpenMini, isMini, openMini } from '@/lib/miniPlayer';
import { isLyricsHotkey, isMiniHotkey, isNowPlayingHotkey } from '@/lib/nowPlaying';
import { hasConnectedBefore, rememberConnected } from '@/lib/onboarding';
import { whatIsOnTop } from '@/lib/onTop';
import { directPartyGuest } from '@/lib/partyGuest';
import { clearResourceCache, invalidateResourceCache } from '@/lib/resourceCache';
import { clearHeldSongs } from '@/lib/heldSongs';
import { clearSongOrders } from '@/lib/songOrders';
import { forgetKept, keepAnswersOf } from '@/lib/keptAnswers';
import { clearSavedSongs } from '@/lib/savedSongs';
import { useServerGone } from '@/lib/serverReach';
import { isSame } from '@/lib/steady';
import {
  currentSettingsShortcutLabel,
  isEditableTarget,
  isFiltersShortcut,
  isSettingsShortcut,
  type SettingsTab,
} from '@/lib/settingsUi';
import { cn } from '@/lib/utils';
import type {
  AccountProfile,
  AvatarMap,
  FriendSummary,
  LiveFriendItem,
  TimeframeKey,
} from '@/types/api';
import { DJ_URI } from '@/types/library';

const loadFriendsTab = () => import('@/components/tabs/FriendsTab');
const loadLibraryPage = () => import('@/components/library/LibraryPage');
const loadActivityTab = () => import('@/components/tabs/ActivityTab');
const loadPersonTab = () => import('@/components/tabs/PersonTab');
const loadPodcasts = () => import('@/components/library/Podcasts');
const loadAlbumPage = () => import('@/components/library/AlbumPage');
const loadArtistPage = () => import('@/components/library/ArtistPage');
const loadPlaylistPage = () => import('@/components/library/PlaylistPage');
const loadRadioPage = () => import('@/components/library/RadioPage');
const loadSearchPage = () => import('@/components/library/SearchPage');
const loadDjPage = () => import('@/components/dj/DjPage');
const loadPlaylistsTab = () => import('@/components/tabs/PlaylistsTab');
const loadHistoryTab = () => import('@/components/tabs/HistoryTab');
const loadOverlapTab = () => import('@/components/tabs/OverlapTab');
const loadOverviewTab = () => import('@/components/tabs/OverviewTab');
const loadPartyTab = () => import('@/components/tabs/PartyTab');
const loadJamTab = () => import('@/components/tabs/JamTab');
const loadNowPlayingFullscreen = () => import('@/components/NowPlayingFullscreen');
const loadLyricsPage = () => import('@/components/lyrics/LyricsPage');

const ROUTE_LOADERS: Partial<Record<NavKey | SectionKey, () => Promise<unknown>>> = {
  friends: loadFriendsTab,
  profiles: loadFriendsTab,
  activity: loadActivityTab,
  library: loadLibraryPage,
  'library-playlists': loadLibraryPage,
  'library-albums': loadLibraryPage,
  'library-artists': loadLibraryPage,
  playlists: loadPlaylistsTab,
  history: loadHistoryTab,
  you: loadPersonTab,
  overview: loadPersonTab,
  taste: loadPersonTab,
  overlap: loadOverlapTab,
  'friend-stats': loadOverviewTab,
  party: loadPartyTab,
  jam: loadJamTab,
  search: loadSearchPage,
  artist: loadArtistPage,
  podcasts: loadPodcasts,
  show: loadPodcasts,
  album: loadAlbumPage,
  playlist: loadPlaylistPage,
  radio: loadRadioPage,
};

const preloadedRoutes = new Set<() => Promise<unknown>>();

/** Preloads the lazy chunk for a route or section at most once (retries after transient failure). */
function preloadRoute(routeOrTab: NavKey | SectionKey): void {
  const load = ROUTE_LOADERS[routeOrTab];
  if (!load || preloadedRoutes.has(load)) return;
  preloadedRoutes.add(load);
  void load().catch(() => {
    preloadedRoutes.delete(load);
  });
}

const FriendsTab = lazy(() => loadFriendsTab().then((m) => ({ default: m.FriendsTab })));
const ActivityTab = lazy(() => loadActivityTab().then((m) => ({ default: m.ActivityTab })));
const OverlapTab = lazy(() => loadOverlapTab().then((m) => ({ default: m.OverlapTab })));
const OverviewTab = lazy(() => loadOverviewTab().then((m) => ({ default: m.OverviewTab })));
const HistoryTab = lazy(() => loadHistoryTab().then((m) => ({ default: m.HistoryTab })));
const PlaylistsTab = lazy(() => loadPlaylistsTab().then((m) => ({ default: m.PlaylistsTab })));
const PersonTab = lazy(() => loadPersonTab().then((m) => ({ default: m.PersonTab })));
const PartyTab = lazy(() => loadPartyTab().then((m) => ({ default: m.PartyTab })));
const JamTab = lazy(() => loadJamTab().then((m) => ({ default: m.JamTab })));
const DjPage = lazy(() => loadDjPage().then((m) => ({ default: m.DjPage })));
const LibraryPage = lazy(() => loadLibraryPage().then((m) => ({ default: m.LibraryPage })));
const PodcastsPage = lazy(() => loadPodcasts().then((m) => ({ default: m.PodcastsPage })));
const ShowPage = lazy(() => loadPodcasts().then((m) => ({ default: m.ShowPage })));
const AlbumPage = lazy(() => loadAlbumPage().then((m) => ({ default: m.AlbumPage })));
const ArtistPage = lazy(() => loadArtistPage().then((m) => ({ default: m.ArtistPage })));
const PlaylistPage = lazy(() => loadPlaylistPage().then((m) => ({ default: m.PlaylistPage })));
const RadioPage = lazy(() => loadRadioPage().then((m) => ({ default: m.RadioPage })));
const SearchPage = lazy(() => loadSearchPage().then((m) => ({ default: m.SearchPage })));
const PartyGuestPage = lazy(() =>
  import('@/components/PartyGuestPage').then((m) => ({ default: m.PartyGuestPage })),
);
const SettingsDialog = lazy(() =>
  import('@/components/settings/SettingsDialog').then((m) => ({ default: m.SettingsDialog })),
);
const WhatsNew = lazy(() =>
  import('@/components/whatsnew/WhatsNew').then((m) => ({ default: m.WhatsNew })),
);
const LyricsPage = lazy(() => loadLyricsPage().then((m) => ({ default: m.LyricsPage })));
const NowPlayingFullscreen = lazy(() =>
  loadNowPlayingFullscreen().then((m) => ({ default: m.NowPlayingFullscreen })),
);
const Onboarding = lazy(() =>
  import('@/components/onboarding/Onboarding').then((m) => ({ default: m.Onboarding })),
);
const PlaybackQuestion = lazy(() =>
  import('@/components/onboarding/PlaybackQuestion').then((m) => ({ default: m.PlaybackQuestion })),
);
const LookQuestion = lazy(() =>
  import('@/components/onboarding/LookQuestion').then((m) => ({ default: m.LookQuestion })),
);
const JamDoor = lazy(() =>
  import('@/components/jam/JamDoor').then((m) => ({ default: m.JamDoor })),
);
const DemoWelcome = lazy(() =>
  import('@/components/demo/DemoWelcome').then((m) => ({ default: m.DemoWelcome })),
);
const DownloadDialog = lazy(() =>
  import('@/components/demo/DownloadDialog').then((m) => ({ default: m.DownloadDialog })),
);
const FiltersPopover = lazy(() =>
  import('@/components/FiltersPopover').then((m) => ({ default: m.FiltersPopover })),
);
/** How long a first visit waits to learn whether it needs the start screen. */
const START_WAIT_MS = 1500;
/** Delay before showing the logo on a slow start so fast responses (<200ms) never flash it. */
const START_MARK_DELAY_MS = 200;

function ColdStartOverlay() {
  const [showMark, setShowMark] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setShowMark(true), START_MARK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--bg-canvas)]"
      role="status"
      aria-live="polite"
      aria-label="Loading bside"
    >
      <div
        className={cn(
          'transition-opacity duration-300 ease-out',
          showMark ? 'opacity-100' : 'opacity-0',
        )}
      >
        <BrandMark size={40} animated={showMark} />
      </div>
    </div>
  );
}

const ROUTE_FALLBACK = <div className="min-h-0 w-full flex-1 bg-[var(--bg-canvas)]" />;
const START_FALLBACK = <ColdStartOverlay />;
const FULLSCREEN_FALLBACK = <div className="fixed inset-0 z-[45] bg-[var(--bg-canvas)]" />;
const LYRICS_FALLBACK = <div className="absolute inset-0 z-20 bg-[var(--bg-canvas)]" />;

/** Latches true on first open so closed overlays stay unloaded until needed, then keep exit motion. */
function useMountedOnce(open: boolean): boolean {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return mounted;
}

// A panel that was left open is in the first picture, so its file does not wait for the rest to be over.
if (wasSidePanelOpen()) sidePanelFile.preload();

const friendKey = (friend: LiveFriendItem) => friend.user_uri;
const LIBRARY_KEYS: readonly NavKey[] = [
  'library',
  'library-playlists',
  'library-albums',
  'library-artists',
] satisfies LibraryKey[];
/** Room for the whole left panel, and for the right one, next to a page. */
const LEFT_ROOM = '(min-width: 1100px)';
const RIGHT_ROOM = '(min-width: 1280px)';
const isLibraryKey = (tab: NavKey): tab is LibraryKey => LIBRARY_KEYS.includes(tab);
/** Heavy core tabs kept mounted via React 19 <Activity> after first visit for instant switching. */
const KEPT_ALIVE_TABS = new Set<NavKey>(['playlists', 'history', 'friend-stats']);

function AppShell() {
  const {
    activeTab,
    focusedContextUri,
    focusedFriendUri,
    friendTab,
    jamLink,
    thingUri,
    searchText,
    navigateTab: routeToTab,
    returnHomeFromRoom,
    navigatePlaylist: routeToPlaylist,
    replaceWithPlaylist,
    navigateFriend: routeToFriend,
    navigateThing: routeToThing,
    navigateSearch: routeToSearch,
    clearPlaylistContext,
    clearJamLink,
    stepKey,
    canGoBack,
    canGoForward,
    goBack,
    goForward,
  } = useAppRouter();
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [timeframe, setTimeframe] = useState<TimeframeKey>(DEFAULT_TIMEFRAME);
  const [refreshTick, setRefreshTick] = useState(0);
  const [statsUsers, setStatsUsers] = useState<string[]>([]);
  const [visitedTabs, setVisitedTabs] = useState<Set<NavKey>>(() =>
    KEPT_ALIVE_TABS.has(activeTab) ? new Set([activeTab]) : new Set(),
  );
  if (KEPT_ALIVE_TABS.has(activeTab) && !visitedTabs.has(activeTab)) {
    const next = new Set(visitedTabs);
    next.add(activeTab);
    setVisitedTabs(next);
  }
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const autoPromptedAuthRef = useRef(false);
  const [startSettled, setStartSettled] = useState(hasConnectedBefore);
  const publicDemo = usePublicDemo();
  const [openFromLink] = useState(() => window.location.hash === '#open-bside' && detectSystem() !== 'phone');
  const [demoWelcomeSeen, setDemoWelcomeSeen] = useState(() => !openFromLink && hasSeenDemoWelcome());
  const demoWelcomeOpen = publicDemo === true && !demoWelcomeSeen;
  const [downloadOpen, setDownloadOpen] = useState(isDownloadLink);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('account');
  // Signing out leaves the archived self-profile in the friends list, so remember it here
  // until Spotify is connected again.
  const [signedOutLocally, setSignedOutLocally] = useState(false);
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingLyricsOpen, setNowPlayingLyricsOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('bside:now-playing-lyrics') === 'true';
    } catch {
      return false;
    }
  });
  const [nowPlayingChromeVisible, setNowPlayingChromeVisible] = useState(true);
  const [nowPlayingTopSlot, setNowPlayingTopSlot] = useState<HTMLDivElement | null>(null);
  const [playerPopoverOpen, setPlayerPopoverOpen] = useState(false);

  const isDesktop = useMatches(DESKTOP);
  /** No side panels: everything in them is above the page or lies over it. */
  const isWide = useAppLook() === 'record' && isDesktop;
  const isRoom = isRoomPage(activeTab);
  const hasLeftRoom = useMatches(LEFT_ROOM);
  const leftPanel = useLeftPanel(hasLeftRoom);
  const hasRightRoom = useMatches(RIGHT_ROOM) && !isWide;
  const sidePanel = useSidePanel(hasRightRoom, nowPlayingOpen, isRoom);
  const { closeOver: closeLeftOver } = leftPanel;
  const { closeOver: closeRightOver } = sidePanel;
  const hasRoomBesideCover = useMatches(SIDE_BESIDE_COVER);
  const nowPlayingSide =
    nowPlayingOpen && sidePanel.isOver ? (hasRoomBesideCover ? 'beside' : 'instead') : null;
  const nowPlayingLyricsShown = nowPlayingLyricsOpen && nowPlayingSide !== 'instead';

  const [lyricsPageOpen, setLyricsPageOpen] = useState(false);
  /** Whatever lies over the page has done its part once somebody goes on, also to that very page. */
  const uncoverPage = useCallback(() => {
    setLyricsPageOpen(false);
    setNowPlayingOpen(false);
    closeLeftOver();
    closeRightOver();
  }, [closeLeftOver, closeRightOver]);
  const navigateTab = useCallback(
    (tab: NavKey) => {
      uncoverPage();
      routeToTab(tab);
    },
    [uncoverPage, routeToTab],
  );
  const navigatePlaylist = useCallback(
    (contextUri: string) => {
      uncoverPage();
      routeToPlaylist(contextUri);
    },
    [uncoverPage, routeToPlaylist],
  );
  const navigateFriend = useCallback(
    (friendUri: string | null, tab?: ProfileTab) => {
      uncoverPage();
      routeToFriend(friendUri, tab);
    },
    [uncoverPage, routeToFriend],
  );
  const navigateThing = useCallback(
    (uri: string) => {
      uncoverPage();
      routeToThing(uri);
    },
    [uncoverPage, routeToThing],
  );
  const navigateSearch = useCallback(
    (text: string) => {
      uncoverPage();
      routeToSearch(text);
    },
    [uncoverPage, routeToSearch],
  );
  // The back button and links from outside go around the ones above.
  useEffect(uncoverPage, [uncoverPage, stepKey]);
  // It stays under the fullscreen player until that one is there in full, and is back at once when it
  // leaves. Otherwise the page below both would flash up in between.
  const [nowPlayingCovers, setNowPlayingCovers] = useState(false);
  useEffect(() => {
    if (!nowPlayingOpen) return;
    const timer = window.setTimeout(() => setNowPlayingCovers(true), 400);
    return () => {
      window.clearTimeout(timer);
      setNowPlayingCovers(false);
    };
  }, [nowPlayingOpen]);
  const isBehindFullscreen = nowPlayingOpen && nowPlayingCovers;
  const lyricsPageShown = lyricsPageOpen && !isBehindFullscreen;
  const closeLyricsPage = useCallback(() => setLyricsPageOpen(false), []);

  const setLyricsPreference = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setNowPlayingLyricsOpen((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      try {
        window.localStorage.setItem('bside:now-playing-lyrics', String(value));
      } catch {
        // Ignore storage errors (private mode / restricted webviews).
      }
      return value;
    });
  }, []);

  const toggleNowPlayingLyrics = useCallback(() => {
    // The queue has the place of the lyrics as well, and gives it back.
    if (nowPlayingSide === 'instead') closeRightOver();
    setLyricsPreference(!nowPlayingLyricsShown);
  }, [nowPlayingSide, closeRightOver, setLyricsPreference, nowPlayingLyricsShown]);

  const handleToggleLyricsFromBar = useCallback(() => {
    setFiltersOpen(false);
    if (nowPlayingOpen) toggleNowPlayingLyrics();
    else setLyricsPageOpen((prev) => !prev);
  }, [nowPlayingOpen, toggleNowPlayingLyrics]);

  /** The fullscreen view takes the lyrics along if they are open in the window. */
  const toggleNowPlaying = useCallback(() => {
    setFiltersOpen(false);
    if (lyricsPageOpen && !nowPlayingOpen) setLyricsPreference(true);
    setNowPlayingOpen((prev) => !prev);
  }, [lyricsPageOpen, nowPlayingOpen, setLyricsPreference]);

  const [friends, setFriends] = useState<FriendSummary[]>([]);
  const [friendsLoaded, setFriendsLoaded] = useState(false);

  const handleHistoryAdded = useCallback(() => {
    invalidateResourceCache();
    setRefreshTick((t) => t + 1);
  }, []);

  const live = useLiveFeed({
    onHistoryAdded: handleHistoryAdded,
  });
  const { pollNow } = live;
  const serverGone = useServerGone();
  const wasGone = useRef(false);
  useEffect(() => {
    // What was missed in the meantime.
    if (wasGone.current && !serverGone) setRefreshTick((t) => t + 1);
    wasGone.current = serverGone;
  }, [serverGone]);
  const partyHost = usePartyHost();
  const jam = useJam();
  const isDjPage = thingUri === DJ_URI;
  useDjNews(live.snapshot?.status === 'live', isDjPage);
  /** The Jam whose link was pasted here. A link from outside is in the address (`jamLink`). */
  const [jamInvite, setJamInvite] = useState<JamInvite | null>(null);
  const updates = useUpdates();
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [whatsNewVersion, setWhatsNewVersion] = useState<string>(__APP_VERSION__);

  const openWhatsNew = useCallback(
    (version: string) => {
      setWhatsNewVersion(version);
      setWhatsNewOpen(true);
      void updates.loadNotes({ passive: false });
      const current = updates.status?.current;
      if (current && updates.status?.has_unseen_notes && compareVersions(version, current) <= 0) {
        void updates.markNotesSeen(current);
      }
    },
    [updates],
  );

  const handleRetryWhatsNew = useCallback(() => {
    void updates.loadNotes({ passive: false, force: true });
  }, [updates]);

  const [playbackSetup, setPlaybackSetup] = useState<{
    request: PlaybackSetup;
    account: string | null;
  } | null>(null);
  const playbackAccount = live.snapshot?.account_uri ?? live.snapshot?.account ?? null;
  const openPlaybackSetup = useCallback((request: PlaybackSetup) => {
    setNowPlayingOpen(false);
    setPlaybackSetup({ request, account: playbackAccount });
  }, [playbackAccount]);
  const handleSetupPlayback = useCallback(() => openPlaybackSetup('setup'), [openPlaybackSetup]);
  const closePlaybackSetup = useCallback(() => setPlaybackSetup(null), []);
  if (playbackSetup) {
    if (signedOutLocally || onboardingOpen || (playbackSetup.account && playbackAccount !== playbackSetup.account)) {
      setPlaybackSetup(null);
    } else if (!playbackSetup.account && playbackAccount) {
      setPlaybackSetup({ ...playbackSetup, account: playbackAccount });
    }
  }
  const canOfferPlayback =
    live.snapshot?.status === 'live' &&
    startSettled &&
    publicDemo === false &&
    !signedOutLocally &&
    !onboardingOpen &&
    !playbackSetup &&
    !settingsOpen &&
    !whatsNewOpen &&
    !jamInvite &&
    !jamLink;
  const canAskOnStart = canOfferPlayback && !nowPlayingOpen && !lyricsPageOpen;
  const lookQuestion = useLookQuestion(canAskOnStart && isDesktop);
  const lookQuestionOpen = lookQuestion.isAsking && isDesktop;
  const startScreenOpen = onboardingOpen || demoWelcomeOpen || lookQuestionOpen || !!playbackSetup;

  const activeJamInvite = jamInvite ?? (jamLink ? { link: jamLink } : null);
  const jamDoorBlocked = startScreenOpen || !startSettled || settingsOpen;
  const settingsMounted = useMountedOnce(settingsOpen);
  const whatsNewMounted = useMountedOnce(whatsNewOpen);
  const nowPlayingMounted = useMountedOnce(nowPlayingOpen);
  const onboardingMounted = useMountedOnce(onboardingOpen);
  const lookQuestionMounted = useMountedOnce(lookQuestionOpen);
  const jamDoorMounted = useMountedOnce(activeJamInvite !== null);
  const demoWelcomeMounted = useMountedOnce(demoWelcomeOpen);
  const downloadMounted = useMountedOnce(publicDemo === true && downloadOpen);

  // Pasting a Jam invitation link anywhere opens JamDoor even before its chunk has loaded.
  useEffect(() => {
    if (jamDoorMounted || jamDoorBlocked || isFramed()) return;
    const handlePaste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const pasted = event.clipboardData?.getData('text/plain').trim() ?? '';
      if (!isJamLink(pasted)) return;
      event.preventDefault();
      setJamInvite({ link: pasted });
    };
    document.addEventListener('paste', handlePaste);
    return () => document.removeEventListener('paste', handlePaste);
  }, [jamDoorMounted, jamDoorBlocked]);

  // Quietly loads only the most likely next screens when idle so startup stays light.
  // Less frequent routes preload on navigation hover/focus via `preloadRoute`.
  useEffect(() => {
    if (!startSettled) return;
    const initialRoutes: readonly NavKey[] = ['profiles', 'library', 'playlist'];
    return whenIdle(() => {
      for (const route of initialRoutes) preloadRoute(route);
      loadLaterParts();
    });
  }, [startSettled]);

  useAutoWhatsNew(canAskOnStart && !lookQuestionOpen, openWhatsNew);

  // Playing friends' current covers (the spotlight, the rows and Listen along switch
  // between them), ready before they're needed. Followed host cover is preloaded in PlayerBar.
  usePreloadCovers(
    [
      ...(live.snapshot?.friends ?? [])
        .filter((friend) => friend.playing)
        .map((friend) => friend.cover_url),
      ...(jam.state?.queue ?? []).slice(0, 3).map((song) => song.cover_url),
    ],
    'thumb',
  );

  // Without an account there is nothing to show, so the start screen opens on its own, once.
  // Before paint, so that the empty app never flashes up first.
  const liveStatus = live.snapshot?.status;
  useLayoutEffect(() => {
    if (liveStatus === 'live') {
      autoPromptedAuthRef.current = false;
      rememberConnected();
    } else if (liveStatus === 'unauthenticated' && !autoPromptedAuthRef.current) {
      autoPromptedAuthRef.current = true;
      setOnboardingOpen(true);
    }
    if (liveStatus && liveStatus !== 'connecting' && publicDemo !== null) setStartSettled(true);
  }, [liveStatus, publicDemo]);

  useEffect(() => {
    const timer = window.setTimeout(() => setStartSettled(true), START_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const handleOpenConnectSpotify = useCallback(() => {
    setSettingsOpen(false);
    setNowPlayingOpen(false);
    setOnboardingOpen(true);
  }, []);

  const handleDemoWelcomeClosed = useCallback(() => {
    rememberDemoWelcome();
    setDemoWelcomeSeen(true);
  }, []);

  const handleGetBside = useCallback(() => setDownloadOpen(true), []);

  const openSettings = useCallback((tab?: SettingsTab) => {
    setWhatsNewOpen(false);
    setFiltersOpen(false);
    setNowPlayingOpen(false);
    if (tab) setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const handleSpotifyConnected = useCallback(() => {
    setSignedOutLocally(false);
    clearResourceCache();
    clearSavedSongs();
    clearHeldSongs();
    clearSongOrders();
    clearGlimpses();
    void forgetKept();
    void pollNow();
    setRefreshTick((t) => t + 1);
  }, [pollNow]);

  const handleSignedOut = useCallback(() => {
    autoPromptedAuthRef.current = true;
    setSignedOutLocally(true);
    clearResourceCache();
    clearSavedSongs();
    clearHeldSongs();
    clearSongOrders();
    clearGlimpses();
    void forgetKept();
    void pollNow();
  }, [pollNow]);
  const days: number | null = timeframe === 'all' ? null : Number(timeframe);
  const section = sectionOf(activeTab);
  const sectionKey = section?.key ?? null;

  // Remember the last Library page across visits.
  const lastTabRef = useRef<Partial<Record<SectionKey, NavKey>>>({});
  useEffect(() => {
    if (sectionKey) lastTabRef.current[sectionKey] = activeTab;
  }, [sectionKey, activeTab]);

  const isGroupStats = activeTab === 'friend-stats';
  const hasFilterPopover = isGroupStats || activeTab === 'playlists' || activeTab === 'history';
  const hasFilters = hasFilterPopover || activeTab === 'overlap';
  useEffect(() => setFiltersOpen(false), [activeTab]);

  const handleNavigateTab = useCallback(
    (tab: NavKey) => {
      if (tab === activeTab) startAnew();
      startTransition(() => {
        navigateTab(tab);
      });
    },
    [activeTab, navigateTab],
  );

  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const openFolder = useCallback((path: string[]) => {
    uncoverPage();
    routeToTab('library-playlists', { [LIBRARY_FOLDER_PATH_KEY]: path });
  }, [uncoverPage, routeToTab]);

  const [isSearchWanted, setIsSearchWanted] = useState(false);
  const handleSearchFocused = useCallback(() => setIsSearchWanted(false), []);
  /** Puts away what covers the search field and goes to it. The page stays until something is typed. */
  const goToSearchField = useCallback(() => {
    uncoverPage();
    setWhatsNewOpen(false);
    setSettingsOpen(false);
    setFiltersOpen(false);
    const hasField = isWide || (isDesktop && !isRoom);
    if (!hasField) navigateSearch(searchText);
    setIsSearchWanted(true);
  }, [uncoverPage, isWide, isRoom, isDesktop, navigateSearch, searchText]);
  // Typing comes first, the page follows when there is time.
  const shownSearch = useDeferredValue(searchText);

  const handleSetTimeframe = useCallback((next: TimeframeKey) => {
    startTransition(() => {
      setTimeframe(next);
    });
  }, []);

  const handleSelectSection = useCallback(
    (key: SectionKey) => {
      const target = SECTIONS.find((s) => s.key === key)!;
      // Only Library reopens its last page. Your picture always opens Overview.
      const last = key === 'library' ? lastTabRef.current[key] : undefined;
      handleNavigateTab(last ?? target.tabs[0].value);
    },
    [handleNavigateTab],
  );

  const handlePreloadSection = useCallback((key: SectionKey) => {
    const target = SECTIONS.find((s) => s.key === key);
    if (!target) return;
    const last = key === 'library' ? lastTabRef.current[key] : undefined;
    preloadRoute(last ?? target.tabs[0].value);
  }, []);

  const handlePreloadTab = useCallback((tab: NavKey) => {
    preloadRoute(tab);
  }, []);

  /** What friends played from a playlist or an album, whether Spotify shows it or not. */
  const handleSelectRebuilt = useCallback(
    (contextUri: string) => {
      // People picked in the library earlier must not hide a playlist opened from elsewhere.
      if (sectionKey !== 'library') setSelectedUsers([]);
      startTransition(() => {
        navigatePlaylist(contextUri);
      });
    },
    [navigatePlaylist, sectionKey],
  );

  const handleOpenFriend = useCallback(
    (userUri: string) => {
      startTransition(() => {
        navigateFriend(userUri);
      });
    },
    [navigateFriend],
  );

  const handleOpenHistory = useCallback(
    (userUri: string) => {
      setSelectedUsers([userUri]);
      handleNavigateTab('history');
    },
    [handleNavigateTab],
  );

  // Keyboard shortcuts: Ctrl/Cmd+, opens settings and Ctrl/Cmd+K opens the palette; outside
  // text fields, "/" focuses search, "Shift+F" toggles fullscreen now-playing, and a bare "f"
  // toggles the filters in Library and Friends.
  const isAsked = startScreenOpen || downloadOpen || jamInvite !== null || jamLink !== null;
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (isSearchShortcut(event)) {
        event.preventDefault();
        if (event.repeat) return;
        if (paletteOpen) setPaletteOpen(false);
        else if (startSettled && !isAsked && !settingsOpen && !whatIsOnTop()) openPalette();
        return;
      }
      if (paletteOpen) return;
      if (isSettingsShortcut(event)) {
        event.preventDefault();
        if (!startScreenOpen) openSettings();
        return;
      }
      if (isEditableTarget(event.target)) return;
      // What is on top has the keys. Only the filters go away with the key that opened them.
      const isCovered = settingsOpen || startScreenOpen || whatIsOnTop() !== null;
      if (isCovered && !(filtersOpen && isFiltersShortcut(event))) return;
      if (isSearchFieldShortcut(event)) {
        if (!startSettled || isAsked) return;
        event.preventDefault();
        if (!event.repeat) goToSearchField();
        return;
      }
      if (canOpenMini() && isMiniHotkey(event)) {
        event.preventDefault();
        if (!event.repeat) openMini();
        return;
      }
      if (isNowPlayingHotkey(event)) {
        event.preventDefault();
        toggleNowPlaying();
        return;
      }
      if (isLyricsHotkey(event)) {
        // The fullscreen view has the same key for its own lyrics.
        if (nowPlayingOpen) return;
        event.preventDefault();
        setLyricsPageOpen((prev) => !prev);
        return;
      }
      if (!isFiltersShortcut(event)) return;
      // Only these two sections have filters, and the fullscreen view and the lyrics cover them.
      if (nowPlayingOpen || lyricsPageOpen) return;
      if (!hasFilters) return;
      event.preventDefault();
      setFiltersOpen((prev) => !prev);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isAsked,
    startSettled,
    paletteOpen,
    openPalette,
    goToSearchField,
    openSettings,
    settingsOpen,
    startScreenOpen,
    filtersOpen,
    nowPlayingOpen,
    lyricsPageOpen,
    hasFilters,
    toggleNowPlaying,
  ]);

  // Seamless background sync triggered by live activity changes (debounced 1500ms after initial hydration)
  const liveFingerprint = useMemo(() => {
    const list = live.snapshot?.friends;
    if (!list) return null;
    return list
      .map((f) => `${f.user_uri}:${f.track_uri}:${f.timestamp_ms}:${f.playing ? 1 : 0}`)
      .sort()
      .join('|');
  }, [live.snapshot]);

  const lastFingerprintRef = useRef<string | null>(null);

  useEffect(() => {
    if (liveFingerprint === null) return;
    if (lastFingerprintRef.current === null) {
      // Initial hydration — record baseline without triggering an extra refetch
      lastFingerprintRef.current = liveFingerprint;
      return;
    }
    if (liveFingerprint === lastFingerprintRef.current) return;

    lastFingerprintRef.current = liveFingerprint;
    const timerId = window.setTimeout(() => {
      // Nobody looks at a hidden window, and it catches up when it is shown again.
      if (document.visibilityState === 'visible') setRefreshTick((t) => t + 1);
    }, 1500);

    return () => window.clearTimeout(timerId);
  }, [liveFingerprint]);

  // Silent 30s background sync while tab is visible + refresh on return after >20s away
  const hiddenAtRef = useRef<number | null>(null);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setRefreshTick((t) => t + 1);
      }
    }, 30_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
      } else if (document.visibilityState === 'visible') {
        const hiddenAt = hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (hiddenAt !== null && Date.now() - hiddenAt > 20_000) {
          setRefreshTick((t) => t + 1);
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Silently fetch /api/friends on refreshTick without disruptive loading flashes or redundant re-renders
  useEffect(() => {
    let active = true;

    fetch('/api/friends')
      .then((res) => res.json())
      .then((data: unknown) => {
        if (!active) return;
        if (Array.isArray(data)) {
          setFriendsLoaded(true);
          setFriends((prev) => (isSame(prev, data) ? prev : (data as FriendSummary[])));
        }
      })
      .catch(() => {
        // Keep previous friend list if request fails
      });

    return () => {
      active = false;
    };
  }, [refreshTick]);

  const currentProfile = useMemo<AccountProfile | null>(() => {
    if (live.snapshot?.account_profile) {
      return live.snapshot.account_profile;
    }
    const selfFriend = friends.find((f) => f.is_self);
    if (selfFriend) {
      const username =
        live.snapshot?.account ||
        selfFriend.user_uri.split(':').pop() ||
        selfFriend.user_name;
      return {
        user_uri: selfFriend.user_uri,
        username,
        display_name: selfFriend.user_name,
        image_url: selfFriend.image_url,
      };
    }
    if (live.snapshot?.account_uri || live.snapshot?.account) {
      const username =
        live.snapshot.account ||
        live.snapshot.account_uri?.split(':').pop() ||
        'me';
      return {
        user_uri: live.snapshot.account_uri || `spotify:user:${username}`,
        username,
        display_name: live.snapshot.account || username,
        image_url: null,
      };
    }
    return null;
  }, [live.snapshot, friends]);
  // The songs of friends come with it, and it is the same nearly every time.
  const accountProfile = useSteady(currentProfile);

  const selfLiveItem = useMemo(() => {
    if (!live.snapshot?.friends) return null;
    return (
      live.snapshot.friends.find(
        (f) => f.is_self || (accountProfile && f.user_uri === accountProfile.user_uri),
      ) ?? null
    );
  }, [live.snapshot, accountProfile]);

  const selfUri = accountProfile?.user_uri ?? null;

  // The pages that are open now are there at once the next time. Before paint, for what was kept.
  const isSignedOut = signedOutLocally || liveStatus === 'unauthenticated';
  useLayoutEffect(() => {
    if (isSignedOut) void forgetKept();
    else if (selfUri !== null) return keepAnswersOf(selfUri);
  }, [isSignedOut, selfUri]);

  const friendOptions = useMemo<FriendOption[]>(() => {
    const map = new Map<string, FriendOption>();

    for (const f of friends) {
      map.set(f.user_uri, {
        user_uri: f.user_uri,
        user_name: f.user_name,
        image_url: f.image_url,
        play_count: f.total_plays,
        is_self: Boolean(
          f.is_self || (accountProfile && f.user_uri === accountProfile.user_uri),
        ),
        is_live: f.is_live,
      });
    }

    if (live.snapshot) {
      for (const lf of live.snapshot.friends) {
        const existing = map.get(lf.user_uri);
        map.set(lf.user_uri, {
          user_uri: lf.user_uri,
          user_name: existing?.user_name || lf.user_name,
          image_url: lf.user_image_url ?? existing?.image_url ?? null,
          play_count: existing?.play_count,
          is_self: Boolean(
            lf.is_self ||
              existing?.is_self ||
              (accountProfile && lf.user_uri === accountProfile.user_uri),
          ),
          is_live: lf.playing,
        });
      }
    }

    if (accountProfile && !map.has(accountProfile.user_uri)) {
      map.set(accountProfile.user_uri, {
        user_uri: accountProfile.user_uri,
        user_name: accountProfile.display_name || accountProfile.username,
        image_url: accountProfile.image_url,
        is_self: true,
        is_live: Boolean(selfLiveItem?.playing),
      });
    }

    return Array.from(map.values()).sort((a, b) => {
      if (Boolean(a.is_self) !== Boolean(b.is_self)) return a.is_self ? -1 : 1;
      if (Boolean(a.is_live) !== Boolean(b.is_live)) return a.is_live ? -1 : 1;
      const playDiff = (b.play_count ?? 0) - (a.play_count ?? 0);
      if (playDiff !== 0) return playDiff;
      return a.user_name.localeCompare(b.user_name);
    });
  }, [friends, live.snapshot, accountProfile, selfLiveItem]);

  const currentAvatars = useMemo<AvatarMap>(() => {
    const map: AvatarMap = {};
    const add = (userUri: string, name: string, imageUrl: string | null, isSelf: boolean) => {
      const existing = map[userUri];
      const entry = {
        user_uri: userUri,
        name: name || existing?.name || userUri,
        imageUrl: imageUrl ?? existing?.imageUrl ?? null,
        isSelf: Boolean(isSelf || existing?.isSelf),
      };
      map[userUri] = entry;
      if (entry.name) {
        const lower = entry.name.toLowerCase();
        map[lower] = entry;
        const trimmed = lower.trim();
        if (trimmed && trimmed !== lower) {
          map[trimmed] = entry;
        }
      }
    };

    for (const f of friends) {
      add(f.user_uri, f.user_name, f.image_url ?? null, Boolean(f.is_self));
    }
    for (const lf of live.snapshot?.friends ?? []) {
      add(lf.user_uri, lf.user_name, lf.user_image_url ?? null, Boolean(lf.is_self));
    }
    if (accountProfile) {
      const { user_uri, display_name, username, image_url } = accountProfile;
      add(user_uri, display_name || username, image_url ?? null, true);
    }
    return map;
  }, [friends, live.snapshot, accountProfile]);
  /** Another one only when somebody has a new name or picture, and not with every song. */
  const avatarMap = useSteady(currentAvatars);

  /** Wherever something is played from: its page, or what friends played from it if it has none. */
  const handleSelectPlaylist = useCallback(
    (contextUri: string) => {
      const uri = libraryUri(contextUri, selfUri);
      if (thingKeyOf(uri)) startTransition(() => navigateThing(uri));
      else handleSelectRebuilt(contextUri);
    },
    [selfUri, navigateThing, handleSelectRebuilt],
  );

  const handleOpenUri = useCallback(
    (uri: string) => {
      const isFriend = /^spotify:user:[^:]+$/.test(uri);
      if (isFriend) handleOpenFriend(uri);
      else handleSelectPlaylist(uri);
    },
    [handleOpenFriend, handleSelectPlaylist],
  );

  const showRebuilt = useCallback(
    (contextUri: string, { instead } = { instead: false }) => {
      setSelectedUsers([]);
      startTransition(() => (instead ? replaceWithPlaylist : navigatePlaylist)(contextUri));
    },
    [replaceWithPlaylist, navigatePlaylist],
  );

  const shownThing = useRef(thingUri);
  useEffect(() => {
    shownThing.current = thingUri;
  }, [thingUri]);
  const leaveThing = useCallback(
    (uri: string) => {
      if (shownThing.current === uri) startTransition(() => navigateTab('library'));
    },
    [navigateTab],
  );

  const libraryNav = useMemo(
    () => ({ selfUri, open: handleOpenUri, showRebuilt, leave: leaveThing }),
    [selfUri, handleOpenUri, showRebuilt, leaveThing],
  );

  const currentFriends = useMemo<LiveFriendItem[]>(
    () => (live.snapshot?.friends ?? []).filter((f) => !f.is_self && f.user_uri !== selfUri),
    [live.snapshot, selfUri],
  );
  // The own songs come with those of friends, and are none of their business.
  const otherFriends = useSteady(currentFriends);
  const playingFriends = useMemo(() => otherFriends.filter((f) => f.playing), [otherFriends]);
  const liveFriends = useStableOrder(playingFriends, friendKey);

  const libraryPeopleNow = useMemo(
    () => ({ liveFriends, friends: otherFriends, avatarMap }),
    [liveFriends, otherFriends, avatarMap],
  );

  useWarmPages({
    days,
    selfUri,
    snapshot: live.snapshot,
    summaries: friendsLoaded ? friends : null,
  });

  const filteredUsers = isGroupStats ? statsUsers : selectedUsers;
  const filteredPeople = useSteady(
    filteredUsers.map((uri) => friendOptions.find((f) => f.user_uri === uri)?.user_name ?? uri),
  );

  const partyActive = Boolean(partyHost.state?.active && !partyHost.state.is_jam);
  const partyPaused = partyHost.state?.status === 'paused';
  const partyGuestCount = partyHost.state?.stats.active_guests ?? 0;
  const party = useMemo(
    () => (partyActive ? { paused: partyPaused, guests: partyGuestCount } : null),
    [partyActive, partyPaused, partyGuestCount],
  );

  const jamListeners = jam.state && jam.isOn ? countListeners(jam.state.people) : null;
  const jamProtocol = activeJamProtocol(jam.state);

  const visibleAccountProfile =
    signedOutLocally && live.snapshot?.status !== 'live' ? null : accountProfile;
  const settingsShortcut = useMemo(() => {
    const keys = currentSettingsShortcutLabel().split(' ');
    return keys.join(keys[0] === '⌘' ? '' : '+');
  }, []);

  const canMoveInSong = jamButtons(jam.isOn ? jam.state : null).canMove;

  const openFromPlayer = useCallback(
    (tab: NavKey) => {
      setNowPlayingOpen(false);
      handleNavigateTab(tab);
    },
    [handleNavigateTab],
  );
  // One press and the room is there. If the preferred mode cannot start, open JamStart so the user
  // can switch modes or see what is needed.
  const openJam = useCallback(() => {
    if (jam.state?.role === 'none') {
      const preferred = preferredJamProtocol(jam.state);
      if (canStartProtocol(jam.state, preferred)) {
        void jam.start({ protocol: preferred });
      }
    }
    openFromPlayer('jam');
  }, [jam, openFromPlayer]);

  const openParty = useCallback(() => {
    if (partyHost.state && !partyHost.state.active) void partyHost.start();
    openFromPlayer('party');
  }, [partyHost, openFromPlayer]);

  const handleOpenSettings = useCallback(() => openSettings(), [openSettings]);
  const handleOpenAboutSettings = useCallback(() => openSettings('about'), [openSettings]);
  const handleOpenAccountSettings = useCallback(() => openSettings('account'), [openSettings]);
  const handleOpenLinksSettings = useCallback(() => openSettings('links'), [openSettings]);
  const handleOpenPlayerSettings = useCallback(() => openSettings('player'), [openSettings]);
  const handleOpenListenAlongSettings = useCallback(
    () => openSettings('listen-along'),
    [openSettings],
  );
  const handleOpenHome = useCallback(() => handleNavigateTab('home'), [handleNavigateTab]);
  const handleOpenFriends = useCallback(() => handleNavigateTab('profiles'), [handleNavigateTab]);
  const handleOpenLibrary = useCallback(() => handleNavigateTab('library'), [handleNavigateTab]);
  const handleCloseNowPlaying = useCallback(() => setNowPlayingOpen(false), []);
  const handleCloseFilters = useCallback(() => setFiltersOpen(false), []);
  const handleToggleFilters = useCallback(() => setFiltersOpen((prev) => !prev), []);
  const setFilterUsers = isGroupStats ? setStatsUsers : setSelectedUsers;
  const handleResetFilters = useCallback(() => {
    setFilterUsers([]);
    handleSetTimeframe(DEFAULT_TIMEFRAME);
  }, [setFilterUsers, handleSetTimeframe]);

  const handleOpenPartyFromSettings = useCallback(() => {
    setSettingsOpen(false);
    handleNavigateTab('party');
  }, [handleNavigateTab]);

  const closeJamDoor = useCallback(
    (tab?: NavKey) => {
      setJamInvite(null);
      clearJamLink(tab);
    },
    [clearJamLink],
  );
  const enterJam = useCallback(() => {
    setNowPlayingOpen(false);
    if (jamLink) closeJamDoor('jam');
    else {
      setJamInvite(null);
      handleNavigateTab('jam');
    }
  }, [jamLink, closeJamDoor, handleNavigateTab]);

  // Old links and clicks on your own face in a list also show the personal tabs.
  const profileTab = isProfileTab(activeTab)
    ? activeTab
    : sameUser(focusedFriendUri, selfUri) ? friendTab ?? 'overview' : null;
  const personUri = profileTab ? selfUri : focusedFriendUri;
  const onOwnProfile = profileTab !== null;
  const selectedSection = onOwnProfile ? 'you' : tabBarSection(activeTab);
  const openOwnProfile = useCallback(() => handleNavigateTab('overview'), [handleNavigateTab]);

  const accountBadge = useCallback(
    (layout: SidebarLayout | 'row') => (
      <AccountBadge
        profile={visibleAccountProfile}
        liveItem={selfLiveItem}
        active={onOwnProfile}
        onOpenProfile={openOwnProfile}
        onConnectSpotify={handleOpenConnectSpotify}
        onSignedOut={handleSignedOut}
        onOpenSettings={handleOpenAccountSettings}
        layout={layout}
      />
    ),
    [
      visibleAccountProfile,
      selfLiveItem,
      onOwnProfile,
      openOwnProfile,
      handleOpenConnectSpotify,
      handleSignedOut,
      handleOpenAccountSettings,
    ],
  );
  const sidebarFoot = useCallback(
    (layout: SidebarLayout) => (
      <>
        <UpdateNotice
          layout={layout}
          onOpenAbout={handleOpenAboutSettings}
          onOpenNotes={openWhatsNew}
        />
        <div className={layout === 'sidebar' ? 'border-t border-white/[0.07] p-2.5' : undefined}>
          {accountBadge(layout)}
        </div>
      </>
    ),
    [handleOpenAboutSettings, openWhatsNew, accountBadge],
  );

  const mobileUpdateNotice = useMemo(
    () => (
      <UpdateNotice
        layout="bar"
        onOpenAbout={handleOpenAboutSettings}
        onOpenNotes={openWhatsNew}
      />
    ),
    [handleOpenAboutSettings, openWhatsNew],
  );

  const personTimeControl = useMemo(
    () => <TimeControl value={timeframe} onChange={handleSetTimeframe} />,
    [timeframe, handleSetTimeframe],
  );

  const activeSidebarSection = onOwnProfile ? 'you' : sectionKey;
  const sidebar = useCallback(
    (layout: SidebarLayout) => (
      <Sidebar
        layout={layout}
        activeTab={activeTab}
        activeSection={activeSidebarSection}
        thingUri={thingUri}
        liveCount={liveFriends.length}
        party={party}
        jamListeners={jamListeners}
        settingsOpen={settingsOpen}
        settingsShortcut={settingsShortcut}
        openFolders={leftPanel.openFolders}
        foot={sidebarFoot}
        onSelectSection={handleSelectSection}
        onNavigate={handleNavigateTab}
        onPreloadSection={handlePreloadSection}
        onPreloadTab={handlePreloadTab}
        onOpenSettings={handleOpenSettings}
        onShrink={leftPanel.shrink}
        onExpand={leftPanel.expand}
        onToggleFolder={leftPanel.toggleFolder}
      />
    ),
    [
      activeTab,
      activeSidebarSection,
      thingUri,
      liveFriends.length,
      party,
      jamListeners,
      settingsOpen,
      settingsShortcut,
      leftPanel.openFolders,
      sidebarFoot,
      handleSelectSection,
      handleNavigateTab,
      handlePreloadSection,
      handlePreloadTab,
      handleOpenSettings,
      leftPanel.shrink,
      leftPanel.expand,
      leftPanel.toggleFolder,
    ],
  );
  // The frames and everything in them are drawn again only with another element, and a friend's next
  // song or a look for news gives them none.
  const leftLayout = isDesktop && (leftPanel.isStrip ? 'strip' : 'sidebar');
  const leftSide = useMemo(() => leftLayout && sidebar(leftLayout), [leftLayout, sidebar]);
  const leftOver = useMemo(
    () => leftPanel.isOver && sidebar('sidebar'),
    [leftPanel.isOver, sidebar],
  );

  const runningParty = partyActive ? partyHost.state : null;
  const rightSide = useMemo(
    () => (
      <LaterSidePanel
        tab={sidePanel.tab}
        onTabChange={sidePanel.open}
        onClose={sidePanel.close}
        jam={jam}
        party={runningParty}
        onOpenParty={openParty}
        onOpenJam={openJam}
      />
    ),
    [sidePanel.tab, sidePanel.open, sidePanel.close, jam, runningParty, openParty, openJam],
  );

  const arrows = useMemo(
    () => ({ canGoBack, canGoForward, onBack: goBack, onForward: goForward }),
    [canGoBack, canGoForward, goBack, goForward],
  );
  const search = useMemo(
    () => ({
      text: searchText,
      onSearch: navigateSearch,
      isWanted: isSearchWanted,
      onFocused: handleSearchFocused,
      onOpenPalette: openPalette,
    }),
    [searchText, navigateSearch, isSearchWanted, handleSearchFocused, openPalette],
  );
  const handleOpenJamLink = useCallback((link: string | null) => setJamInvite({ link }), []);
  const handleCloseOnboarding = useCallback(() => setOnboardingOpen(false), []);
  const handleCloseJamDoor = useCallback(() => closeJamDoor(), [closeJamDoor]);
  const handleCloseDownload = useCallback(() => setDownloadOpen(false), []);
  const rowNotice = useMemo(
    () => (
      <UpdateNotice
        layout="row"
        onOpenAbout={handleOpenAboutSettings}
        onOpenNotes={openWhatsNew}
      />
    ),
    [handleOpenAboutSettings, openWhatsNew],
  );
  const rowAccount = useMemo(() => accountBadge('row'), [accountBadge]);
  const topRow = useMemo(
    () => (
      <TopRow
        activeTab={activeTab}
        activeSection={selectedSection}
        party={party}
        jamListeners={jamListeners}
        arrows={arrows}
        search={search}
        settingsOpen={settingsOpen}
        settingsShortcut={settingsShortcut}
        updateNotice={rowNotice}
        account={rowAccount}
        onSelectSection={handleSelectSection}
        onNavigate={handleNavigateTab}
        onPreloadSection={handlePreloadSection}
        onPreloadTab={handlePreloadTab}
        onOpenSettings={handleOpenSettings}
      />
    ),
    [
      activeTab,
      selectedSection,
      party,
      jamListeners,
      arrows,
      search,
      settingsOpen,
      settingsShortcut,
      rowNotice,
      rowAccount,
      handleSelectSection,
      handleNavigateTab,
      handlePreloadSection,
      handlePreloadTab,
      handleOpenSettings,
    ],
  );
  const isSomebodyPlaying = liveFriends.length > 0;
  const topBars = useMemo(
    () => (
      <>
        {!isDesktop && (
          <MobileTopBar
            animated={isSomebodyPlaying}
            updateNotice={mobileUpdateNotice}
            isSearching={activeTab === 'search'}
            onOpenHome={handleOpenHome}
            onOpenSearch={goToSearchField}
            onOpenSettings={handleOpenSettings}
          />
        )}
        {(isDesktop ? !isRoom : activeTab === 'search') && <TopBar {...arrows} {...search} />}
      </>
    ),
    [
      isDesktop,
      isSomebodyPlaying,
      mobileUpdateNotice,
      activeTab,
      handleOpenHome,
      goToSearchField,
      handleOpenSettings,
      isRoom,
      arrows,
      search,
    ],
  );

  // Each part of the page on its own: what one of them shows leaves the others as they are, and all
  // that are not shown are the same nothing every time.
  const partyGuests = party?.guests ?? null;
  const sectionBar = useMemo(
    () =>
      // The page of one friend is about them, like that of an artist.
      section &&
      !personUri &&
      !onOwnProfile && (
        <SectionBar
          section={section}
          activeTab={activeTab}
          onTabChange={handleNavigateTab}
          onPreloadTab={handlePreloadTab}
          hiddenOnPhones={focusedContextUri != null}
        >
          {section.key === 'home' ? (
            <StartButtons
              partyGuests={partyGuests}
              jamListeners={jamListeners}
              jamProtocol={jamProtocol}
              onOpenJam={openJam}
              onOpenParty={openParty}
            />
          ) : activeTab === 'activity' || activeTab === 'overlap' ? (
            <TimeControl value={timeframe} onChange={handleSetTimeframe} />
          ) : isLibraryKey(activeTab) ? (
            <LibrarySort view={activeTab} />
          ) : hasFilterPopover ? (
            <LibraryFilterButton
              buttonRef={filtersButtonRef}
              open={filtersOpen}
              timeframe={timeframe}
              besideTitle={isGroupStats}
              people={filteredPeople}
              onToggle={handleToggleFilters}
              onReset={handleResetFilters}
            />
          ) : null}
        </SectionBar>
      ),
    [
      section,
      personUri,
      onOwnProfile,
      activeTab,
      handleNavigateTab,
      handlePreloadTab,
      focusedContextUri,
      partyGuests,
      jamListeners,
      jamProtocol,
      openJam,
      openParty,
      timeframe,
      handleSetTimeframe,
      hasFilterPopover,
      filtersOpen,
      isGroupStats,
      filteredPeople,
      handleToggleFilters,
      handleResetFilters,
    ],
  );

  const isOnPlaylists = activeTab === 'playlists';
  const playlistsNow = useMemo(
    () => (isOnPlaylists ? { refreshTick, liveSnapshot: live.snapshot, avatarMap } : null),
    [isOnPlaylists, refreshTick, live.snapshot, avatarMap],
  );
  const hasPlaylists = visitedTabs.has('playlists');
  const playlistsTab = useMemo(
    () =>
      hasPlaylists && (
        <KeptTab now={playlistsNow}>
          {(now) => (
            <div className="flex min-h-0 flex-1 w-full flex-col overflow-hidden">
              <ErrorBoundary variant="route" resetKey={focusedContextUri ?? 'playlists'}>
                <Suspense fallback={ROUTE_FALLBACK}>
                  <PlaylistsTab
                    {...now}
                    selectedUsers={selectedUsers}
                    days={days}
                    focusedContextUri={focusedContextUri}
                    onClearFocusedContext={clearPlaylistContext}
                    onSelectContextUri={handleSelectRebuilt}
                    onOpenFriend={handleOpenFriend}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
        </KeptTab>
      ),
    [
      hasPlaylists,
      playlistsNow,
      focusedContextUri,
      selectedUsers,
      days,
      clearPlaylistContext,
      handleSelectRebuilt,
      handleOpenFriend,
    ],
  );

  const isOnHistory = activeTab === 'history';
  const historyNow = useMemo(
    () => (isOnHistory ? { stepKey, refreshTick, avatarMap } : null),
    [isOnHistory, stepKey, refreshTick, avatarMap],
  );
  const hasHistory = visitedTabs.has('history');
  const historyTab = useMemo(
    () =>
      hasHistory && (
        <KeptTab now={historyNow}>
          {(now) => (
            <PagePlace stepKey={now.stepKey}>
              <ErrorBoundary variant="route" resetKey="history">
                <Suspense fallback={ROUTE_FALLBACK}>
                  <HistoryTab
                    selectedUsers={selectedUsers}
                    days={days}
                    refreshTick={now.refreshTick}
                    avatarMap={now.avatarMap}
                    onSelectPlaylist={handleSelectPlaylist}
                    onOpenFriend={handleOpenFriend}
                  />
                </Suspense>
              </ErrorBoundary>
            </PagePlace>
          )}
        </KeptTab>
      ),
    [hasHistory, historyNow, selectedUsers, days, handleSelectPlaylist, handleOpenFriend],
  );

  const statsNow = useMemo(
    () => (isGroupStats ? { stepKey, refreshTick, avatarMap } : null),
    [isGroupStats, stepKey, refreshTick, avatarMap],
  );
  const hasStats = visitedTabs.has('friend-stats');
  const statsTab = useMemo(
    () =>
      hasStats && (
        <KeptTab now={statsNow}>
          {(now) => (
            <PagePlace stepKey={now.stepKey}>
              <ErrorBoundary variant="route" resetKey="friend-stats">
                <Suspense fallback={ROUTE_FALLBACK}>
                  <OverviewTab
                    selectedUsers={statsUsers}
                    days={days}
                    refreshTick={now.refreshTick}
                    avatarMap={now.avatarMap}
                    onSelectPlaylist={handleSelectPlaylist}
                    onOpenFriend={handleOpenFriend}
                  />
                </Suspense>
              </ErrorBoundary>
            </PagePlace>
          )}
        </KeptTab>
      ),
    [hasStats, statsNow, statsUsers, days, handleSelectPlaylist, handleOpenFriend],
  );

  const libraryPage = useMemo(
    () =>
      (isLibraryKey(activeTab) ||
        activeTab === 'podcasts' ||
        activeTab === 'search' ||
        (thingUri !== null && !isDjPage)) && (
        <PagePlace
          key={thingUri ?? (isLibraryKey(activeTab) ? 'library' : activeTab)}
          stepKey={stepKey}
          subject={shownSearch}
        >
          {isLibraryKey(activeTab) && <LibraryPage key={stepKey} view={activeTab} />}
          {activeTab === 'search' && <SearchPage text={shownSearch} />}
          {activeTab === 'artist' && thingUri && <ArtistPage uri={thingUri} />}
          {activeTab === 'podcasts' && <PodcastsPage key={stepKey} />}
          {activeTab === 'show' && thingUri && <ShowPage uri={thingUri} />}
          {activeTab === 'album' && thingUri && <AlbumPage uri={thingUri} />}
          {activeTab === 'radio' && thingUri && <RadioPage uri={thingUri} />}
          {activeTab === 'playlist' && thingUri && <PlaylistPage uri={thingUri} />}
        </PagePlace>
      ),
    [activeTab, thingUri, isDjPage, stepKey, shownSearch],
  );

  const homePage = useMemo(
    () =>
      activeTab === 'home' && (
        <PagePlace stepKey={stepKey}>
          <HomePage
            live={live}
            summaries={friends}
            onOpenFriends={handleOpenFriends}
            onOpenLibrary={handleOpenLibrary}
            onConnectSpotify={handleOpenConnectSpotify}
          />
        </PagePlace>
      ),
    [
      activeTab,
      stepKey,
      live,
      friends,
      handleOpenFriends,
      handleOpenLibrary,
      handleOpenConnectSpotify,
    ],
  );

  const friendsPage = useMemo(
    () =>
      activeTab === 'profiles' &&
      !focusedFriendUri && (
        <PagePlace stepKey={stepKey}>
          <FriendsTab
            live={live}
            summaries={friends}
            onConnectSpotify={handleOpenConnectSpotify}
          />
        </PagePlace>
      ),
    [activeTab, focusedFriendUri, stepKey, live, friends, handleOpenConnectSpotify],
  );

  const ownName =
    friends.find((f) => f.is_self)?.user_name ||
    accountProfile?.display_name ||
    accountProfile?.username ||
    '';
  const overlapPage = useMemo(
    () =>
      activeTab === 'overlap' && (
        <PagePlace stepKey={stepKey}>
          <div className="@container/page">
            <div className="px-5 pb-12 @min-[600px]/page:px-8">
              <OverlapTab
                key={selfUri}
                personName={ownName}
                showFilters={filtersOpen}
                onToggleFilters={handleToggleFilters}
                days={days}
                refreshTick={refreshTick}
              />
            </div>
          </div>
        </PagePlace>
      ),
    [activeTab, stepKey, selfUri, ownName, filtersOpen, handleToggleFilters, days, refreshTick],
  );

  const activityPage = useMemo(
    () =>
      activeTab === 'activity' && (
        <PagePlace stepKey={stepKey}>
          <ActivityTab days={days} />
        </PagePlace>
      ),
    [activeTab, stepKey, days],
  );

  const handleProfileTab = useCallback(
    (tab: ProfileTab) => {
      if (onOwnProfile) handleNavigateTab(tab);
      else navigateFriend(personUri, tab);
    },
    [onOwnProfile, handleNavigateTab, navigateFriend, personUri],
  );
  const handleAllMatches = useCallback(() => handleNavigateTab('overlap'), [handleNavigateTab]);
  const handleOpenTaste = useCallback(
    (uri: string) => navigateFriend(uri, 'taste'),
    [navigateFriend],
  );
  const personTab = profileTab ?? friendTab ?? 'overview';
  const personPage = useMemo(
    () =>
      personUri && (
        <PagePlace key={personUri} stepKey={stepKey}>
          <PersonTab
            uri={personUri}
            profileTab={personTab}
            onProfileTabChange={handleProfileTab}
            onAllMatches={handleAllMatches}
            onOpenTaste={handleOpenTaste}
            days={days}
            timeControl={personTimeControl}
            refreshTick={refreshTick}
            avatarMap={avatarMap}
            liveSnapshot={live.snapshot}
            selfUri={selfUri}
            onOpenFriend={handleOpenFriend}
            onSelectPlaylist={handleSelectPlaylist}
            onOpenHistory={handleOpenHistory}
          />
        </PagePlace>
      ),
    [
      personUri,
      stepKey,
      personTab,
      handleProfileTab,
      handleAllMatches,
      handleOpenTaste,
      days,
      personTimeControl,
      refreshTick,
      avatarMap,
      live.snapshot,
      selfUri,
      handleOpenFriend,
      handleSelectPlaylist,
      handleOpenHistory,
    ],
  );

  const partyPage = useMemo(
    () =>
      activeTab === 'party' && (
        /* Omit layout/paint containment here so PartyPresent's non-portaled fixed inset-0 overlay still covers the full viewport. */
        <PagePlace stepKey={stepKey} className="[contain:style]">
          <PageTransition className="w-full">
            <PartyTab
              party={partyHost}
              onExit={returnHomeFromRoom}
              onOpenLinks={handleOpenLinksSettings}
              onOpenPlayerSettings={handleSetupPlayback}
            />
          </PageTransition>
        </PagePlace>
      ),
    [
      activeTab,
      stepKey,
      partyHost,
      returnHomeFromRoom,
      handleOpenLinksSettings,
      handleSetupPlayback,
    ],
  );

  const jamPage = useMemo(
    () =>
      activeTab === 'jam' && (
        <PagePlace stepKey={stepKey}>
          <PageTransition className="w-full">
            <JamTab
              jam={jam}
              onExit={returnHomeFromRoom}
              profile={visibleAccountProfile}
              onOpenLink={handleOpenJamLink}
              onOpenPlayerSettings={handleSetupPlayback}
            />
          </PageTransition>
        </PagePlace>
      ),
    [
      activeTab,
      stepKey,
      jam,
      returnHomeFromRoom,
      visibleAccountProfile,
      handleOpenJamLink,
      handleSetupPlayback,
    ],
  );

  const routeResetKey = `${activeTab}:${thingUri ?? ''}:${focusedFriendUri ?? ''}:${focusedContextUri ?? ''}`;
  const isNotConnected = onOwnProfile && !personUri;
  const page = useMemo(
    () => (
      <>
        {sectionBar}
        {playlistsTab}
        {historyTab}
        {statsTab}
        <ErrorBoundary variant="route" resetKey={routeResetKey}>
          <Suspense fallback={ROUTE_FALLBACK}>
            {isDjPage && <DjPage />}
            {libraryPage}
            {homePage}
            {friendsPage}
            {overlapPage}
            {activityPage}
            {isNotConnected && (
              <div className="flex flex-1 items-center justify-center">
                {friendsLoaded && (
                  <button type="button" className="cursor-pointer rounded-full bg-white px-5 py-3 text-sm font-semibold text-black" onClick={handleOpenConnectSpotify}>
                    Connect Spotify
                  </button>
                )}
              </div>
            )}
            {personPage}
            {partyPage}
            {jamPage}
          </Suspense>
        </ErrorBoundary>
      </>
    ),
    [
      sectionBar,
      playlistsTab,
      historyTab,
      statsTab,
      routeResetKey,
      isDjPage,
      libraryPage,
      homePage,
      friendsPage,
      overlapPage,
      activityPage,
      isNotConnected,
      friendsLoaded,
      handleOpenConnectSpotify,
      personPage,
      partyPage,
      jamPage,
    ],
  );

  const cover = useMemo(
    () =>
      lyricsPageShown && (
        <Suspense fallback={LYRICS_FALLBACK}>
          <LyricsPage
            onClose={closeLyricsPage}
            profile={visibleAccountProfile}
            avatarMap={avatarMap}
            isCovered={nowPlayingOpen}
            fadesIn={!nowPlayingCovers}
            canMove={canMoveInSong}
          />
        </Suspense>
      ),
    [
      lyricsPageShown,
      closeLyricsPage,
      visibleAccountProfile,
      avatarMap,
      nowPlayingOpen,
      nowPlayingCovers,
      canMoveInSong,
    ],
  );

  return (
    <MotionConfig reducedMotion="user">
      <JamStateProvider value={jam.isOn ? jam.state : null}>
        <LibraryProvider
          nav={libraryNav}
          refreshTick={refreshTick}
          people={libraryPeopleNow}
          avatarMap={avatarMap}
        >
        <TooltipProvider delayDuration={180}>
          <div
            inert={startScreenOpen || !startSettled}
            className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
          >
            {publicDemo && <DemoStrip onGet={handleGetBside} />}
            {serverGone && <GoneStrip />}
            <div className="relative flex min-h-0 flex-1 flex-col">
              <BehindFullscreenProvider value={isBehindFullscreen}>
                <div
                  data-covered={isBehindFullscreen ? '1' : undefined}
                  inert={isBehindFullscreen}
                  style={isBehindFullscreen ? { contentVisibility: 'hidden' } : undefined}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  {isWide ? (
                    <WideFrame
                      top={topRow}
                      page={page}
                      isContainer={activeTab !== 'party'}
                      over={sidePanel.isOver && !nowPlayingOpen && rightSide}
                      onCloseOver={closeRightOver}
                      cover={cover}
                    />
                  ) : (
                    <PanelFrame
                      left={leftSide}
                      isLeftStrip={leftPanel.isStrip}
                      onLeftStripChange={hasLeftRoom ? leftPanel.setStrip : undefined}
                      leftOver={leftOver}
                      onCloseLeft={closeLeftOver}
                      right={sidePanel.isBeside && rightSide}
                      rightOver={sidePanel.isOver && !nowPlayingOpen && rightSide}
                      onCloseRight={closeRightOver}
                      top={topBars}
                      page={page}
                      isContainer={activeTab !== 'party'}
                      cover={cover}
                    />
                  )}
                </div>
              </BehindFullscreenProvider>
              {/* Here and not in the view itself, so that it ends where the player bar begins. */}
              <NowPlayingSide
                open={nowPlayingSide !== null}
                isQuiet={!nowPlayingChromeVisible}
                onClose={closeRightOver}
              >
                {rightSide}
              </NowPlayingSide>
            </div>

            <AppAccent />
            <EditLayer />
            {/* Persistent Full-Width Studio Player Dock */}
            <PlayerBar
              avatarMap={avatarMap}
              onToggleNowPlaying={toggleNowPlaying}
              lyricsOpen={nowPlayingOpen ? nowPlayingLyricsShown : lyricsPageOpen}
              onToggleLyrics={handleToggleLyricsFromBar}
              immersive={nowPlayingOpen}
              immersiveHidden={nowPlayingOpen && !nowPlayingChromeVisible}
              immersiveTopSlot={nowPlayingOpen ? nowPlayingTopSlot : null}
              onPopoverOpenChange={setPlayerPopoverOpen}
              queueOpen={sidePanel.isOpen}
              onToggleQueue={isRoom && !nowPlayingOpen ? undefined : sidePanel.toggle}
              onOpenThing={handleOpenUri}
              liveFriends={liveFriends}
              onSelectPlaylist={handleSelectPlaylist}
              onOpenListenAlongSettings={handleOpenListenAlongSettings}
              jam={jam}
              onSetupPlayback={handleSetupPlayback}
              jamOpen={activeTab === 'jam' && !nowPlayingOpen}
              onOpenJam={openJam}
              onOpenPlayerSettings={handleOpenPlayerSettings}
            />

            {!nowPlayingOpen && (
              <MobileTabBar
                profile={visibleAccountProfile}
                activeSection={selectedSection}
                liveCount={liveFriends.length}
                onSelectSection={handleSelectSection}
                onPreloadSection={handlePreloadSection}
              />
            )}

            {filtersOpen && hasFilterPopover && (
              <Suspense fallback={null}>
                <FiltersPopover
                  open
                  onClose={handleCloseFilters}
                  anchorRef={filtersButtonRef}
                  align="end"
                  timeframe={timeframe}
                  onTimeframeChange={handleSetTimeframe}
                  friends={friendOptions}
                  selectedUsers={filteredUsers}
                  onSelectedUsersChange={setFilterUsers}
                />
              </Suspense>
            )}
            {paletteOpen && !isAsked && (
              <CommandPalette
                onClose={() => setPaletteOpen(false)}
                onNavigate={handleNavigateTab}
                onFolder={openFolder}
                onSearch={navigateSearch}
                onSettings={handleOpenSettings}
                onJam={openJam}
                onParty={openParty}
                inJam={jam.isOn}
                inParty={partyActive}
                canMove={canMoveInSong}
                onLyrics={handleToggleLyricsFromBar}
                onFullscreen={toggleNowPlaying}
                look={isDesktop ? (isWide ? 'record' : 'panels') : null}
              />
            )}
            {settingsMounted && (
              <Suspense fallback={null}>
                <SettingsDialog
                  open={settingsOpen}
                  onOpenChange={setSettingsOpen}
                  tab={settingsTab}
                  onTabChange={setSettingsTab}
                  profile={visibleAccountProfile}
                  selfLiveItem={selfLiveItem ?? null}
                  friends={friendOptions}
                  liveFriends={otherFriends}
                  party={partyHost.state}
                  jam={jam}
                  onOpenParty={handleOpenPartyFromSettings}
                  onOpenNotes={openWhatsNew}
                  onConnectSpotify={handleOpenConnectSpotify}
                  onSignedOut={handleSignedOut}
                />
              </Suspense>
            )}
            {whatsNewMounted && (
              <Suspense fallback={null}>
                <WhatsNew
                  open={whatsNewOpen}
                  onOpenChange={setWhatsNewOpen}
                  version={whatsNewVersion}
                  updatedFrom={updates.status?.updated_from}
                  currentVersion={updates.status?.current ?? __APP_VERSION__}
                  releases={updates.notes.releases}
                  loading={updates.notes.loading}
                  failed={updates.notes.failed}
                  onRetry={handleRetryWhatsNew}
                />
              </Suspense>
            )}
            {nowPlayingMounted && (
              <Suspense fallback={nowPlayingOpen ? FULLSCREEN_FALLBACK : null}>
                <NowPlayingFullscreen
                  open={nowPlayingOpen}
                  onClose={handleCloseNowPlaying}
                  avatarMap={avatarMap}
                  profile={visibleAccountProfile}
                  onChromeVisibleChange={setNowPlayingChromeVisible}
                  topActionsRef={setNowPlayingTopSlot}
                  keepChrome={playerPopoverOpen}
                  lyricsOpen={nowPlayingLyricsShown}
                  onToggleLyrics={toggleNowPlayingLyrics}
                  side={nowPlayingSide}
                  canMove={canMoveInSong}
                  onOpenPlayerSettings={handleSetupPlayback}
                />
              </Suspense>
            )}
          </div>
          {!startSettled && <ColdStartOverlay />}
          {onboardingMounted && (
            <Suspense fallback={onboardingOpen ? START_FALLBACK : null}>
              <Onboarding
                open={onboardingOpen}
                snapshot={live.snapshot}
                hasArchive={friends.length > 0}
                onConnected={handleSpotifyConnected}
                onClose={handleCloseOnboarding}
              />
            </Suspense>
          )}
          <PlaybackInvitation
            canAsk={canAskOnStart && !lookQuestionOpen && !isRoom}
            canPlay={canOfferPlayback && !lookQuestionOpen}
            onOpen={openPlaybackSetup}
          />
          {playbackSetup && (
            <Suspense fallback={START_FALLBACK}>
              <PlaybackQuestion
                request={playbackSetup.request}
                profile={visibleAccountProfile}
                friends={live.snapshot?.friends ?? []}
                onClose={closePlaybackSetup}
              />
            </Suspense>
          )}
          {lookQuestionMounted && (
            <Suspense fallback={lookQuestionOpen ? START_FALLBACK : null}>
              <LookQuestion
                open={lookQuestionOpen}
                profile={visibleAccountProfile}
                friends={live.snapshot?.friends ?? []}
                onClose={lookQuestion.close}
              />
            </Suspense>
          )}
          {jamDoorMounted && (
            <Suspense fallback={null}>
              <JamDoor
                jam={jam}
                profile={visibleAccountProfile}
                invite={activeJamInvite}
                isBlocked={jamDoorBlocked}
                onInvite={setJamInvite}
                onEnter={enterJam}
                onClose={handleCloseJamDoor}
              />
            </Suspense>
          )}
          {demoWelcomeMounted && (
            <Suspense fallback={demoWelcomeOpen ? START_FALLBACK : null}>
              <DemoWelcome
                open={demoWelcomeOpen}
                openFromLink={openFromLink}
                onClose={handleDemoWelcomeClosed}
                onGet={handleGetBside}
              />
            </Suspense>
          )}
          {downloadMounted && (
            <Suspense fallback={null}>
              <DownloadDialog
                open={publicDemo === true && downloadOpen}
                onClose={handleCloseDownload}
              />
            </Suspense>
          )}
        </TooltipProvider>
      </LibraryProvider>
      </JamStateProvider>
    </MotionConfig>
  );
}

const MiniPlayer = lazy(() => import('@/components/mini/MiniPlayer'));

export function App() {
  const [guestPartyCode, setGuestPartyCode] = useState<string | null>(() =>
    typeof window !== 'undefined' ? extractGuestPartyCode(window.location.pathname) : null,
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncHidden = () => {
      if (document.hidden) document.documentElement.dataset.pageHidden = '1';
      else delete document.documentElement.dataset.pageHidden;
    };
    syncHidden();
    document.addEventListener('visibilitychange', syncHidden);
    return () => {
      document.removeEventListener('visibilitychange', syncHidden);
      delete document.documentElement.dataset.pageHidden;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      setGuestPartyCode(extractGuestPartyCode(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const guestApi = useMemo(
    () => (guestPartyCode ? directPartyGuest(guestPartyCode) : null),
    [guestPartyCode],
  );

  if (guestApi) {
    return (
      <Suspense fallback={<div className="h-dvh w-full bg-[var(--bg-canvas)]" />}>
        <PartyGuestPage key={guestPartyCode} api={guestApi} />
      </Suspense>
    );
  }

  return (
    <PasswordGate>
      <PlaybackProvider>
        {/* Only for a desktop app from before the page `/mini`, which opens `/` in this window too. */}
        {isMini() ? (
          <Suspense fallback={null}>
            <MiniPlayer />
          </Suspense>
        ) : (
          <SoloistProvider>
            <UpdatesProvider>
              <AppShell />
            </UpdatesProvider>
          </SoloistProvider>
        )}
      </PlaybackProvider>
    </PasswordGate>
  );
}

export default App;
