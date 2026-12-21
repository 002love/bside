import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Disc3,
  ExternalLink,
  Headphones,
  ListMusic,
  Loader2,
  Maximize2,
  MicVocal,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  QrCode,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { PopoverSurface } from '@/components/ui/popover';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { CoverArt } from '@/components/CoverArt';
import { InfoTooltip } from '@/components/InfoTooltip';
import { ListenAlongSettingsFields } from '@/components/ListenAlongControls';
import { DeviceIcon } from '@/components/PlaybackActions';
import { PixelEq } from '@/components/PixelEq';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { useListenAlongContext } from '@/headless';
import { usePlaybackTransport } from '@/hooks/usePlaybackTransport';
import { usePreloadCovers } from '@/hooks/usePreloadCovers';
import { accentFadeVars, useCoverAccent } from '@/lib/extractColor';
import { getContextLabel } from '@/lib/nowPlaying';
import {
  formatListenAlongError,
  formatListenAlongStatus,
} from '@/lib/listenAlongUi';
import {
  cn,
  formatDuration,
  isInspectableContext,
} from '@/lib/utils';
import type { AvatarMap, LiveFriendItem } from '@/types/api';
import type { RepeatMode } from '@/types/player';

export interface PlayerBarProps {
  avatarMap: AvatarMap;
  liveFriends?: LiveFriendItem[];
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenListenAlong?: () => void;
  /** Guests in the running party, or null when there is none. */
  partyGuests?: number | null;
  onOpenParty?: () => void;
  /** Opens or closes the fullscreen now-playing view. */
  onToggleNowPlaying?: () => void;
  /** Whether fullscreen lyrics are currently visible. */
  lyricsOpen?: boolean;
  /** Opens fullscreen lyrics (from the dock) or toggles lyrics (inside fullscreen). */
  onToggleLyrics?: () => void;
  /** The fullscreen view is open: the bar floats over it, translucent. */
  immersive?: boolean;
  /** In the fullscreen view, the user is idle: fade the bar out with the rest of the chrome. */
  immersiveHidden?: boolean;
  /** Where the fullscreen view wants Listen Along, queue and devices (its top-right corner). */
  immersiveTopSlot?: HTMLElement | null;
  /** Reports whether one of the bar's popovers is open, so the fullscreen chrome stays up. */
  onPopoverOpenChange?: (open: boolean) => void;
}

