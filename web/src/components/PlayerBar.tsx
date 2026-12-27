import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, ArrowUpRight, Check, Loader2 } from 'lucide-react';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { PopoverSurface } from '@/components/ui/popover';
import { TooltipSuppressed } from '@/components/ui/tooltip';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { CoverArt } from '@/components/CoverArt';
import { DjCoverArt } from '@/components/DjCoverArt';
import { rerouteDj } from '@/components/dj/useDj';
import { InfoTooltip } from '@/components/InfoTooltip';
import { JamStrip } from '@/components/jam/JamStrip';
import { useOpenedPicker } from '@/components/library/edit/picker';
import { SaveButton } from '@/components/library/edit/SaveButton';
import { LyricsOptionsPopover } from '@/components/lyrics/LyricsOptionsPopover';
import { ListenAlongSettingsFields } from '@/components/ListenAlongControls';
import { PixelEq } from '@/components/PixelEq';
import { SIDE_PANEL_ID } from '@/components/side/panelId';
import { canOpenContext } from '@/components/side/playsFrom';
import { ArtistLinks, SongTitleLink } from '@/components/side/ThingLink';
import {
  CloseIcon,
  CollapseIcon,
  DeviceIcon,
  ExpandIcon,
  HeadphonesIcon,
  LyricsIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  QueueIcon,
  RepeatIcon,
  RepeatOneIcon,
  ShuffleIcon,
  SmartShuffleIcon,
  TextSizeIcon,
  SlidersIcon,
  SyncIcon,
  VolumeIcon,
} from '@/components/playerIcons';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import * as headless from '@/headless';
import type {
  ListenAlongProgress,
  PlayerProgress,
  UseListenAlongStateResult,
  UsePlayerStateResult,
} from '@/headless';
import type { UseJamResult } from '@/hooks/useJam';
import { usePreloadCovers } from '@/hooks/usePreloadCovers';
import { useSoloist } from '@/hooks/useSoloist';
import { useSpaceKey } from '@/hooks/useSpaceKey';
import { useCoverAccent } from '@/lib/extractColor';
import { jamButtons } from '@/lib/jamApi';
import { NO_ANSWER } from '@/lib/noAnswer';
import { getContextLabel, switchedOnColor } from '@/lib/nowPlaying';
import { BAR_COLUMNS, FOCUS_RING, STRIP_BUTTON } from '@/lib/playerBarLayout';
import { needsPlaybackSetup } from '@/lib/playbackSetup';
import { getNextShuffleMode } from '@/lib/playerApi';
import { canSave } from '@/lib/savedSongs';
import { useServerGone } from '@/lib/serverReach';
import { builtInPlayerActionLabel, builtInPlayerHint, canOfferBuiltInPlayer, isPlayerStarting } from '@/lib/soloistApi';
import {
  formatListenAlongError,
  formatListenAlongStatus,
} from '@/lib/listenAlongUi';
import { cn, formatDuration, isDjVoiceClip } from '@/lib/utils';
import type { AvatarMap, LiveFriendItem } from '@/types/api';
import type { RepeatMode, ShuffleMode } from '@/types/player';

/** What the button does next. */
const SHUFFLE_LABELS: Record<ShuffleMode, string> = {
  off: 'Disable shuffle',
  on: 'Enable shuffle',
  smart: 'Enable Smart Shuffle',
};

const PREVIOUS_RESTART_THRESHOLD_MS = 3_000;
const SEEK_STEP_MS = 5_000;
const SEEK_STEP_LARGE_MS = 15_000;

const HAS_SPLIT_PLAYER_HOOKS =
  Object.prototype.hasOwnProperty.call(headless, 'usePlayerState') &&
  Object.prototype.hasOwnProperty.call(headless, 'usePlayerProgress');

const HAS_SPLIT_LISTEN_ALONG_HOOKS =
  Object.prototype.hasOwnProperty.call(headless, 'useListenAlongState') &&
  Object.prototype.hasOwnProperty.call(headless, 'useListenAlongProgress');

function usePlayerStateSafe(): UsePlayerStateResult {
  return HAS_SPLIT_PLAYER_HOOKS ? headless.usePlayerState() : headless.usePlayerContext();
}

function usePlayerProgressSafe(): PlayerProgress {
  if (HAS_SPLIT_PLAYER_HOOKS) {
    return headless.usePlayerProgress();
  }
  const ctx = headless.usePlayerContext();
  const durationMs = ctx.durationMs ?? 0;
  const positionMs = ctx.positionMs ?? 0;
  const progress =
    ctx.progress ??
    (durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0);
  return { positionMs, durationMs, progress };
}

function useListenAlongStateSafe(): UseListenAlongStateResult {
  return HAS_SPLIT_LISTEN_ALONG_HOOKS
    ? headless.useListenAlongState()
    : headless.useListenAlongContext();
}

function useListenAlongProgressSafe(): ListenAlongProgress {
  if (HAS_SPLIT_LISTEN_ALONG_HOOKS) {
    return headless.useListenAlongProgress();
  }
  const ctx = headless.useListenAlongContext();
  return {
    estimatedHostPositionMs: ctx.estimatedHostPositionMs ?? null,
    hostProgress: ctx.hostProgress ?? null,
  };
}

export interface PlayerBarProps {
  avatarMap: AvatarMap;
  liveFriends?: LiveFriendItem[];
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenListenAlong?: () => void;
  jam?: UseJamResult;
  /** The Jam's own page is on screen, which says everything the strip would. */
  jamOpen?: boolean;
  onOpenJam?: () => void;
  /** Opens or closes the fullscreen now-playing view. */
  onToggleNowPlaying?: () => void;
  /** Whether lyrics are on the screen: in the window or, if that is open, in the fullscreen view. */
  lyricsOpen?: boolean;
  /** Shows and hides them there. */
  onToggleLyrics?: () => void;
  /** The fullscreen view is open: the bar floats over it, translucent. */
  immersive?: boolean;
  /** In the fullscreen view, the user is idle: fade the bar out with the rest of the chrome. */
  immersiveHidden?: boolean;
  /** Where the fullscreen view wants Listen Along, queue and devices (its top-right corner). */
  immersiveTopSlot?: HTMLElement | null;
  /** The queue shows in the panel on the right. */
  queueOpen?: boolean;
  /** Opens and closes it there. Left out where the page itself shows the queue. */
  onToggleQueue?: () => void;
  /** Goes to the page of an artist or an album. */
  onOpenThing?: (uri: string) => void;
  /** Reports whether one of the bar's popovers is open, so the fullscreen chrome stays up. */
  onPopoverOpenChange?: (open: boolean) => void;
  /** Opens Settings directly on the built-in Player tab. */
  onOpenPlayerSettings?: () => void;
  onSetupPlayback?: () => void;
}

function formatFriendlyError(
  code: string,
  message: string,
  offerBuiltInPlayer = false,
): string {
  switch (code) {
    case 'no_active_device':
      return offerBuiltInPlayer
        ? 'Play music right in bside, or open Spotify on another device.'
        : 'No active Spotify device. Open Spotify on a device or pick one from Devices.';
    case 'unauthenticated':
      return 'Connect your Spotify account to control playback.';
    case 'offline':
      return 'Playback controls are unavailable in offline mode.';
    case 'network_error':
      return NO_ANSWER;
    default:
      return message || 'Playback command failed.';
  }
}

function formatRepeatTooltip(mode: RepeatMode): string {
  switch (mode) {
    case 'off':
      return 'Enable repeat';
    case 'context':
      return 'Repeat playlist (click for repeat one)';
    case 'track':
      return 'Repeat one (click to turn off)';
  }
}

