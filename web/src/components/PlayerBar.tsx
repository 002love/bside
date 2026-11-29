import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  Check,
  Disc3,
  ExternalLink,
  Headphones,
  ListMusic,
  Loader2,
  Pause,
  Play,
  RefreshCw,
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
import { Switch } from '@/components/ui/switch';
import { EASE_OUT_EXPO } from '@/components/ui/motion';
import { CoverArt } from '@/components/CoverArt';
import { InfoTooltip } from '@/components/InfoTooltip';
import { DeviceIcon } from '@/components/PlaybackActions';
import { PixelEq } from '@/components/PixelEq';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { useListenAlongContext, usePlayerContext } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import {
  cn,
  formatContextLabel,
  formatDuration,
  isInspectableContext,
  isSingleTrackContext,
} from '@/lib/utils';
import type { AvatarMap } from '@/types/api';
import type { ListenAlongStatus } from '@/types/listenAlong';
import type { RepeatMode } from '@/types/player';

export interface PlayerBarProps {
  avatarMap: AvatarMap;
  onSelectPlaylist?: (contextUri: string) => void;
}

const LATENCY_OFFSETS_MS = [-500, -250, 0, 250, 500] as const;
const DRIFT_THRESHOLDS_MS = [2000, 4000, 6000, 10000] as const;
const PREVIOUS_RESTART_THRESHOLD_MS = 3_000;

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

function formatListenAlongStatus(
  status: ListenAlongStatus,
  driftMs: number | null,
  lastError: string | null,
): { label: string; tone: 'default' | 'accent' | 'warning' | 'danger' } {
  switch (status) {
    case 'synced': {
      if (driftMs != null && Math.abs(driftMs) >= 600) {
        const secs = (driftMs / 1000).toFixed(1);
        const signed = driftMs > 0 ? `+${secs}s` : `${secs}s`;
        return { label: `Synced · ${signed}`, tone: 'accent' };
      }
      return { label: 'Synced', tone: 'accent' };
    }
    case 'connecting':
      return { label: 'Connecting…', tone: 'default' };
    case 'syncing':
      return { label: 'Syncing…', tone: 'default' };
    case 'waiting':
      return { label: 'Waiting for host', tone: 'default' };
    case 'host_paused':
      return { label: 'Host paused', tone: 'default' };
    case 'diverged': {
      if (driftMs != null && Math.abs(driftMs) >= 500) {
        const secs = (Math.abs(driftMs) / 1000).toFixed(1);
        return { label: `Out of sync · ${secs}s`, tone: 'warning' };
      }
      return { label: 'Out of sync', tone: 'warning' };
    }
    case 'error':
      return { label: lastError || 'Sync error', tone: 'danger' };
    default:
      return { label: 'Idle', tone: 'default' };
  }
}

