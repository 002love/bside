import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  CircleMinus,
  Copy,
  Disc3,
  ExternalLink,
  UserRound,
  Headphones,
  ListMusic,
  ListPlus,
  ListVideo,
  MicVocal,
  Pause,
  Play,
} from 'lucide-react';
import { tellProblem } from '@/components/library/edit/notice';
import { openPicker } from '@/components/library/edit/picker';
import { CheckSign, PlusSign } from '@/components/library/edit/SaveButton';
import { noteGlimpse } from '@/components/library/glimpse';
import { useOptionalLibraryNav } from '@/components/library/LibraryNav';
import { radioEntry } from '@/components/library/radioEntry';
import { ThingArt } from '@/components/library/ThingArt';
import { MenuSheet, type SheetSubject } from '@/components/ui/MenuSheet';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { useListenAlongState, usePlayerState } from '@/headless';
import { useOptionalJamState } from '@/hooks/jamContext';
import { useIsPhone } from '@/hooks/useIsPhone';
import { jamButtons } from '@/lib/jamApi';
import { saveSong } from '@/lib/libraryEdits';
import { canSave, useSavedSong } from '@/lib/savedSongs';
import { cn, isInspectableContext, spotifyUriToUrl } from '@/lib/utils';

export type ContextMenuEntry =
  | {
      type: 'item';
      id: string;
      label: string;
      icon?: ReactNode;
      onSelect: () => void;
      disabled?: boolean;
      destructive?: boolean;
      accent?: boolean;
    }
  | {
      type: 'divider';
      id: string;
    };

export interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  items: ContextMenuEntry[];
  onClose: () => void;
  onExitComplete?: () => void;
  /** Opened with the keyboard: the first entry takes the focus and gives it back at the end. */
  takesFocus?: boolean;
  /** What it is about, which phones show on top of it. */
  subject?: SheetSubject | null;
}

const VIEWPORT_PADDING = 8;
const SHEET_EXIT_FALLBACK_MS = Math.ceil(MOTION_DURATION.sheetExit * 1000) + 150;

/** A menu at the pointer. On phones it comes up from the bottom. */
export function ContextMenu({ subject, ...menu }: ContextMenuProps) {
  if (!useIsPhone()) return <FloatingMenu {...menu} />;
  const { open, items, onClose, onExitComplete } = menu;
  return (
    <MenuSheet
      open={open && items.length > 0}
      items={items}
      subject={subject}
      onClose={onClose}
      onExitComplete={onExitComplete}
    />
  );
}