function formatDeviceTypeLabel(deviceType: string): string {
  return deviceType
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Every icon button of the bar: 40px to touch in the mini player, 36px in the full bar. */
const BAR_BUTTON_BASE = cn(
  'tactile-press-icon inline-flex h-10 cursor-pointer items-center justify-center rounded-[9px] disabled:pointer-events-none disabled:opacity-35 @dock/bar:h-9',
  FOCUS_RING,
);
const BAR_BUTTON = cn(BAR_BUTTON_BASE, 'w-10 shrink-0 @dock/bar:w-9');
/** The same with a word or number next to the icon. */
const BAR_BUTTON_LABELED = cn(BAR_BUTTON_BASE, 'min-w-10 px-2 @dock/bar:min-w-9');

const SEEK_TIME = 'min-w-8 shrink-0 text-[12px] tabular-nums text-[var(--ink-muted)]';

const SLIDER_THUMB =
  'pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white transition-opacity duration-150';

function PlayToggleGlyph({
  busy,
  playing,
  className,
}: {
  busy: boolean;
  playing: boolean;
  className?: string;
}) {
  return (
    <AnimatePresence initial={false}>
      <motion.span
        key={busy ? 'busy' : playing ? 'pause' : 'play'}
        initial={{ opacity: 0, scale: 0.6 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.6 }}
        transition={{ duration: MOTION_DURATION.swapIcon, ease: 'easeInOut' }}
        className="absolute inset-0 flex items-center justify-center"
      >
        {busy ? (
          <Loader2 className={cn(className, 'animate-spin')} />
        ) : playing ? (
          <PauseIcon className={className} />
        ) : (
          <PlayIcon className={className} />
        )}
      </motion.span>
    </AnimatePresence>
  );
}

/** Nothing plays: a record without a sleeve stands where the cover goes. */
function IdleRecord({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 56 56" fill="none" aria-hidden="true" className={className}>
      <circle cx="28" cy="28" r="27" fill="var(--surface-raised)" />
      <g stroke="rgba(255,255,255,0.09)">
        <circle cx="28" cy="28" r="22.5" />
        <circle cx="28" cy="28" r="18.5" />
        <circle cx="28" cy="28" r="14.5" />
      </g>
      <circle cx="28" cy="28" r="9.5" fill="var(--ink-muted)" />
      <circle cx="28" cy="28" r="2.2" fill="#050507" />
    </svg>
  );
}

/** Isolated 250ms clock consumer for the interactive seek scrubber. */
const PlayerSeekBar = memo(function PlayerSeekBar({
  trackUri,
  hasTrack,
  canSeek,
  accentColor,
  immersive,
  onColor,
  onSeek,
  positionMsRef,
}: {
  trackUri: string | null;
  hasTrack: boolean;
  canSeek: boolean;
  accentColor: string;
  immersive: boolean;
  onColor: boolean;
  onSeek: (positionMs: number) => void;
  positionMsRef: MutableRefObject<number>;
}) {
  const { positionMs, durationMs } = usePlayerProgressSafe();
  const seekTrackRef = useRef<HTMLDivElement>(null);
  const [scrub, setScrub] = useState<{ trackUri: string; ms: number } | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const scrubTrackUriRef = useRef<string | null>(null);
  const scrubMs = scrub && scrub.trackUri === trackUri ? scrub.ms : null;
  const thumbActive = hovered || focused || scrubMs != null;

  const displayPositionMs = scrubMs ?? positionMs;
  const displayProgress =
    durationMs > 0 ? Math.min(1, Math.max(0, displayPositionMs / durationMs)) : 0;

  positionMsRef.current = displayPositionMs;

  const positionFromClientX = useCallback(
    (clientX: number): number => {
      const el = seekTrackRef.current;
      if (!el || durationMs <= 0) return 0;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return Math.round(ratio * durationMs);
    },
    [durationMs],
  );

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!canSeek || !trackUri || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      scrubTrackUriRef.current = trackUri;
      setScrub({ trackUri, ms: positionFromClientX(e.clientX) });
    },
    [canSeek, trackUri, positionFromClientX],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!trackUri || scrubTrackUriRef.current !== trackUri) return;
      setScrub({ trackUri, ms: positionFromClientX(e.clientX) });
    },
    [trackUri, positionFromClientX],
  );

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const wasScrubbing = trackUri !== null && scrubTrackUriRef.current === trackUri;
      scrubTrackUriRef.current = null;
      setScrub(null);
      if (!wasScrubbing || !canSeek) return;
      onSeek(positionFromClientX(e.clientX));
    },
    [trackUri, canSeek, onSeek, positionFromClientX],
  );

  const onPointerCancel = useCallback(() => {
    scrubTrackUriRef.current = null;
    setScrub(null);
  }, []);

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!canSeek) return;
      const step = e.shiftKey ? SEEK_STEP_LARGE_MS : SEEK_STEP_MS;
      let next: number | null = null;
      if (e.key === 'ArrowRight') next = Math.min(durationMs, positionMs + step);
      else if (e.key === 'ArrowLeft') next = Math.max(0, positionMs - step);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = durationMs;
      if (next != null) {
        e.preventDefault();
        onSeek(next);
      }
    },
    [canSeek, durationMs, positionMs, onSeek],
  );

  return (
    <div className="flex w-full items-center gap-2">
      <span className={cn(SEEK_TIME, 'text-right', onColor && 'text-white/60')}>
        {hasTrack ? formatDuration(displayPositionMs) : ''}
      </span>

      <div
        ref={seekTrackRef}
        role="slider"
        tabIndex={canSeek ? 0 : -1}
        aria-label="Seek position"
        aria-valuemin={0}
        aria-valuemax={durationMs}
        aria-valuenow={displayPositionMs}
        aria-valuetext={formatDuration(displayPositionMs)}
        aria-disabled={!canSeek}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onPointerCancel}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        className={cn(
          'group/seek relative flex h-5 min-w-0 flex-1 items-center touch-none focus-visible:outline-none',
          immersive && 'max-sm:h-10',
          canSeek ? 'cursor-pointer' : 'cursor-default',
        )}
      >
        <div className="relative h-1 w-full rounded-full bg-white/[0.14] transition-[height] duration-150 group-hover/seek:h-1.5 group-focus-visible/seek:h-1.5">
          <div className="absolute inset-0 overflow-hidden rounded-full">
            <div
              className="h-full w-full origin-left transition-[background-color] duration-700"
              style={{
                transform: `scaleX(${displayProgress})`,
                backgroundColor: hasTrack ? accentColor : undefined,
              }}
            />
          </div>
          {canSeek && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={
                thumbActive
                  ? { transform: `translateX(${displayProgress * 100}%)` }
                  : undefined
              }
            >
              <span
                className={cn(
                  SLIDER_THUMB,
                  'left-0',
                  scrubMs != null
                    ? 'opacity-100'
                    : 'opacity-0 group-hover/seek:opacity-100 group-focus-visible/seek:opacity-100',
                )}
              />
            </div>
          )}
        </div>
      </div>

      <span className={cn(SEEK_TIME, onColor && 'text-white/60')}>
        {hasTrack && durationMs > 0 ? formatDuration(durationMs) : ''}
      </span>
    </div>
  );
});

/** Isolated 250ms clock consumer for the compact mini-player progress hairline. */
const MiniProgressLine = memo(function MiniProgressLine({
  accentColor,
}: {
  accentColor: string;
}) {
  const { progress } = usePlayerProgressSafe();
  return (
    <div
      aria-hidden="true"
      className="absolute inset-x-3 bottom-0 h-[2px] overflow-hidden rounded-full bg-white/[0.14] @dock/bar:hidden"
    >
      <div
        className="h-full w-full origin-left"
        style={{
          transform: `scaleX(${progress})`,
          backgroundColor: accentColor,
        }}
      />
    </div>
  );
});

/** Isolated 500ms clock consumer inside the Listen Along popover. */
const ListenAlongProgress = memo(function ListenAlongProgress({
  durationMs,
  accentColor,
}: {
  durationMs: number;
  accentColor: string;
}) {
  const { estimatedHostPositionMs, hostProgress } = useListenAlongProgressSafe();
  if (hostProgress == null) return null;
  return (
    <div className="space-y-1">
      <div className="h-[2.5px] w-full overflow-hidden rounded-full bg-white/[0.12]">
        <div
          className="h-full w-full origin-left rounded-full transition-[transform,background-color] duration-500 ease-linear"
          style={{
            transform: `scaleX(${hostProgress})`,
            backgroundColor: accentColor,
          }}
        />
      </div>
      <div className="flex justify-between text-[12px] tabular-nums text-white/60">
        <span>
          {estimatedHostPositionMs != null ? formatDuration(estimatedHostPositionMs) : '--:--'}
        </span>
        <span>{formatDuration(durationMs)}</span>
      </div>
    </div>
  );
});

/** Matches `--container-dock: 45rem` (720px) in index.css. */
const DOCK_MIN_PX = 720;

