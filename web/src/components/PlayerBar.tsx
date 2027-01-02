import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, ArrowUpRight, Loader2 } from 'lucide-react';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { PopoverSurface } from '@/components/ui/popover';
import { TooltipSuppressed } from '@/components/ui/tooltip';
import { MOTION_DURATION } from '@/components/ui/motion';
import { StripReveal } from '@/components/ui/StripReveal';
import { CoverArt } from '@/components/CoverArt';
import { DjCoverArt } from '@/components/DjCoverArt';
import { rerouteDj } from '@/components/dj/useDj';
import { InfoTooltip } from '@/components/InfoTooltip';
import { JamStrip } from '@/components/jam/JamStrip';
import { useOpenedPicker } from '@/components/library/edit/picker';
import { SaveButton } from '@/components/library/edit/SaveButton';
import { ListenAlongPopover } from '@/components/ListenAlongPopover';
import { SleepTimerPopover } from '@/components/SleepTimerPopover';
import { SleepTimerRemaining } from '@/components/SleepTimerRemaining';
import { LyricsOptionsPopover } from '@/components/lyrics/LyricsOptionsPopover';
import { PixelEq } from '@/components/PixelEq';
import { SIDE_PANEL_ID } from '@/components/side/panelId';
import { canOpenContext } from '@/components/side/playsFrom';
import { ArtistLinks, SongTitleLink } from '@/components/side/ThingLink';
import {
  CloseIcon,
  CollapseIcon,
  DeviceIcon,
  ExpandIcon,
  MiniIcon,
  HeadphonesIcon,
  LyricsIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  SkipSecondsIcon,
  QueueIcon,
  RepeatIcon,
  RepeatOneIcon,
  ShuffleIcon,
  SleepTimerIcon,
  SmartShuffleIcon,
  TextSizeIcon,
  SlidersIcon,
  SyncIcon,
  VolumeIcon,
} from '@/components/playerIcons';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import * as headless from '@/headless';
import type {
  PlayerProgress,
  UseListenAlongStateResult,
  UsePlayerStateResult,
} from '@/headless';
import type { UseJamResult } from '@/hooks/useJam';
import { usePreloadCovers } from '@/hooks/usePreloadCovers';
import {
  useSleepTimer,
  useSleepTimerRemaining,
  type UseSleepTimerResult,
} from '@/hooks/useSleepTimer';
import { useSoloist } from '@/hooks/useSoloist';
import { useSpaceKey } from '@/hooks/useSpaceKey';
import { useCoverAccent } from '@/lib/extractColor';
import { activeJamProtocol, jamButtons } from '@/lib/jamApi';
import { NO_ANSWER } from '@/lib/noAnswer';
import { canOpenMini, openMini } from '@/lib/miniPlayer';
import { getContextLabel, switchedOnColor } from '@/lib/nowPlaying';
import { BAR_COLUMNS, FOCUS_RING, STRIP_BUTTON } from '@/lib/playerBarLayout';
import { needsPlaybackSetup } from '@/lib/playbackSetup';
import { getNextRepeatMode, getNextShuffleMode } from '@/lib/playerApi';
import { formatSleepTimerRemaining } from '@/lib/sleepTimerApi';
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

export interface PlayerBarProps {
  avatarMap: AvatarMap;
  liveFriends?: LiveFriendItem[];
  onSelectPlaylist?: (contextUri: string) => void;
  /** Opens Settings directly on the Listen along tab. */
  onOpenListenAlongSettings?: () => void;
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

/** No plates behind the icons, in any state: hovering, or an open popover, turns the icon white. */
function barButtonClass(onColor: boolean, active = false, shape = BAR_BUTTON): string {
  return cn(
    shape,
    active
      ? 'text-white'
      : onColor
        ? 'text-white/60 hover:text-white'
        : 'text-[var(--ink-secondary)] hover:text-white',
  );
}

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
  // Measured once per drag: it cannot move under the pointer, and asking on every move costs a layout.
  const dragRectRef = useRef<DOMRect | null>(null);
  const scrubMs = scrub && scrub.trackUri === trackUri ? scrub.ms : null;
  const thumbActive = hovered || focused || scrubMs != null;

