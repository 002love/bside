import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Copy,
  ExternalLink,
  UserRound,
  Headphones,
  ListMusic,
  ListPlus,
  Pause,
  Play,
} from 'lucide-react';
import { EASE_SMOOTH_OUT } from '@/components/ui/motion';
import { useListenAlongState, usePlayerState } from '@/headless';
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
}

const VIEWPORT_PADDING = 8;

export function ContextMenu({ open, x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({
    left: x,
    top: y,
  });

  useLayoutEffect(() => {
    if (!open) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = menuRef.current?.getBoundingClientRect();
    const width = rect?.width ?? 220;
    const height = rect?.height ?? 240;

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

    const handleScroll = () => {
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

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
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
          className="z-[100] min-w-[200px] max-w-[272px] rounded-[11px] bg-[#121216]/95 p-1.5 shadow-[0_20px_50px_-10px_rgba(0,0,0,0.85)] ring-1 ring-white/[0.09]"
        >
          {items.map((entry) => {
            if (entry.type === 'divider') {
              return (
                <div
                  key={entry.id}
                  role="separator"
                  className="my-1 h-px bg-white/[0.07]"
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
                  'flex w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium focus-visible:bg-white/[0.08] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40',
                  entry.destructive
                    ? 'text-[var(--danger)] hover:bg-[var(--danger)]/12'
                    : entry.accent
                      ? 'text-[var(--accent-ember)] hover:bg-white/[0.07]'
                      : 'text-white/90 hover:bg-white/[0.08] hover:text-white',
                )}
              >
                {entry.icon && (
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-current opacity-75">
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
  onOpenFriend?: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
}

export interface TrackContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  target: TrackContextMenuTarget | null;
  onClose: () => void;
}

export function TrackContextMenu({
  open,
  x,
  y,
  target,
  onClose,
}: TrackContextMenuProps) {
  const player = usePlayerState();
  const listenAlong = useListenAlongState();

  const items = useMemo<ContextMenuEntry[]>(() => {
    if (!target) return [];

    const primaryItems: ContextMenuEntry[] = [];
    const secondaryItems: ContextMenuEntry[] = [];

    const trackUri = target.trackUri?.trim() || null;
    const isThisTrack = Boolean(trackUri && player.track?.uri === trackUri);
    const isThisPlaying = isThisTrack && player.isPlaying && !player.isPaused;

    if (trackUri) {
      primaryItems.push({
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
          } else {
            void player.play({ track_uri: trackUri });
          }
        },
      });

      primaryItems.push({
        type: 'item',
        id: 'add-to-queue',
        label: 'Add to queue',
        icon: <ListPlus className="h-3.5 w-3.5" />,
        onSelect: () => {
          void player.addToQueue(trackUri);
        },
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

    if (primaryItems.length > 0 && secondaryItems.length > 0) {
      return [
        ...primaryItems,
        { type: 'divider', id: 'divider-spotify' },
        ...secondaryItems,
      ];
    }

    return [...primaryItems, ...secondaryItems];
  }, [target, player, listenAlong]);

  return (
    <ContextMenu
      open={open && Boolean(target)}
      x={x}
      y={y}
      items={items}
      onClose={onClose}
    />
  );
}

interface TrackMenuState {
  open: boolean;
  x: number;
  y: number;
  target: TrackContextMenuTarget | null;
}

export function useTrackContextMenu() {
  const [state, setState] = useState<TrackMenuState>({
    open: false,
    x: 0,
    y: 0,
    target: null,
  });

  const closeMenu = useCallback(() => {
    setState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  const openTrackMenu = useCallback(
    (event: ReactMouseEvent, target: TrackContextMenuTarget) => {
      event.preventDefault();
      event.stopPropagation();
      setState({
        open: true,
        x: event.clientX,
        y: event.clientY,
        target,
      });
    },
    [],
  );

  const contextMenu =
    state.open && state.target ? (
      <TrackContextMenu
        open={state.open}
        x={state.x}
        y={state.y}
        target={state.target}
        onClose={closeMenu}
      />
    ) : null;

  return { openTrackMenu, closeMenu, contextMenu };
}
