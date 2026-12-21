import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Clock,
  GitCompare,
  Headphones,
  ListMusic,
  Menu,
  QrCode,
  Radio,
  Settings,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EASE_OUT_EXPO, PageTransition, SPRING_SNAPPY } from '@/components/ui/motion';
import { AccountBadge } from '@/components/AccountBadge';
import { BrandMark } from '@/components/BrandMark';
import { SpotifyConnectModal } from '@/components/SpotifyConnectModal';
import { FiltersPopover } from '@/components/FiltersPopover';
import { DEFAULT_TIMEFRAME, TimeControl } from '@/components/shell/TimeControl';
import { SettingsDialog } from '@/components/settings/SettingsDialog';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { InfoTooltip } from '@/components/InfoTooltip';
import { LiveNowSection } from '@/components/LiveNowSection';
import { NowPlayingFullscreen } from '@/components/NowPlayingFullscreen';
import { PlayerBar } from '@/components/PlayerBar';
import { PixelEq } from '@/components/PixelEq';
import { RollingNumber } from '@/components/RollingNumber';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { OverviewTab } from '@/components/tabs/OverviewTab';
import { HistoryTab } from '@/components/tabs/HistoryTab';
import { ListenAlongTab } from '@/components/tabs/ListenAlongTab';
import { PartyTab } from '@/components/tabs/PartyTab';
import { PlaylistsTab } from '@/components/tabs/PlaylistsTab';
import { OverlapTab } from '@/components/tabs/OverlapTab';
import { ProfilesTab } from '@/components/tabs/ProfilesTab';
import { PartyGuestPage } from '@/components/PartyGuestPage';
import { PlaybackProvider, useListenAlongState } from '@/headless';
import { extractGuestPartyCode, useAppRouter, type NavKey } from '@/hooks/useAppRouter';
import { useLiveFeed } from '@/hooks/useLiveFeed';
import { usePartyHost } from '@/hooks/usePartyHost';
import { usePreloadCovers } from '@/hooks/usePreloadCovers';
import { useCoverAccent } from '@/lib/extractColor';
import { isNowPlayingHotkey } from '@/lib/nowPlaying';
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

const NAV_ITEMS: { key: NavKey; label: string; icon: typeof Radio }[] = [
  { key: 'live', label: 'Live', icon: Radio },
  { key: 'listen-along', label: 'Listen along', icon: Headphones },
  { key: 'party', label: 'Party queue', icon: QrCode },
  { key: 'overview', label: 'Overview', icon: BarChart3 },
  { key: 'history', label: 'History', icon: Clock },
  { key: 'playlists', label: 'Playlists', icon: ListMusic },
  { key: 'overlap', label: 'Overlap', icon: GitCompare },
  { key: 'profiles', label: 'Friends', icon: Users },
];