  const displayPositionMs = scrubMs ?? positionMs;
  const displayProgress =
    durationMs > 0 ? Math.min(1, Math.max(0, displayPositionMs / durationMs)) : 0;

  useLayoutEffect(() => {
    positionMsRef.current = displayPositionMs;
  }, [positionMsRef, displayPositionMs]);

  const positionFromClientX = useCallback(
    (clientX: number): number => {
      const rect = dragRectRef.current ?? seekTrackRef.current?.getBoundingClientRect();
      if (!rect || durationMs <= 0 || rect.width <= 0) return 0;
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
      dragRectRef.current = e.currentTarget.getBoundingClientRect();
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
      const landedMs = wasScrubbing && canSeek ? positionFromClientX(e.clientX) : null;
      scrubTrackUriRef.current = null;
      dragRectRef.current = null;
      setScrub(null);
      if (landedMs !== null) onSeek(landedMs);
    },
    [trackUri, canSeek, onSeek, positionFromClientX],
  );

  const onPointerCancel = useCallback(() => {
    scrubTrackUriRef.current = null;
    dragRectRef.current = null;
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

interface VolumeDrag {
  deviceId: string;
  value: number;
}

/** Where a volume slider is dragged to right now. The bar itself is not drawn anew for it. */
function createVolumeDrag() {
  let drag: VolumeDrag | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => drag,
    set: (next: VolumeDrag | null) => {
      if (next === drag) return;
      drag = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

interface VolumeControl {
  drag: ReturnType<typeof createVolumeDrag>;
  deviceId: string | undefined;
  /** What the device reports. */
  percent: number;
  isSupported: boolean;
  set: (percent: number) => void;
  /** Sets it and keeps it as the level to come back to after a mute. */
  choose: (percent: number) => void;
  toggleMute: () => void;
}

/** What to show of the volume, the dragged value first. */
function shownVolume({ drag, deviceId, percent }: VolumeControl): number {
  const dragged = drag.get();
  return dragged && dragged.deviceId === deviceId ? dragged.value : percent;
}

function shownVolumeLevel(volume: VolumeControl): 0 | 1 | 2 {
  const percent = shownVolume(volume);
  return !volume.isSupported || percent === 0 ? 0 : percent < 50 ? 1 : 2;
}

function useShownVolume<T extends number | boolean>(
  volume: VolumeControl,
  pick: (volume: VolumeControl) => T,
): T {
  return useSyncExternalStore(volume.drag.subscribe, () => pick(volume));
}

const isMuted = (volume: VolumeControl) => shownVolume(volume) === 0;
const isVolumeDragged = (volume: VolumeControl) =>
  volume.drag.get() !== null && volume.drag.get()?.deviceId === volume.deviceId;

const ShownVolumeIcon = memo(function ShownVolumeIcon({ volume }: { volume: VolumeControl }) {
  return <VolumeIcon level={useShownVolume(volume, shownVolumeLevel)} />;
});

const ShownVolumePercent = memo(function ShownVolumePercent({ volume }: { volume: VolumeControl }) {
  return <>{useShownVolume(volume, shownVolume)}%</>;
});

const MuteButton = memo(function MuteButton({
  volume,
  className,
}: {
  volume: VolumeControl;
  className: string;
}) {
  return (
    <button
      type="button"
      onClick={volume.toggleMute}
      disabled={!volume.isSupported}
      aria-label={useShownVolume(volume, isMuted) ? 'Unmute' : 'Mute'}
      className={className}
    >
      <ShownVolumeIcon volume={volume} />
    </button>
  );
});

const MuteTooltip = memo(function MuteTooltip({ volume }: { volume: VolumeControl }) {
  const percent = useShownVolume(volume, shownVolume);
  return (
    <>
      {!volume.isSupported
        ? 'Volume control not supported on this device'
        : percent === 0
          ? 'Unmute'
          : `Mute (${percent}%)`}
    </>
  );
});

/** Under this it is narrower than its own round ends, which then take their shape from its width. */
const NARROW_VOLUME = 10;

/** One in the dock and one in the phone's volume popover. They move together. */
const VolumeSlider = memo(function VolumeSlider({
  volume,
  className,
}: {
  volume: VolumeControl;
  className: string;
}) {
  const { drag, deviceId, isSupported, set, choose } = volume;
  const percent = useShownVolume(volume, shownVolume);
  const isDragged = useShownVolume(volume, isVolumeDragged);
  const heldRef = useRef<{ pointerId: number; deviceId: string; rect: DOMRect } | null>(null);
  const lastCommitAtRef = useRef(0);
  const isNarrow = percent < NARROW_VOLUME;

  const letGo = useCallback(() => {
    heldRef.current = null;
    drag.set(null);
  }, [drag]);
  useEffect(
    () => () => {
      if (heldRef.current) letGo();
    },
    [letGo],
  );

  const percentAt = (clientX: number, rect: DOMRect): number => {
    if (rect.width <= 0) return 0;
    return Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * 100);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isSupported || !deviceId || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    heldRef.current = { pointerId: e.pointerId, deviceId, rect };
    drag.set({ deviceId, value: percentAt(e.clientX, rect) });
  };

  const handlePointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    const held = heldRef.current;
    if (!held || e.pointerId !== held.pointerId) return;
    const finished = e.type === 'pointerup';
    if (
      !isSupported || deviceId !== held.deviceId ||
      !e.currentTarget.hasPointerCapture(e.pointerId) ||
      (!finished && !(e.buttons & 1))
    ) {
      letGo();
      return;
    }
    const next = percentAt(e.clientX, held.rect);
    if (finished) letGo();
    else drag.set({ deviceId, value: next });
    const now = Date.now();
    // Overshooting the end while dragging should not briefly blast the output.
    if (finished || (next < 100 && now - lastCommitAtRef.current >= 140)) {
      lastCommitAtRef.current = now;
      if (finished) choose(next);
      else set(next);
    }
  };

  const handlePointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (heldRef.current?.pointerId === e.pointerId) letGo();
  };

  return (
    <div
      role="slider"
      tabIndex={isSupported ? 0 : -1}
      aria-label="Volume"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-disabled={!isSupported}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointer}
      onPointerUp={handlePointer}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
      onKeyDown={(e) => {
        if (!isSupported) return;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          choose(Math.min(100, percent + 5));
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          choose(Math.max(0, percent - 5));
        }
      }}
      className={cn(
        'group/vol relative flex h-5 items-center touch-none focus-visible:outline-none',
        className,
        isSupported ? 'cursor-pointer' : 'cursor-default opacity-35',
      )}
    >
      {/* Plain, not in the cover's color: the only colored line in the bar is the song. */}
      <div className="relative h-1 w-full rounded-full bg-white/[0.14] transition-[height] duration-150 group-hover/vol:h-1.5 group-focus-visible/vol:h-1.5">
        <div className={cn('absolute inset-0', !isNarrow && 'overflow-hidden rounded-full')}>
          <div
            className="h-full w-full rounded-full bg-[var(--ink-secondary)] transition-colors duration-150 group-hover/vol:bg-white"
            style={
              isNarrow
                ? { width: `${percent}%` }
                : { transform: `translateX(${percent - 100}%)` }
            }
          />
        </div>
        {isSupported && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{ transform: `translateX(${percent}%)` }}
          >
            <span
              className={cn(
                SLIDER_THUMB,
                'left-0',
                isDragged
                  ? 'opacity-100'
                  : 'opacity-0 group-hover/vol:opacity-100 group-focus-visible/vol:opacity-100',
              )}
            />
          </div>
        )}
      </div>
    </div>
  );
});

