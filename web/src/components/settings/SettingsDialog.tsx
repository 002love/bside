import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { useMatches } from '@/components/jam/useMatches';
import { PixelEq } from '@/components/PixelEq';
import { UserAvatar } from '@/components/UserAvatar';
import { AboutSettings } from '@/components/settings/AboutSettings';
import { AccountSettings } from '@/components/settings/AccountSettings';
import { EmbedSettings } from '@/components/settings/EmbedSettings';
import { LinksSettings } from '@/components/settings/LinksSettings';
import { ListenAlongSettings } from '@/components/settings/ListenAlongSettings';
import { LookSettings } from '@/components/settings/LookSettings';
import { LyricsSettings } from '@/components/settings/LyricsSettings';
import { NotificationSettings } from '@/components/settings/NotificationSettings';
import { PlayerSettings } from '@/components/settings/PlayerSettings';
import { ShortcutsSettings } from '@/components/settings/ShortcutsSettings';
import { SettingsSaveContext, type SettingsSaveApi } from '@/components/settings/shared';
import { EASE_SMOOTH_OUT, MOTION_DURATION, SPRING_SNAPPY } from '@/components/ui/motion';
import { useListenAlongState } from '@/headless';
import { useHotkeys } from '@/hooks/useHotkeys';
import type { UseJamResult } from '@/hooks/useJam';
import { useSoloist } from '@/hooks/useSoloist';
import { useUpdates } from '@/hooks/useUpdates';
import { DESKTOP } from '@/lib/appLook';
import { useCoverAccent } from '@/lib/extractColor';
import { SETTINGS_TABS, nextTabIndex, type SettingsTab } from '@/lib/settingsUi';
import { cn } from '@/lib/utils';
import type { AccountProfile, LiveFriendItem } from '@/types/api';
import type { PartyHostState } from '@/types/party';

type SavePhase = 'idle' | 'saving' | 'error';

/** Most changes are saved before anyone could read a word about it. */
const SAVING_AFTER_MS = 700;
const ERROR_VISIBLE_MS = 5000;

function useSaveTracker(): [SavePhase, SettingsSaveApi['track']] {
  const [phase, setPhase] = useState<SavePhase>('idle');
  const inflightRef = useRef(0);
  const failedRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const track = useCallback((save: Promise<boolean>) => {
    if (inflightRef.current === 0) {
      window.clearTimeout(timerRef.current);
      setPhase('idle');
      timerRef.current = window.setTimeout(() => setPhase('saving'), SAVING_AFTER_MS);
    }
    inflightRef.current += 1;
    void save
      .catch(() => false)
      .then((ok) => {
        if (!ok) failedRef.current = true;
        inflightRef.current -= 1;
        if (inflightRef.current > 0) return;
        window.clearTimeout(timerRef.current);
        const failed = failedRef.current;
        failedRef.current = false;
        setPhase(failed ? 'error' : 'idle');
        if (failed) timerRef.current = window.setTimeout(() => setPhase('idle'), ERROR_VISIBLE_MS);
      });
  }, []);

  return [phase, track];
}

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  profile: AccountProfile | null;
  selfLiveItem: LiveFriendItem | null;
  friends: FriendOption[];
  /** Friends with what they play or played last, without yourself. */
  liveFriends: readonly LiveFriendItem[];
  party: PartyHostState | null;
  jam?: UseJamResult;
  onOpenParty: () => void;
  onOpenNotes: (version: string) => void;
  onConnectSpotify: () => void;
  onSignedOut: () => void;
}

/** The settings, over the whole window: what you choose on the left, what it does on the right. */
export const SettingsDialog = memo(function SettingsDialog({
  open,
  onOpenChange,
  ...rest
}: SettingsDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && <SettingsDialogContent {...rest} />}
      </AnimatePresence>
    </Dialog.Root>
  );
});

