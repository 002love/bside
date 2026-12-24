import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Disc3, Headphones } from 'lucide-react';
import { CoverArt } from '@/components/CoverArt';
import { LyricsView } from '@/components/LyricsView';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { EASE_OUT_EXPO } from '@/components/ui/motion';
import { useListenAlongState, usePlayerProgress, usePlayerState } from '@/headless';
import { useLyrics } from '@/hooks/useLyrics';
import { useCoverAccent, type AccentPalette } from '@/lib/extractColor';
import { getContextLabel, isLyricsHotkey, isTypingTarget } from '@/lib/nowPlaying';
import { cn } from '@/lib/utils';
import type { AvatarMap } from '@/types/api';
import type { TrackLyrics } from '@/types/player';

/** How long the pointer/keyboard must be still before the controls fade out. */
const CHROME_IDLE_MS = 3_000;

export interface NowPlayingFullscreenProps {
  open: boolean;
  onClose: () => void;
  avatarMap: AvatarMap;
  /**
   * Reports whether the controls should be showing. The player bar sits on top of this view
   * (it is not part of it) and uses this to fade out together with the rest of the chrome.
   */
  onChromeVisibleChange?: (visible: boolean) => void;
  /** Receives the top-right element the player bar portals its secondary buttons into. */
  topActionsRef?: (node: HTMLDivElement | null) => void;
  /** Keep the chrome up regardless of activity (e.g. a player-bar popover is open). */
  keepChrome?: boolean;
  /** Whether the lyrics pane is open beside the cover. */
  lyricsOpen?: boolean;
  /** Toggles the lyrics pane on/off. */
  onToggleLyrics?: () => void;
  /** False for those who may not seek in a Jam. */
  canMove?: boolean;
}

/**
 * Fullscreen "now playing" view. It covers the app (z-45) but stays under popovers and
 * tooltips (z-50); the regular player bar is raised above it to provide all the controls.
 * When lyrics are toggled on, the cover shifts beside a synced/unsynced lyrics pane.
 */
export const NowPlayingFullscreen = memo(function NowPlayingFullscreen({
  open,
  onClose,
  avatarMap,
  onChromeVisibleChange,
  topActionsRef,
  keepChrome,
  lyricsOpen = false,
  onToggleLyrics,
  canMove,
}: NowPlayingFullscreenProps) {
  return (
    <AnimatePresence>
      {open && (
        <NowPlayingView
          key="now-playing"
          onClose={onClose}
          avatarMap={avatarMap}
          onChromeVisibleChange={onChromeVisibleChange}
          topActionsRef={topActionsRef}
          keepChrome={keepChrome}
          lyricsOpen={lyricsOpen}
          onToggleLyrics={onToggleLyrics}
          canMove={canMove}
        />
      )}
    </AnimatePresence>
  );
});

const FullscreenLyricsPane = memo(function FullscreenLyricsPane({
  lyrics,
  loading,
  error,
  onRetry,
  isActivelyPlaying,
  isBuffering,
  canSeek,
  onSeek,
  palette,
}: {
  lyrics: TrackLyrics | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  isActivelyPlaying: boolean;
  isBuffering: boolean;
  canSeek: boolean;
  onSeek: (ms: number) => void;
  palette: AccentPalette;
}) {
  const { positionMs } = usePlayerProgress();
  return (
    <LyricsView
      lyrics={lyrics}
      loading={loading}
      error={error}
      onRetry={onRetry}
      positionMs={positionMs}
      isActivelyPlaying={isActivelyPlaying}
      isBuffering={isBuffering}
      canSeek={canSeek}
      onSeek={onSeek}
      palette={palette}
    />
  );
});