function formatDeviceTypeLabel(deviceType: string): string {
  return deviceType
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function PlayerBar({ avatarMap, onSelectPlaylist }: PlayerBarProps) {
  const player = usePlayerContext();
  const listenAlong = useListenAlongContext();

  const [queueOpen, setQueueOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [laSettingsOpen, setLaSettingsOpen] = useState(false);

  const queueBtnRef = useRef<HTMLButtonElement>(null);
  const devicesBtnRef = useRef<HTMLButtonElement>(null);
  const laSettingsBtnRef = useRef<HTMLButtonElement>(null);

  // Seek scrub state
  const seekTrackRef = useRef<HTMLDivElement>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const scrubDraggingRef = useRef(false);

  // Volume drag state
  const volumeTrackRef = useRef<HTMLDivElement>(null);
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

  // Remember last non-zero volume for mute toggle
  useEffect(() => {
    if (player.volumePercent != null && player.volumePercent > 0) {
      lastNonZeroVolumeRef.current = player.volumePercent;
    }
  }, [player.volumePercent]);

  // Clear local scrub when track changes
  useEffect(() => {
    setScrubMs(null);
    scrubDraggingRef.current = false;
  }, [track?.uri]);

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

  const canSeek = Boolean(
    track && player.durationMs > 0 && player.restrictions.can_seek,
  );
  const displayPositionMs = scrubMs ?? player.positionMs;
  const displayProgress =
    player.durationMs > 0
      ? Math.min(1, Math.max(0, displayPositionMs / player.durationMs))
      : 0;

  const positionFromClientX = useCallback(
    (clientX: number): number => {
      const el = seekTrackRef.current;
      if (!el || player.durationMs <= 0) return 0;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return Math.round(ratio * player.durationMs);
    },
    [player.durationMs],
  );

  const handleSeekPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!canSeek) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      scrubDraggingRef.current = true;
      setScrubMs(positionFromClientX(e.clientX));
    },
    [canSeek, positionFromClientX],
  );

  const handleSeekPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!scrubDraggingRef.current) return;
      setScrubMs(positionFromClientX(e.clientX));
    },
    [positionFromClientX],
  );

  const handleSeekPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!scrubDraggingRef.current) return;
      scrubDraggingRef.current = false;
      const targetMs = positionFromClientX(e.clientX);
      void player.seek(targetMs);
      setScrubMs(null);
    },
    [player, positionFromClientX],
  );

  const handleSeekPointerCancel = useCallback(() => {
    scrubDraggingRef.current = false;
    setScrubMs(null);
  }, []);

  const handlePrevious = useCallback(() => {
    if (displayPositionMs >= PREVIOUS_RESTART_THRESHOLD_MS && canSeek) {
      void player.seek(0);
    } else {
      void player.previous();
    }
  }, [displayPositionMs, canSeek, player]);

  const handleSeekKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!canSeek) return;
      const step = e.shiftKey ? 15_000 : 5_000;
      let next: number | null = null;
      if (e.key === 'ArrowRight') next = Math.min(player.durationMs, player.positionMs + step);
      else if (e.key === 'ArrowLeft') next = Math.max(0, player.positionMs - step);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = player.durationMs;
      if (next != null) {
        e.preventDefault();
        void player.seek(next);
      }
    },
    [canSeek, player],
  );

  const supportsVolume = Boolean(activeDevice?.supports_volume);
  const currentVolume = dragVolume ?? player.volumePercent ?? 0;

  const volumeFromClientX = useCallback((clientX: number): number => {
    const el = volumeTrackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(ratio * 100);
  }, []);

  const handleVolumePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!supportsVolume) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      volumeDraggingRef.current = true;
      const next = volumeFromClientX(e.clientX);
      setDragVolume(next);
      if (next > 0) lastNonZeroVolumeRef.current = next;
    },
    [supportsVolume, volumeFromClientX],
  );

  const handleVolumePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!volumeDraggingRef.current) return;
      const next = volumeFromClientX(e.clientX);
      setDragVolume(next);
      if (next > 0) lastNonZeroVolumeRef.current = next;
      const now = Date.now();
      if (now - lastVolumeCommitAtRef.current >= 140) {
        lastVolumeCommitAtRef.current = now;
        void player.setVolume(next);
      }
    },
    [player, volumeFromClientX],
  );

  const handleVolumePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!volumeDraggingRef.current) return;
      volumeDraggingRef.current = false;
      const next = volumeFromClientX(e.clientX);
      if (next > 0) lastNonZeroVolumeRef.current = next;
      lastVolumeCommitAtRef.current = Date.now();
      void player.setVolume(next);
      setDragVolume(null);
    },
    [player, volumeFromClientX],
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

  const isActivelyPlaying = player.isPlaying && !player.isPaused;
  const playToggleBusy =
    player.isBuffering ||
    player.pendingAction === 'togglePlay' ||
    player.pendingAction === 'play' ||
    player.pendingAction === 'pause' ||
    player.pendingAction === 'resume';

  const canPlayPause = Boolean(track || activeDevice);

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
        text: formatFriendlyError(listenAlong.error.code, listenAlong.error.message),
        clear: listenAlong.clearError,
      };
    }
    return null;
  }, [player.error, player.clearError, listenAlong.error, listenAlong.clearError]);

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

  const contextLabel = player.context
    ? isSingleTrackContext(player.context.context_type, player.context.uri)
      ? 'Single track'
      : player.context.name ||
        (player.context.context_type ? formatContextLabel(player.context.context_type) : null)
    : null;

  const canOpenContext = Boolean(
    player.context?.uri &&
      onSelectPlaylist &&
      isInspectableContext(player.context.context_type, player.context.uri) &&
      (player.context.context_type === 'playlist' ||
        player.context.context_type === 'album' ||
        player.context.uri.includes(':playlist:') ||
        player.context.uri.includes(':album:')),
  );

  return (
    <footer
      aria-label="Playback controls"
      className="relative z-30 w-full shrink-0 border-t border-white/[0.08] bg-[#050507]/95 backdrop-blur-xl select-none"
    >
      {/* Subtle dynamic album-art ambient tint along left side of dock */}
      {track && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 transition-opacity duration-500"
          style={{
            background: `linear-gradient(90deg, rgba(${palette.rgb}, 0.14) 0%, rgba(${palette.rgb}, 0.035) 32%, transparent 64%)`,
          }}
        />
      )}

      {/* Active Listen Along Strip */}
      <AnimatePresence initial={false}>
        {listenAlong.active && (
          <motion.div
            key="listen-along-strip"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
            className="relative z-10 overflow-hidden border-b border-white/[0.07]"
            style={{
              background: `linear-gradient(90deg, rgba(${hostPalette.rgb}, 0.18) 0%, rgba(${hostPalette.rgb}, 0.06) 45%, rgba(9, 9, 11, 0.7) 100%)`,
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5 sm:px-6">
              <div className="flex min-w-0 items-center gap-2.5 text-xs">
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

                <span
                  className={cn(
                    'hidden truncate font-mono text-[11px] tabular-nums sm:inline',
                    laStatusInfo.tone === 'accent' && 'text-white/80',
                    laStatusInfo.tone === 'warning' && 'text-[var(--warning)]',
                    laStatusInfo.tone === 'danger' && 'text-[var(--danger)]',
                    laStatusInfo.tone === 'default' && 'text-[var(--ink-muted)]',
                  )}
                >
                  &middot; {laStatusInfo.label}
                </span>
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
                    <span>Resync</span>
                  </button>
                </InfoTooltip>

                <InfoTooltip content="Listen along settings" side="top">
                  <button
                    ref={laSettingsBtnRef}
                    type="button"
                    onClick={() => setLaSettingsOpen((v) => !v)}
                    aria-expanded={laSettingsOpen}
                    aria-label="Listen along settings"
                    className={cn(
                      'tactile-press inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] transition-colors',
                      laSettingsOpen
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
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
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
                  className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-white/70 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Player Row */}
      <div className="relative z-10 flex h-[74px] items-center justify-between gap-3 px-3 sm:gap-5 sm:px-5">
        {/* LEFT: Track info */}
        <div className="flex min-w-0 flex-1 items-center gap-3 lg:w-[30%] lg:flex-none">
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
        <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1.5 lg:max-w-[540px]">
          {/* Transport Buttons */}
          <div className="flex items-center gap-2 sm:gap-3.5">
            <button
              type="button"
              onClick={() => void player.toggleShuffle()}
              disabled={!player.restrictions.can_toggle_shuffle && !activeDevice}
              aria-label={player.shuffle ? 'Disable shuffle' : 'Enable shuffle'}
              aria-pressed={player.shuffle}
              style={player.shuffle ? { color: palette.accent } : undefined}
              className={cn(
                'tactile-press relative hidden h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-35 sm:inline-flex',
                player.shuffle
                  ? 'text-[var(--accent-ember)]'
                  : 'text-[var(--ink-secondary)] hover:text-white',
              )}
            >
              <Shuffle className="h-3.5 w-3.5" />
              {player.shuffle && (
                <span
                  className="absolute -bottom-0.5 h-1 w-1 rounded-full"
                  style={{ backgroundColor: palette.accent }}
                />
              )}
            </button>

            <button
              type="button"
              onClick={handlePrevious}
              disabled={!player.restrictions.can_skip_prev && !canSeek && !track}
              aria-label="Previous track"
              className="tactile-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:text-white disabled:pointer-events-none disabled:opacity-35"
            >
              <SkipBack className="h-4 w-4 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => void player.togglePlay()}
              disabled={!canPlayPause}
              aria-label={isActivelyPlaying ? 'Pause' : 'Play'}
              className="tactile-press inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white text-[#09090b] shadow-[0_2px_10px_rgba(0,0,0,0.45)] transition-transform hover:scale-[1.06] hover:bg-white/95 active:scale-[0.95] disabled:pointer-events-none disabled:opacity-40"
            >
              {playToggleBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isActivelyPlaying ? (
                <Pause className="h-4 w-4 fill-current" />
              ) : (
                <Play className="h-4 w-4 translate-x-[0.5px] fill-current" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void player.next()}
              disabled={!player.restrictions.can_skip_next && !track}
              aria-label="Next track"
              className="tactile-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:text-white disabled:pointer-events-none disabled:opacity-35"
            >
              <SkipForward className="h-4 w-4 fill-current" />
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
                'tactile-press relative hidden h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-35 sm:inline-flex',
                player.repeatMode !== 'off'
                  ? 'text-[var(--accent-ember)]'
                  : 'text-[var(--ink-secondary)] hover:text-white',
              )}
            >
              {player.repeatMode === 'track' ? (
                <Repeat1 className="h-3.5 w-3.5" />
              ) : (
                <Repeat className="h-3.5 w-3.5" />
              )}
              {player.repeatMode !== 'off' && (
                <span
                  className="absolute -bottom-0.5 h-1 w-1 rounded-full"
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
              onPointerDown={handleSeekPointerDown}
              onPointerMove={handleSeekPointerMove}
              onPointerUp={handleSeekPointerUp}
              onPointerCancel={handleSeekPointerCancel}
              onKeyDown={handleSeekKeyDown}
              className={cn(
                'group/seek relative flex h-4 flex-1 items-center touch-none focus-visible:outline-none',
                canSeek ? 'cursor-pointer' : 'cursor-default opacity-60',
              )}
            >
              <div className="relative h-[3px] w-full overflow-visible rounded-full bg-white/[0.12] transition-[height] duration-150 group-hover/seek:h-[4px]">
                <div
                  className="h-full rounded-full"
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
                      scrubMs != null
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

        {/* RIGHT: Queue, Devices, Volume */}
        <div className="flex shrink-0 items-center justify-end gap-1.5 sm:gap-2 lg:w-[30%]">
          {/* Queue Button */}
          <InfoTooltip content="Queue" side="top">
            <button
              ref={queueBtnRef}
              type="button"
              onClick={() => {
                setQueueOpen((v) => !v);
                setDevicesOpen(false);
              }}
              aria-label="Playback queue"
              aria-expanded={queueOpen}
              style={queueOpen ? { color: palette.accent } : undefined}
              className={cn(
                'tactile-press relative inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] transition-colors',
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
            side="top"
          >
            <button
              ref={devicesBtnRef}
              type="button"
              onClick={() => {
                setDevicesOpen((v) => !v);
                setQueueOpen(false);
              }}
              aria-label="Spotify devices"
              aria-expanded={devicesOpen}
              style={
                activeDevice || devicesOpen
                  ? { color: activeDevice ? palette.accent : '#ffffff' }
                  : undefined
              }
              className={cn(
                'tactile-press inline-flex h-8 max-w-[155px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-xs font-medium transition-colors',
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
                className="tactile-press inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white disabled:pointer-events-none disabled:opacity-35"
              >
                <VolumeIcon className="h-4 w-4" />
              </button>
            </InfoTooltip>

            <div
              ref={volumeTrackRef}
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
                'group/vol relative flex h-5 w-20 items-center touch-none focus-visible:outline-none xl:w-24',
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
          </div>
        </div>
      </div>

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
        <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-white">Queue</span>
            {player.queueNext.length > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                {player.queueNext.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void player.refresh()}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--ink-muted)] hover:bg-white/[0.08] hover:text-white"
            aria-label="Refresh queue"
          >
            <RefreshCw
              className={cn(
                'h-3 w-3',
                player.pendingAction === 'refresh' && 'animate-spin',
              )}
            />
          </button>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2">
          {track && (
            <div className="mb-2">
              <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
                Now playing
              </div>
              <div className="flex items-center gap-2.5 rounded-[8px] bg-white/[0.05] px-2 py-2">
                <CoverArt src={track.cover_url} alt={track.name} size="sm" />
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
                <PixelEq active={isActivelyPlaying} color={palette.accent} className="h-2.5 shrink-0" />
              </div>
            </div>
          )}

          <div>
            <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
              Next up
            </div>
            {player.queueNext.length === 0 ? (
              <div className="px-2 py-6 text-center text-xs text-[var(--ink-muted)]">
                Queue is empty. Add tracks from Live, History, or Playlists.
              </div>
            ) : (
              <div className="space-y-0.5">
                {player.queueNext.map((item, idx) => (
                  <button
                    key={`${item.uri}-${idx}`}
                    type="button"
                    onClick={() => {
                      void player.play({ track_uri: item.uri });
                    }}
                    className="tactile-press group flex w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2 py-1.5 text-left transition-colors hover:bg-white/[0.06]"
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
      </PopoverSurface>

      {/* Devices Popover */}
      <PopoverSurface
        open={devicesOpen}
        onClose={() => setDevicesOpen(false)}
        anchorRef={devicesBtnRef}
        preferredWidth={296}
        align="end"
        aria-label="Spotify Connect devices"
        className="flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5">
          <span className="text-xs font-semibold text-white">Connect to a device</span>
          <button
            type="button"
            onClick={() => void player.refresh()}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--ink-muted)] hover:bg-white/[0.08] hover:text-white"
            aria-label="Refresh devices"
          >
            <RefreshCw
              className={cn(
                'h-3 w-3',
                player.pendingAction === 'refresh' && 'animate-spin',
              )}
            />
          </button>
        </div>

        <div className="max-h-[320px] overflow-y-auto p-2">
          {player.devices.length === 0 ? (
            <div className="space-y-1.5 px-2.5 py-5 text-center">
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
                        ? 'bg-white/[0.08] text-white'
                        : 'text-[var(--ink-secondary)] hover:bg-white/[0.055] hover:text-white',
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

      {/* Listen Along Settings Popover */}
      <PopoverSurface
        open={laSettingsOpen}
        onClose={() => setLaSettingsOpen(false)}
        anchorRef={laSettingsBtnRef}
        preferredWidth={304}
        align="end"
        aria-label="Listen along settings"
        className="flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5">
          <span className="text-xs font-semibold text-white">Listen along settings</span>
          {listenAlong.target?.spotify_url && (
            <a
              href={listenAlong.target.spotify_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)] hover:text-white"
            >
              <span>Host track</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>

        <div className="space-y-3.5 p-3.5 text-xs">
          {/* Device selector */}
          <div className="space-y-1.5">
            <label
              htmlFor="listen-along-device-select"
              className="block text-[11px] font-medium text-[var(--ink-secondary)]"
            >
              Playback device
            </label>
            <select
              id="listen-along-device-select"
              value={listenAlong.settings.device_id ?? ''}
              onChange={(e) =>
                void listenAlong.updateSettings({
                  device_id: e.target.value ? e.target.value : null,
                })
              }
              className="h-8 w-full rounded-[7px] border border-white/[0.1] bg-[var(--bg-inset)] px-2.5 text-xs text-white focus-visible:border-white/30 focus-visible:outline-none cursor-pointer"
            >
              <option value="" className="bg-[#121216] text-white">
                Auto (active device)
              </option>
              {player.devices.map((d) => (
                <option key={d.id} value={d.id} className="bg-[#121216] text-white">
                  {d.name}
                  {d.is_active ? ' (Active)' : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Toggle switches */}
          <div className="space-y-2.5 border-t border-white/[0.07] pt-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-[var(--ink-secondary)]">Pause when host pauses</span>
              <Switch
                checked={listenAlong.settings.sync_pause}
                onCheckedChange={(checked) =>
                  void listenAlong.updateSettings({ sync_pause: checked })
                }
              />
            </label>

            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-[var(--ink-secondary)]">Auto-resync on drift</span>
              <Switch
                checked={listenAlong.settings.auto_resync}
                onCheckedChange={(checked) =>
                  void listenAlong.updateSettings({ auto_resync: checked })
                }
              />
            </label>

            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-[var(--ink-secondary)]">Stop on manual skip</span>
              <Switch
                checked={listenAlong.settings.auto_stop_on_manual_change}
                onCheckedChange={(checked) =>
                  void listenAlong.updateSettings({
                    auto_stop_on_manual_change: checked,
                  })
                }
              />
            </label>
          </div>

          {/* Latency Offset */}
          <div className="space-y-1.5 border-t border-white/[0.07] pt-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Latency offset</span>
              <span className="font-mono tabular-nums text-white">
                {listenAlong.settings.latency_offset_ms > 0 ? '+' : ''}
                {listenAlong.settings.latency_offset_ms}ms
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {LATENCY_OFFSETS_MS.map((ms) => {
                const active = listenAlong.settings.latency_offset_ms === ms;
                return (
                  <button
                    key={ms}
                    type="button"
                    onClick={() =>
                      void listenAlong.updateSettings({ latency_offset_ms: ms })
                    }
                    className={cn(
                      'tactile-press h-6 cursor-pointer rounded-[5px] font-mono text-[10.5px] tabular-nums transition-colors',
                      active
                        ? 'bg-white/[0.16] text-white font-semibold'
                        : 'bg-white/[0.04] text-[var(--ink-muted)] hover:bg-white/[0.09] hover:text-white',
                    )}
                  >
                    {ms > 0 ? `+${ms}` : ms}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Drift Threshold */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--ink-secondary)]">Drift threshold</span>
              <span className="font-mono tabular-nums text-white">
                {(listenAlong.settings.drift_threshold_ms / 1000).toFixed(0)}s
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {DRIFT_THRESHOLDS_MS.map((ms) => {
                const active = listenAlong.settings.drift_threshold_ms === ms;
                return (
                  <button
                    key={ms}
                    type="button"
                    onClick={() =>
                      void listenAlong.updateSettings({ drift_threshold_ms: ms })
                    }
                    className={cn(
                      'tactile-press h-6 cursor-pointer rounded-[5px] font-mono text-[10.5px] tabular-nums transition-colors',
                      active
                        ? 'bg-white/[0.16] text-white font-semibold'
                        : 'bg-white/[0.04] text-[var(--ink-muted)] hover:bg-white/[0.09] hover:text-white',
                    )}
                  >
                    {ms / 1000}s
                  </button>
                );
              })}
            </div>
          </div>

          {/* Stop & Pause */}
          <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] pt-3">
            <button
              type="button"
              onClick={() => {
                setLaSettingsOpen(false);
                void listenAlong.stop({ pause_playback: true });
              }}
              className="tactile-press flex-1 cursor-pointer rounded-[7px] border border-white/[0.08] bg-white/[0.04] px-2.5 py-1.5 text-center text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              Stop & pause playback
            </button>
            {listenAlong.syncCount > 0 && (
              <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                <Check className="h-3 w-3 text-[var(--accent-sage)]" />
                {listenAlong.syncCount}
              </span>
            )}
          </div>
        </div>
      </PopoverSurface>
    </footer>
  );
}
