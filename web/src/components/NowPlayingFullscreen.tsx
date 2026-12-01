import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Disc3,
  Headphones,
  Loader2,
  Minimize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { CoverArt } from '@/components/CoverArt';
import { DeviceIcon } from '@/components/PlaybackActions';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { EASE_OUT_EXPO } from '@/components/ui/motion';
import { useListenAlongContext } from '@/headless';
import { usePlaybackTransport } from '@/hooks/usePlaybackTransport';
import { useCoverAccent } from '@/lib/extractColor';
import { getContextLabel } from '@/lib/nowPlaying';
import { cn, formatDuration } from '@/lib/utils';
import type { AvatarMap } from '@/types/api';

/** How long the pointer/keyboard must be still before the controls fade out. */
const CHROME_IDLE_MS = 3_000;

export interface NowPlayingFullscreenProps {
  open: boolean;
  onClose: () => void;
  avatarMap: AvatarMap;
}

/** Fullscreen "now playing" view. Lyrics will later live in a column beside the cover. */
export function NowPlayingFullscreen({ open, onClose, avatarMap }: NowPlayingFullscreenProps) {
  return (
    <AnimatePresence>
      {open && <NowPlayingView key="now-playing" onClose={onClose} avatarMap={avatarMap} />}
    </AnimatePresence>
  );
}

/**
 * Asks the browser for real fullscreen while the view is mounted (best effort: the overlay
 * works without it) and closes the view when the user leaves browser fullscreen with Esc.
 */