/** The button counts down in its label and its tooltip as well, so it is drawn anew as a whole. */
const SleepTimerTrigger = memo(function SleepTimerTrigger({
  sleepTimer,
  isOpen,
  onToggle,
  buttonRef,
  inTopSlot,
  onColor,
  activeColor,
}: {
  sleepTimer: UseSleepTimerResult;
  isOpen: boolean;
  onToggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  inTopSlot: boolean;
  onColor: boolean;
  activeColor: string;
}) {
  const remainingMs = useSleepTimerRemaining();
  const { active } = sleepTimer;
  const left =
    sleepTimer.mode === 'duration' && remainingMs != null
      ? formatSleepTimerRemaining(remainingMs)
      : null;
  return (
    <InfoTooltip
      content={
        !active
          ? 'Sleep timer'
          : left
            ? `Sleep timer · ${left} remaining`
            : 'Sleep timer · End of track'
      }
      side={inTopSlot ? 'bottom' : 'top'}
      className={cn('shrink-0', !inTopSlot && 'hidden @dock/bar:inline-flex')}
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={onToggle}
        aria-label={
          !active
            ? 'Sleep timer'
            : left
              ? `Sleep timer, ${left} remaining`
              : 'Sleep timer, end of track'
        }
        aria-expanded={isOpen}
        style={active && !onColor ? { color: activeColor } : undefined}
        className={cn(
          barButtonClass(onColor, isOpen || active, active ? BAR_BUTTON_LABELED : BAR_BUTTON),
          'shrink-0 gap-1.5',
        )}
      >
        <SleepTimerIcon bold={active} className="h-5 w-5 shrink-0" />
        {active && (
          <span className="text-[13px] font-medium tabular-nums">
            <SleepTimerRemaining sleepTimer={sleepTimer} end="End" />
          </span>
        )}
      </button>
    </InfoTooltip>
  );
});