const FullscreenProgressLine = memo(function FullscreenProgressLine({
  chromeVisible,
  accentColor,
}: {
  chromeVisible: boolean;
  accentColor: string;
}) {
  const { progress } = usePlayerProgress();
  return (
    <div
      aria-hidden="true"
      className={cn(
        'absolute inset-x-0 bottom-0 z-10 h-[3px] overflow-hidden bg-white/[0.08] transition-opacity duration-500',
        chromeVisible ? 'opacity-0' : 'opacity-100',
      )}
    >
      <div
        className="h-full w-full origin-left transition-[background-color] duration-700"
        style={{ transform: `scaleX(${progress})`, backgroundColor: accentColor }}
      />
    </div>
  );
});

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

/**
 * Touch screens have no idle pointer to hide the controls from, so they stay put there.
 * Keyed on a coarse (finger) pointer rather than `hover: none`, which some desktop webviews
 * report even with a mouse.
 */
function shouldAutoHide(): boolean {
  return typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches;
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

function NowPlayingView({
  onClose,
  avatarMap,
  onChromeVisibleChange,
  topActionsRef,
  keepChrome = false,
  lyricsOpen = false,
  onToggleLyrics,
  canMove = true,
}: Omit<NowPlayingFullscreenProps, 'open'>) {
  const player = usePlayerState();
  const listenAlong = useListenAlongState();

  const track = player.track;
  const activeDevice = player.activeDevice;
  const palette = useCoverAccent(track?.cover_url, track?.uri || track?.name);
  const hostPalette = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );
  const contextLabel = getContextLabel(player.context);
  const showLyricsPane = Boolean(track && lyricsOpen);
  const {
    lyrics,
    loading: lyricsLoading,
    error: lyricsError,
    retry: retryLyrics,
  } = useLyrics(track, showLyricsPane);
  const canSeek = Boolean(
    canMove && track && player.durationMs > 0 && player.restrictions.can_seek,
  );
  const handleSeekLyric = useCallback(
    (ms: number) => {
      void player.seek(ms);
    },
    [player.seek],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const recentlyActive = useRecentActivity(CHROME_IDLE_MS);
  const [autoHide] = useState(shouldAutoHide);
  const isActivelyPlaying = player.isPlaying && !player.isPaused;
  // Keep the controls up while paused or a popover is open; hide them during playback when idle.
  const chromeVisible = !autoHide || recentlyActive || !isActivelyPlaying || keepChrome;

  useEffect(() => {
    onChromeVisibleChange?.(chromeVisible);
  }, [chromeVisible, onChromeVisibleChange]);
  // Leaving the view must never leave the player bar hidden.
  useEffect(() => () => onChromeVisibleChange?.(true), [onChromeVisibleChange]);

  const close = useCallback(() => onClose(), [onClose]);
  useDocumentFullscreen(close);

  // Focus the view itself (not a button) so Space keeps toggling playback.
  useEffect(() => {
    containerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // An open popover (queue, devices…) takes this Esc for itself. Listening in the capture
        // phase lets us see the popover before its own handler closes and unmounts it.
        if (document.querySelector('.bside-popover')) return;
        event.preventDefault();
        close();
        return;
      }
      if (onToggleLyrics && isLyricsHotkey(event)) {
        if (isTypingTarget(event.target) || document.querySelector('.bside-popover')) return;
        event.preventDefault();
        onToggleLyrics();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [close, onToggleLyrics]);

  const hostAvatarUrl = listenAlong.target
    ? listenAlong.target.user_image_url ??
      lookupAvatar(avatarMap, listenAlong.target.user_uri, listenAlong.target.user_name)
    : null;

  const idleHint = activeDevice
    ? `Ready on ${activeDevice.name}`
    : player.devices.length > 0
      ? 'Pick a device from the player to start'
      : 'Open Spotify on any device';

  // While the controls show, the bar's strip already says who you listen along with.
  const hostChipClass = cn('transition-opacity duration-500', chromeVisible && 'opacity-0');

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
        'edge-x edge-b fixed inset-0 z-[45] flex flex-col overflow-hidden bg-[#09090b] text-white outline-none select-none',
        !chromeVisible && 'cursor-none',
      )}
    >
      {/* Background: soft multi-stop radial palette wash melting into the canvas (no 90px software blur) */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="accent-fade absolute inset-0"
          style={{
            background: `radial-gradient(ellipse 95% 75% at 50% 22%, rgba(${palette.rgb}, 0.46) 0%, rgba(${palette.rgb}, 0.2) 42%, rgba(${palette.rgb}, 0.06) 68%, transparent 86%), radial-gradient(ellipse 65% 55% at 20% 72%, rgba(${palette.rgb}, 0.16) 0%, transparent 72%), linear-gradient(180deg, ${palette.wash} 0%, ${palette.washMid} 48%, #09090b 100%)`,
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/10 via-transparent to-black/60" />
      </div>

      {/* Top: where playback comes from */}
      <header
        className={cn(
          'relative z-10 flex min-h-[52px] items-start justify-between gap-2 px-4 pt-4 sm:gap-4 sm:px-8 sm:pt-6',
          chromeClass,
        )}
      >
        {/* Phones close the view from here, like Spotify's collapse chevron */}
        <button
          type="button"
          onClick={close}
          aria-label="Close now playing"
          className="tactile-press -ml-2 inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-white/85 sm:hidden"
        >
          <ChevronDown className="h-6 w-6" />
        </button>
        <div className="min-w-0 flex-1">
          {contextLabel && (
            <>
              <div className="text-[12px] text-white/60">Playing from</div>
              <div className="truncate text-sm font-semibold text-white">{contextLabel}</div>
            </>
          )}
        </div>
        {/* The player bar renders Listen Along, queue and devices here */}
        <div ref={topActionsRef} className="flex shrink-0 items-center gap-1 sm:gap-1.5" />
      </header>

      {/* Cover + track info (centered when lyrics are hidden; 2-column studio split when shown) */}
      <main className="relative z-10 flex min-h-0 flex-1 overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          {track ? (
            showLyricsPane ? (
              <motion.div
                key="lyrics-split"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                className="flex h-full min-h-0 w-full flex-col gap-3 px-4 pt-2 pb-40 sm:px-8 sm:pb-28 md:flex-row md:items-center md:justify-center md:gap-12 md:px-10 md:pt-4 lg:gap-16 lg:px-16 xl:gap-20 xl:px-24"
              >
                {/* Compact track header on narrow screens when lyrics take the canvas */}
                <div className="flex shrink-0 items-center gap-3 px-2 pt-1 md:hidden">
                  <CoverArt
                    src={track.cover_url}
                    alt={track.name}
                    size="sm"
                    className="h-11 w-11 shrink-0 rounded-[8px] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
                  />
                  <div className="min-w-0 flex-1 text-left">
                    <h2 className="truncate text-base font-bold tracking-tight text-white">
                      {track.name}
                    </h2>
                    <p className="truncate text-xs text-white/65">{track.all_artists}</p>
                  </div>
                </div>

                {/* Left column (md+): cover art + track metadata sized to match cover width */}
                <div className="hidden shrink-0 flex-col items-start text-left md:flex md:w-[min(34vw,44vh,400px)] lg:w-[min(34vw,46vh,420px)]">
                  <div className="w-full">
                    <CoverArt
                      src={track.cover_url}
                      alt={track.name}
                      size="fluid"
                      className="rounded-[14px] shadow-[0_30px_80px_rgba(0,0,0,0.6)]"
                    />
                  </div>

                  <motion.div
                    key={track.uri}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
                    className="mt-6 w-full"
                  >
                    <h2 className="line-clamp-2 text-2xl leading-tight font-bold tracking-tight break-words lg:text-3xl xl:text-4xl">
                      {track.name}
                    </h2>
                    <p className="mt-1.5 line-clamp-1 text-base text-white/70 lg:text-lg">
                      {track.all_artists}
                    </p>

                    {listenAlong.active && listenAlong.target && (
                      <div
                        className={cn(
                          'mt-3.5 inline-flex max-w-full items-center gap-2 rounded-full bg-black/45 py-1 pr-3 pl-1 text-[13px] text-white/80',
                          hostChipClass,
                        )}
                      >
                        <UserAvatar
                          name={listenAlong.target.user_name}
                          imageUrl={hostAvatarUrl}
                          size="xs"
                          isLive={listenAlong.target.playing}
                          ringColor={hostPalette.accent}
                        />
                        <Headphones
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: hostPalette.accent }}
                        />
                        <span className="truncate">
                          Listening along with{' '}
                          <span className="font-semibold text-white">
                            {listenAlong.target.user_name}
                          </span>
                        </span>
                      </div>
                    )}
                  </motion.div>
                </div>

                {/* Right column: full-height synced / unsynced lyrics */}
                <section
                  aria-label="Song lyrics"
                  className="flex h-full min-h-0 w-full max-w-[740px] flex-1 flex-col"
                >
                  <FullscreenLyricsPane
                    lyrics={lyrics}
                    loading={lyricsLoading}
                    error={lyricsError}
                    onRetry={retryLyrics}
                    isActivelyPlaying={isActivelyPlaying}
                    isBuffering={player.isBuffering}
                    canSeek={canSeek}
                    onSeek={handleSeekLyric}
                    palette={palette}
                  />
                </section>
              </motion.div>
            ) : (
              <motion.div
                key="cover-solo"
                initial={{ opacity: 0, scale: 0.985 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.985 }}
                transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-6 px-4 pt-4 pb-44 text-center sm:gap-8 sm:px-8 sm:pb-32 short:flex-row short:pt-0 short:pb-24 short:text-left"
              >
                <div className="w-[min(84vw,48vh,600px)] shrink short:shrink-0">
                  <CoverArt
                    src={track.cover_url}
                    alt={track.name}
                    size="fluid"
                    className="rounded-[14px] shadow-[0_30px_80px_rgba(0,0,0,0.6)]"
                  />
                </div>

                <motion.div
                  key={track.uri}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
                  className="flex w-full max-w-[min(92vw,900px)] flex-col items-center short:w-auto short:min-w-0 short:items-start"
                >
                  <h2 className="line-clamp-2 text-2xl leading-tight font-bold tracking-tight break-words sm:text-4xl lg:text-5xl">
                    {track.name}
                  </h2>
                  <p className="mt-2 line-clamp-1 text-base text-white/70 sm:text-lg lg:text-xl">
                    {track.all_artists}
                  </p>

                  {listenAlong.active && listenAlong.target && (
                    <div
                      className={cn(
                        'mt-3 inline-flex max-w-full items-center gap-2 rounded-full bg-black/45 py-1 pr-3 pl-1 text-[13px] text-white/80',
                        hostChipClass,
                      )}
                    >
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
                </motion.div>
              </motion.div>
            )
          ) : (
            <motion.div
              key="idle"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
              className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-6 px-4 pt-4 pb-44 text-center sm:gap-8 sm:px-8 sm:pb-32"
            >
              <div className="flex aspect-square w-[min(50vw,28vh)] items-center justify-center rounded-[14px] bg-white/[0.04] ring-1 ring-inset ring-white/[0.08]">
                <Disc3 className="h-10 w-10 text-[var(--ink-muted)]" />
              </div>
              <div>
                <h2 className="text-2xl font-bold tracking-tight sm:text-4xl">Nothing playing</h2>
                <p className="mt-2 text-sm text-white/60 sm:text-base">{idleHint}</p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Thin progress line that stays when the controls fade out */}
      {track && (
        <FullscreenProgressLine chromeVisible={chromeVisible} accentColor={palette.accent} />
      )}
    </motion.div>
  );
}