function useDocumentFullscreen(onExit: () => void) {
  const onExitRef = useRef(onExit);
  useEffect(() => {
    onExitRef.current = onExit;
  }, [onExit]);

  useEffect(() => {
    let entered = false;
    let disposed = false;
    const root = document.documentElement;

    const handleChange = () => {
      if (document.fullscreenElement) {
        entered = true;
      } else if (entered) {
        entered = false;
        if (!disposed) onExitRef.current();
      }
    };
    document.addEventListener('fullscreenchange', handleChange);

    if (document.fullscreenEnabled && !document.fullscreenElement && root.requestFullscreen) {
      try {
        root.requestFullscreen().catch(() => {});
      } catch {
        // Unsupported (some webviews): the overlay alone is the fullscreen view.
      }
    }

    return () => {
      disposed = true;
      document.removeEventListener('fullscreenchange', handleChange);
      if (entered && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    };
  }, []);
}

/** True while the user has recently moved the pointer or pressed a key. */
function useRecentActivity(idleMs: number): boolean {
  const [active, setActive] = useState(true);

  useEffect(() => {
    let timer = window.setTimeout(() => setActive(false), idleMs);
    const wake = () => {
      setActive(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setActive(false), idleMs);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [idleMs]);

  return active;
}

function NowPlayingView({ onClose, avatarMap }: Omit<NowPlayingFullscreenProps, 'open'>) {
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

  const track = player.track;
  const activeDevice = player.activeDevice;
  const palette = useCoverAccent(track?.cover_url, track?.uri || track?.name);
  const hostPalette = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );
  const contextLabel = getContextLabel(player.context);

  const containerRef = useRef<HTMLDivElement>(null);
  const recentlyActive = useRecentActivity(CHROME_IDLE_MS);
  // Keep the controls up while paused or scrubbing; hide them during playback when idle.
  const chromeVisible = recentlyActive || !isActivelyPlaying || scrubbing;

  const close = useCallback(() => onClose(), [onClose]);
  useDocumentFullscreen(close);

  // Focus the view itself (not a button) so Space keeps toggling playback.
  useEffect(() => {
    containerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [close]);

  const hostAvatarUrl = listenAlong.target
    ? listenAlong.target.user_image_url ??
      lookupAvatar(avatarMap, listenAlong.target.user_uri, listenAlong.target.user_name)
    : null;

  const idleHint = activeDevice
    ? `Ready on ${activeDevice.name}`
    : player.devices.length > 0
      ? 'Pick a device from the player to start'
      : 'Open Spotify on any device';

  const chromeClass = cn(
    'transition-opacity duration-500',
    chromeVisible ? 'opacity-100' : 'pointer-events-none opacity-0',
  );

  return (
    <motion.div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Now playing"
      tabIndex={-1}
      initial={{ opacity: 0, scale: 1.02 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 1.02 }}
      transition={{ duration: 0.28, ease: EASE_OUT_EXPO }}
      className={cn(
        'fixed inset-0 z-[80] flex flex-col overflow-hidden bg-[#09090b] text-white outline-none select-none',
        !chromeVisible && 'cursor-none',
      )}
    >
      {/* Background: blurred cover + palette wash melting into the canvas */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        {track?.cover_url && (
          <img
            key={track.cover_url}
            src={track.cover_url}
            alt=""
            className="absolute inset-0 h-full w-full scale-125 object-cover opacity-45 blur-[90px] saturate-150"
          />
        )}
        <div
          className="absolute inset-0 transition-[background] duration-700"
          style={{
            background: `radial-gradient(ellipse 80% 70% at 50% 30%, rgba(${palette.rgb}, 0.42) 0%, rgba(${palette.rgb}, 0.14) 50%, transparent 80%), linear-gradient(180deg, ${palette.wash} 0%, ${palette.washMid} 45%, #09090b 100%)`,
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/10 via-transparent to-black/60" />
      </div>

      {/* Top: where playback comes from */}
      <header
        className={cn('relative z-10 min-h-[52px] px-4 pt-4 sm:px-8 sm:pt-6', chromeClass)}
      >
        {contextLabel && (
          <div className="min-w-0">
            <div className="text-[11.5px] text-white/60">Playing from</div>
            <div className="truncate text-sm font-semibold text-white">{contextLabel}</div>
          </div>
        )}
      </header>

      {/* Free space above the track row; synced lyrics will live here */}
      <div className="relative z-10 min-h-0 flex-1" />

      {/* Track row, Spotify-style: cover bottom-left with a large title beside it */}
      <section className="relative z-10 flex flex-col items-start gap-5 px-4 sm:flex-row sm:items-end sm:gap-8 sm:px-8">
        {track ? (
          <>
            <motion.div
              key={track.uri}
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.4, ease: EASE_OUT_EXPO }}
              className="w-[min(78vw,36vh)] shrink-0 sm:w-[clamp(120px,30vh,340px)]"
            >
              <CoverArt
                src={track.cover_url}
                alt={track.name}
                size="fluid"
                className="rounded-[10px] shadow-[0_24px_70px_rgba(0,0,0,0.6)]"
              />
            </motion.div>

            <div className="flex w-full min-w-0 flex-1 flex-col items-start sm:pb-1">
              <h2 className="line-clamp-2 text-3xl leading-[1.05] font-black tracking-tight break-words sm:text-5xl lg:text-7xl">
                {track.name}
              </h2>
              <p className="mt-2 line-clamp-1 text-base text-white/75 sm:mt-3 sm:text-xl lg:text-2xl">
                {track.all_artists}
              </p>

              {listenAlong.active && listenAlong.target && (
                <div className="mt-3 inline-flex max-w-full items-center gap-2 rounded-full bg-black/25 py-1 pr-3 pl-1 text-[13px] text-white/80 backdrop-blur-md">
                  <UserAvatar
                    name={listenAlong.target.user_name}
                    imageUrl={hostAvatarUrl}
                    size="xs"
                    isLive={listenAlong.target.playing}
                    ringColor={hostPalette.accent}
                  />
                  <Headphones className="h-3.5 w-3.5 shrink-0" style={{ color: hostPalette.accent }} />
                  <span className="truncate">
                    Listening along with{' '}
                    <span className="font-semibold text-white">{listenAlong.target.user_name}</span>
                  </span>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="flex aspect-square w-[min(40vw,20vh)] shrink-0 items-center justify-center rounded-[10px] bg-white/[0.04] ring-1 ring-inset ring-white/[0.08] sm:w-[clamp(120px,30vh,340px)]">
              <Disc3 className="h-10 w-10 text-[var(--ink-muted)]" />
            </div>
            <div className="w-full min-w-0 flex-1 sm:pb-1">
              <h2 className="text-3xl font-black tracking-tight sm:text-5xl lg:text-7xl">
                Nothing playing
              </h2>
              <p className="mt-2 text-base text-white/60 sm:mt-3 sm:text-xl">{idleHint}</p>
            </div>
          </>
        )}
      </section>

      {/* Seek + transport */}
      <footer
        className={cn(
          'relative z-10 flex flex-col gap-2 px-4 pt-6 pb-5 sm:px-8 sm:pt-8 sm:pb-7',
          chromeClass,
        )}
      >
        <div className="flex w-full items-center gap-3">
          <span className="w-11 shrink-0 text-right font-mono text-xs tabular-nums text-white/60">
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
              'group/seek relative flex h-5 flex-1 items-center touch-none focus-visible:outline-none',
              canSeek ? 'cursor-pointer' : 'cursor-default opacity-60',
            )}
          >
            <div className="relative h-1 w-full rounded-full bg-white/[0.16] transition-[height] duration-150 group-hover/seek:h-1.5">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${displayProgress * 100}%`,
                  backgroundColor: track ? palette.accent : 'rgba(255,255,255,0.25)',
                  boxShadow: track ? `0 0 12px ${palette.soft}` : undefined,
                }}
              />
              {canSeek && (
                <span
                  className={cn(
                    'pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_8px_rgba(0,0,0,0.65)] transition-opacity duration-150',
                    scrubbing
                      ? 'opacity-100'
                      : 'opacity-0 group-hover/seek:opacity-100 group-focus-visible/seek:opacity-100',
                  )}
                  style={{ left: `${displayProgress * 100}%` }}
                />
              )}
            </div>
          </div>
          <span className="w-11 shrink-0 font-mono text-xs tabular-nums text-white/60">
            {track && player.durationMs > 0 ? formatDuration(player.durationMs) : '--:--'}
          </span>
        </div>

        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          <div className="flex min-w-0 items-center gap-2 text-xs text-white/60">
            {activeDevice && (
              <>
                <DeviceIcon deviceType={activeDevice.device_type} className="h-4 w-4 shrink-0" />
                <span className="hidden truncate sm:inline">{activeDevice.name}</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-3 sm:gap-6">
            <button
              type="button"
              onClick={() => void player.toggleShuffle()}
              disabled={!player.restrictions.can_toggle_shuffle && !activeDevice}
              aria-label={player.shuffle ? 'Disable shuffle' : 'Enable shuffle'}
              aria-pressed={player.shuffle}
              style={player.shuffle ? { color: palette.accent } : undefined}
              className={cn(
                'tactile-press relative inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-35',
                player.shuffle ? '' : 'text-white/70 hover:text-white',
              )}
            >
              <Shuffle className="h-5 w-5" />
              {player.shuffle && (
                <span
                  className="absolute bottom-0.5 h-1 w-1 rounded-full"
                  style={{ backgroundColor: palette.accent }}
                />
              )}
            </button>

            <button
              type="button"
              onClick={handlePrevious}
              disabled={!player.restrictions.can_skip_prev && !canSeek && !track}
              aria-label="Previous track"
              className="tactile-press inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-white/85 transition-colors hover:text-white disabled:pointer-events-none disabled:opacity-35"
            >
              <SkipBack className="h-6 w-6 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => void player.togglePlay()}
              disabled={!canPlayPause}
              aria-label={isActivelyPlaying ? 'Pause' : 'Play'}
              className="tactile-press inline-flex h-16 w-16 cursor-pointer items-center justify-center rounded-full bg-white text-[#09090b] shadow-[0_8px_30px_rgba(0,0,0,0.45)] transition-transform hover:scale-[1.05] active:scale-[0.95] disabled:pointer-events-none disabled:opacity-40"
            >
              {playToggleBusy ? (
                <Loader2 className="h-6 w-6 animate-spin" />
              ) : isActivelyPlaying ? (
                <Pause className="h-6 w-6 fill-current" />
              ) : (
                <Play className="h-6 w-6 translate-x-[1px] fill-current" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void player.next()}
              disabled={!player.restrictions.can_skip_next && !track}
              aria-label="Next track"
              className="tactile-press inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-white/85 transition-colors hover:text-white disabled:pointer-events-none disabled:opacity-35"
            >
              <SkipForward className="h-6 w-6 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => void player.cycleRepeat()}
              disabled={
                !player.restrictions.can_toggle_repeat_context &&
                !player.restrictions.can_toggle_repeat_track &&
                !activeDevice
              }
              aria-label={
                player.repeatMode === 'off'
                  ? 'Enable repeat'
                  : player.repeatMode === 'context'
                    ? 'Repeat one'
                    : 'Disable repeat'
              }
              aria-pressed={player.repeatMode !== 'off'}
              style={player.repeatMode !== 'off' ? { color: palette.accent } : undefined}
              className={cn(
                'tactile-press relative inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-35',
                player.repeatMode !== 'off' ? '' : 'text-white/70 hover:text-white',
              )}
            >
              {player.repeatMode === 'track' ? (
                <Repeat1 className="h-5 w-5" />
              ) : (
                <Repeat className="h-5 w-5" />
              )}
              {player.repeatMode !== 'off' && (
                <span
                  className="absolute bottom-0.5 h-1 w-1 rounded-full"
                  style={{ backgroundColor: palette.accent }}
                />
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={close}
            aria-label="Exit fullscreen"
            title="Exit fullscreen (Esc)"
            className="tactile-press inline-flex h-10 w-10 cursor-pointer items-center justify-center justify-self-end rounded-full text-white/70 transition-colors hover:bg-white/[0.1] hover:text-white"
          >
            <Minimize2 className="h-5 w-5" />
          </button>
        </div>
      </footer>

      {/* Thin progress line that stays when the controls fade out */}
      {track && (
        <div
          aria-hidden="true"
          className={cn(
            'absolute inset-x-0 bottom-0 z-10 h-[3px] bg-white/[0.08] transition-opacity duration-500',
            chromeVisible ? 'opacity-0' : 'opacity-100',
          )}
        >
          <div
            className="h-full"
            style={{ width: `${displayProgress * 100}%`, backgroundColor: palette.accent }}
          />
        </div>
      )}
    </motion.div>
  );
}
