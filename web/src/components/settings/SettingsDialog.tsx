import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion, useDragControls, type Variants } from 'motion/react';
import {
  AlertCircle,
  Bell,
  Check,
  Code2,
  Headphones,
  Info,
  Loader2,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { PixelEq } from '@/components/PixelEq';
import { AboutSettings } from '@/components/settings/AboutSettings';
import { AccountSettings } from '@/components/settings/AccountSettings';
import { EmbedSettings } from '@/components/settings/EmbedSettings';
import { ListenAlongSettings } from '@/components/settings/ListenAlongSettings';
import { NotificationSettings } from '@/components/settings/NotificationSettings';
import { SettingsSaveContext, type SettingsSaveApi } from '@/components/settings/shared';
import { EASE_OUT_EXPO, EASE_SMOOTH_OUT, MOTION_DURATION, SPRING_SNAPPY } from '@/components/ui/motion';
import { useListenAlongState } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import { SETTINGS_TABS, nextTabIndex, type SettingsTab } from '@/lib/settingsUi';
import { cn } from '@/lib/utils';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

interface TabMeta {
  label: string;
  icon: LucideIcon;
  description: string;
}

const TAB_META: Record<SettingsTab, TabMeta> = {
  account: {
    label: 'Account',
    icon: UserRound,
    description: 'Your Spotify connection on this bside server.',
  },
  'listen-along': {
    label: 'Listen along',
    icon: Headphones,
    description: 'How bside keeps your playback in step with a friend.',
  },
  notifications: {
    label: 'Notifications',
    icon: Bell,
    description: 'Pick which friend activity is worth a heads-up.',
  },
  embeds: {
    label: 'Embeds & Badges',
    icon: Code2,
    description: 'Live SVG badges for GitHub READMEs, personal sites and OBS.',
  },
  about: {
    label: 'About',
    icon: Info,
    description: 'Version, keyboard shortcuts and links.',
  },
};

type SavePhase = 'idle' | 'saving' | 'saved' | 'error';

const SAVED_VISIBLE_MS = 1600;
const ERROR_VISIBLE_MS = 4000;

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === 'undefined' ? true : window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

function useSaveTracker(): [SavePhase, SettingsSaveApi] {
  const [phase, setPhase] = useState<SavePhase>('idle');
  const inflightRef = useRef(0);
  const failedRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const track = useCallback((save: Promise<boolean>) => {
    inflightRef.current += 1;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    setPhase('saving');
    void save
      .catch(() => false)
      .then((ok) => {
        if (!ok) failedRef.current = true;
        inflightRef.current -= 1;
        if (inflightRef.current > 0) return;
        const failed = failedRef.current;
        failedRef.current = false;
        setPhase(failed ? 'error' : 'saved');
        timerRef.current = window.setTimeout(
          () => setPhase('idle'),
          failed ? ERROR_VISIBLE_MS : SAVED_VISIBLE_MS,
        );
      });
  }, []);

  return [phase, { track }];
}

function SaveStatus({ phase }: { phase: SavePhase }) {
  return (
    <div aria-live="polite" className="flex h-8 items-center">
      <AnimatePresence mode="wait" initial={false}>
        {phase !== 'idle' && (
          <motion.span
            key={phase}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            className={cn(
              'inline-flex items-center gap-1.5 text-[12px] font-medium',
              phase === 'error' ? 'text-[var(--danger)]' : 'text-[var(--ink-body)]',
            )}
          >
            {phase === 'saving' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {phase === 'saved' && <Check className="h-3.5 w-3.5 text-[var(--accent-sage)]" />}
            {phase === 'error' && <AlertCircle className="h-3.5 w-3.5" />}
            {phase === 'saving' ? 'Saving' : phase === 'saved' ? 'Saved' : "Couldn't save"}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

const PAGE_VARIANTS: Variants = {
  enter: (dir: number) => ({ opacity: 0, y: dir * 14 }),
  center: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.24, ease: EASE_OUT_EXPO },
  },
  exit: (dir: number) => ({
    opacity: 0,
    y: dir * -8,
    transition: { duration: 0.1, ease: 'easeIn' },
  }),
};

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  profile: AccountProfile | null;
  selfLiveItem: LiveFriendItem | null;
  friends: FriendOption[];
  onConnectSpotify: () => void;
  onSignedOut: () => void;
}

export function SettingsDialog({
  open,
  onOpenChange,
  tab,
  onTabChange,
  profile,
  selfLiveItem,
  friends,
  onConnectSpotify,
  onSignedOut,
}: SettingsDialogProps) {
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const listenAlong = useListenAlongState();
  const hostPalette = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );
  const [savePhase, saveApi] = useSaveTracker();
  const [direction, setDirection] = useState(1);
  const [scrolled, setScrolled] = useState(false);
  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  const contentRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const dragControls = useDragControls();

  const selectTab = (next: SettingsTab, focus = false) => {
    if (next !== tab) {
      setDirection(SETTINGS_TABS.indexOf(next) > SETTINGS_TABS.indexOf(tab) ? 1 : -1);
      setScrolled(false);
      onTabChange(next);
    }
    if (focus) tabRefs.current[next]?.focus();
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextTabIndex(SETTINGS_TABS.indexOf(tab), event.key, SETTINGS_TABS.length);
    if (next == null) return;
    event.preventDefault();
    selectTab(SETTINGS_TABS[next], true);
  };

  useEffect(() => {
    if (!isDesktop) tabRefs.current[tab]?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [tab, isDesktop]);

  const meta = TAB_META[tab];

  let page: ReactNode;
  switch (tab) {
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
    case 'listen-along':
      page = <ListenAlongSettings />;
      break;
    case 'notifications':
      page = <NotificationSettings friends={friends} />;
      break;
    case 'embeds':
      page = <EmbedSettings />;
      break;
    case 'about':
      page = <AboutSettings />;
      break;
  }

  const closeButton = (
    <Dialog.Close
      aria-label="Close settings"
      className="tactile-press inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-body)] transition-colors hover:bg-[var(--surface-raised)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25"
    >
      <X className="h-4 w-4" />
    </Dialog.Close>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <motion.div
                className="fixed inset-0 z-[80] bg-black/65 backdrop-blur-[6px]"
                initial={{ opacity: 0 }}
                animate={{
                  opacity: 1,
                  transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
                }}
                exit={{
                  opacity: 0,
                  transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
                }}
              />
            </Dialog.Overlay>

            <div className="pointer-events-none fixed inset-0 z-[81] flex items-end justify-center md:items-center md:p-6">
              <Dialog.Content
                forceMount
                asChild
                onOpenAutoFocus={(event) => {
                  // Radix only restores focus to a Dialog.Trigger; this dialog opens from several
                  // places (sidebar, phone bar, account menu, Ctrl+,), so remember the opener.
                  returnFocusRef.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  event.preventDefault();
                  tabRefs.current[tab]?.focus({ preventScroll: true });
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
                  drag={isDesktop ? false : 'y'}
                  dragControls={dragControls}
                  dragListener={false}
                  dragConstraints={{ top: 0, bottom: 0 }}
                  dragElastic={{ top: 0, bottom: 0.7 }}
                  onDragEnd={(_, info) => {
                    if (info.offset.y > 110 || info.velocity.y > 650) onOpenChange(false);
                  }}
                  initial={isDesktop ? { opacity: 0, scale: 0.96 } : { y: '100%' }}
                  animate={
                    isDesktop
                      ? {
                          opacity: 1,
                          scale: 1,
                          transition: {
                            duration: MOTION_DURATION.overlayEnter,
                            ease: EASE_SMOOTH_OUT,
                          },
                        }
                      : {
                          y: 0,
                          transition: {
                            duration: MOTION_DURATION.sheetEnter,
                            ease: EASE_SMOOTH_OUT,
                          },
                        }
                  }
                  exit={
                    isDesktop
                      ? {
                          opacity: 0,
                          scale: 0.96,
                          transition: {
                            duration: MOTION_DURATION.overlayExit,
                            ease: EASE_SMOOTH_OUT,
                          },
                        }
                      : {
                          y: '100%',
                          transition: {
                            duration: MOTION_DURATION.sheetExit,
                            ease: EASE_SMOOTH_OUT,
                          },
                        }
                  }
                  className={cn(
                    'pointer-events-auto relative flex flex-col overflow-hidden bg-[var(--surface-overlay)] text-white outline-none',
                    'shadow-[var(--shadow-modal)]',
                    isDesktop
                      ? 'h-[min(660px,calc(100dvh-48px))] w-[min(920px,calc(100vw-48px))] flex-row rounded-[18px] ring-1 ring-white/[0.09]'
                      : 'h-[calc(100dvh-10px)] w-full rounded-t-[20px] ring-1 ring-white/[0.08]',
                  )}
                >
                  <SettingsSaveContext.Provider value={saveApi}>
                    {/* Navigation */}
                    <div
                      className={cn(
                        'flex shrink-0',
                        isDesktop
                          ? 'w-[232px] flex-col border-r border-[var(--hairline)] bg-[var(--surface-nav)]'
                          : 'flex-col border-b border-[var(--hairline)]',
                      )}
                    >
                      <div
                        onPointerDown={(event) => {
                          if (isDesktop) return;
                          if ((event.target as HTMLElement).closest('button')) return;
                          dragControls.start(event);
                        }}
                        className={cn(
                          'flex items-center justify-between',
                          isDesktop ? 'px-5 pt-5 pb-4' : 'touch-none px-4 pt-4 pb-2',
                        )}
                      >
                        {!isDesktop && (
                          <span
                            aria-hidden="true"
                            className="absolute top-1.5 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full bg-white/15"
                          />
                        )}
                        <Dialog.Title className="font-display text-[17px] font-bold text-white">
                          Settings
                        </Dialog.Title>
                        {!isDesktop && (
                          <div className="flex items-center gap-2">
                            <SaveStatus phase={savePhase} />
                            {closeButton}
                          </div>
                        )}
                      </div>

                      <div
                        role="tablist"
                        aria-label="Settings sections"
                        aria-orientation={isDesktop ? 'vertical' : 'horizontal'}
                        onKeyDown={handleTabKeyDown}
                        className={cn(
                          isDesktop
                            ? 'flex flex-col gap-0.5 px-3'
                            : 'flex gap-1 overflow-x-auto px-3 pb-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
                        )}
                      >
                        {SETTINGS_TABS.map((key) => {
                          const item = TAB_META[key];
                          const Icon = item.icon;
                          const active = key === tab;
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
                                'group relative isolate flex shrink-0 cursor-pointer items-center gap-2.5 text-left font-medium transition-colors duration-150 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25',
                                isDesktop
                                  ? 'h-9 rounded-[9px] px-3 text-[13.5px]'
                                  : 'h-8 rounded-full px-3.5 text-[13px]',
                                active
                                  ? 'text-white'
                                  : 'text-[var(--ink-body)] hover:bg-white/[0.035] hover:text-white',
                              )}
                            >
                              {active && (
                                <motion.span
                                  layoutId="settings-nav-active"
                                  transition={SPRING_SNAPPY}
                                  aria-hidden="true"
                                  className={cn(
                                    '-z-10 absolute inset-0 bg-[var(--surface-raised)] shadow-[inset_0_0_0_1px_var(--hairline),inset_0_1px_0_rgba(255,255,255,0.05)]',
                                    isDesktop ? 'rounded-[9px]' : 'rounded-full',
                                  )}
                                />
                              )}
                              <Icon
                                className={cn(
                                  'h-4 w-4 shrink-0 transition-colors duration-150',
                                  active
                                    ? 'text-[var(--accent-ember)]'
                                    : 'text-[var(--ink-muted)] group-hover:text-[var(--ink-body)]',
                                )}
                              />
                              <span className="flex-1 truncate">{item.label}</span>
                              {key === 'listen-along' && listenAlong.active && (
                                <PixelEq
                                  active={listenAlong.status === 'synced'}
                                  color={hostPalette.accent}
                                  className="h-2.5 shrink-0"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {isDesktop && (
                        <div className="mt-auto px-5 pb-5 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                          Changes save automatically.
                          <div className="mt-0.5 font-mono text-[11px]">v{__APP_VERSION__}</div>
                        </div>
                      )}
                    </div>

                    {/* Page */}
                    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                      {isDesktop && (
                        <div className="absolute top-4 right-4 z-20 flex items-center gap-2">
                          <SaveStatus phase={savePhase} />
                          {closeButton}
                        </div>
                      )}

                      <AnimatePresence mode="wait" initial={false} custom={direction}>
                        <motion.div
                          key={tab}
                          custom={direction}
                          variants={PAGE_VARIANTS}
                          initial="enter"
                          animate="center"
                          exit="exit"
                          className="flex min-h-0 flex-1 flex-col"
                        >
                          <header
                            className={cn(
                              'relative z-10 shrink-0 border-b transition-colors duration-200',
                              isDesktop ? 'px-8 pt-6 pb-4 pr-40' : 'px-5 pt-4 pb-3',
                              scrolled
                                ? 'border-[var(--hairline)] bg-[var(--surface-overlay)]'
                                : 'border-transparent',
                            )}
                          >
                            <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-white">
                              {meta.label}
                            </h2>
                            <Dialog.Description className="mt-1 text-[13px] text-[var(--ink-body)]">
                              {meta.description}
                            </Dialog.Description>
                          </header>

                          <div
                            id="settings-panel"
                            role="tabpanel"
                            aria-labelledby={`settings-tab-${tab}`}
                            onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)}
                            className={cn(
                              'min-h-0 flex-1 overflow-y-auto overscroll-contain',
                              isDesktop
                                ? 'px-8 pt-3 pb-10'
                                : 'px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+28px)]',
                            )}
                          >
                            {page}
                          </div>
                        </motion.div>
                      </AnimatePresence>
                    </div>
                  </SettingsSaveContext.Provider>
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