function SettingsDialogContent({
  tab,
  onTabChange,
  profile,
  selfLiveItem,
  friends,
  liveFriends,
  party,
  jam,
  onOpenParty,
  onOpenNotes,
  onConnectSpotify,
  onSignedOut,
}: Omit<SettingsDialogProps, 'open' | 'onOpenChange'>) {
  const listenAlong = useListenAlongState();
  const soloist = useSoloist(true);
  const hotkeys = useHotkeys();
  const updates = useUpdates();
  const hidden = {
    player: !soloist.status?.available,
    shortcuts: !hotkeys.status?.available,
    // A phone, and a window as narrow as one, has a layout of its own.
    look: !useMatches(DESKTOP),
  } as Partial<Record<SettingsTab, boolean>>;
  const visibleTabs = SETTINGS_TABS.filter((item) => !hidden[item]);
  const activeTab: SettingsTab = visibleTabs.includes(tab) ? tab : 'account';
  const hostPalette = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );
  const [savePhase, track] = useSaveTracker();
  const [scrolled, setScrolled] = useState(false);
  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  const contentRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const selectTab = (next: SettingsTab, focus = false) => {
    if (next !== activeTab) {
      setScrolled(false);
      onTabChange(next);
    }
    if (focus) tabRefs.current[next]?.focus();
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextTabIndex(visibleTabs.indexOf(activeTab), event.key, visibleTabs.length);
    if (next == null) return;
    event.preventDefault();
    selectTab(visibleTabs[next], true);
  };

  useEffect(() => {
    tabRefs.current[activeTab]?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [activeTab]);

  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    let isScrolled = el.scrollTop > 2;
    setScrolled((prev) => (prev === isScrolled ? prev : isScrolled));
    const onScroll = () => {
      const next = el.scrollTop > 2;
      if (next === isScrolled) return;
      isScrolled = next;
      setScrolled(next);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [activeTab]);

  const name = profile?.display_name || profile?.username;
  const labels: Record<SettingsTab, ReactNode> = {
    account: name ? (
      <>
        <UserAvatar
          name={name}
          imageUrl={profile?.image_url}
          size="sm"
          className="-ml-1 h-[26px] w-[26px]"
        />
        <span className="max-w-[160px] truncate">{name}</span>
      </>
    ) : (
      'Account'
    ),
    player: (
      <>
        Player
        {soloist.status?.phase === 'ready' && soloist.status.playback.is_active && (
          <PixelEq
            active={soloist.status.playback.is_playing}
            color="var(--accent-ember)"
            className="h-2.5 shrink-0"
          />
        )}
      </>
    ),
    'listen-along': (
      <>
        Listen along
        {listenAlong.active && (
          <PixelEq
            active={listenAlong.status === 'synced'}
            color={hostPalette.accent}
            className="h-2.5 shrink-0"
          />
        )}
      </>
    ),
    look: 'Look',
    lyrics: 'Lyrics',
    notifications: 'Notifications',
    shortcuts: 'Shortcuts',
    embeds: 'Share',
    links: 'Links',
    about: (
      <>
        bside
        {updates.status?.available && (
          <span className="text-[13px] font-semibold text-[var(--accent-ember)]">
            {updates.status.latest}
          </span>
        )}
      </>
    ),
  };

  let page: ReactNode;
  switch (activeTab) {
    case 'account':
      page = (
        <AccountSettings
          profile={profile}
          liveItem={selfLiveItem}
          onConnectSpotify={onConnectSpotify}
          onSignedOut={onSignedOut}
        />
      );
      break;
    case 'player':
      page = <PlayerSettings />;
      break;
    case 'listen-along':
      page = <ListenAlongSettings profile={profile} liveFriends={liveFriends} />;
      break;
    case 'look':
      page = <LookSettings profile={profile} liveFriends={liveFriends} />;
      break;
    case 'lyrics':
      page = <LyricsSettings profile={profile} />;
      break;
    case 'notifications':
      page = <NotificationSettings friends={friends} liveFriends={liveFriends} />;
      break;
    case 'shortcuts':
      page = <ShortcutsSettings hotkeys={hotkeys} />;
      break;
    case 'embeds':
      page = <EmbedSettings profile={profile} onOpenLinks={() => selectTab('links')} />;
      break;
    case 'links':
      page = (
        <LinksSettings
          party={party}
          jam={jam}
          onOpenParty={onOpenParty}
          onOpenCards={() => selectTab('embeds')}
        />
      );
      break;
    case 'about':
      page = <AboutSettings onOpenNotes={onOpenNotes} />;
      break;
  }

  return (
    <Dialog.Portal forceMount>
      <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={(event) => {
                // Radix only restores focus to a Dialog.Trigger; this dialog opens from several
                // places (sidebar, phone bar, account menu, Ctrl+,), so remember the opener.
                returnFocusRef.current =
                  document.activeElement instanceof HTMLElement ? document.activeElement : null;
                event.preventDefault();
                tabRefs.current[activeTab]?.focus({ preventScroll: true });
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                const active = document.activeElement;
                // Leave focus alone if something else (e.g. the Spotify connect modal) took it.
                const focusIsFree =
                  !active ||
                  active === document.body ||
                  Boolean(contentRef.current?.contains(active));
                if (focusIsFree && returnFocusRef.current?.isConnected) {
                  returnFocusRef.current.focus({ preventScroll: true });
                }
                returnFocusRef.current = null;
              }}
            >
              <motion.div
                ref={contentRef}
                initial={{ opacity: 0, y: 14 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
                }}
                exit={{
                  opacity: 0,
                  y: 14,
                  transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
                }}
                className="edge-x fixed inset-0 z-[81] bg-[var(--bg-canvas)] text-white outline-none [--settings-bar:56px] lg:[--settings-bar:76px]"
              >
                <SettingsSaveContext.Provider value={{ track }}>
                  <Dialog.Title className="sr-only">Settings</Dialog.Title>

                  <header
                    className={cn(
                      'absolute top-0 right-[env(safe-area-inset-right)] left-[env(safe-area-inset-left)] z-20 flex h-[var(--settings-bar)] items-center gap-2 pr-2 pl-2 transition-colors duration-200 lg:pr-6 lg:pl-[22px]',
                      scrolled && 'bg-[var(--bg-canvas)] shadow-[0_1px_0_var(--hairline)]',
                    )}
                  >
                    <div
                      role="tablist"
                      aria-label="Settings"
                      onKeyDown={handleTabKeyDown}
                      style={{ '--fade': '28px' } as CSSProperties}
                      className="isolate flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] max-lg:[mask-image:linear-gradient(90deg,transparent,#000_8px,#000_calc(100%-var(--fade)),transparent)] max-lg:px-2 max-lg:pr-7 [&::-webkit-scrollbar]:hidden"
                    >
                      {visibleTabs.map((key) => {
                        const active = key === activeTab;
                        return (
                          <button
                            key={key}
                            ref={(el) => {
                              tabRefs.current[key] = el;
                            }}
                            type="button"
                            role="tab"
                            id={`settings-tab-${key}`}
                            aria-selected={active}
                            aria-controls="settings-panel"
                            tabIndex={active ? 0 : -1}
                            onClick={() => selectTab(key)}
                            className={cn(
                              'relative flex h-10 shrink-0 cursor-pointer items-center gap-2.5 rounded-full px-3.5 text-[15px] font-medium whitespace-nowrap transition-colors duration-150 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:ring-inset',
                              active
                                ? 'z-0 text-white'
                                : 'z-10 text-[var(--ink-secondary)] hover:text-white',
                            )}
                          >
                            {active && (
                              <motion.span
                                layoutId="settings-nav-active"
                                transition={SPRING_SNAPPY}
                                aria-hidden="true"
                                className="absolute inset-0 -z-10 rounded-full bg-[var(--surface-raised)]"
                              />
                            )}
                            {labels[key]}
                          </button>
                        );
                      })}
                    </div>
                    <span
                      role="status"
                      className={cn(
                        'shrink-0 text-[14px] max-lg:absolute max-lg:top-full max-lg:right-3 max-lg:rounded-b-[8px] max-lg:bg-[var(--bg-canvas)] max-lg:px-2 max-lg:pb-1.5',
                        savePhase === 'error' ? 'text-[#ff9ea2]' : 'text-[var(--ink-secondary)]',
                      )}
                    >
                      {savePhase === 'saving' && 'Saving'}
                      {savePhase === 'error' && 'That was not saved'}
                    </span>
                    <Dialog.Close
                      aria-label="Close settings"
                      className="tactile-press inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                    >
                      <X className="h-6 w-6" />
                    </Dialog.Close>
                  </header>

                  <div
                    // A page starts at its top, wherever the last one was left.
                    key={activeTab}
                    ref={panelRef}
                    id="settings-panel"
                    role="tabpanel"
                    aria-labelledby={`settings-tab-${activeTab}`}
                    className="h-full animate-[bsideFadeIn_180ms_ease-out] overflow-x-hidden overflow-y-auto overscroll-contain pt-[var(--settings-bar)]"
                  >
                    {page}
                  </div>
                </SettingsSaveContext.Provider>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
  );
}