const SidebarLiveRow = memo(function SidebarLiveRow({
  friend,
  avatarUrl,
  isSelected,
  onClick,
  onContextMenu,
}: {
  friend: LiveFriendItem;
  avatarUrl: string | null;
  isSelected: boolean;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const palette = useCoverAccent(friend.cover_url, friend.track_uri || friend.track_name);
  const listenAlong = useListenAlongState();
  const following = !friend.is_self && listenAlong.isFollowing(friend.user_uri);

  return (
    <button
      type="button"
      onClick={onClick}
      onContextMenu={onContextMenu}
      title={`${friend.user_name} · ${friend.track_name}`}
      className={cn(
        'tactile-press group flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors',
        isSelected
          ? 'bg-white/[0.11] text-white'
          : following
            ? 'bg-white/[0.06] text-white'
            : 'hover:bg-white/[0.055]',
      )}
    >
      <UserAvatar
        name={friend.user_name}
        imageUrl={avatarUrl}
        size="sm"
        isLive
        isSelf={friend.is_self}
        ringColor={palette.accent}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span
            className="truncate text-xs font-medium text-white transition-colors duration-500"
            style={following ? { color: palette.accent } : undefined}
          >
            {friend.user_name}
          </span>
          <PixelEq active color={palette.accent} className="h-2.5 shrink-0" />
        </div>
        <div className="truncate text-[11px] text-[var(--ink-muted)] group-hover:text-[var(--ink-secondary)]">
          {friend.track_name}
        </div>
      </div>
    </button>
  );
});

function AppShell() {
  const {
    activeTab,
    focusedContextUri,
    focusedFriendUri,
    navigateTab,
    navigatePlaylist,
    navigateFriend,
    clearPlaylistContext,
  } = useAppRouter();
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [timeframe, setTimeframe] = useState<TimeframeKey>(DEFAULT_TIMEFRAME);
  const [refreshTick, setRefreshTick] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const autoPromptedAuthRef = useRef(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filtersAnchor, setFiltersAnchor] = useState<'sidebar' | 'mobile'>('sidebar');
  const sidebarFiltersRef = useRef<HTMLButtonElement>(null);
  const mobileFiltersRef = useRef<HTMLButtonElement>(null);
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

  const handleToggleLyricsFromBar = useCallback(() => {
    setFiltersOpen(false);
    if (!nowPlayingOpen) {
      setLyricsPreference(true);
      setNowPlayingOpen(true);
    } else {
      setLyricsPreference((prev) => !prev);
    }
  }, [nowPlayingOpen, setLyricsPreference]);

  const [friends, setFriends] = useState<FriendSummary[]>([]);

  const live = useLiveFeed();
  const listenAlong = useListenAlongState();
  const partyHost = usePartyHost();

  // Every friend's current cover (the spotlight, the rows and Listen along switch
  // between them) and the followed host's, ready before they're needed.
  usePreloadCovers([
    ...(live.snapshot?.friends ?? []).map((friend) => friend.cover_url),
    listenAlong.target?.cover_url,
  ]);

  // First-visit onboarding: open Spotify Connect modal once when the server is unauthenticated
  useEffect(() => {
    const status = live.snapshot?.status;
    if (status === 'live') {
      autoPromptedAuthRef.current = false;
      return;
    }
    if (status === 'unauthenticated' && !autoPromptedAuthRef.current) {
      autoPromptedAuthRef.current = true;
      setConnectModalOpen(true);
    }
  }, [live.snapshot?.status]);

  const handleOpenConnectSpotify = useCallback(() => {
    setMobileNavOpen(false);
    setSettingsOpen(false);
    setNowPlayingOpen(false);
    setConnectModalOpen(true);
  }, []);

  const openSettings = useCallback((tab?: SettingsTab) => {
    setMobileNavOpen(false);
    setFiltersOpen(false);
    setNowPlayingOpen(false);
    if (tab) setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const handleSpotifyConnected = useCallback(() => {
    setSignedOutLocally(false);
    void live.pollNow();
    setRefreshTick((t) => t + 1);
  }, [live]);

  const handleSignedOut = useCallback(() => {
    autoPromptedAuthRef.current = true;
    setSignedOutLocally(true);
    void live.pollNow();
  }, [live]);
  const { openTrackMenu, contextMenu: sidebarContextMenu } = useTrackContextMenu();
  const days: number | null = timeframe === 'all' ? null : Number(timeframe);
  const handleSelectPlaylist = useCallback(
    (contextUri: string) => {
      navigatePlaylist(contextUri);
      setMobileNavOpen(false);
    },
    [navigatePlaylist],
  );

  const handleOpenFriend = useCallback(
    (userUri: string) => {
      navigateFriend(userUri);
      setMobileNavOpen(false);
    },
    [navigateFriend],
  );

  const handleOpenHistory = useCallback(
    (userUri: string) => {
      setSelectedUsers([userUri]);
      navigateTab('history');
    },
    [navigateTab],
  );

  // Keyboard shortcuts: Ctrl/Cmd+, opens settings; outside text fields, "Shift+F" toggles
  // fullscreen now-playing and a bare "f" toggles filters.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isSettingsShortcut(event)) {
        event.preventDefault();
        if (!connectModalOpen) openSettings();
        return;
      }
      if (isEditableTarget(event.target)) return;
      if (settingsOpen || connectModalOpen) return;
      if (isNowPlayingHotkey(event)) {
        event.preventDefault();
        setFiltersOpen(false);
        setNowPlayingOpen((prev) => !prev);
        return;
      }
      if (!isFiltersShortcut(event)) return;
      // Filters live behind the fullscreen view; don't open them there.
      if (nowPlayingOpen) return;
      event.preventDefault();
      const isDesktop = window.matchMedia('(min-width: 1024px)').matches;
      setFiltersAnchor(isDesktop ? 'sidebar' : 'mobile');
      setFiltersOpen((prev) => !prev);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openSettings, settingsOpen, connectModalOpen, nowPlayingOpen]);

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
      setRefreshTick((t) => t + 1);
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

  // Silently fetch /api/friends on refreshTick without disruptive loading flashes
  useEffect(() => {
    let active = true;

    fetch('/api/friends')
      .then((res) => res.json())
      .then((data: unknown) => {
        if (!active) return;
        if (Array.isArray(data)) {
          setFriends(data as FriendSummary[]);
        }
      })
      .catch(() => {
        // Keep previous friend list if request fails
      });

    return () => {
      active = false;
    };
  }, [refreshTick]);

  const accountProfile = useMemo<AccountProfile | null>(() => {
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

  const selfLiveItem = useMemo(() => {
    if (!live.snapshot?.friends) return null;
    return (
      live.snapshot.friends.find(
        (f) => f.is_self || (accountProfile && f.user_uri === accountProfile.user_uri),
      ) ?? null
    );
  }, [live.snapshot, accountProfile]);

  const isFilteredToSelf = Boolean(
    accountProfile &&
      selectedUsers.length === 1 &&
      selectedUsers[0] === accountProfile.user_uri,
  );

  const handleFilterSelf = useCallback(() => {
    if (!accountProfile) return;
    setSelectedUsers((prev) =>
      prev.length === 1 && prev[0] === accountProfile.user_uri
        ? []
        : [accountProfile.user_uri],
    );
  }, [accountProfile]);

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

  const avatarMap = useMemo<AvatarMap>(() => {
    const map: AvatarMap = {};
    const register = (
      userUri: string,
      name: string,
      imageUrl: string | null | undefined,
      isSelf?: boolean,
    ) => {
      const existing = map[userUri];
      const entry = {
        user_uri: userUri,
        name: name || existing?.name || userUri,
        imageUrl: imageUrl ?? existing?.imageUrl ?? null,
        isSelf: Boolean(isSelf || existing?.isSelf),
      };
      map[userUri] = entry;
      if (entry.name) {
        map[entry.name.toLowerCase()] = entry;
      }
    };

    for (const f of friends) {
      register(f.user_uri, f.user_name, f.image_url, f.is_self);
    }
    if (live.snapshot) {
      for (const lf of live.snapshot.friends) {
        register(lf.user_uri, lf.user_name, lf.user_image_url, lf.is_self);
      }
    }
    if (accountProfile) {
      register(
        accountProfile.user_uri,
        accountProfile.display_name || accountProfile.username,
        accountProfile.image_url,
        true,
      );
    }
    return map;
  }, [friends, live.snapshot, accountProfile]);

  const allLiveFriends = useMemo(
    () => (live.snapshot?.friends ?? []).filter((f) => f.playing),
    [live.snapshot],
  );

  const visibleLiveFriends = useMemo(() => {
    if (selectedUsers.length === 0) return allLiveFriends;
    const selectedLower = new Set(selectedUsers.map((u) => u.trim().toLowerCase()));
    return allLiveFriends.filter(
      (f) =>
        selectedLower.has(f.user_uri.toLowerCase()) ||
        selectedLower.has(f.user_name.toLowerCase()),
    );
  }, [allLiveFriends, selectedUsers]);

  const liveSpinningCount = useMemo(() => {
    if (live.snapshot) return visibleLiveFriends.length;
    const fallbackLive = friends.filter((f) => f.is_live);
    if (selectedUsers.length === 0) return fallbackLive.length;
    const selectedLower = new Set(selectedUsers.map((u) => u.trim().toLowerCase()));
    return fallbackLive.filter(
      (f) =>
        selectedLower.has(f.user_uri.toLowerCase()) ||
        selectedLower.has(f.user_name.toLowerCase()),
    ).length;
  }, [live.snapshot, visibleLiveFriends.length, friends, selectedUsers]);

  const primaryLiveAccent = useCoverAccent(
    visibleLiveFriends[0]?.cover_url ?? allLiveFriends[0]?.cover_url,
    visibleLiveFriends[0]?.track_uri ||
      visibleLiveFriends[0]?.track_name ||
      allLiveFriends[0]?.track_uri ||
      allLiveFriends[0]?.track_name,
  );

  const listenAlongAccent = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );

  const hasActiveFilters = selectedUsers.length > 0 || timeframe !== DEFAULT_TIMEFRAME;
  const visibleAccountProfile =
    signedOutLocally && live.snapshot?.status !== 'live' ? null : accountProfile;
  const settingsShortcut = useMemo(() => {
    const keys = currentSettingsShortcutLabel().split(' ');
    return keys.join(keys[0] === '⌘' ? '' : '+');
  }, []);

  const renderSidebarContent = (isMobileDrawer: boolean) => (
    <div className="flex h-full flex-col bg-[var(--bg-rail)]">
      {/* Brand Header */}
      <div className="flex h-[54px] shrink-0 items-center justify-between px-4">
        <button
          type="button"
          onClick={() => {
            navigateTab('live');
            setMobileNavOpen(false);
          }}
          className="group flex items-center gap-2.5 text-left transition-opacity hover:opacity-90 cursor-pointer"
        >
          <BrandMark size={24} animated={liveSpinningCount > 0} />
          <span className="font-display text-[17.5px] font-bold tracking-[-0.035em] text-white">
            bside
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          <InfoTooltip content="Filters (F)" side="bottom">
            <button
              ref={isMobileDrawer ? undefined : sidebarFiltersRef}
              type="button"
              onClick={() => {
                if (isMobileDrawer) {
                  setMobileNavOpen(false);
                  setFiltersAnchor('mobile');
                  setFiltersOpen(true);
                } else {
                  setFiltersAnchor('sidebar');
                  setFiltersOpen((prev) => (filtersAnchor === 'sidebar' ? !prev : true));
                }
              }}
              aria-expanded={!isMobileDrawer && filtersOpen && filtersAnchor === 'sidebar'}
              aria-haspopup="dialog"
              aria-label={hasActiveFilters ? 'Filters (active)' : 'Filters'}
              className={cn(
                'tactile-press relative inline-flex h-8 w-8 items-center justify-center rounded-[8px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25',
                !isMobileDrawer && filtersOpen
                  ? 'bg-[var(--surface-raised)] text-white'
                  : 'text-[var(--ink-body)] hover:bg-[var(--surface-group)] hover:text-white',
              )}
            >
              <SlidersHorizontal className="h-4 w-4" />
              {hasActiveFilters && (
                <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-ember)] ring-2 ring-[var(--bg-rail)]" />
              )}
            </button>
          </InfoTooltip>
          <InfoTooltip content={`Settings (${settingsShortcut})`} side="bottom">
            <button
              type="button"
              onClick={() => openSettings()}
              aria-haspopup="dialog"
              aria-label="Settings"
              className={cn(
                'tactile-press group inline-flex h-8 w-8 items-center justify-center rounded-[8px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25',
                settingsOpen
                  ? 'bg-[var(--surface-raised)] text-white'
                  : 'text-[var(--ink-body)] hover:bg-[var(--surface-group)] hover:text-white',
              )}
            >
              <Settings className="h-4 w-4 transition-transform duration-500 ease-out group-hover:rotate-45" />
            </button>
          </InfoTooltip>
        </div>
      </div>

      {/* Primary Navigation */}
      <nav aria-label="Primary" className="px-2.5 pt-1">
        <div className="space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  navigateTab(item.key);
                  setMobileNavOpen(false);
                }}
                className={cn(
                  'relative flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-[13px] font-medium transition-colors cursor-pointer select-none',
                  isActive
                    ? 'text-white'
                    : 'text-[var(--ink-secondary)] hover:bg-white/[0.05] hover:text-white',
                )}
              >
                {isActive && (
                  <motion.span
                    layoutId="sidebar-nav-pill"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-[8px] bg-white/[0.11]"
                  />
                )}
                <Icon
                  className={cn(
                    'relative z-10 h-4 w-4 shrink-0 transition-colors',
                    isActive ? 'text-white' : 'text-[var(--ink-muted)]',
                  )}
                />
                <span className="relative z-10 flex-1 text-left">{item.label}</span>
                {item.key === 'live' && liveSpinningCount > 0 && (
                  <span
                    className="relative z-10 text-[11px] font-semibold"
                    style={{ color: primaryLiveAccent.accent }}
                  >
                    <RollingNumber value={liveSpinningCount} />
                  </span>
                )}
                {item.key === 'listen-along' && listenAlong.active && (
                  <PixelEq
                    active={
                      listenAlong.status === 'synced' &&
                      Boolean(listenAlong.target?.playing)
                    }
                    color={listenAlongAccent.accent}
                    className="relative z-10 h-2.5 shrink-0"
                  />
                )}
                {item.key === 'party' && partyHost.state?.active && (
                  <span
                    className="relative z-10 text-[11px] font-semibold"
                    style={{
                      color:
                        partyHost.state.status === 'paused'
                          ? 'var(--warning)'
                          : primaryLiveAccent.accent,
                    }}
                  >
                    {partyHost.state.status === 'paused' ? (
                      'Paused'
                    ) : (
                      <RollingNumber value={partyHost.state.stats.active_guests} />
                    )}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Active Circle / Listen Along Rail */}
      <div className="mt-6 flex min-h-0 flex-1 flex-col px-2.5">
        <div className="mb-2 flex items-center justify-between gap-2 px-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-[11px] font-medium text-[var(--ink-muted)]">
              Active circle
            </span>
            {selectedUsers.length > 0 && (
              <span className="rounded bg-white/[0.06] px-1.5 py-px text-[10px] font-medium text-[var(--ink-secondary)]">
                Filtered
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {selectedUsers.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedUsers([])}
                className="text-[10.5px] font-medium text-[var(--ink-muted)] transition-colors hover:text-white cursor-pointer"
              >
                Reset
              </button>
            )}
            {visibleLiveFriends.length > 0 && (
              <RollingNumber
                value={visibleLiveFriends.length}
                className="text-[11px] text-[var(--ink-muted)]"
              />
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pb-2">
          {visibleLiveFriends.length === 0 ? (
            selectedUsers.length > 0 && allLiveFriends.length > 0 ? (
              <div className="space-y-2 px-2.5 py-3">
                <p className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                  No selected listeners live right now
                </p>
                <button
                  type="button"
                  onClick={() => setSelectedUsers([])}
                  className="tactile-press inline-flex items-center rounded-[6px] border border-white/[0.1] bg-white/[0.05] px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.1] hover:text-white cursor-pointer"
                >
                  Show all ({allLiveFriends.length} live)
                </button>
              </div>
            ) : (
              <div className="px-2.5 py-3 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                Quiet right now. Active listeners appear here.
              </div>
            )
          ) : (
            visibleLiveFriends.map((friend) => {
              const isSelected =
                activeTab === 'profiles' && focusedFriendUri === friend.user_uri;
              return (
                <SidebarLiveRow
                  key={friend.user_uri}
                  friend={friend}
                  avatarUrl={
                    friend.user_image_url ??
                    lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
                  }
                  isSelected={isSelected}
                  onClick={() => {
                    handleOpenFriend(friend.user_uri);
                  }}
                  onContextMenu={(e) =>
                    openTrackMenu(e, {
                      trackUri: friend.track_uri,
                      trackName: friend.track_name,
                      spotifyUrl: friend.spotify_url,
                      userUri: friend.user_uri,
                      userName: friend.user_name,
                      isSelf: friend.is_self,
                      contextUri: friend.context_uri,
                      contextType: friend.context_type,
                      contextLabel: friend.context_name,
                      onOpenFriend: handleOpenFriend,
                      onSelectPlaylist: handleSelectPlaylist,
                    })
                  }
                />
              );
            })
          )}
        </div>
      </div>

      {/* Account Footer */}
      <div className="shrink-0 border-t border-white/[0.07] p-2.5">
        <AccountBadge
          profile={visibleAccountProfile}
          liveItem={selfLiveItem}
          isFilteredToSelf={isFilteredToSelf}
          onFilterSelf={handleFilterSelf}
          onConnectSpotify={handleOpenConnectSpotify}
          onSignedOut={handleSignedOut}
          onOpenSettings={() => openSettings('account')}
          layout="sidebar"
        />
      </div>
    </div>
  );

  // Playlists uses an internal full-height split scroll; other tabs scroll smoothly as one full-bleed stage
  const isSplitViewport = activeTab === 'playlists';

  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider delayDuration={180}>
        <div className="flex h-screen w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Desktop Pitch-Black Left Rail */}
            <aside className="hidden w-[236px] shrink-0 border-r border-white/[0.07] lg:block">
              {renderSidebarContent(false)}
            </aside>

          {/* Mobile Drawer */}
          <AnimatePresence>
            {mobileNavOpen && (
              <>
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  onClick={() => setMobileNavOpen(false)}
                  className="fixed inset-0 z-40 bg-black/70 backdrop-blur-xs lg:hidden"
                />
                <motion.aside
                  initial={{ x: -252 }}
                  animate={{ x: 0 }}
                  exit={{ x: -252 }}
                  transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                  className="fixed inset-y-0 left-0 z-50 w-[252px] border-r border-white/[0.08] lg:hidden"
                >
                  {renderSidebarContent(true)}
                </motion.aside>
              </>
            )}
          </AnimatePresence>

          {/* Full-Bleed Right Workspace */}
          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
            {/* Minimal Mobile-Only Bar (Desktop is edge-to-edge with zero top header) */}
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#09090b] px-4 lg:hidden">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white cursor-pointer"
                  aria-label="Open navigation"
                >
                  <Menu className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => navigateTab('live')}
                  className="flex items-center gap-2 text-left cursor-pointer"
                >
                  <BrandMark size={20} animated={liveSpinningCount > 0} />
                  <span className="font-display text-[15.5px] font-bold tracking-[-0.035em] text-white">
                    bside
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-0.5">
                <button
                  ref={mobileFiltersRef}
                  type="button"
                  onClick={() => {
                    setFiltersAnchor('mobile');
                    setFiltersOpen((prev) => (filtersAnchor === 'mobile' ? !prev : true));
                  }}
                  aria-expanded={filtersOpen && filtersAnchor === 'mobile'}
                  aria-haspopup="dialog"
                  aria-label={hasActiveFilters ? 'Filters (active)' : 'Filters'}
                  className={cn(
                    'tactile-press relative inline-flex h-9 w-9 items-center justify-center rounded-[9px] transition-colors cursor-pointer',
                    filtersOpen
                      ? 'bg-[var(--surface-raised)] text-white'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-group)] hover:text-white',
                  )}
                >
                  <SlidersHorizontal className="h-[18px] w-[18px]" />
                  {hasActiveFilters && (
                    <span className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-[var(--accent-ember)] ring-2 ring-[#09090b]" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => openSettings()}
                  aria-haspopup="dialog"
                  aria-label="Settings"
                  className="tactile-press inline-flex h-9 w-9 items-center justify-center rounded-[9px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-group)] hover:text-white cursor-pointer"
                >
                  <Settings className="h-[18px] w-[18px]" />
                </button>
              </div>
            </div>

            {/* Full-Bleed View Stage (NO centered max-w webpage container!) */}
            <main
              className={cn(
                'min-h-0 flex-1 w-full',
                isSplitViewport ? 'overflow-hidden' : 'overflow-y-auto',
              )}
            >
              <AnimatePresence mode="wait">
                {activeTab === 'live' && (
                  <PageTransition key="live" className="w-full">
                    <LiveNowSection
                      live={live}
                      mode="full"
                      selectedUsers={selectedUsers}
                      avatarMap={avatarMap}
                      onSelectPlaylist={handleSelectPlaylist}
                      onOpenFriend={handleOpenFriend}
                      onConnectSpotify={handleOpenConnectSpotify}
                    />
                  </PageTransition>
                )}

                {activeTab === 'listen-along' && (
                  <PageTransition key="listen-along" className="w-full">
                    <ListenAlongTab
                      live={live}
                      friends={friends}
                      selectedUsers={selectedUsers}
                      avatarMap={avatarMap}
                      onSelectPlaylist={handleSelectPlaylist}
                      onOpenFriend={handleOpenFriend}
                    />
                  </PageTransition>
                )}

                {activeTab === 'party' && (
                  <PageTransition key="party" className="w-full">
                    <PartyTab party={partyHost} />
                  </PageTransition>
                )}

                {activeTab === 'overview' && (
                  <PageTransition key="overview" className="w-full">
                    <OverviewTab
                      selectedUsers={selectedUsers}
                      days={days}
                      refreshTick={refreshTick}
                      avatarMap={avatarMap}
                      onSelectPlaylist={handleSelectPlaylist}
                      onOpenFriend={handleOpenFriend}
                        liveStrip={
                        <LiveNowSection
                          live={live}
                          mode="compact"
                          selectedUsers={selectedUsers}
                          avatarMap={avatarMap}
                          onOpenFull={() => navigateTab('live')}
                          onSelectPlaylist={handleSelectPlaylist}
                          onOpenFriend={handleOpenFriend}
                          onConnectSpotify={handleOpenConnectSpotify}
                        />
                      }
                    />
                  </PageTransition>
                )}

                {activeTab === 'history' && (
                  <PageTransition key="history" className="w-full">
                    <HistoryTab
                      selectedUsers={selectedUsers}
                      days={days}
                      refreshTick={refreshTick}
                      avatarMap={avatarMap}
                      onSelectPlaylist={handleSelectPlaylist}
                      onOpenFriend={handleOpenFriend}
                    />
                  </PageTransition>
                )}

                {activeTab === 'playlists' && (
                  <PageTransition key="playlists" className="h-full w-full">
                    <PlaylistsTab
                      selectedUsers={selectedUsers}
                      days={days}
                      refreshTick={refreshTick}
                      liveSnapshot={live.snapshot}
                      avatarMap={avatarMap}
                      focusedContextUri={focusedContextUri}
                      onClearFocusedContext={clearPlaylistContext}
                      onSelectContextUri={navigatePlaylist}
                      onOpenFriend={handleOpenFriend}
                    />
                  </PageTransition>
                )}

                {activeTab === 'overlap' && (
                  <PageTransition key="overlap" className="w-full">
                    <OverlapTab
                      selectedUsers={selectedUsers}
                      days={days}
                      refreshTick={refreshTick}
                      avatarMap={avatarMap}
                      onOpenFriend={handleOpenFriend}
                    />
                  </PageTransition>
                )}

                {activeTab === 'profiles' && (
                  <PageTransition key="profiles" className="w-full">
                    <ProfilesTab
                      days={days}
                      timeControl={<TimeControl value={timeframe} onChange={setTimeframe} />}
                      refreshTick={refreshTick}
                      avatarMap={avatarMap}
                      focusedFriendUri={focusedFriendUri}
                      liveSnapshot={live.snapshot}
                      selfUri={accountProfile?.user_uri ?? null}
                      onOpenFriend={handleOpenFriend}
                      onSelectPlaylist={handleSelectPlaylist}
                      onOpenHistory={handleOpenHistory}
                    />
                  </PageTransition>
                )}
              </AnimatePresence>
            </main>
          </div>
          </div>

          {/* Persistent Full-Width Studio Player Dock */}
          <PlayerBar
            avatarMap={avatarMap}
            onToggleNowPlaying={() => {
              setFiltersOpen(false);
              setNowPlayingOpen((prev) => !prev);
            }}
            lyricsOpen={nowPlayingLyricsOpen}
            onToggleLyrics={handleToggleLyricsFromBar}
            immersive={nowPlayingOpen}
            immersiveHidden={nowPlayingOpen && !nowPlayingChromeVisible}
            immersiveTopSlot={nowPlayingOpen ? nowPlayingTopSlot : null}
            onPopoverOpenChange={setPlayerPopoverOpen}
            liveFriends={visibleLiveFriends}
            onSelectPlaylist={handleSelectPlaylist}
            onOpenListenAlong={() => {
              navigateTab('listen-along');
              setMobileNavOpen(false);
            }}
          />

          <FiltersPopover
            open={filtersOpen}
            onClose={() => setFiltersOpen(false)}
            anchorRef={filtersAnchor === 'sidebar' ? sidebarFiltersRef : mobileFiltersRef}
            align={filtersAnchor === 'sidebar' ? 'start' : 'end'}
            timeframe={timeframe}
            onTimeframeChange={setTimeframe}
            friends={friendOptions}
            selectedUsers={selectedUsers}
            onSelectedUsersChange={setSelectedUsers}
          />
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            tab={settingsTab}
            onTabChange={setSettingsTab}
            profile={visibleAccountProfile}
            selfLiveItem={selfLiveItem ?? null}
            friends={friendOptions}
            onConnectSpotify={handleOpenConnectSpotify}
            onSignedOut={handleSignedOut}
          />
          <SpotifyConnectModal
            open={connectModalOpen}
            onClose={() => setConnectModalOpen(false)}
            onConnected={handleSpotifyConnected}
          />
          {sidebarContextMenu}
          <NowPlayingFullscreen
            open={nowPlayingOpen}
            onClose={() => setNowPlayingOpen(false)}
            avatarMap={avatarMap}
            onChromeVisibleChange={setNowPlayingChromeVisible}
            topActionsRef={setNowPlayingTopSlot}
            keepChrome={playerPopoverOpen}
            lyricsOpen={nowPlayingLyricsOpen}
            onToggleLyrics={() => setLyricsPreference((prev) => !prev)}
          />
        </div>
      </TooltipProvider>
    </MotionConfig>
  );
}

export function App() {
  const [guestPartyCode, setGuestPartyCode] = useState<string | null>(() =>
    typeof window !== 'undefined' ? extractGuestPartyCode(window.location.pathname) : null,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      setGuestPartyCode(extractGuestPartyCode(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (guestPartyCode) {
    return <PartyGuestPage code={guestPartyCode} />;
  }

  return (
    <PlaybackProvider>
      <AppShell />
    </PlaybackProvider>
  );
}

export default App;