function formatFriendlyError(code: string, message: string): string {
  switch (code) {
    case 'no_active_device':
      return 'No active Spotify device. Open Spotify on a device or pick one from Devices.';
    case 'unauthenticated':
      return 'Connect your Spotify account to control playback.';
    case 'offline':
      return 'Playback controls are unavailable in offline mode.';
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

export function PlayerBar({
  avatarMap,
  liveFriends = [],
  onSelectPlaylist,
  onOpenListenAlong,
  partyGuests = null,
  onOpenParty,
  onToggleNowPlaying,
  lyricsOpen = false,
  onToggleLyrics,
  immersive = false,
  immersiveHidden = false,
  immersiveTopSlot = null,
  onPopoverOpenChange,
}: PlayerBarProps) {
  const {
    player,
    canSeek,
    displayPositionMs,
    displayProgress,
    scrubbing,
    seekTrackRef,
    seekHandlers,
    handlePrevious,
    isActivelyPlaying,
    playToggleBusy,
    canPlayPause,
  } = usePlaybackTransport();
  const listenAlong = useListenAlongContext();

  const [queueOpen, setQueueOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [laPopoverOpen, setLaPopoverOpen] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [laPopoverTab, setLaPopoverTab] = useState<'hosts' | 'settings'>('hosts');
  const [laCustomInput, setLaCustomInput] = useState('');
  const [laCustomBusy, setLaCustomBusy] = useState(false);

  const queueBtnRef = useRef<HTMLButtonElement>(null);
  const devicesBtnRef = useRef<HTMLButtonElement>(null);
  const laTriggerBtnRef = useRef<HTMLButtonElement>(null);
  const volumeBtnRef = useRef<HTMLButtonElement>(null);

  const refreshPlayerRef = useRef(player.refresh);
  refreshPlayerRef.current = player.refresh;

  // Silently refresh player/devices/queue when Queue or Devices popover opens
  useEffect(() => {
    if (queueOpen) {
      void refreshPlayerRef.current();
    }
  }, [queueOpen]);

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

  const track = player.track;
  const activeDevice = player.activeDevice;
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

  // Spacebar toggles play/pause when not typing or focusing an interactive control
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName.toLowerCase();
        if (
          tag === 'input' ||
          tag === 'textarea' ||
          tag === 'select' ||
          tag === 'button' ||
          tag === 'a' ||
          target.isContentEditable ||
          target.getAttribute('role') === 'button' ||
          target.getAttribute('role') === 'slider'
        ) {
          return;
        }
      }
      if (!player.track && !player.activeDevice) return;
      event.preventDefault();
      void player.togglePlay();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [player]);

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
      if (!supportsVolume) return;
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

  const VolumeIcon =
    !supportsVolume || currentVolume === 0
      ? VolumeX
      : currentVolume < 50
        ? Volume1
        : Volume2;

  const activeError = useMemo(() => {
    if (player.error) {
      return {
        source: 'player' as const,
        code: player.error.code,
        text: formatFriendlyError(player.error.code, player.error.message),
        clear: player.clearError,
      };
    }
    if (listenAlong.error) {
      return {
        source: 'listen_along' as const,
        code: listenAlong.error.code,
        text: formatListenAlongError(listenAlong.error.code, listenAlong.error.message),
        clear: listenAlong.clearError,
      };
    }
    return null;
  }, [player.error, player.clearError, listenAlong.error, listenAlong.clearError]);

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

  const hostAvatarUrl = listenAlong.target
    ? listenAlong.target.user_image_url ??
      lookupAvatar(avatarMap, listenAlong.target.user_uri, listenAlong.target.user_name)
    : null;


  const contextLabel = getContextLabel(player.context);

  const canOpenContext = Boolean(
    player.context?.uri &&
      onSelectPlaylist &&
      isInspectableContext(player.context.context_type, player.context.uri) &&
      (player.context.context_type === 'playlist' ||
        player.context.context_type === 'album' ||
        player.context.uri.includes(':playlist:') ||
        player.context.uri.includes(':album:')),
  );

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
      <div className="relative h-[3px] w-full rounded-full bg-white/[0.14] transition-[height] duration-150 group-hover/vol:h-[4px]">
        <div
          className="h-full rounded-full"
          style={{
            width: `${currentVolume}%`,
            backgroundColor: supportsVolume
              ? track
                ? palette.accent
                : '#ffffff'
              : 'rgba(255,255,255,0.3)',
          }}
        />
        {supportsVolume && (
          <span
            className={cn(
              'pointer-events-none absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_8px_rgba(0,0,0,0.65)] transition-opacity duration-150',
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

  const anyPopoverOpen = queueOpen || devicesOpen || laPopoverOpen || volumeOpen;
  useEffect(() => {
    onPopoverOpenChange?.(anyPopoverOpen);
  }, [anyPopoverOpen, onPopoverOpenChange]);

  const actionsInTopSlot = immersive && immersiveTopSlot != null;
  const sideTooltipSide = actionsInTopSlot ? 'bottom' : 'top';

  // Lyrics, Listen Along, queue and devices. In the fullscreen view they move to its top-right
  // corner (rendered there through a portal, so their state and popovers stay here).
  const lyricsActive = immersive && lyricsOpen;
  const sideActions = (
    <>
      {/* Lyrics Toggle Button */}
      {onToggleLyrics && (
        <InfoTooltip
          content={
            !track
              ? 'Lyrics'
              : immersive
                ? lyricsOpen
                  ? 'Hide lyrics (L)'
                  : 'Show lyrics (L)'
                : 'Lyrics'
          }
          side={sideTooltipSide}
        >
          <button
            type="button"
            disabled={!track && !lyricsActive}
            onClick={() => {
              setQueueOpen(false);
              setDevicesOpen(false);
              setLaPopoverOpen(false);
              setVolumeOpen(false);
              onToggleLyrics();
            }}
            aria-label={lyricsActive ? 'Hide lyrics' : 'Show lyrics'}
            aria-pressed={lyricsActive}
            style={lyricsActive ? { color: palette.accent } : undefined}
            className={cn(
              'tactile-press-icon relative inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] transition-colors disabled:pointer-events-none disabled:opacity-35',
              !actionsInTopSlot && 'max-sm:hidden',
              lyricsActive
                ? 'bg-white/[0.1] text-white'
                : 'text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white',
            )}
          >
            <MicVocal className="h-4 w-4" />
          </button>
        </InfoTooltip>
      )}

      {/* Listen Along Trigger Button (always accessible) */}
      <InfoTooltip
        content={
          listenAlong.active
            ? `Listening along with ${listenAlong.target?.user_name || 'host'} · ${laStatusInfo.label}`
            : liveHosts.length > 0
              ? `Listen along (${liveHosts.length} live)`
              : 'Listen along'
        }
        side={sideTooltipSide}
      >
        <button
          ref={laTriggerBtnRef}
          type="button"
          onClick={() => {
            setQueueOpen(false);
            setDevicesOpen(false);
            setVolumeOpen(false);
            setLaPopoverTab('hosts');
            setLaPopoverOpen((v) => !v);
          }}
          aria-label="Listen along"
          aria-expanded={laPopoverOpen}
          style={
            listenAlong.active
              ? { color: hostPalette.accent }
              : laPopoverOpen
                ? { color: palette.accent }
                : undefined
          }
          className={cn(
            'tactile-press relative inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] px-2 text-xs font-medium transition-colors',
            !actionsInTopSlot && 'max-sm:hidden',
            laPopoverOpen || listenAlong.active
              ? 'bg-white/[0.1] text-white'
              : 'text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white',
          )}
        >
          <Headphones className="h-4 w-4 shrink-0" />
          {!listenAlong.active && liveHosts.length > 0 && (
            <span className="hidden font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)] xl:inline">
              {liveHosts.length}
            </span>
          )}
        </button>
      </InfoTooltip>

      {/* Queue Button */}
      <InfoTooltip content="Queue" side={sideTooltipSide}>
        <button
          ref={queueBtnRef}
          type="button"
          onClick={() => {
            setQueueOpen((v) => !v);
            setDevicesOpen(false);
            setLaPopoverOpen(false);
            setVolumeOpen(false);
          }}
          aria-label="Playback queue"
          aria-expanded={queueOpen}
          style={queueOpen ? { color: palette.accent } : undefined}
          className={cn(
            'tactile-press-icon relative inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] transition-colors',
            !actionsInTopSlot && 'max-sm:hidden',
            queueOpen
              ? 'bg-white/[0.1] text-white'
              : 'text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white',
          )}
        >
          <ListMusic className="h-4 w-4" />
        </button>
      </InfoTooltip>

      {/* Devices Picker Button */}
      <InfoTooltip
        content={
          activeDevice
            ? `Playing on ${activeDevice.name} (click to switch)`
            : 'Connect to a device'
        }
        side={sideTooltipSide}
      >
        <button
          ref={devicesBtnRef}
          type="button"
          onClick={() => {
            setDevicesOpen((v) => !v);
            setQueueOpen(false);
            setLaPopoverOpen(false);
            setVolumeOpen(false);
          }}
          aria-label="Spotify devices"
          aria-expanded={devicesOpen}
          style={
            activeDevice || devicesOpen
              ? { color: activeDevice ? palette.accent : '#ffffff' }
              : undefined
          }
          className={cn(
            'tactile-press inline-flex h-8 max-w-[110px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-xs font-medium transition-colors 2xl:max-w-[155px]',
            devicesOpen
              ? 'bg-white/[0.1]'
              : 'text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white',
          )}
        >
          <DeviceIcon
            deviceType={activeDevice?.device_type}
            className="h-4 w-4 shrink-0"
          />
          {activeDevice && (
            <span className="hidden truncate text-[11.5px] xl:inline">
              {activeDevice.name}
            </span>
          )}
        </button>
      </InfoTooltip>

      {/* Phone volume: a button that opens a slider (the dock slider doesn't fit on phones) */}
      {actionsInTopSlot && (
        <button
          ref={volumeBtnRef}
          type="button"
          onClick={() => {
            setVolumeOpen((v) => !v);
            setQueueOpen(false);
            setDevicesOpen(false);
            setLaPopoverOpen(false);
          }}
          aria-label="Change volume"
          aria-expanded={volumeOpen}
          style={volumeOpen ? { color: palette.accent } : undefined}
          className={cn(
            'tactile-press-icon inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] transition-colors sm:hidden',
            volumeOpen ? 'bg-white/[0.1] text-white' : 'text-[var(--ink-secondary)]',
          )}
        >
          <VolumeIcon className="h-4 w-4" />
        </button>
      )}
    </>
  );

  return (
    <footer
      aria-label="Playback controls"
      className={cn(
        'relative w-full shrink-0 border-t select-none transition-opacity duration-500',
        immersive
          ? 'z-[46] border-transparent bg-gradient-to-t from-black/55 to-transparent'
          : 'z-30 border-white/[0.08] bg-[#050507]',
        // Never fade out from under an open popover.
        immersiveHidden && !anyPopoverOpen && 'pointer-events-none opacity-0',
      )}
    >
      {/* Subtle dynamic album-art ambient tint along left side of dock */}
      {track && !immersive && (
        <div
          aria-hidden="true"
          className="accent-fade pointer-events-none absolute inset-0"
          style={{
            ...accentFadeVars(`rgba(${palette.rgb}, 0.14)`, `rgba(${palette.rgb}, 0.035)`),
            background:
              'linear-gradient(90deg, var(--accent-fade-1) 0%, var(--accent-fade-2) 32%, transparent 64%)',
          }}
        />
      )}

      {/* Active Listen Along Strip */}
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
            className="accent-fade relative z-10 overflow-hidden border-b border-white/[0.07]"
            style={{
              ...accentFadeVars(`rgba(${hostPalette.rgb}, 0.18)`, `rgba(${hostPalette.rgb}, 0.06)`),
              background:
                'linear-gradient(90deg, var(--accent-fade-1) 0%, var(--accent-fade-2) 45%, rgba(9, 9, 11, 0.7) 100%)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5 sm:px-6">
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenListenAlong) {
                      onOpenListenAlong();
                    } else {
                      setLaPopoverTab('hosts');
                      setLaPopoverOpen(true);
                    }
                  }}
                  title="Open Listen along view"
                  className="tactile-press flex min-w-0 cursor-pointer items-center gap-2 rounded-[6px] py-0.5 pr-1.5 text-left transition-colors hover:bg-white/[0.06]"
                >
                  <Headphones
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: hostPalette.accent }}
                  />

                  {listenAlong.target && (
                    <UserAvatar
                      name={listenAlong.target.user_name}
                      imageUrl={hostAvatarUrl}
                      size="xs"
                      isLive={listenAlong.target.playing}
                      ringColor={hostPalette.accent}
                    />
                  )}

                  <span className="truncate text-[var(--ink-secondary)]">
                    Listening along with{' '}
                    <span className="font-semibold text-white">
                      {listenAlong.target?.user_name || 'host'}
                    </span>
                  </span>

                  {listenAlong.target?.playing && listenAlong.status === 'synced' && (
                    <PixelEq active color={hostPalette.accent} className="h-2.5 shrink-0" />
                  )}
                </button>

                <span
                  className={cn(
                    'truncate font-mono text-[11px] tabular-nums',
                    laStatusInfo.tone === 'accent' && 'text-white/80',
                    laStatusInfo.tone === 'warning' && 'text-[var(--warning)]',
                    laStatusInfo.tone === 'danger' && 'text-[var(--danger)]',
                    laStatusInfo.tone === 'default' && 'text-[var(--ink-muted)]',
                  )}
                >
                  &middot;{' '}
                  <span className="sm:hidden">{laStatusInfo.shortLabel}</span>
                  <span className="hidden sm:inline">{laStatusInfo.label}</span>
                </span>

                {listenAlong.target?.track_name &&
                  (listenAlong.diverged ||
                    listenAlong.status === 'host_paused' ||
                    (track && track.uri !== listenAlong.target.track_uri)) && (
                    <span className="hidden max-w-[240px] truncate text-[11.5px] text-white/70 lg:inline">
                      &middot; Host: {listenAlong.target.track_name}
                    </span>
                  )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <InfoTooltip content="Force resync to host position" side="top">
                  <button
                    type="button"
                    onClick={() => void listenAlong.resync()}
                    disabled={listenAlong.pendingAction === 'resync'}
                    className={cn(
                      'tactile-press inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors',
                      listenAlong.diverged || listenAlong.status === 'error'
                        ? 'bg-[var(--warning-soft)] text-[var(--warning)] hover:bg-[var(--warning)]/25'
                        : 'text-[var(--ink-secondary)] hover:bg-white/[0.08] hover:text-white',
                    )}
                  >
                    <RefreshCw
                      className={cn(
                        'h-3 w-3',
                        listenAlong.pendingAction === 'resync' && 'animate-spin',
                      )}
                    />
                    <span>{listenAlong.diverged ? 'Rejoin' : 'Resync'}</span>
                  </button>
                </InfoTooltip>

                <InfoTooltip content="Listen along settings" side="top">
                  <button
                    type="button"
                    onClick={() => {
                      setQueueOpen(false);
                      setDevicesOpen(false);
                      setLaPopoverTab('settings');
                      setLaPopoverOpen((v) => !(v && laPopoverTab === 'settings'));
                    }}
                    aria-expanded={laPopoverOpen && laPopoverTab === 'settings'}
                    aria-label="Listen along settings"
                    className={cn(
                      'tactile-press-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] transition-colors',
                      laPopoverOpen && laPopoverTab === 'settings'
                        ? 'bg-white/[0.12] text-white'
                        : 'text-[var(--ink-secondary)] hover:bg-white/[0.08] hover:text-white',
                    )}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                  </button>
                </InfoTooltip>

                <button
                  type="button"
                  onClick={() => void listenAlong.stop()}
                  disabled={listenAlong.pendingAction === 'stop'}
                  className="tactile-press inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.1] hover:text-white"
                >
                  <X className="h-3 w-3" />
                  <span>Stop</span>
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
            className="relative z-10 overflow-hidden border-b border-[var(--danger)]/25 bg-[var(--danger-soft)]"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-1.5 text-xs sm:px-6">
              <div className="flex min-w-0 items-center gap-2 text-white">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
                <span className="truncate">{activeError.text}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {activeError.code === 'no_active_device' && player.devices.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      activeError.clear();
                      setDevicesOpen(true);
                    }}
                    className="tactile-press cursor-pointer rounded-[6px] bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-white/15"
                  >
                    Choose device
                  </button>
                )}
                <button
                  type="button"
                  onClick={activeError.clear}
                  aria-label="Dismiss playback error"
                  className="tactile-press-icon inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-white/70 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Player Row */}
      <div
        className={cn(
          'relative z-10 flex h-[74px] items-center justify-between gap-3 px-3 sm:gap-5 sm:px-5',
          // Phones: a compact mini player, or (fullscreen) seek above large transport controls.
          !immersive && 'max-sm:h-16',
          immersive &&
            'sm:grid sm:grid-cols-[minmax(148px,1fr)_minmax(0,680px)_minmax(148px,1fr)] xl:grid-cols-[minmax(168px,1fr)_minmax(0,760px)_minmax(168px,1fr)] max-sm:h-auto max-sm:flex-col max-sm:items-stretch max-sm:gap-0 max-sm:px-5 max-sm:pt-2 max-sm:pb-6',
        )}
      >
        {/* LEFT: Track info (the fullscreen view already shows it big: keep an equal grid slot
            for true centering on sm+, drop it on phones to give the seek bar room) */}
        <div
          className={cn(
            immersive
              ? 'invisible h-0 min-w-0 overflow-hidden max-sm:hidden'
              : 'relative flex min-w-0 flex-1 items-center gap-3 lg:w-[25%] xl:w-[24%] lg:flex-none',
          )}
        >
          {/* Phones: tapping the mini player opens the fullscreen view, like Spotify */}
          {!immersive && onToggleNowPlaying && (
            <button
              type="button"
              onClick={() => {
                setQueueOpen(false);
                setDevicesOpen(false);
                setLaPopoverOpen(false);
                onToggleNowPlaying();
              }}
              aria-label="Open now playing"
              className="absolute inset-0 z-10 cursor-pointer sm:hidden"
            />
          )}
          {track ? (
            <>
              <div className="group relative shrink-0">
                <CoverArt
                  src={track.cover_url}
                  alt={track.name}
                  size="md"
                  hoverZoom
                  className="h-12 w-12 rounded-[7px] shadow-[0_6px_20px_rgba(0,0,0,0.55)]"
                />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <a
                    href={track.spotify_url}
                    target="_blank"
                    rel="noreferrer"
                    className="truncate text-[13.5px] font-semibold leading-tight text-white hover:underline"
                    title={`${track.name} — Open in Spotify`}
                  >
                    {track.name}
                  </a>
                  {isActivelyPlaying && (
                    <PixelEq active color={palette.accent} className="h-2.5 shrink-0" />
                  )}
                </div>

                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--ink-secondary)]">
                  <span className="truncate">{track.all_artists}</span>
                  {contextLabel && (
                    <>
                      <span className="hidden text-[var(--ink-muted)] xl:inline">&middot;</span>
                      {canOpenContext && player.context?.uri ? (
                        <button
                          type="button"
                          onClick={() => onSelectPlaylist?.(player.context!.uri)}
                          className="hidden max-w-[140px] shrink-0 cursor-pointer truncate text-[11px] text-[var(--ink-muted)] transition-colors hover:text-white xl:inline"
                          title={`Inspect ${contextLabel}`}
                        >
                          {contextLabel}
                        </button>
                      ) : (
                        <span className="hidden max-w-[140px] shrink-0 truncate text-[11px] text-[var(--ink-muted)] xl:inline">
                          {contextLabel}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[7px] bg-white/[0.04] ring-1 ring-inset ring-white/[0.08]">
                <Disc3 className="h-4.5 w-4.5 text-[var(--ink-muted)]" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-[13px] font-medium text-white/80">
                  Nothing playing
                </div>
                <div className="truncate text-[11.5px] text-[var(--ink-muted)]">
                  {activeDevice
                    ? `Ready on ${activeDevice.name}`
                    : player.devices.length > 0
                      ? `${player.devices.length} ${player.devices.length === 1 ? 'device' : 'devices'} available`
                      : player.connected
                        ? 'Open Spotify on any device'
                        : 'Playback idle'}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* CENTER: Transport & Seek */}
        <div
          className={cn(
            'flex min-w-0 flex-col items-center justify-center gap-1.5',
            immersive
              ? 'w-full max-sm:flex-none max-sm:flex-col-reverse max-sm:gap-3'
              : 'flex-1 lg:max-w-[680px] xl:max-w-[760px] max-sm:hidden',
          )}
        >
          {/* Transport Buttons */}
          <div
            className={cn(
              'flex items-center gap-2 sm:gap-3.5',
              immersive && 'max-sm:w-full max-sm:justify-between',
            )}
          >
            <button
              type="button"
              onClick={() => void player.toggleShuffle()}
              disabled={!player.restrictions.can_toggle_shuffle && !activeDevice}
              aria-label={player.shuffle ? 'Disable shuffle' : 'Enable shuffle'}
              aria-pressed={player.shuffle}
              style={player.shuffle ? { color: palette.accent } : undefined}
              className={cn(
                'tactile-press-icon relative h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-35',
                immersive ? 'inline-flex max-sm:h-11 max-sm:w-11' : 'hidden sm:inline-flex',
                player.shuffle
                  ? 'text-[var(--accent-ember)]'
                  : 'text-[var(--ink-secondary)] hover:text-white',
              )}
            >
              <Shuffle className={cn('h-3.5 w-3.5', immersive && 'max-sm:h-5 max-sm:w-5')} />
              {player.shuffle && (
                <span
                  className="absolute -bottom-0.5 h-1 w-1 rounded-full transition-colors duration-700"
                  style={{ backgroundColor: palette.accent }}
                />
              )}
            </button>

            <button
              type="button"
              onClick={handlePrevious}
              disabled={!player.restrictions.can_skip_prev && !canSeek && !track}
              aria-label="Previous track"
              className={cn(
                'tactile-press-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:text-white disabled:pointer-events-none disabled:opacity-35',
                immersive && 'max-sm:h-12 max-sm:w-12 max-sm:text-white',
              )}
            >
              <SkipBack
                className={cn('h-4 w-4 fill-current', immersive && 'max-sm:h-7 max-sm:w-7')}
              />
            </button>

            <button
              type="button"
              onClick={() => void player.togglePlay()}
              disabled={!canPlayPause}
              aria-label={isActivelyPlaying ? 'Pause' : 'Play'}
              className={cn(
                'tactile-press-icon relative inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white text-[#09090b] shadow-[0_2px_10px_rgba(0,0,0,0.45)] transition-transform hover:scale-[1.06] hover:bg-white/95 disabled:pointer-events-none disabled:opacity-40',
                immersive && 'max-sm:h-16 max-sm:w-16',
              )}
            >
              <AnimatePresence initial={false}>
                <motion.span
                  key={playToggleBusy ? 'busy' : isActivelyPlaying ? 'pause' : 'play'}
                  initial={{ opacity: 0, scale: 0.6, filter: 'blur(2px)' }}
                  animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                  exit={{ opacity: 0, scale: 0.6, filter: 'blur(2px)' }}
                  transition={{ duration: MOTION_DURATION.swapIcon, ease: 'easeInOut' }}
                  className="absolute inset-0 flex items-center justify-center"
                >
                  {playToggleBusy ? (
                    <Loader2
                      className={cn('h-4 w-4 animate-spin', immersive && 'max-sm:h-7 max-sm:w-7')}
                    />
                  ) : isActivelyPlaying ? (
                    <Pause
                      className={cn('h-4 w-4 fill-current', immersive && 'max-sm:h-7 max-sm:w-7')}
                    />
                  ) : (
                    <Play
                      className={cn(
                        'h-4 w-4 translate-x-[0.5px] fill-current',
                        immersive && 'max-sm:h-7 max-sm:w-7',
                      )}
                    />
                  )}
                </motion.span>
              </AnimatePresence>
            </button>

            <button
              type="button"
              onClick={() => void player.next()}
              disabled={!player.restrictions.can_skip_next && !track}
              aria-label="Next track"
              className={cn(
                'tactile-press-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:text-white disabled:pointer-events-none disabled:opacity-35',
                immersive && 'max-sm:h-12 max-sm:w-12 max-sm:text-white',
              )}
            >
              <SkipForward
                className={cn('h-4 w-4 fill-current', immersive && 'max-sm:h-7 max-sm:w-7')}
              />
            </button>

            <button
              type="button"
              onClick={() => void player.cycleRepeat()}
              disabled={
                !player.restrictions.can_toggle_repeat_context &&
                !player.restrictions.can_toggle_repeat_track &&
                !activeDevice
              }
              aria-label={formatRepeatTooltip(player.repeatMode)}
              aria-pressed={player.repeatMode !== 'off'}
              style={player.repeatMode !== 'off' ? { color: palette.accent } : undefined}
              className={cn(
                'tactile-press-icon relative h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-35',
                immersive ? 'inline-flex max-sm:h-11 max-sm:w-11' : 'hidden sm:inline-flex',
                player.repeatMode !== 'off'
                  ? 'text-[var(--accent-ember)]'
                  : 'text-[var(--ink-secondary)] hover:text-white',
              )}
            >
              {player.repeatMode === 'track' ? (
                <Repeat1 className={cn('h-3.5 w-3.5', immersive && 'max-sm:h-5 max-sm:w-5')} />
              ) : (
                <Repeat className={cn('h-3.5 w-3.5', immersive && 'max-sm:h-5 max-sm:w-5')} />
              )}
              {player.repeatMode !== 'off' && (
                <span
                  className="absolute -bottom-0.5 h-1 w-1 rounded-full transition-colors duration-700"
                  style={{ backgroundColor: palette.accent }}
                />
              )}
            </button>
          </div>

          {/* Interactive Seek Scrubber */}
          <div className="flex w-full items-center gap-2.5">
            <span className="w-9 shrink-0 text-right font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
              {track ? formatDuration(displayPositionMs) : '--:--'}
            </span>

            <div
              ref={seekTrackRef}
              role="slider"
              tabIndex={canSeek ? 0 : -1}
              aria-label="Seek position"
              aria-valuemin={0}
              aria-valuemax={player.durationMs}
              aria-valuenow={displayPositionMs}
              aria-valuetext={formatDuration(displayPositionMs)}
              aria-disabled={!canSeek}
              {...seekHandlers}
              className={cn(
                'group/seek relative flex h-4 flex-1 items-center touch-none focus-visible:outline-none',
                immersive && 'max-sm:h-7',
                canSeek ? 'cursor-pointer' : 'cursor-default opacity-60',
              )}
            >
              <div
                className={cn(
                  'relative h-[3px] w-full overflow-visible rounded-full bg-white/[0.12] transition-[height] duration-150 group-hover/seek:h-[4px]',
                  immersive && 'max-sm:h-1',
                )}
              >
                <div
                  className="h-full rounded-full transition-[background-color,box-shadow] duration-700"
                  style={{
                    width: `${displayProgress * 100}%`,
                    backgroundColor: track ? palette.accent : 'rgba(255,255,255,0.25)',
                    boxShadow: track ? `0 0 10px ${palette.soft}` : undefined,
                  }}
                />
                {canSeek && (
                  <span
                    className={cn(
                      'pointer-events-none absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_8px_rgba(0,0,0,0.65)] transition-opacity duration-150',
                      scrubbing
                        ? 'opacity-100 scale-110'
                        : 'opacity-0 group-hover/seek:opacity-100 group-focus-visible/seek:opacity-100',
                    )}
                    style={{ left: `${displayProgress * 100}%` }}
                  />
                )}
              </div>
            </div>

            <span className="w-9 shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
              {track && player.durationMs > 0 ? formatDuration(player.durationMs) : '--:--'}
            </span>
          </div>
        </div>

        {/* RIGHT: Listen Along, Queue, Devices, Volume, Fullscreen */}
        <div
          className={cn(
            'flex shrink-0 items-center justify-end gap-1 sm:gap-1.5',
            immersive ? 'max-sm:hidden' : 'lg:w-[25%] xl:w-[24%]',
          )}
        >
          {actionsInTopSlot && immersiveTopSlot
            ? createPortal(sideActions, immersiveTopSlot)
            : sideActions}

          {/* Volume Control */}
          <div className="hidden items-center gap-1.5 sm:flex">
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
                className="tactile-press-icon inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white disabled:pointer-events-none disabled:opacity-35"
              >
                <VolumeIcon className="h-4 w-4" />
              </button>
            </InfoTooltip>

            {renderVolumeSlider('w-16 lg:w-[72px] xl:w-20 2xl:w-24')}
          </div>

          {/* Fullscreen Now Playing */}
          {onToggleNowPlaying && (
            <InfoTooltip
              content={immersive ? 'Exit fullscreen (Esc)' : 'Fullscreen (Shift+F)'}
              side="top"
            >
              <button
                type="button"
                onClick={() => {
                  setQueueOpen(false);
                  setDevicesOpen(false);
                  setLaPopoverOpen(false);
                  setVolumeOpen(false);
                  onToggleNowPlaying();
                }}
                aria-label={immersive ? 'Exit fullscreen' : 'Open fullscreen now playing'}
                // Phones open the view by tapping the mini player and close it from its top bar.
                className="tactile-press-icon inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white max-sm:hidden"
              >
                {immersive ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
            </InfoTooltip>
          )}

          {/* Phone mini player: play/pause next to the device button */}
          {!immersive && (
            <button
              type="button"
              onClick={() => void player.togglePlay()}
              disabled={!canPlayPause}
              aria-label={isActivelyPlaying ? 'Pause' : 'Play'}
              className="tactile-press-icon relative inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-white disabled:pointer-events-none disabled:opacity-40 sm:hidden"
            >
              <AnimatePresence initial={false}>
                <motion.span
                  key={playToggleBusy ? 'busy' : isActivelyPlaying ? 'pause' : 'play'}
                  initial={{ opacity: 0, scale: 0.6, filter: 'blur(2px)' }}
                  animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                  exit={{ opacity: 0, scale: 0.6, filter: 'blur(2px)' }}
                  transition={{ duration: MOTION_DURATION.swapIcon, ease: 'easeInOut' }}
                  className="absolute inset-0 flex items-center justify-center"
                >
                  {playToggleBusy ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : isActivelyPlaying ? (
                    <Pause className="h-5 w-5 fill-current" />
                  ) : (
                    <Play className="h-5 w-5 translate-x-[0.5px] fill-current" />
                  )}
                </motion.span>
              </AnimatePresence>
            </button>
          )}
        </div>
      </div>

      {/* Phone mini player: thin progress line along the bottom edge */}
      {!immersive && track && (
        <div
          aria-hidden="true"
          className="absolute inset-x-3 bottom-0 z-10 h-[2px] overflow-hidden rounded-full bg-white/[0.12] sm:hidden"
        >
          <div
            className="h-full"
            style={{ width: `${displayProgress * 100}%`, backgroundColor: palette.accent }}
          />
        </div>
      )}

      {/* Phone volume popover (fullscreen view) */}
      <PopoverSurface
        open={volumeOpen}
        onClose={() => setVolumeOpen(false)}
        anchorRef={volumeBtnRef}
        preferredWidth={240}
        align="end"
        aria-label="Volume"
        className="p-3"
      >
        {supportsVolume ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={currentVolume === 0 ? 'Unmute' : 'Mute'}
              className="tactile-press-icon inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-white/80 transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              <VolumeIcon className="h-4.5 w-4.5" />
            </button>
            {renderVolumeSlider('flex-1 h-8')}
            <span className="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
              {currentVolume}%
            </span>
          </div>
        ) : (
          <div className="text-xs text-[var(--ink-secondary)]">
            {activeDevice
              ? `${activeDevice.name} doesn't support volume control from here.`
              : 'No active device.'}
          </div>
        )}
      </PopoverSurface>

      {/* Queue Popover */}
      <PopoverSurface
        open={queueOpen}
        onClose={() => setQueueOpen(false)}
        anchorRef={queueBtnRef}
        preferredWidth={336}
        align="end"
        aria-label="Playback queue"
        className="flex flex-col overflow-hidden"
      >
        <div className="flex items-baseline justify-between px-4 pt-3.5 pb-1.5">
          <span className="text-[13px] font-semibold tracking-tight text-white">Queue</span>
          {player.queueNext.length > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
              {player.queueNext.length}
            </span>
          )}
        </div>

        <div className="max-h-[380px] overflow-y-auto px-2 pb-2.5">
          {track && (
            <div className="pb-2">
              <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
                Now playing
              </div>
              <div className="flex items-center gap-2.5 rounded-[8px] px-2 py-1.5">
                <CoverArt
                  src={track.cover_url}
                  alt={track.name}
                  size="sm"
                  className="h-9 w-9 rounded-[6px]"
                />
                <div className="min-w-0 flex-1">
                  <div
                    className="truncate text-xs font-semibold"
                    style={{ color: palette.accent }}
                  >
                    {track.name}
                  </div>
                  <div className="truncate text-[11px] text-[var(--ink-secondary)]">
                    {track.all_artists}
                  </div>
                </div>
                <PixelEq
                  active={isActivelyPlaying}
                  color={palette.accent}
                  className="h-2.5 shrink-0"
                />
              </div>
            </div>
          )}

          {track && <div className="mx-2 mb-2.5 h-px bg-white/[0.06]" />}

          <div>
            <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
              Next up
            </div>
            {player.queueNext.length === 0 ? (
              <p className="px-2 py-5 text-center text-xs text-[var(--ink-muted)]">
                Nothing queued. Add songs from a friend, your history or a playlist.
              </p>
            ) : (
              <div className="space-y-0.5">
                {player.queueNext.map((item, idx) => (
                  <button
                    key={`${item.uri}-${idx}`}
                    type="button"
                    onClick={() => {
                      void player.play({ track_uri: item.uri });
                    }}
                    className="tactile-press group flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left transition-colors hover:bg-white/[0.06]"
                  >
                    <CoverArt
                      src={item.cover_url}
                      alt={item.name}
                      size="sm"
                      className="h-8 w-8 rounded-[5px]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-white">
                        {item.name}
                      </div>
                      <div className="truncate text-[11px] text-[var(--ink-secondary)]">
                        {item.artist_name}
                      </div>
                    </div>
                    {item.duration_ms != null && item.duration_ms > 0 && (
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                        {formatDuration(item.duration_ms)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {onOpenParty && (
          <div className="border-t border-white/[0.06] p-2">
            <button
              type="button"
              onClick={() => {
                setQueueOpen(false);
                onOpenParty();
              }}
              className="tactile-press flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[13px] font-medium text-white hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
            >
              <QrCode className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
              <span className="flex-1">
                {partyGuests == null ? 'Let guests add songs' : 'Party queue'}
              </span>
              {partyGuests != null && (
                <span className="text-[var(--ink-secondary)] tabular-nums">
                  {partyGuests} {partyGuests === 1 ? 'guest' : 'guests'}
                </span>
              )}
            </button>
          </div>
        )}
      </PopoverSurface>

      {/* Devices Popover */}
      <PopoverSurface
        open={devicesOpen}
        onClose={() => setDevicesOpen(false)}
        anchorRef={devicesBtnRef}
        preferredWidth={292}
        align="end"
        aria-label="Spotify Connect devices"
        className="flex flex-col overflow-hidden"
      >
        <div className="px-4 pt-3.5 pb-1.5">
          <span className="text-[13px] font-semibold tracking-tight text-white">Devices</span>
        </div>

        <div className="max-h-[320px] overflow-y-auto px-2 pb-2.5">
          {player.devices.length === 0 ? (
            <div className="space-y-1 px-2.5 py-5 text-center">
              <div className="text-xs font-medium text-white/85">No devices found</div>
              <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
                Open Spotify on your computer, phone, or speaker to appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-0.5">
              {player.devices.map((device) => {
                const isActive =
                  device.id === activeDevice?.id || device.is_active;
                const unavailable = device.is_restricted || device.is_offline;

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
                      className="h-4 w-4 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div
                        className="truncate text-xs font-medium"
                        style={isActive ? { color: palette.accent } : undefined}
                      >
                        {device.name}
                      </div>
                      <div className="truncate text-[11px] text-[var(--ink-muted)]">
                        {formatDeviceTypeLabel(device.device_type)}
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
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                        {device.supports_volume ? `${device.volume_percent}%` : ''}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </PopoverSurface>

      {/* Listen Along Popover (Session / Hosts + Settings) */}
      <PopoverSurface
        open={laPopoverOpen}
        onClose={() => setLaPopoverOpen(false)}
        anchorRef={laTriggerBtnRef}
        preferredWidth={340}
        align="end"
        aria-label="Listen along"
        className="flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2">
          <div className="flex items-center gap-2">
            <Headphones
              className="h-3.5 w-3.5 text-[var(--ink-secondary)]"
              style={listenAlong.active ? { color: hostPalette.accent } : undefined}
            />
            <span className="text-[13px] font-semibold tracking-tight text-white">
              Listen along
            </span>
          </div>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => setLaPopoverTab('hosts')}
              className={cn(
                'cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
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
                'cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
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
                <div
                  className="accent-fade space-y-2.5 rounded-[10px] p-3"
                  style={{
                    ...accentFadeVars(`rgba(${hostPalette.rgb}, 0.16)`),
                    background:
                      'linear-gradient(135deg, var(--accent-fade-1) 0%, rgba(255, 255, 255, 0.03) 100%)',
                  }}
                >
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
                        'shrink-0 font-mono text-[10.5px] tabular-nums',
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
                          {listenAlong.target.spotify_url && (
                            <a
                              href={listenAlong.target.spotify_url}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 text-white/55 hover:text-white"
                              title="Open host track in Spotify"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        <div className="truncate text-[11px] text-[var(--ink-secondary)]">
                          {listenAlong.target.all_artists}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11.5px] text-[var(--ink-secondary)]">
                      Waiting for {listenAlong.target.user_name} to play a track…
                    </div>
                  )}

                  {listenAlong.target.playing &&
                    listenAlong.hostProgress != null &&
                    listenAlong.target.duration_ms != null && (
                      <div className="space-y-1">
                        <div className="h-[2.5px] w-full overflow-hidden rounded-full bg-white/[0.12]">
                          <div
                            className="h-full rounded-full transition-[width,background-color] duration-500 ease-linear"
                            style={{
                              width: `${listenAlong.hostProgress * 100}%`,
                              backgroundColor: hostPalette.accent,
                            }}
                          />
                        </div>
                        <div className="flex justify-between font-mono text-[10px] tabular-nums text-white/60">
                          <span>
                            {listenAlong.estimatedHostPositionMs != null
                              ? formatDuration(listenAlong.estimatedHostPositionMs)
                              : '--:--'}
                          </span>
                          <span>{formatDuration(listenAlong.target.duration_ms)}</span>
                        </div>
                      </div>
                    )}

                  <div className="flex items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void listenAlong.resync()}
                      disabled={listenAlong.pendingAction === 'resync'}
                      className={cn(
                        'tactile-press inline-flex h-7 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] text-[11.5px] font-medium transition-colors disabled:opacity-50',
                        listenAlong.diverged || listenAlong.status === 'error'
                          ? 'bg-[var(--warning)] text-[#09090b] hover:bg-[#f5c470]'
                          : 'bg-white/[0.12] text-white hover:bg-white/[0.18]',
                      )}
                    >
                      <RefreshCw
                        className={cn(
                          'h-3 w-3',
                          listenAlong.pendingAction === 'resync' && 'animate-spin',
                        )}
                      />
                      <span>{listenAlong.diverged ? 'Rejoin' : 'Resync'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void listenAlong.stop()}
                      disabled={listenAlong.pendingAction === 'stop'}
                      className="tactile-press inline-flex h-7 cursor-pointer items-center justify-center rounded-[7px] bg-white/[0.07] px-2.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.13] hover:text-white disabled:opacity-50"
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
                      <Pause className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )}

              {/* Live Friends Quick Picker */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5 text-[11px] font-medium text-[var(--ink-muted)]">
                  <span>Live friends</span>
                  {liveHosts.length > 0 && (
                    <span className="font-mono tabular-nums">{liveHosts.length}</span>
                  )}
                </div>

                {liveHosts.length === 0 ? (
                  <p className="px-0.5 py-1 text-[11.5px] text-[var(--ink-muted)]">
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
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-medium text-white">
                              {friend.user_name}
                            </div>
                            <div className="truncate text-[11px] text-[var(--ink-secondary)]">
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
                            <Headphones className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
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
                <label className="block px-0.5 text-[11px] font-medium text-[var(--ink-muted)]">
                  Follow any Spotify user
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={laCustomInput}
                    onChange={(e) => setLaCustomInput(e.target.value)}
                    placeholder="Username, URI, or profile link"
                    aria-label="Spotify username, URI, or profile link"
                    className="h-8 flex-1 rounded-[8px] border-0 bg-white/[0.05] px-2.5 text-[11.5px] text-white placeholder:text-[var(--ink-muted)] transition-colors focus:bg-white/[0.08] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!laCustomInput.trim() || laCustomBusy}
                    className="tactile-press inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-white px-3 text-[11.5px] font-semibold text-[#09090b] transition-colors hover:bg-white/90 disabled:pointer-events-none disabled:opacity-45"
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
                    className="tactile-press flex-1 cursor-pointer rounded-[8px] bg-white/[0.06] px-2.5 py-1.5 text-center text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.11] hover:text-white"
                  >
                    Stop &amp; pause playback
                  </button>
                  {listenAlong.syncCount > 0 && (
                    <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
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
              className="tactile-press flex w-full cursor-pointer items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white"
            >
              <span>All listen along options</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
            </button>
          </div>
        )}
      </PopoverSurface>
    </footer>
  );
}