function FloatingMenu({
  open,
  x,
  y,
  items,
  onClose,
  onExitComplete,
  takesFocus = false,
}: Omit<ContextMenuProps, 'subject'>) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({
    left: x,
    top: y,
  });

  useLayoutEffect(() => {
    if (!open) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Not the rectangle on the screen, which is smaller while it opens.
    const width = menuRef.current?.offsetWidth ?? 220;
    const height = menuRef.current?.offsetHeight ?? 240;

    const clampedLeft = Math.max(
      VIEWPORT_PADDING,
      Math.min(x, vw - width - VIEWPORT_PADDING),
    );
    const clampedTop = Math.max(
      VIEWPORT_PADDING,
      Math.min(y, vh - height - VIEWPORT_PADDING),
    );

    setPosition({ left: clampedLeft, top: clampedTop });
  }, [open, x, y, items.length]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(event.target as Node)) {
        return;
      }
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    const handleScroll = (event: Event) => {
      // Following the song moves the lyrics independently of the menu trigger.
      if (event.target instanceof HTMLElement && event.target.dataset.autoscroll) return;
      onClose();
    };

    const handleBlur = () => {
      onClose();
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleBlur);
    window.addEventListener('blur', handleBlur);

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleBlur);
      window.removeEventListener('blur', handleBlur);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !takesFocus) return;
    const before = document.activeElement;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, [open, takesFocus]);

  const handleArrows = (event: ReactKeyboardEvent) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const entries = [
      ...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:enabled') ?? []),
    ];
    const from = entries.indexOf(document.activeElement as HTMLElement);
    entries[(from + by + entries.length) % entries.length]?.focus();
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence onExitComplete={onExitComplete}>
      {open && items.length > 0 && (
        <motion.div
          ref={menuRef}
          role="menu"
          initial={{ opacity: 0, scale: 0.97, y: -3 }}
          animate={{
            opacity: 1,
            scale: 1,
            y: 0,
            transition: { duration: 0.2, ease: EASE_SMOOTH_OUT },
          }}
          exit={{
            opacity: 0,
            scale: 0.99,
            transition: { duration: 0.12, ease: EASE_SMOOTH_OUT },
          }}
          style={{
            position: 'fixed',
            left: position.left,
            top: position.top,
            transformOrigin: 'top left',
          }}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={handleArrows}
          className="z-[100] max-w-[300px] min-w-[232px] rounded-[10px] border border-[var(--hairline-strong)] bg-[var(--bg-popover)] p-1.5 shadow-[var(--shadow-popover)]"
        >
          {items.map((entry) => {
            if (entry.type === 'divider') {
              return (
                <div
                  key={entry.id}
                  role="separator"
                  className="my-1 h-px bg-white/[0.08]"
                />
              );
            }

            return (
              <button
                key={entry.id}
                type="button"
                role="menuitem"
                disabled={entry.disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  if (entry.disabled) return;
                  entry.onSelect();
                  onClose();
                }}
                className={cn(
                  'flex h-9 w-full cursor-pointer items-center gap-3 rounded-[6px] px-2.5 text-left text-[14px] focus-visible:bg-white/[0.08] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40',
                  entry.destructive
                    ? 'text-[var(--danger)] hover:bg-[var(--danger)]/12'
                    : entry.accent
                      ? 'text-[var(--accent-ember)] hover:bg-white/[0.07]'
                      : 'text-white hover:bg-white/[0.08]',
                )}
              >
                {entry.icon && (
                  <span
                    className={cn(
                      'flex shrink-0 items-center justify-center [&_svg]:h-[17px] [&_svg]:w-[17px]',
                      !entry.destructive && !entry.accent && 'text-[var(--ink-secondary)]',
                    )}
                  >
                    {entry.icon}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
              </button>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export interface TrackContextMenuTarget {
  trackUri?: string | null;
  trackName?: string | null;
  /** For the top of the menu on phones. Without the names they come from `artists`. */
  artistNames?: string | null;
  coverUrl?: string | null;
  spotifyUrl?: string | null;
  userUri?: string | null;
  userName?: string | null;
  isSelf?: boolean;
  contextUri?: string | null;
  contextType?: string | null;
  contextLabel?: string | null;
  /** Where "Go to" leads. Entries without an address are left out. */
  artists?: readonly { uri: string; name: string }[];
  album?: { uri: string; name: string } | null;
  /**
   * How to play it, where something follows after it. Otherwise it is played alone. Null for the
   * queue of a Jam, where it has its turn and nobody can play it by itself.
   */
  onPlay?: (() => void) | null;
  /** What the list says that the song comes from. Without it the menu looks it up. */
  isSaved?: boolean | null;
  /** Only in lists of a playlist the account may change. */
  onRemoveFromPlaylist?: () => void;
  /** Only for songs in the queue that somebody put there. */
  onRemoveFromQueue?: () => void;
  onOpenFriend?: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
}

export interface TrackContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  target: TrackContextMenuTarget | null;
  onClose: () => void;
  onExitComplete?: () => void;
  takesFocus?: boolean;
}

const MOST_ARTISTS = 3;

export function TrackContextMenu({
  open,
  x,
  y,
  target,
  onClose,
  onExitComplete,
  takesFocus,
}: TrackContextMenuProps) {
  const openPage = useOptionalLibraryNav()?.open;
  const player = usePlayerState();
  const listenAlong = useListenAlongState();
  const jamState = useOptionalJamState();
  const sharedJam = jamState && jamButtons(jamState).areForEveryone ? jamState : null;
  const canControlPlayback = sharedJam ? sharedJam.can_control : true;
  const isSaved = useSavedSong(target?.trackUri, target?.isSaved);
  const { trackName, coverUrl } = target ?? {};
  const artistNames =
    target?.artistNames ?? target?.artists?.map((artist) => artist.name).join(', ');

  const items = useMemo<ContextMenuEntry[]>(() => {
    if (!target) return [];

    const songItems: ContextMenuEntry[] = [];
    const primaryItems: ContextMenuEntry[] = [];
    const pageItems: ContextMenuEntry[] = [];
    const secondaryItems: ContextMenuEntry[] = [];

    const trackUri = target.trackUri?.trim() || null;
    const isThisTrack = Boolean(
      trackUri && (sharedJam ? sharedJam.track?.uri === trackUri : player.track?.uri === trackUri),
    );
    const isThisPlaying = isThisTrack && player.isPlaying && !player.isPaused;

    if (trackUri && target.onPlay !== null && (canControlPlayback || isThisTrack)) {
      songItems.push({
        type: 'item',
        id: 'play-pause',
        label: isThisPlaying ? 'Pause' : 'Play',
        icon: isThisPlaying ? (
          <Pause className="h-3.5 w-3.5 fill-current" />
        ) : (
          <Play className="h-3.5 w-3.5 translate-x-[0.5px] fill-current" />
        ),
        onSelect: () => {
          if (isThisTrack) {
            void player.togglePlay();
          } else if (target.onPlay) {
            target.onPlay();
          } else {
            void player.play({ track_uri: trackUri });
          }
        },
      });
    }

    if (trackUri) {
      songItems.push({
        type: 'item',
        id: 'add-to-queue',
        label: 'Add to queue',
        icon: <ListVideo className="h-3.5 w-3.5" />,
        onSelect: () => {
          void player.addToQueue(trackUri);
        },
      });
    }

    // Both belong to the library, so there is none of it without one.
    if (openPage && canSave(trackUri)) {
      songItems.push({
        type: 'item',
        id: 'add-to-playlist',
        label: 'Add to playlist',
        icon: <ListPlus />,
        onSelect: () => {
          openPicker({
            songUri: trackUri,
            songName: trackName ?? 'this song',
            artistNames,
            coverUrl,
            anchor: { x, y },
          });
        },
      });

      songItems.push({
        type: 'item',
        id: 'save',
        label: isSaved ? 'Remove from Liked Songs' : 'Save to Liked Songs',
        icon: isSaved ? <CheckSign className="text-[var(--accent-ember)]" /> : <PlusSign />,
        onSelect: () => {
          saveSong(trackUri, !isSaved).catch(tellProblem);
        },
      });
    }

    if (target.onRemoveFromPlaylist) {
      songItems.push({
        type: 'item',
        id: 'remove-from-playlist',
        label: 'Remove from this playlist',
        icon: <CircleMinus />,
        onSelect: target.onRemoveFromPlaylist,
      });
    }

    if (target.onRemoveFromQueue) {
      songItems.push({
        type: 'item',
        id: 'remove-from-queue',
        label: 'Remove from queue',
        icon: <CircleMinus />,
        onSelect: target.onRemoveFromQueue,
      });
    }

    if (target.userUri && target.userName && !target.isSelf) {
      const following = listenAlong.isFollowing(target.userUri);
      const userUri = target.userUri;
      primaryItems.push({
        type: 'item',
        id: 'listen-along',
        label: following
          ? 'Stop listening along'
          : `Listen along with ${target.userName}`,
        icon: <Headphones className="h-3.5 w-3.5" />,
        accent: following,
        onSelect: () => {
          void listenAlong.toggle(userUri);
        },
      });
    }

    if (target.userUri && target.userName && target.onOpenFriend) {
      const userUri = target.userUri;
      const onOpen = target.onOpenFriend;
      primaryItems.push({
        type: 'item',
        id: 'open-friend',
        label: `Open ${target.userName}`,
        icon: <UserRound className="h-3.5 w-3.5" />,
        onSelect: () => {
          onOpen(userUri);
        },
      });
    }

    if (
      target.contextUri &&
      target.onSelectPlaylist &&
      isInspectableContext(target.contextType, target.contextUri)
    ) {
      const contextUri = target.contextUri;
      const onSelect = target.onSelectPlaylist;
      const label = target.contextLabel?.trim() || 'playlist';
      primaryItems.push({
        type: 'item',
        id: 'open-context',
        label: `Open ${label}`,
        icon: <ListMusic className="h-3.5 w-3.5" />,
        onSelect: () => {
          onSelect(contextUri);
        },
      });
    }

    if (openPage) {
      pageItems.push(...radioEntry(trackUri, openPage));
      const artists = (target.artists ?? []).filter((artist) => artist.uri && artist.name);
      for (const artist of artists.slice(0, MOST_ARTISTS)) {
        pageItems.push({
          type: 'item',
          id: `open-${artist.uri}`,
          label: `Go to ${artist.name}`,
          icon: <MicVocal />,
          onSelect: () => {
            noteGlimpse(artist.uri, artist);
            openPage(artist.uri);
          },
        });
      }
      const album = target.album;
      if (album?.uri && album.name) {
        pageItems.push({
          type: 'item',
          id: `open-${album.uri}`,
          label: `Go to ${album.name}`,
          icon: <Disc3 />,
          onSelect: () => {
            noteGlimpse(album.uri, { name: album.name, imageUrl: target.coverUrl });
            openPage(album.uri);
          },
        });
      }
    }

    const resolvedSpotifyUrl =
      (target.spotifyUrl && target.spotifyUrl.startsWith('https://')
        ? target.spotifyUrl
        : spotifyUriToUrl(trackUri)) ?? null;

    if (resolvedSpotifyUrl) {
      secondaryItems.push({
        type: 'item',
        id: 'open-spotify',
        label: 'Open in Spotify',
        icon: <ExternalLink className="h-3.5 w-3.5" />,
        onSelect: () => {
          window.open(resolvedSpotifyUrl, '_blank', 'noopener,noreferrer');
        },
      });

      secondaryItems.push({
        type: 'item',
        id: 'copy-link',
        label: 'Copy Spotify link',
        icon: <Copy className="h-3.5 w-3.5" />,
        onSelect: () => {
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(resolvedSpotifyUrl);
          }
        },
      });
    }

    const groups = [songItems, primaryItems, pageItems, secondaryItems].filter(
      (group) => group.length > 0,
    );
    return groups.flatMap((group, index): ContextMenuEntry[] =>
      index === 0 ? group : [{ type: 'divider', id: `divider-${index}` }, ...group],
    );
  }, [
    target,
    player,
    listenAlong,
    sharedJam,
    canControlPlayback,
    openPage,
    isSaved,
    x,
    y,
    trackName,
    artistNames,
    coverUrl,
  ]);

  return (
    <ContextMenu
      open={open && Boolean(target)}
      x={x}
      y={y}
      items={items}
      onClose={onClose}
      onExitComplete={onExitComplete}
      takesFocus={takesFocus}
      subject={
        trackName
          ? {
              name: trackName,
              detail: artistNames,
              art: coverUrl && (
                <ThingArt kind="album" imageUrl={coverUrl} className="h-full w-full" />
              ),
            }
          : null
      }
    />
  );
}

interface TrackMenuState {
  open: boolean;
  x: number;
  y: number;
  target: TrackContextMenuTarget | null;
  isFromKeyboard: boolean;
}

export function useTrackContextMenu() {
  const isPhone = useIsPhone();
  const [state, setState] = useState<TrackMenuState>({
    open: false,
    x: 0,
    y: 0,
    target: null,
    isFromKeyboard: false,
  });

  const closeMenu = useCallback(() => {
    setState((prev) =>
      prev.open ? { ...prev, open: false, target: isPhone ? prev.target : null } : prev,
    );
  }, [isPhone]);

  const clearTarget = useCallback(() => {
    setState((prev) => (prev.open || !prev.target ? prev : { ...prev, target: null }));
  }, []);

  useEffect(() => {
    if (state.open || !state.target || !isPhone) return;
    const timer = window.setTimeout(clearTarget, SHEET_EXIT_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [state.open, state.target, isPhone, clearTarget]);

  const openTrackMenu = useCallback(
    (event: ReactMouseEvent, target: TrackContextMenuTarget) => {
      event.preventDefault();
      event.stopPropagation();
      // Enter on a button is a click without a place: the menu opens at the button then.
      const isFromKeyboard = event.type === 'click' && event.detail === 0;
      const rect = isFromKeyboard ? event.currentTarget.getBoundingClientRect() : null;
      setState({
        open: true,
        x: rect ? rect.left : event.clientX,
        y: rect ? rect.bottom : event.clientY,
        target,
        isFromKeyboard,
      });
    },
    [],
  );

  // From the bottom it needs a moment to go out of sight.
  const contextMenu =
    state.target && (state.open || isPhone) ? (
      <TrackContextMenu
        open={state.open}
        x={state.x}
        y={state.y}
        target={state.target}
        onClose={closeMenu}
        onExitComplete={clearTarget}
        takesFocus={state.isFromKeyboard}
      />
    ) : null;

  return { openTrackMenu, closeMenu, contextMenu, isOpen: state.open };
}