/** Matches `--container-dock: 45rem` (720px) in index.css. */
const DOCK_MIN_PX = 720;

export const PlayerBar = memo(function PlayerBar({
  avatarMap,
  liveFriends = [],
  onSelectPlaylist,
  onOpenListenAlongSettings,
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
  const { areForEveryone, canPause, canMove, canChangeModes } = jamButtons(jamState);
  const isFollowingJam = Boolean(jamState && jamState.role === 'member' && areForEveryone);
  const player = usePlayerStateSafe();
  const listenAlong = useListenAlongStateSafe();
  const sleepTimer = useSleepTimer();
  const positionMsRef = useRef(0);
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  const track = player.track;
  const isSpotifyJam = activeJamProtocol(jamState) === 'spotify';
  const effectiveContext = isFollowingJam
    ? (jamState?.context ?? (isSpotifyJam ? player.context : null))
    : player.context;
  const activeDevice = player.activeDevice;
  const [devicesOpen, setDevicesOpen] = useState(false);
  const soloist = useSoloist(devicesOpen);
  // Match the server's preference for a ready local player when Connect is idle.
  // Otherwise only preselect an output when the choice is unambiguous.
  const { devices } = player;
  const availableDevices = useMemo(
    () => devices.filter((d) => !d.is_offline && !d.is_restricted),
    [devices],
  );
  const localId = soloist.status?.phase === 'ready' ? soloist.status.device_id : null;
  const selectedDevice = activeDevice ?? (player.connected && !player.snapshot?.active_device_id
    ? availableDevices.find((d) => d.id === localId) ??
      (availableDevices.length === 1 ? availableDevices[0] : null)
    : null);
  const builtInId = soloist.status?.device_id;
  const sortedDevices = useMemo(
    () =>
      devicesOpen
        ? [...devices].sort((a, b) => Number(b.id === builtInId) - Number(a.id === builtInId))
        : [],
    [devicesOpen, devices, builtInId],
  );
  const volumePercent = selectedDevice?.volume_percent;
  const volumeDeviceId = selectedDevice?.id;
  const { seek, previous, setVolume: setPlayerVolume } = player;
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
      void seek(positionMs);
    },
    [seek],
  );

  const isEpisode = track?.uri.startsWith('spotify:episode:');
  const showContext = isEpisode && effectiveContext?.uri.startsWith('spotify:show:') ? effectiveContext : null;
  const skipSeconds = (seconds: number) =>
    handleSeek(Math.max(0, Math.min(player.durationMs, positionMsRef.current + seconds * 1000)));

  const handlePrevious = useCallback(() => {
    const currentPositionMs = positionMsRef.current;
    if (currentPositionMs >= PREVIOUS_RESTART_THRESHOLD_MS && canSeek) {
      void seek(0);
    } else {
      void previous();
    }
  }, [seek, previous, canSeek]);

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
  const [sleepTimerOpen, setSleepTimerOpen] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [djJumping, setDjJumping] = useState(false);

  const devicesBtnRef = useRef<HTMLButtonElement>(null);
  const laTriggerBtnRef = useRef<HTMLButtonElement>(null);
  const sleepTimerBtnRef = useRef<HTMLButtonElement>(null);
  const volumeBtnRef = useRef<HTMLButtonElement>(null);
  const textBtnRef = useRef<HTMLButtonElement>(null);

  const { refresh } = player;
  const refreshPlayerRef = useRef(refresh);
  useLayoutEffect(() => {
    refreshPlayerRef.current = refresh;
  }, [refresh]);

  // Silently refresh the devices when their popover opens
  useEffect(() => {
    if (devicesOpen) {
      void refreshPlayerRef.current();
    }
  }, [devicesOpen]);

  const lastNonZeroVolumeRef = useRef(new Map<string, number>());

  const palette = useCoverAccent(track?.cover_url, track?.uri || track?.name);
  const hostPalette = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );

  // What plays next: the queue's next track, or (when following) the host's.
  usePreloadCovers([player.queueNext[0]?.cover_url, listenAlong.target?.cover_url]);

  // A phone at full volume must not set the unmute level on this computer.
  useEffect(() => {
    if (!volumeDeviceId || !volumePercent) return;
    const remember = () => lastNonZeroVolumeRef.current.set(volumeDeviceId, volumePercent);
    if (volumePercent < 100) {
      remember();
      return;
    }
    // Players report full volume for a moment when a song changes. Only believe it if it stays.
    const timer = window.setTimeout(remember, 2000);
    return () => window.clearTimeout(timer);
  }, [volumeDeviceId, volumePercent]);

  const { togglePlay } = player;
  const showSetup = !track && !activeDevice && player.connected && offerBuiltInPlayer &&
    availableDevices.length === 0;
  const canPlayPause = canPause && Boolean(track || activeDevice || showSetup);
  const handlePlay = useCallback(() => {
    if (showSetup) onOpenPlayerSettings?.();
    else void togglePlay();
  }, [showSetup, onOpenPlayerSettings, togglePlay]);
  useSpaceKey(handlePlay, canPlayPause);

  const supportsVolume = Boolean(selectedDevice?.supports_volume);
  const [volumeDrag] = useState(createVolumeDrag);
  const volume = useMemo<VolumeControl>(() => {
    const set = (percent: number) => void setPlayerVolume(percent, volumeDeviceId);
    const control: VolumeControl = {
      drag: volumeDrag,
      deviceId: volumeDeviceId,
      percent: volumePercent ?? 0,
      isSupported: supportsVolume,
      set,
      choose: (percent) => {
        if (volumeDeviceId && percent > 0) lastNonZeroVolumeRef.current.set(volumeDeviceId, percent);
        set(percent);
      },
      toggleMute: () => {
        if (!supportsVolume || !volumeDeviceId) return;
        set(shownVolume(control) > 0 ? 0 : (lastNonZeroVolumeRef.current.get(volumeDeviceId) ?? 65));
      },
    };
    return control;
  }, [volumeDrag, volumeDeviceId, volumePercent, supportsVolume, setPlayerVolume]);

  // What failed because bside was gone is over once it is back.
  const isServerGone = useServerGone();
  const isPlayerCutOff = player.error?.code === 'network_error';
  const isAlongCutOff = listenAlong.error?.code === 'network_error';
  const { clearError: clearPlayerError } = player;
  const { clearError: clearAlongError } = listenAlong;
  const clearErrorsRef = useRef(() => {});
  useEffect(() => {
    clearErrorsRef.current = () => {
      if (isPlayerCutOff) clearPlayerError();
      if (isAlongCutOff) clearAlongError();
    };
  }, [isPlayerCutOff, isAlongCutOff, clearPlayerError, clearAlongError]);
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


  const contextLabel = getContextLabel(effectiveContext);

  const savedSong = useMemo(
    () =>
      track &&
      canSave(track.uri) && {
        uri: track.uri,
        name: track.name,
        artistNames: track.artists.map((artist) => artist.name).join(', '),
        coverUrl: track.cover_url,
      },
    [track],
  );

  // The one of the plus is in here as well, so that the fullscreen view keeps its bar under it.
  const isPickerOpen = useOpenedPicker() !== null;
  const anyPopoverOpen =
    devicesOpen ||
    laPopoverOpen ||
    sleepTimerOpen ||
    volumeOpen ||
    textOpen ||
    (immersive && isPickerOpen);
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
  const barButton = (active = false, shape = BAR_BUTTON) => barButtonClass(onColor, active, shape);
  const closeDevices = useCallback(() => setDevicesOpen(false), []);
  const closeLa = useCallback(() => setLaPopoverOpen(false), []);
  const closeSleepTimer = useCallback(() => setSleepTimerOpen(false), []);
  const closeVolume = useCallback(() => setVolumeOpen(false), []);
  const closeText = useCallback(() => setTextOpen(false), []);
  const closePopovers = useCallback(() => {
    closeDevices();
    closeLa();
    closeSleepTimer();
    closeVolume();
    closeText();
  }, [closeDevices, closeLa, closeSleepTimer, closeVolume, closeText]);
  const toggleSleepTimer = useCallback(() => {
    closePopovers();
    setSleepTimerOpen(!sleepTimerOpen);
  }, [closePopovers, sleepTimerOpen]);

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
      <ShownVolumeIcon volume={volume} />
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

      {/* Keep the bottom bar quiet while no timer is running; fullscreen always shows it. */}
      {(actionsInTopSlot || sleepTimer.active || sleepTimerOpen) && (
        <SleepTimerTrigger
          sleepTimer={sleepTimer}
          isOpen={sleepTimerOpen}
          onToggle={toggleSleepTimer}
          buttonRef={sleepTimerBtnRef}
          inTopSlot={actionsInTopSlot}
          onColor={onColor}
          activeColor={switchedOnColor(palette.rgb)}
        />
      )}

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
          selectedDevice
            ? `${isActivelyPlaying ? 'Playing' : 'Ready'} on ${selectedDevice.name} (click to switch)`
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
          <DeviceIcon deviceType={selectedDevice?.device_type} className="h-5 w-5 shrink-0" />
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
  const hasSharedTrack = Boolean(track || (isFollowingJam && jamState?.track));
  const canSkipPrev =
    canMove && (player.restrictions.can_skip_prev || canSeek || hasSharedTrack);
  const canSkipNext = canMove && (player.restrictions.can_skip_next || hasSharedTrack);

  const isDjContext = effectiveContext?.context_type === 'dj';
  // The DJ chooses what comes next, so no player can shuffle it.
  const rawShuffleMode: ShuffleMode = isFollowingJam
    ? jamState?.shuffle
      ? jamState.smart_shuffle
        ? 'smart'
        : 'on'
      : 'off'
    : player.shuffleMode;
  const shuffleMode = isDjContext ? 'off' : rawShuffleMode;
  const isShuffled = shuffleMode !== 'off';
  const nextShuffleMode = getNextShuffleMode(
    shuffleMode,
    isFollowingJam
      ? Boolean(jamState?.can_smart_shuffle)
      : (player.restrictions.can_smart_shuffle ?? false),
  );
  const repeatMode = isFollowingJam ? (jamState?.repeat_mode ?? 'off') : player.repeatMode;
  const nextRepeatMode = getNextRepeatMode(repeatMode);
  const canDjJump = Boolean(
    canChangeModes && !isFollowingJam && isDjContext && isActivelyPlaying && player.restrictions.can_dj_jump,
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
          <StripReveal
            key="listen-along-strip"
            className={
              immersive
                ? 'border-white/[0.08]'
                : 'border-[var(--hairline)] bg-[var(--surface-overlay)]'
            }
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
                  if (onOpenThing && listenAlong.target?.user_uri) {
                    onOpenThing(listenAlong.target.user_uri);
                  } else {
                    setLaPopoverOpen(true);
                  }
                }}
                title={
                  listenAlong.target?.user_name
                    ? `Open ${listenAlong.target.user_name}`
                    : 'Listen along'
                }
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

                {onOpenListenAlongSettings && (
                  <InfoTooltip content="Listen along settings" side="top">
                    <button
                      type="button"
                      onClick={() => {
                        closePopovers();
                        onOpenListenAlongSettings();
                      }}
                      aria-label="Listen along settings"
                      className={cn(
                        STRIP_BUTTON,
                        'text-[var(--ink-secondary)] hover:text-white',
                      )}
                    >
                      <SlidersIcon className="h-[18px] w-[18px]" />
                    </button>
                  </InfoTooltip>
                )}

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
          </StripReveal>
        )}
      </AnimatePresence>

      {/* Inline Error Banner */}
      <AnimatePresence initial={false}>
        {activeError && (
          <StripReveal
            key="player-error-strip"
            className="border-[var(--danger)]/25 bg-[var(--danger-soft)]"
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
          </StripReveal>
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
                contextUri: effectiveContext?.uri,
                contextType: effectiveContext?.context_type,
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
                    <SongTitleLink
                      track={showContext && !track.album?.uri.startsWith('spotify:show:')
                        ? { ...track, album: { uri: showContext.uri, name: showContext.name ?? '' } }
                        : track}
                      onOpen={onOpenThing}
                    />
                  </div>

                  <div className="mt-0.5 flex items-center gap-1.5 text-[13px] leading-[18px]">
                    <span className="truncate text-[var(--ink-secondary)]" title={track.all_artists}>
                      <ArtistLinks track={track} onOpen={onOpenThing} />
                    </span>
                    {isEpisode ? null : contextLabel && onSelectPlaylist && canOpenContext(effectiveContext) ? (
                      <button
                        type="button"
                        onClick={() => onSelectPlaylist(effectiveContext!.uri)}
                        className="hidden min-w-0 shrink-[3] cursor-pointer truncate text-[var(--ink-muted)] transition-colors hover:text-white focus-visible:text-white focus-visible:outline-none @min-[80rem]/bar:inline"
                        title={`Open ${contextLabel}`}
                      >
                        from {contextLabel}
                      </button>
                    ) : (
                      effectiveContext?.name && (
                        <span className="hidden min-w-0 shrink-[3] truncate text-[var(--ink-muted)] @min-[80rem]/bar:inline">
                          from {effectiveContext.name}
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
                      ) : selectedDevice
                        ? `Ready on ${selectedDevice.name}`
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
              onClick={() =>
                void (isFollowingJam ? player.setShuffle(nextShuffleMode) : player.cycleShuffle())
              }
              disabled={
                !canChangeModes ||
                isDjContext ||
                (!isFollowingJam && !player.restrictions.can_toggle_shuffle && !activeDevice)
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
              onClick={isEpisode ? () => skipSeconds(-15) : handlePrevious}
              disabled={isEpisode ? !canSeek : !canSkipPrev}
              aria-label={isEpisode ? 'Back 15 seconds' : 'Previous track'}
              className={skipButton}
            >
              {isEpisode ? <SkipSecondsIcon className={skipIcon} /> : <PreviousIcon className={skipIcon} />}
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
              onClick={isEpisode ? () => skipSeconds(15) : () => void player.next()}
              disabled={isEpisode ? !canSeek : !canSkipNext}
              aria-label={isEpisode ? 'Forward 15 seconds' : 'Next track'}
              className={skipButton}
            >
              {isEpisode ? <SkipSecondsIcon forward className={skipIcon} /> : <NextIcon className={skipIcon} />}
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
                onClick={() =>
                  void (isFollowingJam ? player.setRepeat(nextRepeatMode) : player.cycleRepeat())
                }
                disabled={
                  !canChangeModes ||
                  (!isFollowingJam &&
                    !player.restrictions.can_toggle_repeat_context &&
                    !player.restrictions.can_toggle_repeat_track &&
                    !activeDevice)
                }
                aria-label={formatRepeatTooltip(repeatMode)}
                aria-pressed={repeatMode !== 'off'}
                {...modeButton(repeatMode !== 'off')}
              >
                {repeatMode === 'track' ? (
                  <RepeatOneIcon className={modeIcon} bold />
                ) : (
                  <RepeatIcon className={modeIcon} bold={repeatMode !== 'off'} />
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
            <InfoTooltip content={<MuteTooltip volume={volume} />} side="top">
              <MuteButton volume={volume} className={barButton()} />
            </InfoTooltip>

            <VolumeSlider volume={volume} className="mr-2 w-18 @min-[100rem]/bar:w-24" />
          </div>

          {canOpenMini() && (
            <InfoTooltip
              content="Mini player (Shift+M)"
              side="top"
              className={cn(
                'hidden shrink-0',
                sleepTimer.active || sleepTimerOpen ? '@roomy/bar:inline-flex' : '@min-[57rem]/bar:inline-flex',
              )}
            >
              <button
                type="button"
                className={barButton()}
                aria-label="Open mini player"
                onClick={() => {
                  closePopovers();
                  openMini();
                }}
              >
                <MiniIcon />
              </button>
            </InfoTooltip>
          )}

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
                onClick={isEpisode ? () => skipSeconds(-15) : handlePrevious}
                disabled={isEpisode ? !canSeek : !canSkipPrev}
                aria-label={isEpisode ? 'Back 15 seconds' : 'Previous track'}
                className={cn(transportButton, 'hidden @min-[30rem]/bar:inline-flex')}
              >
                {isEpisode ? <SkipSecondsIcon className="h-6 w-6" /> : <PreviousIcon className="h-6 w-6" />}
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
                onClick={isEpisode ? () => skipSeconds(15) : () => void player.next()}
                disabled={isEpisode ? !canSeek : !canSkipNext}
                aria-label={isEpisode ? 'Forward 15 seconds' : 'Next track'}
                className={cn(transportButton, 'hidden @min-[30rem]/bar:inline-flex')}
              >
                {isEpisode ? <SkipSecondsIcon forward className="h-6 w-6" /> : <NextIcon className="h-6 w-6" />}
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
        onClose={closeVolume}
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
              <MuteButton
                volume={volume}
                className={cn(BAR_BUTTON, 'text-[var(--ink-secondary)] hover:text-white')}
              />
              <VolumeSlider volume={volume} className="h-8 flex-1" />
              <span className="w-8 shrink-0 text-right text-[12px] tabular-nums text-[var(--ink-muted)]">
                <ShownVolumePercent volume={volume} />
              </span>
            </div>
          ) : (
            <div className="text-xs text-[var(--ink-secondary)]">
              {selectedDevice
                ? `${selectedDevice.name} doesn't support volume control from here.`
                : 'No active device.'}
            </div>
          ))}
      </PopoverSurface>

      <LyricsOptionsPopover
        open={textOpen && lyricsOpen}
        onClose={closeText}
        anchorRef={textBtnRef}
        isFullscreen
      />

      {/* Devices Popover */}
      <PopoverSurface
        open={devicesOpen}
        onClose={closeDevices}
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
                  {sortedDevices.map((device) => {
                    const isActive =
                      device.id === activeDevice?.id || device.is_active;
                    const selected = device.id === selectedDevice?.id;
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
                        aria-pressed={selected}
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
                          selected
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
                            style={selected ? { color: palette.accent } : undefined}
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

      <SleepTimerPopover
        open={sleepTimerOpen}
        onClose={closeSleepTimer}
        anchorRef={sleepTimerBtnRef}
        sideOffset={popoverOffset}
        sleepTimer={sleepTimer}
        hasTrack={Boolean(track)}
        accentColor={palette.accent}
      />

      <ListenAlongPopover
        open={laPopoverOpen}
        onClose={closeLa}
        anchorRef={laTriggerBtnRef}
        sideOffset={popoverOffset}
        listenAlong={listenAlong}
        liveHosts={liveHosts}
        avatarMap={avatarMap}
        hostAvatarUrl={hostAvatarUrl}
        hostAccent={hostPalette.accent}
        onOpenFriend={onOpenThing}
        onOpenSettings={onOpenListenAlongSettings}
      />
      </footer>
    </TooltipSuppressed>
  );
});