export const PlayerBar = memo(function PlayerBar({
  avatarMap,
  liveFriends = [],
  onSelectPlaylist,
  onOpenListenAlong,
  jam,
  jamOpen = false,
  onOpenJam,
  onToggleNowPlaying,
  lyricsOpen = false,
  onToggleLyrics,
  immersive = false,
  immersiveHidden = false,
  immersiveTopSlot = null,
  queueOpen = false,
  onToggleQueue,
  onOpenThing,
  onPopoverOpenChange,
  onOpenPlayerSettings: openSettings,
  onSetupPlayback,
}: PlayerBarProps) {
  const jamState = jam?.isOn ? jam.state : null;
  const { canMove, canChangeModes } = jamButtons(jamState);
  const player = usePlayerStateSafe();
  const listenAlong = useListenAlongStateSafe();
  const positionMsRef = useRef(0);
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  const track = player.track;
  const activeDevice = player.activeDevice;
  const canSeek = Boolean(
    canMove && track && player.durationMs > 0 && player.restrictions.can_seek,
  );
  const isActivelyPlaying = player.isPlaying && !player.isPaused;
  const playToggleBusy =
    player.pendingAction === 'togglePlay' ||
    player.pendingAction === 'play' ||
    player.pendingAction === 'pause' ||
    player.pendingAction === 'resume';

  const handleSeek = useCallback(
    (positionMs: number) => {
      void player.seek(positionMs);
    },
    [player.seek],
  );

  const handlePrevious = useCallback(() => {
    const currentPositionMs = positionMsRef.current;
    if (currentPositionMs >= PREVIOUS_RESTART_THRESHOLD_MS && canSeek) {
      void player.seek(0);
    } else {
      void player.previous();
    }
  }, [player.seek, player.previous, canSeek]);

  const footerRef = useRef<HTMLElement>(null);
  const [isMiniBar, setIsMiniBar] = useState(false);

  useEffect(() => {
    const el = footerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = (width: number) => {
      // Zero width in jsdom / detached layout defaults to full dock mode.
      setIsMiniBar(width > 0 && width < DOCK_MIN_PX);
    };
    update(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
      update(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const [devicesOpen, setDevicesOpen] = useState(false);
  const soloist = useSoloist(devicesOpen);
  const onOpenPlayerSettings = onSetupPlayback ?? openSettings;
  const offerBuiltInPlayer = canOfferBuiltInPlayer(soloist.status) && Boolean(onOpenPlayerSettings);
  const localHint = builtInPlayerHint(soloist.status);
  const builtInPlayerLabel = soloist.status
    ? builtInPlayerActionLabel(soloist.status)
    : 'Set up player';
  const setupLabel = needsPlaybackSetup(soloist.status) ? 'Set up playback' : builtInPlayerLabel;
  const settingUp = isPlayerStarting(soloist.status);
  const playerProblem = soloist.status?.phase === 'error' ? 'Player stopped'
    : soloist.status?.pairing_mode === 'manual' ? 'Sign-in needs your help' : null;
  const [laPopoverOpen, setLaPopoverOpen] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [djJumping, setDjJumping] = useState(false);
  // The strip has its own settings button; on phones the one in the bar is not there at all.
  const [laPopoverAnchor, setLaPopoverAnchor] = useState<'bar' | 'strip'>('bar');
  const [laPopoverTab, setLaPopoverTab] = useState<'hosts' | 'settings'>('hosts');
  const [laCustomInput, setLaCustomInput] = useState('');
  const [laCustomBusy, setLaCustomBusy] = useState(false);

  const devicesBtnRef = useRef<HTMLButtonElement>(null);
  const laTriggerBtnRef = useRef<HTMLButtonElement>(null);
  const laStripBtnRef = useRef<HTMLButtonElement>(null);
  const volumeBtnRef = useRef<HTMLButtonElement>(null);
  const textBtnRef = useRef<HTMLButtonElement>(null);

  const refreshPlayerRef = useRef(player.refresh);
  refreshPlayerRef.current = player.refresh;

  // Silently refresh the devices when their popover opens
  useEffect(() => {
    if (devicesOpen) {
      void refreshPlayerRef.current();
    }
  }, [devicesOpen]);

  // Volume drag state
  const [dragVolume, setDragVolume] = useState<number | null>(null);
  const volumeDraggingRef = useRef(false);
  const lastNonZeroVolumeRef = useRef<number>(65);
  const lastVolumeCommitAtRef = useRef<number>(0);

  const palette = useCoverAccent(track?.cover_url, track?.uri || track?.name);
  const hostPalette = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );

  // What plays next: the queue's next track, or (when following) the host's.
  usePreloadCovers([player.queueNext[0]?.cover_url, listenAlong.target?.cover_url]);

  // Remember last non-zero volume for mute toggle
  useEffect(() => {
    if (player.volumePercent != null && player.volumePercent > 0) {
      lastNonZeroVolumeRef.current = player.volumePercent;
    }
  }, [player.volumePercent]);

  const { togglePlay } = player;
  const showSetup = !track && !activeDevice && player.connected && offerBuiltInPlayer &&
    !player.devices.some((device) => !device.is_offline && !device.is_restricted);
  const canPlayPause = Boolean(track || activeDevice || showSetup);
  const handlePlay = () => {
    if (showSetup) onOpenPlayerSettings?.();
    else void togglePlay();
  };
  useSpaceKey(handlePlay, canPlayPause);

  const supportsVolume = Boolean(activeDevice?.supports_volume);
  const currentVolume = dragVolume ?? player.volumePercent ?? 0;

  // Measures the slider that received the event: there is one in the dock and one in the
  // phone volume popover.
  const volumeFromPointer = useCallback((e: ReactPointerEvent<HTMLDivElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    return Math.round(ratio * 100);
  }, []);

  const handleVolumePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!supportsVolume || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      volumeDraggingRef.current = true;
      const next = volumeFromPointer(e);
      setDragVolume(next);
      if (next > 0) lastNonZeroVolumeRef.current = next;
    },
    [supportsVolume, volumeFromPointer],
  );

  const handleVolumePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!volumeDraggingRef.current) return;
      const next = volumeFromPointer(e);
      setDragVolume(next);
      if (next > 0) lastNonZeroVolumeRef.current = next;
      const now = Date.now();
      if (now - lastVolumeCommitAtRef.current >= 140) {
        lastVolumeCommitAtRef.current = now;
        void player.setVolume(next);
      }
    },
    [player, volumeFromPointer],
  );

  const handleVolumePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!volumeDraggingRef.current) return;
      volumeDraggingRef.current = false;
      const next = volumeFromPointer(e);
      if (next > 0) lastNonZeroVolumeRef.current = next;
      lastVolumeCommitAtRef.current = Date.now();
      void player.setVolume(next);
      setDragVolume(null);
    },
    [player, volumeFromPointer],
  );

  const handleVolumePointerCancel = useCallback(() => {
    volumeDraggingRef.current = false;
    setDragVolume(null);
  }, []);

  const handleToggleMute = useCallback(() => {
    if (!supportsVolume) return;
    if (currentVolume > 0) {
      lastNonZeroVolumeRef.current = currentVolume;
      void player.setVolume(0);
    } else {
      void player.setVolume(Math.max(10, lastNonZeroVolumeRef.current || 50));
    }
  }, [supportsVolume, currentVolume, player]);

  const volumeLevel = !supportsVolume || currentVolume === 0 ? 0 : currentVolume < 50 ? 1 : 2;

  // What failed because bside was gone is over once it is back.
  const isServerGone = useServerGone();
  const clearErrorsRef = useRef(() => {});
  useEffect(() => {
    clearErrorsRef.current = () => {
      if (player.error?.code === 'network_error') player.clearError();
      if (listenAlong.error?.code === 'network_error') listenAlong.clearError();
    };
  });
  const wasServerGone = useRef(false);
  useEffect(() => {
    if (wasServerGone.current && !isServerGone) clearErrorsRef.current();
    wasServerGone.current = isServerGone;
  }, [isServerGone]);

  const activeError = useMemo(() => {
    const suggestBuiltIn = offerBuiltInPlayer && player.devices.length === 0;
    if (player.error) {
      return {
        source: 'player' as const,
        code: player.error.code,
        text: formatFriendlyError(player.error.code, player.error.message, suggestBuiltIn),
        clear: player.clearError,
      };
    }
    if (listenAlong.error) {
      return {
        source: 'listen_along' as const,
        code: listenAlong.error.code,
        text: formatListenAlongError(
          listenAlong.error.code,
          listenAlong.error.message,
          suggestBuiltIn,
        ),
        clear: listenAlong.clearError,
      };
    }
    return null;
  }, [
    player.error,
    player.clearError,
    player.devices.length,
    listenAlong.error,
    listenAlong.clearError,
    offerBuiltInPlayer,
  ]);

  const liveHosts = useMemo(
    () => liveFriends.filter((f) => f.playing && !f.is_self),
    [liveFriends],
  );

  const handleQuickFollowSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const trimmed = laCustomInput.trim();
      if (!trimmed || laCustomBusy) return;
      setLaCustomBusy(true);
      try {
        const res = await listenAlong.start(trimmed);
        if (res) {
          setLaCustomInput('');
        }
      } finally {
        setLaCustomBusy(false);
      }
    },
    [laCustomInput, laCustomBusy, listenAlong],
  );

  const laStatusInfo = useMemo(
    () =>
      formatListenAlongStatus(
        listenAlong.status,
        listenAlong.driftMs,
        listenAlong.state?.last_error ?? null,
      ),
    [listenAlong.status, listenAlong.driftMs, listenAlong.state?.last_error],
  );

  // What the host plays, when it isn't what plays here.
  const hostTrackElsewhere =
    listenAlong.target?.track_name &&
    (listenAlong.diverged ||
      listenAlong.status === 'host_paused' ||
      (track && track.uri !== listenAlong.target.track_uri))
      ? listenAlong.target.track_name
      : null;
  // The strip only says how it is going; how many tenths of a second are off is in the tooltip.
  const laStatusLine = (
    <>
      <span
        className={cn(
          laStatusInfo.tone === 'warning' && 'text-[var(--warning)]',
          laStatusInfo.tone === 'danger' && 'text-[var(--danger)]',
          (laStatusInfo.tone === 'accent' || laStatusInfo.tone === 'default') &&
            'text-[var(--ink-secondary)]',
        )}
      >
        {listenAlong.status === 'synced' ? 'Synced' : laStatusInfo.shortLabel}
      </span>
      {hostTrackElsewhere && (
        <span className="hidden text-[var(--ink-secondary)] @min-[30rem]/bar:inline">
          {listenAlong.status === 'host_paused' ? ' on ' : ', they play '}
          {hostTrackElsewhere}
        </span>
      )}
    </>
  );

  const hostAvatarUrl = listenAlong.target
    ? listenAlong.target.user_image_url ??
      lookupAvatar(avatarMap, listenAlong.target.user_uri, listenAlong.target.user_name)
    : null;


  const contextLabel = getContextLabel(player.context);

  const renderVolumeSlider = (widthClass: string) => (
    <div
      role="slider"
      tabIndex={supportsVolume ? 0 : -1}
      aria-label="Volume"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={currentVolume}
      aria-disabled={!supportsVolume}
      onPointerDown={handleVolumePointerDown}
      onPointerMove={handleVolumePointerMove}
      onPointerUp={handleVolumePointerUp}
      onPointerCancel={handleVolumePointerCancel}
      onKeyDown={(e) => {
        if (!supportsVolume) return;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          void player.setVolume(Math.min(100, currentVolume + 5));
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          void player.setVolume(Math.max(0, currentVolume - 5));
        }
      }}
      className={cn(
        'group/vol relative flex h-5 items-center touch-none focus-visible:outline-none',
        widthClass,
        supportsVolume ? 'cursor-pointer' : 'cursor-default opacity-35',
      )}
    >
      {/* Plain, not in the cover's color: the only colored line in the bar is the song. */}
      <div className="relative h-1 w-full rounded-full bg-white/[0.14] transition-[height] duration-150 group-hover/vol:h-1.5 group-focus-visible/vol:h-1.5">
        <div
          className="h-full rounded-full bg-[var(--ink-secondary)] transition-colors duration-150 group-hover/vol:bg-white"
          style={{ width: `${currentVolume}%` }}
        />
        {supportsVolume && (
          <span
            className={cn(
              SLIDER_THUMB,
              dragVolume != null
                ? 'opacity-100'
                : 'opacity-0 group-hover/vol:opacity-100 group-focus-visible/vol:opacity-100',
            )}
            style={{ left: `${currentVolume}%` }}
          />
        )}
      </div>
    </div>
  );

  const savedSong = track &&
    canSave(track.uri) && {
      uri: track.uri,
      name: track.name,
      artistNames: track.artists.map((artist) => artist.name).join(', '),
      coverUrl: track.cover_url,
    };

  // The one of the plus is in here as well, so that the fullscreen view keeps its bar under it.
  const isPickerOpen = useOpenedPicker() !== null;
  const anyPopoverOpen =
    devicesOpen || laPopoverOpen || volumeOpen || textOpen || (immersive && isPickerOpen);
  useEffect(() => {
    onPopoverOpenChange?.(anyPopoverOpen);
  }, [anyPopoverOpen, onPopoverOpenChange]);

  const actionsInTopSlot = immersive && immersiveTopSlot != null;
  const sideTooltipSide = actionsInTopSlot ? 'bottom' : 'top';
  // The buttons sit in the middle of the bar's height: from there up to clear its top edge, so an
  // open popover never covers the transport.
  const popoverOffset = actionsInTopSlot ? 8 : 30;

  // Lyrics, Listen Along, queue and devices. In the fullscreen view they move to its top-right
  // corner (rendered there through a portal, so their state and popovers stay here). That corner
  // is outside the bar, so what shows there can't depend on the bar's own width.
  const onColor = immersive;
  // No plates behind the icons, in any state: hovering, or an open popover, turns the icon white.
  const barButton = (active = false, shape = BAR_BUTTON) =>
    cn(
      shape,
      active
        ? 'text-white'
        : onColor
          ? 'text-white/60 hover:text-white'
          : 'text-[var(--ink-secondary)] hover:text-white',
    );
  const closePopovers = () => {
    setDevicesOpen(false);
    setLaPopoverOpen(false);
    setVolumeOpen(false);
    setTextOpen(false);
  };

  const volumeButton = (visibility: string) => (
    <button
      ref={volumeBtnRef}
      type="button"
      onClick={() => {
        const next = !volumeOpen;
        closePopovers();
        setVolumeOpen(next);
      }}
      aria-label="Change volume"
      aria-expanded={volumeOpen}
      className={cn(barButton(volumeOpen), visibility)}
    >
      <VolumeIcon level={volumeLevel} />
    </button>
  );

  const sideActions = (
    <>
      {/* In the window these are on the lyrics themselves */}
      {actionsInTopSlot && lyricsOpen && track && (
        <InfoTooltip content="Text" side="bottom" className="shrink-0">
          <button
            ref={textBtnRef}
            type="button"
            onClick={() => {
              const next = !textOpen;
              closePopovers();
              setTextOpen(next);
            }}
            aria-label="How lyrics look"
            aria-expanded={textOpen}
            className={barButton(textOpen)}
          >
            <TextSizeIcon />
          </button>
        </InfoTooltip>
      )}

      {onToggleLyrics && (
        <InfoTooltip
          content={!track ? 'Lyrics' : lyricsOpen ? 'Hide lyrics (L)' : 'Show lyrics (L)'}
          side={sideTooltipSide}
          className={cn('shrink-0', !actionsInTopSlot && 'hidden @dock/bar:inline-flex')}
        >
          <button
            type="button"
            disabled={!track && !lyricsOpen}
            onClick={() => {
              closePopovers();
              onToggleLyrics();
            }}
            aria-label={lyricsOpen ? 'Hide lyrics' : 'Show lyrics'}
            aria-pressed={lyricsOpen}
            style={
              lyricsOpen && !onColor ? { color: switchedOnColor(palette.rgb) } : undefined
            }
            className={barButton(lyricsOpen)}
          >
            <LyricsIcon />
          </button>
        </InfoTooltip>
      )}

      <InfoTooltip
        content={
          listenAlong.active
            ? `Listening along with ${listenAlong.target?.user_name || 'host'} · ${laStatusInfo.label}`
            : liveHosts.length > 0
              ? `Listen along (${liveHosts.length} live)`
              : 'Listen along'
        }
        side={sideTooltipSide}
        className={cn('shrink-0', !actionsInTopSlot && 'hidden @dock/bar:inline-flex')}
      >
        <button
          ref={laTriggerBtnRef}
          type="button"
          onClick={() => {
            const next = !laPopoverOpen;
            closePopovers();
            setLaPopoverTab('hosts');
            setLaPopoverAnchor('bar');
            setLaPopoverOpen(next);
          }}
          aria-label="Listen along"
          aria-expanded={laPopoverOpen}
          style={
            listenAlong.active && !onColor
              ? { color: switchedOnColor(hostPalette.rgb) }
              : undefined
          }
          className={cn(
            barButton(laPopoverOpen || listenAlong.active, BAR_BUTTON_LABELED),
            'shrink-0 gap-1.5',
          )}
        >
          <HeadphonesIcon className="h-5 w-5 shrink-0" />
          {!listenAlong.active && liveHosts.length > 0 && (
            <span
              className={cn(
                'text-[13px] font-medium tabular-nums',
                actionsInTopSlot ? 'hidden xl:inline' : 'hidden @min-[100rem]/bar:inline',
              )}
            >
              {liveHosts.length}
            </span>
          )}
        </button>
      </InfoTooltip>

      {onToggleQueue && (
        <InfoTooltip
          content={queueOpen ? 'Hide queue' : 'Queue'}
          side={sideTooltipSide}
          className={cn('shrink-0', !actionsInTopSlot && 'hidden @min-[30rem]/bar:inline-flex')}
        >
          <button
            type="button"
            onClick={() => {
              closePopovers();
              onToggleQueue();
            }}
            aria-label="Playback queue"
            aria-expanded={queueOpen}
            aria-controls={queueOpen ? SIDE_PANEL_ID : undefined}
            className={barButton(queueOpen)}
            style={queueOpen && !onColor ? { color: switchedOnColor(palette.rgb) } : undefined}
          >
            <QueueIcon />
          </button>
        </InfoTooltip>
      )}

      <InfoTooltip
        content={
          activeDevice
            ? `Playing on ${activeDevice.name} (click to switch)`
            : 'Connect to a device'
        }
        side={sideTooltipSide}
        className="shrink-0"
      >
        <button
          ref={devicesBtnRef}
          type="button"
          onClick={() => {
            const next = !devicesOpen;
            closePopovers();
            setDevicesOpen(next);
          }}
          aria-label="Spotify devices"
          aria-expanded={devicesOpen}
          className={barButton(devicesOpen)}
        >
          <DeviceIcon deviceType={activeDevice?.device_type} className="h-5 w-5 shrink-0" />
        </button>
      </InfoTooltip>

      {/* On phones the slider doesn't fit: a button opens it. */}
      {actionsInTopSlot && volumeButton('sm:hidden')}
    </>
  );

  const transportButton = cn(
    BAR_BUTTON,
    onColor
      ? 'text-white/80 hover:text-white'
      : 'text-[var(--ink-secondary)] hover:text-white',
  );
  // Shuffle and repeat are dimmer than the rest when off, and in the cover's color and bolder when on.
  const modeButton = (on: boolean) => ({
    className: cn(
      transportButton,
      immersive && 'max-sm:h-11 max-sm:w-11',
      !on && (onColor ? 'text-white/55' : 'text-[var(--ink-muted)]'),
    ),
    style: on ? { color: switchedOnColor(palette.rgb) } : undefined,
  });
  const skipButton = cn(
    transportButton,
    immersive && 'max-sm:h-12 max-sm:w-12 max-sm:text-white',
  );
  const modeIcon = cn('h-5 w-5', immersive && 'max-sm:h-6 max-sm:w-6');
  const skipIcon = cn('h-[22px] w-[22px]', immersive && 'max-sm:h-8 max-sm:w-8');
  const canSkipPrev =
    canMove && (player.restrictions.can_skip_prev || canSeek || Boolean(track));
  const canSkipNext = canMove && (player.restrictions.can_skip_next || Boolean(track));

  const isDjContext = player.context?.context_type === 'dj';
  // The DJ chooses what comes next, so no player can shuffle it.
  const shuffleMode = isDjContext ? 'off' : player.shuffleMode;
  const isShuffled = shuffleMode !== 'off';
  const nextShuffleMode = getNextShuffleMode(
    shuffleMode,
    player.restrictions.can_smart_shuffle ?? false,
  );
  const canDjJump = Boolean(
    canChangeModes && isDjContext && isActivelyPlaying && player.restrictions.can_dj_jump,
  );
  const isDjSpeaking = Boolean(
    isDjContext && track && isDjVoiceClip(track.uri) && isActivelyPlaying,
  );
  const handleDjJump = useCallback(async () => {
    if (djJumping) return;
    setDjJumping(true);
    try {
      await rerouteDj();
    } finally {
      setDjJumping(false);
    }
  }, [djJumping]);

  const isBarHidden = immersiveHidden && !anyPopoverOpen;

  return (
    <TooltipSuppressed suppressed={isBarHidden}>
      <footer
        ref={footerRef}
        aria-label="Playback controls"
        className={cn(
          // The bar lays itself out by its own width (the @dock, @wide and @roomy steps in index.css).
          'edge-x @container/bar relative w-full shrink-0 select-none transition-opacity duration-500 [contain:layout_style_paint]',
          immersive
            ? 'edge-b z-[46] bg-gradient-to-t from-black/45 to-transparent'
            : // Below it are the sections, except on wide screens.
              'lg:edge-b z-30 border-t border-[var(--hairline)] bg-[#050507]',
          // Never fade out from under an open popover.
          isBarHidden && 'pointer-events-none opacity-0',
        )}
      >
      <AnimatePresence initial={false}>
        {jam && jamState && !jamOpen && onOpenJam && (
          <JamStrip
            key="jam-strip"
            jam={jam}
            state={jamState}
            accent={palette.accent}
            immersive={immersive}
            onOpen={onOpenJam}
            onOpenPlayerSettings={offerBuiltInPlayer ? onOpenPlayerSettings : undefined}
            playerActionLabel={builtInPlayerLabel}
          />
        )}
      </AnimatePresence>

      {/* Listen along: who, how it is going, and the way out, always on one line */}
      <AnimatePresence initial={false}>
        {listenAlong.active && (
          <motion.div
            key="listen-along-strip"
            initial={{ height: 0, opacity: 0 }}
            animate={{
              height: 'auto',
              opacity: 1,
              transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
            }}
            exit={{
              height: 0,
              opacity: 0,
              transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
            }}
            className={cn(
              'overflow-hidden border-b',
              immersive
                ? 'border-white/[0.08]'
                : 'border-[var(--hairline)] bg-[var(--surface-overlay)]',
            )}
          >
            <div
              className={cn(
                'grid h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 text-[13px] leading-[18px] @dock/bar:h-12',
                BAR_COLUMNS,
              )}
            >
              <button
                type="button"
                onClick={() => {
                  if (onOpenListenAlong) {
                    onOpenListenAlong();
                  } else {
                    setLaPopoverTab('hosts');
                    setLaPopoverAnchor('strip');
                    setLaPopoverOpen(true);
                  }
                }}
                title="Open Listen along view"
                className={cn(
                  'tactile-press flex h-11 w-fit max-w-full min-w-0 cursor-pointer items-center gap-3 rounded-[8px] text-left text-[var(--ink-secondary)] hover:text-white @dock/bar:h-9 @wide/bar:gap-3.5',
                  FOCUS_RING,
                )}
              >
                {/* As wide as the cover below, so the name stands above the track's name. */}
                <span className="flex w-12 shrink-0 justify-center @dock/bar:w-14">
                  {listenAlong.target && (
                    <UserAvatar
                      name={listenAlong.target.user_name}
                      imageUrl={hostAvatarUrl}
                      size="md"
                      isLive={listenAlong.target.playing}
                      ringColor={hostPalette.accent}
                    />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="block truncate">
                    <span className="hidden @min-[30rem]/bar:inline @dock/bar:hidden @wide/bar:inline">
                      Listening along with{' '}
                    </span>
                    <span className="@min-[30rem]/bar:hidden @dock/bar:inline @wide/bar:hidden">
                      With{' '}
                    </span>
                    <span className="font-semibold text-white">
                      {listenAlong.target?.user_name || 'host'}
                    </span>
                  </span>
                  <span className="block truncate @dock/bar:hidden">{laStatusLine}</span>
                </span>
              </button>

              <div className="hidden min-w-0 truncate text-center @dock/bar:block">
                {laStatusLine}
              </div>

              <div className="flex min-w-0 items-center justify-end @dock/bar:gap-1">
                <InfoTooltip content="Force resync to host position" side="top">
                  <button
                    type="button"
                    onClick={() => void listenAlong.resync()}
                    disabled={listenAlong.pendingAction === 'resync'}
                    aria-label={listenAlong.diverged ? 'Rejoin' : 'Resync'}
                    className={cn(
                      STRIP_BUTTON,
                      listenAlong.diverged || listenAlong.status === 'error'
                        ? 'bg-[var(--warning-soft)] text-[var(--warning)] hover:bg-[var(--warning)]/25'
                        : 'text-[var(--ink-secondary)] hover:text-white',
                    )}
                  >
                    <SyncIcon
                      className={cn(
                        'h-[18px] w-[18px]',
                        listenAlong.pendingAction === 'resync' && 'animate-spin',
                      )}
                    />
                    <span className={cn(!listenAlong.diverged && 'hidden @dock/bar:inline')}>
                      {listenAlong.diverged ? 'Rejoin' : 'Resync'}
                    </span>
                  </button>
                </InfoTooltip>

                <InfoTooltip content="Listen along settings" side="top">
                  <button
                    ref={laStripBtnRef}
                    type="button"
                    onClick={() => {
                      const next = !(laPopoverOpen && laPopoverTab === 'settings');
                      closePopovers();
                      setLaPopoverTab('settings');
                      setLaPopoverAnchor('strip');
                      setLaPopoverOpen(next);
                    }}
                    aria-expanded={laPopoverOpen && laPopoverTab === 'settings'}
                    aria-label="Listen along settings"
                    className={cn(
                      STRIP_BUTTON,
                      laPopoverOpen && laPopoverTab === 'settings'
                        ? 'text-white'
                        : 'text-[var(--ink-secondary)] hover:text-white',
                    )}
                  >
                    <SlidersIcon className="h-[18px] w-[18px]" />
                  </button>
                </InfoTooltip>

                <button
                  type="button"
                  onClick={() => void listenAlong.stop()}
                  disabled={listenAlong.pendingAction === 'stop'}
                  aria-label="Stop listening along"
                  className={cn(
                    STRIP_BUTTON,
                    'text-[var(--ink-secondary)] hover:text-white',
                  )}
                >
                  <CloseIcon className="h-[18px] w-[18px]" />
                  <span className="hidden @dock/bar:inline">Stop</span>
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Inline Error Banner */}
      <AnimatePresence initial={false}>
        {activeError && (
          <motion.div
            key="player-error-strip"
            initial={{ height: 0, opacity: 0 }}
            animate={{
              height: 'auto',
              opacity: 1,
              transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
            }}
            exit={{
              height: 0,
              opacity: 0,
              transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
            }}
            className="overflow-hidden border-b border-[var(--danger)]/25 bg-[var(--danger-soft)]"
          >
            <div className="flex min-h-11 items-center gap-2.5 px-3 text-[13px] @dock/bar:px-4 @wide/bar:px-5">
              <AlertCircle className="h-[18px] w-[18px] shrink-0 text-[var(--danger)]" />
              <span className="min-w-0 flex-1 py-1.5 text-white">{activeError.text}</span>
              {activeError.code === 'no_active_device' && player.devices.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    activeError.clear();
                    setDevicesOpen(true);
                  }}
                  className={cn(STRIP_BUTTON, 'bg-white/10 px-3 text-white hover:bg-white/15')}
                >
                  Choose device
                </button>
              )}
              {activeError.code === 'no_active_device' &&
                offerBuiltInPlayer &&
                onOpenPlayerSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      activeError.clear();
                      onOpenPlayerSettings();
                    }}
                    className={cn(STRIP_BUTTON, 'bg-white/10 px-3 text-white hover:bg-white/15')}
                  >
                    {builtInPlayerLabel}
                  </button>
                )}
              <button
                type="button"
                onClick={activeError.clear}
                aria-label="Dismiss playback error"
                className={cn(STRIP_BUTTON, 'text-white/70 hover:text-white')}
              >
                <CloseIcon className="h-[18px] w-[18px]" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Track, transport and tools */}
      <div
        data-picker-edge=""
        className={cn(
          'relative items-center',
          immersive
            ? 'flex flex-col items-stretch px-5 pt-2 pb-6 sm:grid sm:h-20 sm:grid-cols-[minmax(9.5rem,1fr)_minmax(0,45rem)_minmax(9.5rem,1fr)] sm:items-center sm:gap-4 sm:py-0'
            : cn('grid h-16 grid-cols-[minmax(0,1fr)_auto] gap-2 px-3 @dock/bar:h-20', BAR_COLUMNS),
        )}
      >
        {/* LEFT: what plays. The fullscreen view already shows it big, so there it is only the plus,
            in a column that keeps the transport centered. */}
        {immersive ? (
          <div className="flex h-11 items-center max-sm:justify-end sm:pl-2">
            {savedSong && (
              <SaveButton
                song={savedSong}
                className="[&_svg]:h-6 [&_svg]:w-6 sm:[&_svg]:h-[22px] sm:[&_svg]:w-[22px]"
                plusClassName="text-white/70"
              />
            )}
          </div>
        ) : (
          <div
            className="relative flex min-w-0 items-center gap-3 @wide/bar:gap-3.5 @wide/bar:pr-5"
            onContextMenu={(event) => {
              if (!track) return;
              openTrackMenu(event, {
                trackUri: track.uri,
                trackName: track.name,
                coverUrl: track.cover_url,
                spotifyUrl: track.spotify_url,
                artists: track.artists,
                album: track.album,
                contextUri: player.context?.uri,
                contextType: player.context?.context_type,
                contextLabel,
                onSelectPlaylist,
              });
            }}
          >
            {/* Mini player: tapping it opens the fullscreen view, like Spotify */}
            {onToggleNowPlaying && (
              <button
                type="button"
                onClick={() => {
                  closePopovers();
                  onToggleNowPlaying();
                }}
                aria-label="Open now playing"
                className="absolute inset-0 z-10 cursor-pointer rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] @dock/bar:hidden"
              />
            )}
            {track ? (
              <>
                {isDjVoiceClip(track.uri) ? (
                  <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-[6px] ring-1 ring-inset ring-white/10 @dock/bar:h-14 @dock/bar:w-14">
                    <DjCoverArt
                      speaking={player.isPlaying && !player.isPaused}
                      className="h-full w-full"
                    />
                  </div>
                ) : (
                  <CoverArt
                    src={track.cover_url}
                    alt={track.name}
                    size="md"
                    hoverZoom
                    className="h-12 w-12 shrink-0 rounded-[6px] @dock/bar:h-14 @dock/bar:w-14"
                  />
                )}

                <div className="min-w-0">
                  <div
                    className="w-fit max-w-full truncate text-[14px] leading-5 font-semibold text-white"
                    title={track.name}
                  >
                    <SongTitleLink track={track} onOpen={onOpenThing} />
                  </div>

                  <div className="mt-0.5 flex items-center gap-1.5 text-[13px] leading-[18px]">
                    <span className="truncate text-[var(--ink-secondary)]" title={track.all_artists}>
                      <ArtistLinks track={track} onOpen={onOpenThing} />
                    </span>
                    {contextLabel && onSelectPlaylist && canOpenContext(player.context) ? (
                      <button
                        type="button"
                        onClick={() => onSelectPlaylist(player.context!.uri)}
                        className="hidden min-w-0 shrink-[3] cursor-pointer truncate text-[var(--ink-muted)] transition-colors hover:text-white focus-visible:text-white focus-visible:outline-none @min-[80rem]/bar:inline"
                        title={`Open ${contextLabel}`}
                      >
                        from {contextLabel}
                      </button>
                    ) : (
                      player.context?.name && (
                        <span className="hidden min-w-0 shrink-[3] truncate text-[var(--ink-muted)] @min-[80rem]/bar:inline">
                          from {player.context.name}
                        </span>
                      )
                    )}
                  </div>
                </div>

                {savedSong && (
                  // Above the button of the mini player, which lies over everything else.
                  <span className="relative z-20 flex w-5 shrink-0">
                    <SaveButton song={savedSong} className="[&_svg]:h-5 [&_svg]:w-5" />
                  </span>
                )}
              </>
            ) : (
              <>
                <IdleRecord className="h-12 w-12 shrink-0 @dock/bar:h-14 @dock/bar:w-14" />
                {showSetup ? (
                  <button
                    type="button"
                    onClick={onOpenPlayerSettings}
                    className="relative z-20 min-w-0 cursor-pointer rounded text-left focus-visible:ring-2 focus-visible:ring-white/60"
                  >
                    <span className="block truncate text-[14px] font-semibold text-white">{playerProblem ?? 'Play in bside'}</span>
                    <span className="mt-0.5 block truncate text-[13px] text-[var(--ink-secondary)] underline underline-offset-2">
                      {setupLabel}
                    </span>
                  </button>
                ) : (
                  <div className="min-w-0">
                    <div className="truncate text-[14px] leading-5 font-semibold text-white">Nothing playing</div>
                    <div className="mt-0.5 truncate text-[13px] leading-[18px] text-[var(--ink-secondary)]">
                      {settingUp ? (
                        <span role="status"><Loader2 aria-hidden className="mr-1 inline size-3 animate-spin" />{localHint}</span>
                      ) : activeDevice
                        ? `Ready on ${activeDevice.name}`
                        : player.devices.length > 0
                          ? `${player.devices.length} ${player.devices.length === 1 ? 'device' : 'devices'} available`
                          : localHint ?? (player.connected ? 'Open Spotify on any device' : 'Playback idle')}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* CENTER: transport above the seek line (below it on phones in the fullscreen view) */}
        <div
          className={cn(
            'min-w-0 flex-col items-center justify-center',
            immersive
              ? 'flex w-full gap-1 max-sm:flex-col-reverse max-sm:gap-3'
              : 'hidden gap-1 @dock/bar:flex',
          )}
        >
          <div
            className={cn(
              'flex items-center gap-1 @wide/bar:gap-2',
              immersive && 'max-sm:w-full max-sm:justify-between',
            )}
          >
            <button
              type="button"
              onClick={() => void player.cycleShuffle()}
              disabled={
                !canChangeModes ||
                isDjContext ||
                (!player.restrictions.can_toggle_shuffle && !activeDevice)
              }
              aria-label={
                shuffleMode === 'smart' ? 'Disable Smart Shuffle' : SHUFFLE_LABELS[nextShuffleMode]
              }
              aria-pressed={isShuffled}
              {...modeButton(isShuffled)}
            >
              {shuffleMode === 'smart' ? (
                <SmartShuffleIcon className={modeIcon} bold />
              ) : (
                <ShuffleIcon className={modeIcon} bold={isShuffled} />
              )}
            </button>

            <button
              type="button"
              onClick={handlePrevious}
              disabled={!canSkipPrev}
              aria-label="Previous track"
              className={skipButton}
            >
              <PreviousIcon className={skipIcon} />
            </button>

            <button
              type="button"
              onClick={handlePlay}
              disabled={!canPlayPause}
              aria-label={showSetup ? setupLabel : isActivelyPlaying ? 'Pause' : 'Play'}
              className={cn(
                'tactile-press-icon relative mx-1 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#09090b] hover:bg-[var(--accent-cta-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[#050507] disabled:pointer-events-none disabled:opacity-40',
                immersive && 'max-sm:h-16 max-sm:w-16',
              )}
            >
              <PlayToggleGlyph
                busy={playToggleBusy}
                playing={isActivelyPlaying}
                className={cn('h-[22px] w-[22px]', immersive && 'max-sm:h-8 max-sm:w-8')}
              />
            </button>

            <button
              type="button"
              onClick={() => void player.next()}
              disabled={!canSkipNext}
              aria-label="Next track"
              className={skipButton}
            >
              <NextIcon className={skipIcon} />
            </button>

            {isDjContext ? (
              <InfoTooltip content="Switch DJ vibe" side="top">
                <button
                  type="button"
                  onClick={() => void handleDjJump()}
                  disabled={!canDjJump || djJumping}
                  aria-label="Switch DJ vibe"
                  className={cn(transportButton, immersive && 'max-sm:h-11 max-sm:w-11')}
                >
                  <DjCoverArt
                    simplified
                    frameless
                    speaking={isDjSpeaking || djJumping}
                    className={cn('h-[22px] w-[22px]', immersive && 'max-sm:h-7 max-sm:w-7')}
                  />
                </button>
              </InfoTooltip>
            ) : (
              <button
                type="button"
                onClick={() => void player.cycleRepeat()}
                disabled={
                  !canChangeModes ||
                  (!player.restrictions.can_toggle_repeat_context &&
                    !player.restrictions.can_toggle_repeat_track &&
                    !activeDevice)
                }
                aria-label={formatRepeatTooltip(player.repeatMode)}
                aria-pressed={player.repeatMode !== 'off'}
                {...modeButton(player.repeatMode !== 'off')}
              >
                {player.repeatMode === 'track' ? (
                  <RepeatOneIcon className={modeIcon} bold />
                ) : (
                  <RepeatIcon className={modeIcon} bold={player.repeatMode !== 'off'} />
                )}
              </button>
            )}
          </div>

          {/* Interactive Seek Scrubber (unmounted in mini-bar mode so only one progress bar subscribes) */}
          {(immersive || !isMiniBar) && (
            <PlayerSeekBar
              trackUri={track?.uri ?? null}
              hasTrack={Boolean(track)}
              canSeek={canSeek}
              accentColor={palette.accent}
              immersive={immersive}
              onColor={onColor}
              onSeek={handleSeek}
              positionMsRef={positionMsRef}
            />
          )}
        </div>

        {/* RIGHT: Lyrics, Listen Along, Queue, Devices, Volume, Fullscreen */}
        <div
          className={cn(
            'flex min-w-0 items-center justify-end gap-0.5',
            immersive && 'max-sm:hidden',
          )}
        >
          {actionsInTopSlot && immersiveTopSlot
            ? createPortal(sideActions, immersiveTopSlot)
            : sideActions}

          {/* Volume: a slider where it fits, otherwise a button that opens it */}
          {!immersive && volumeButton('hidden @dock/bar:inline-flex @wide/bar:hidden')}
          <div
            className={cn(
              'shrink-0 items-center gap-1',
              immersive ? 'hidden sm:flex' : 'hidden @wide/bar:flex',
            )}
          >
            <InfoTooltip
              content={
                !supportsVolume
                  ? 'Volume control not supported on this device'
                  : currentVolume === 0
                    ? 'Unmute'
                    : `Mute (${currentVolume}%)`
              }
              side="top"
            >
              <button
                type="button"
                onClick={handleToggleMute}
                disabled={!supportsVolume}
                aria-label={currentVolume === 0 ? 'Unmute' : 'Mute'}
                className={barButton()}
              >
                <VolumeIcon level={volumeLevel} />
              </button>
            </InfoTooltip>

            {renderVolumeSlider('mr-2 w-18 @min-[100rem]/bar:w-24')}
          </div>

          {/* Fullscreen Now Playing. The mini player opens it by tapping the track; phones close
              it from its top bar. */}
          {onToggleNowPlaying && (
            <InfoTooltip
              content={immersive ? 'Exit fullscreen (Esc)' : 'Fullscreen (Shift+F)'}
              side="top"
              className={cn('shrink-0', immersive ? 'max-sm:hidden' : 'hidden @dock/bar:inline-flex')}
            >
              <button
                type="button"
                onClick={() => {
                  closePopovers();
                  onToggleNowPlaying();
                }}
                aria-label={immersive ? 'Exit fullscreen' : 'Open fullscreen now playing'}
                className={barButton()}
              >
                {immersive ? <CollapseIcon /> : <ExpandIcon />}
              </button>
            </InfoTooltip>
          )}

          {/* Mini player: play, with previous and next once there is room for them */}
          {!immersive && (
            <div className="flex shrink-0 items-center @dock/bar:hidden">
              <button
                type="button"
                onClick={handlePrevious}
                disabled={!canSkipPrev}
                aria-label="Previous track"
                className={cn(transportButton, 'hidden @min-[30rem]/bar:inline-flex')}
              >
                <PreviousIcon className="h-6 w-6" />
              </button>
              <button
                type="button"
                onClick={handlePlay}
                disabled={!canPlayPause}
                aria-label={showSetup ? setupLabel : isActivelyPlaying ? 'Pause' : 'Play'}
                className={cn(transportButton, 'relative h-11 w-11 text-white')}
              >
                <PlayToggleGlyph
                  busy={playToggleBusy}
                  playing={isActivelyPlaying}
                  className="h-7 w-7"
                />
              </button>
              <button
                type="button"
                onClick={() => void player.next()}
                disabled={!canSkipNext}
                aria-label="Next track"
                className={cn(transportButton, 'hidden @min-[30rem]/bar:inline-flex')}
              >
                <NextIcon className="h-6 w-6" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Mini player: thin progress line along the bottom edge */}
      {!immersive && isMiniBar && track && <MiniProgressLine accentColor={palette.accent} />}

      {contextMenu}

      {/* Volume popover, where the slider doesn't fit in the bar */}
      <PopoverSurface
        open={volumeOpen}
        onClose={() => setVolumeOpen(false)}
        anchorRef={volumeBtnRef}
        sideOffset={popoverOffset}
        preferredWidth={240}
        align="end"
        aria-label="Volume"
        className="p-3"
      >
        {volumeOpen &&
          (supportsVolume ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={currentVolume === 0 ? 'Unmute' : 'Mute'}
                className={cn(
                  BAR_BUTTON,
                  'text-[var(--ink-secondary)] hover:text-white',
                )}
              >
                <VolumeIcon level={volumeLevel} />
              </button>
              {renderVolumeSlider('flex-1 h-8')}
              <span className="w-8 shrink-0 text-right text-[12px] tabular-nums text-[var(--ink-muted)]">
                {currentVolume}%
              </span>
            </div>
          ) : (
            <div className="text-xs text-[var(--ink-secondary)]">
              {activeDevice
                ? `${activeDevice.name} doesn't support volume control from here.`
                : 'No active device.'}
            </div>
          ))}
      </PopoverSurface>

      <LyricsOptionsPopover
        open={textOpen && lyricsOpen}
        onClose={() => setTextOpen(false)}
        anchorRef={textBtnRef}
        isFullscreen
      />

      {/* Devices Popover */}
      <PopoverSurface
        open={devicesOpen}
        onClose={() => setDevicesOpen(false)}
        anchorRef={devicesBtnRef}
        sideOffset={popoverOffset}
        preferredWidth={292}
        align="end"
        aria-label="Spotify Connect devices"
        className="flex flex-col overflow-hidden"
      >
        {devicesOpen && (
          <>
            <div className="px-4 pt-3.5 pb-1.5">
              <span className="text-[13px] font-semibold tracking-tight text-white">Devices</span>
            </div>

            <div className="max-h-[320px] overflow-y-auto px-2 pb-2.5">
              {(offerBuiltInPlayer || (settingUp && openSettings)) && (
                <button
                  type="button"
                  onClick={() => {
                    setDevicesOpen(false);
                    if (settingUp) openSettings?.();
                    else onOpenPlayerSettings?.();
                  }}
                  className="tactile-press mb-1 flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] bg-white/[0.06] px-2.5 py-3 text-left text-xs text-white hover:bg-white/10"
                >
                  {settingUp ? <Loader2 aria-hidden className="size-5 shrink-0 animate-spin" /> :
                    <DeviceIcon deviceType="computer" className="h-5 w-5 shrink-0" />}
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">This computer · bside</span>
                    <span className="mt-1 block text-[var(--ink-secondary)]">{settingUp ? localHint : playerProblem ?? 'Listen with Spotify closed'}</span>
                  </span>
                  <span className="font-semibold">{settingUp ? 'Details' : needsPlaybackSetup(soloist.status) ? 'Set up' : builtInPlayerLabel}</span>
                </button>
              )}
              {player.devices.length === 0 ? (
                !offerBuiltInPlayer && !(settingUp && openSettings) && (
                  <div className="space-y-1 px-2.5 py-5 text-center">
                    <div className="text-xs font-medium text-white/85">{localHint ?? 'No devices found'}</div>
                    {!localHint && (
                      <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                        Open Spotify on your computer, phone, or speaker to appear here.
                      </p>
                    )}
                  </div>
                )
              ) : (
                <div className="space-y-0.5">
                  {[...player.devices].sort((a, b) =>
                    Number(b.id === soloist.status?.device_id) - Number(a.id === soloist.status?.device_id)
                  ).map((device) => {
                    const isActive =
                      device.id === activeDevice?.id || device.is_active;
                    const unavailable = device.is_restricted || device.is_offline;
                    const isBuiltIn =
                      Boolean(soloist.status?.device_id) &&
                      device.id === soloist.status?.device_id;
                    const builtInSpec =
                      isBuiltIn && isActive
                        ? (player.snapshot?.audio_quality?.label ??
                          soloist.status?.playback.stream?.label ??
                          null)
                        : null;

                    return (
                      <button
                        key={device.id}
                        type="button"
                        disabled={unavailable || player.pendingAction === 'transferDevice'}
                        onClick={() => {
                          if (isActive) {
                            setDevicesOpen(false);
                            return;
                          }
                          void player.transferDevice(device.id, isActivelyPlaying).then(() => {
                            setDevicesOpen(false);
                          });
                        }}
                        className={cn(
                          'tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors disabled:pointer-events-none disabled:opacity-45',
                          isActive
                            ? 'bg-white/[0.06] text-white'
                            : 'text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white',
                        )}
                      >
                        <DeviceIcon
                          deviceType={device.device_type}
                          className="h-5 w-5 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div
                            className="truncate text-xs font-medium"
                            style={isActive ? { color: palette.accent } : undefined}
                          >
                            {device.name}
                          </div>
                          <div className="truncate text-[12px] text-[var(--ink-muted)]">
                            {isBuiltIn ? 'This app' : formatDeviceTypeLabel(device.device_type)}
                            {builtInSpec ? ` · ${builtInSpec}` : ''}
                            {device.is_private_session ? ' · Private session' : ''}
                            {device.is_restricted ? ' · Restricted' : ''}
                            {device.is_offline ? ' · Offline' : ''}
                          </div>
                        </div>
                        {isActive ? (
                          <PixelEq
                            active={isActivelyPlaying}
                            color={palette.accent}
                            className="h-2.5 shrink-0"
                          />
                        ) : (
                          <span className="shrink-0 text-[12px] tabular-nums text-[var(--ink-muted)]">
                            {device.supports_volume ? `${device.volume_percent}%` : ''}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
              {!offerBuiltInPlayer && !settingUp && soloist.status?.available &&
                soloist.status.supported &&
                openSettings && (
                  <div className="mt-1.5 border-t border-[var(--hairline)] pt-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setDevicesOpen(false);
                        openSettings();
                      }}
                      className="tactile-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white"
                    >
                      <span>Built-in player settings</span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-70" />
                    </button>
                  </div>
                )}
            </div>
          </>
        )}
      </PopoverSurface>

      {/* Listen Along Popover (Session / Hosts + Settings) */}
      <PopoverSurface
        open={laPopoverOpen}
        onClose={() => setLaPopoverOpen(false)}
        anchorRef={laPopoverAnchor === 'strip' ? laStripBtnRef : laTriggerBtnRef}
        sideOffset={laPopoverAnchor === 'strip' ? 14 : popoverOffset}
        preferredWidth={340}
        align="end"
        aria-label="Listen along"
        className="flex flex-col overflow-hidden"
      >
        {laPopoverOpen && (
          <>
            <div className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2">
              <div className="flex items-center gap-2">
                <HeadphonesIcon className="h-[18px] w-[18px] text-[var(--ink-secondary)]" />
                <span className="text-[13px] font-semibold tracking-tight text-white">
                  Listen along
                </span>
              </div>

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setLaPopoverTab('hosts')}
                  className={cn(
                    'cursor-pointer rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors',
                    laPopoverTab === 'hosts'
                      ? 'bg-white/[0.12] text-white'
                      : 'text-[var(--ink-muted)] hover:bg-white/[0.05] hover:text-white',
                  )}
                >
                  Session
                </button>
                <button
                  type="button"
                  onClick={() => setLaPopoverTab('settings')}
                  className={cn(
                    'cursor-pointer rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors',
                    laPopoverTab === 'settings'
                      ? 'bg-white/[0.12] text-white'
                      : 'text-[var(--ink-muted)] hover:bg-white/[0.05] hover:text-white',
                  )}
                >
                  Settings
                </button>
              </div>
            </div>

            <div className="max-h-[430px] overflow-y-auto px-3.5 pt-1 pb-3 text-xs">
              {laPopoverTab === 'hosts' ? (
                <div className="space-y-4">
                  {/* Active Session Section */}
                  {listenAlong.active && listenAlong.target && (
                    <div className="space-y-2.5 rounded-[10px] bg-[var(--surface-group)] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <UserAvatar
                            name={listenAlong.target.user_name}
                            imageUrl={hostAvatarUrl}
                            size="xs"
                            isLive={listenAlong.target.playing}
                            ringColor={hostPalette.accent}
                          />
                          <span className="truncate font-semibold text-white">
                            {listenAlong.target.user_name}
                          </span>
                        </div>
                        <span
                          className={cn(
                            'shrink-0 text-[12px] tabular-nums',
                            laStatusInfo.tone === 'accent' && 'text-white/85',
                            laStatusInfo.tone === 'warning' && 'text-[var(--warning)]',
                            laStatusInfo.tone === 'danger' && 'text-[var(--danger)]',
                            laStatusInfo.tone === 'default' && 'text-[var(--ink-muted)]',
                          )}
                        >
                          {laStatusInfo.shortLabel}
                        </span>
                      </div>

                      {listenAlong.target.track_name ? (
                        <div className="flex items-center gap-2.5">
                          <CoverArt
                            src={listenAlong.target.cover_url}
                            alt={listenAlong.target.track_name}
                            size="sm"
                            className="h-9 w-9 shrink-0 rounded-[6px]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-white">
                                {listenAlong.target.track_name}
                              </span>
                            </div>
                            <div className="truncate text-[12px] text-[var(--ink-secondary)]">
                              {listenAlong.target.all_artists}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="text-[12px] text-[var(--ink-secondary)]">
                          Waiting for {listenAlong.target.user_name} to play a track…
                        </div>
                      )}

                      {listenAlong.target.playing && listenAlong.target.duration_ms != null && (
                        <ListenAlongProgress
                          durationMs={listenAlong.target.duration_ms}
                          accentColor={hostPalette.accent}
                        />
                      )}

                      <div className="flex items-center gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void listenAlong.resync()}
                          disabled={listenAlong.pendingAction === 'resync'}
                          className={cn(
                            'tactile-press inline-flex h-7 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] text-[12px] font-medium transition-colors disabled:opacity-50',
                            listenAlong.diverged || listenAlong.status === 'error'
                              ? 'bg-[var(--warning)] text-[#09090b] hover:bg-[#f5c470]'
                              : 'bg-white/[0.12] text-white hover:bg-white/[0.18]',
                          )}
                        >
                          <SyncIcon
                            className={cn(
                              'h-4 w-4',
                              listenAlong.pendingAction === 'resync' && 'animate-spin',
                            )}
                          />
                          <span>{listenAlong.diverged ? 'Rejoin' : 'Resync'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void listenAlong.stop()}
                          disabled={listenAlong.pendingAction === 'stop'}
                          className="tactile-press inline-flex h-7 cursor-pointer items-center justify-center rounded-[7px] bg-white/[0.07] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.13] hover:text-white disabled:opacity-50"
                        >
                          Stop
                        </button>
                        <button
                          type="button"
                          onClick={() => void listenAlong.stop({ pause_playback: true })}
                          disabled={listenAlong.pendingAction === 'stop'}
                          title="Stop listen along and pause Spotify playback"
                          className="tactile-press-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] bg-white/[0.07] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.13] hover:text-white disabled:opacity-50"
                        >
                          <PauseIcon className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Live Friends Quick Picker */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between px-0.5 text-[12px] font-medium text-[var(--ink-muted)]">
                      <span>Live friends</span>
                      {liveHosts.length > 0 && (
                        <span className="tabular-nums">{liveHosts.length}</span>
                      )}
                    </div>

                    {liveHosts.length === 0 ? (
                      <p className="px-0.5 py-1 text-[12px] text-[var(--ink-muted)]">
                        No friends playing right now. Follow someone below to join automatically.
                      </p>
                    ) : (
                      <div className="-mx-1.5 space-y-0.5">
                        {liveHosts.map((friend) => {
                          const following = listenAlong.isFollowing(friend.user_uri);
                          const fAvatar =
                            friend.user_image_url ??
                            lookupAvatar(avatarMap, friend.user_uri, friend.user_name);
                          return (
                            <button
                              key={friend.user_uri}
                              type="button"
                              onClick={() => void listenAlong.toggle(friend.user_uri)}
                              disabled={listenAlong.pendingAction === 'start'}
                              className={cn(
                                'tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left transition-colors',
                                following
                                  ? 'bg-white/[0.08] text-white'
                                  : 'hover:bg-white/[0.06]',
                              )}
                            >
                              <UserAvatar
                                name={friend.user_name}
                                imageUrl={fAvatar}
                                size="sm"
                                isLive
                                ringColor={following ? hostPalette.accent : undefined}
                                disableCrossfade
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs font-medium text-white">
                                  {friend.user_name}
                                </div>
                                <div className="truncate text-[12px] text-[var(--ink-secondary)]">
                                  {friend.track_name} · {friend.all_artists}
                                </div>
                              </div>
                              {following ? (
                                <PixelEq
                                  active
                                  color={hostPalette.accent}
                                  className="h-2.5 shrink-0"
                                />
                              ) : (
                                <HeadphonesIcon className="h-[18px] w-[18px] shrink-0 text-[var(--ink-muted)]" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Follow Custom Spotify User */}
                  <form
                    onSubmit={(e) => void handleQuickFollowSubmit(e)}
                    className="space-y-2 border-t border-white/[0.06] pt-3.5"
                  >
                    <label className="block px-0.5 text-[12px] font-medium text-[var(--ink-muted)]">
                      Follow any Spotify user
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={laCustomInput}
                        onChange={(e) => setLaCustomInput(e.target.value)}
                        placeholder="Username, URI, or profile link"
                        aria-label="Spotify username, URI, or profile link"
                        className="h-8 flex-1 rounded-[8px] border-0 bg-white/[0.05] px-2.5 text-[12px] text-white placeholder:text-[var(--ink-muted)] transition-colors focus:bg-white/[0.08] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={!laCustomInput.trim() || laCustomBusy}
                        className="tactile-press inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-white px-3 text-[12px] font-semibold text-[#09090b] transition-colors hover:bg-white/90 disabled:pointer-events-none disabled:opacity-45"
                      >
                        {laCustomBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <span>Follow</span>
                        )}
                      </button>
                    </div>
                  </form>
                </div>
              ) : (
                <div className="space-y-3 pt-1">
                  <ListenAlongSettingsFields
                    compact
                    accentColor={listenAlong.active ? hostPalette.accent : undefined}
                  />

                  {listenAlong.active && (
                    <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                      <button
                        type="button"
                        onClick={() => {
                          setLaPopoverOpen(false);
                          void listenAlong.stop({ pause_playback: true });
                        }}
                        className="tactile-press flex-1 cursor-pointer rounded-[8px] bg-white/[0.06] px-2.5 py-1.5 text-center text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.11] hover:text-white"
                      >
                        Stop &amp; pause playback
                      </button>
                      {listenAlong.syncCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-[12px] tabular-nums text-[var(--ink-muted)]">
                          <Check className="h-3 w-3 text-[var(--accent-sage)]" />
                          {listenAlong.syncCount}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {onOpenListenAlong && (
              <div className="px-2 pb-2">
                <div className="mx-1.5 mb-1.5 h-px bg-white/[0.06]" />
                <button
                  type="button"
                  onClick={() => {
                    setLaPopoverOpen(false);
                    onOpenListenAlong();
                  }}
                  className="tactile-press flex w-full cursor-pointer items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white"
                >
                  <span>All listen along options</span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                </button>
              </div>
            )}
          </>
        )}
      </PopoverSurface>
      </footer>
    </TooltipSuppressed>
  );
});
