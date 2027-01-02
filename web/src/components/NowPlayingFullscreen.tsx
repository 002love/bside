import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { ChevronDown, Disc3, Headphones } from 'lucide-react';
import { CoverBackdrop, type BackdropHandle } from '@/components/lyrics/CoverBackdrop';
import { LeaveInPlace } from '@/components/lyrics/LeaveInPlace';
import { LiveLyricsView, LiveRecordLyrics } from '@/components/lyrics/LiveLyrics';
import { MoodStage } from '@/components/lyrics/MoodStage';
import { useLibraryNav } from '@/components/library/LibraryNav';
import type { NowPlayingSidePlace } from '@/components/side/NowPlayingSide';
import { canOpenContext } from '@/components/side/playsFrom';
import { ArtistLinks, SongTitleLink, ThingLink } from '@/components/side/ThingLink';
import { SongCover } from '@/components/SongCover';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { EASE_OUT_EXPO } from '@/components/ui/motion';
import {
  useListenAlongState,
  usePlayerProgress,
  usePlayerState,
} from '@/headless';
import { useLyrics } from '@/hooks/useLyrics';
import { useMoodPart, useMoodStage } from '@/hooks/useMoodStage';
import { useRecentActivity } from '@/hooks/useRecentActivity';
import { useRecordFace } from '@/hooks/useRecordFace';
import { useSoloist } from '@/hooks/useSoloist';
import { useWakeLock } from '@/hooks/useWakeLock';
import { useCoverAccent } from '@/lib/extractColor';
import { getLyricsPrefs, stepSize, updateLyricsPrefs, useLyricsPrefs } from '@/lib/lyricsPrefs';
import {
  getContextLabel,
  isLyricsHotkey,
  isTextOnlyHotkey,
  isTypingTarget,
  textSizeStep,
} from '@/lib/nowPlaying';
import { whatIsOnTop } from '@/lib/onTop';
import { builtInPlayerActionLabel, builtInPlayerHint, canOfferBuiltInPlayer } from '@/lib/soloistApi';
import { cn } from '@/lib/utils';
import type { AccountProfile, AvatarMap } from '@/types/api';

/** How long the pointer/keyboard must be still before the controls fade out. */
const CHROME_IDLE_MS = 3_000;

type Arrangement = 'cover' | 'split' | 'text';

/** The cover is one and the same wherever it goes: in the middle, aside, or small in the corner. */
const COVER_LAYOUT_ID = 'now-playing-cover';
const COVER_MOVE = { duration: 0.45, ease: EASE_OUT_EXPO };

const STAGE_CLASS: Record<Arrangement, string> = {
  cover: 'items-center justify-center px-4 pt-4 pb-44 sm:px-8 sm:pb-32 short:pt-0 short:pb-24',
  split:
    'flex-col gap-3 px-4 pt-2 pb-40 sm:px-8 sm:pb-28 md:flex-row md:items-center md:justify-center md:gap-[4vw] md:pr-[4vw] md:pl-[6vw] md:pt-4 short:pt-0 short:pb-24 md:short:pl-8',
  text: '',
};

export interface NowPlayingFullscreenProps {
  open: boolean;
  onClose: () => void;
  avatarMap: AvatarMap;
  /** You, for the label of the record. */
  profile?: AccountProfile | null;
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
  /** Where the queue is (`NowPlayingSide`), if it is open. The cover makes room for it. */
  side?: NowPlayingSidePlace | null;
  /** False for those who may not seek in a Jam. */
  canMove?: boolean;
  /** Opens Settings directly on the built-in Player tab. */
  onOpenPlayerSettings?: () => void;
}

/**
 * Fullscreen "now playing" view. It covers the app (z-45) but stays under popovers and
 * tooltips (z-50); the regular player bar is raised above it to provide all the controls.
 * With lyrics on, the cover moves aside for them, or leaves them the whole screen.
 */
export const NowPlayingFullscreen = memo(function NowPlayingFullscreen({
  open,
  onClose,
  avatarMap,
  profile,
  onChromeVisibleChange,
  topActionsRef,
  keepChrome,
  lyricsOpen = false,
  onToggleLyrics,
  side,
  canMove,
  onOpenPlayerSettings,
}: NowPlayingFullscreenProps) {
  return (
    <AnimatePresence>
      {open && (
        <MoodStage key="now-playing" layoutKey={`${side ?? ''}:${lyricsOpen}`}>
          <NowPlayingView
            onClose={onClose}
            avatarMap={avatarMap}
            profile={profile}
            onChromeVisibleChange={onChromeVisibleChange}
            topActionsRef={topActionsRef}
            keepChrome={keepChrome}
            lyricsOpen={lyricsOpen}
            onToggleLyrics={onToggleLyrics}
            side={side}
            canMove={canMove}
            onOpenPlayerSettings={onOpenPlayerSettings}
          />
        </MoodStage>
      )}
    </AnimatePresence>
  );
});

const FullscreenProgressLine = memo(function FullscreenProgressLine({
  accentColor,
}: {
  accentColor: string;
}) {
  const { progress } = usePlayerProgress();
  return (
    <div
      aria-hidden="true"
      className="absolute inset-x-0 bottom-0 z-10 h-[3px] overflow-hidden bg-white/[0.08] opacity-0 transition-opacity duration-500 group-data-[chrome-hidden]/fullscreen:opacity-100"
    >
      <div
        className="h-full w-full origin-left transition-[background-color] duration-700"
        style={{ transform: `scaleX(${progress})`, backgroundColor: accentColor }}
      />
    </div>
  );
});

function ActiveChromeMonitor({
  containerRef,
  onChromeVisibleChange,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  onChromeVisibleChange?: (visible: boolean) => void;
}) {
  const recentlyActive = useRecentActivity(CHROME_IDLE_MS);
  useEffect(() => {
    const el = containerRef.current;
    if (el) {
      if (recentlyActive) delete el.dataset.chromeHidden;
      else el.dataset.chromeHidden = 'true';
    }
    onChromeVisibleChange?.(recentlyActive);
  }, [recentlyActive, containerRef, onChromeVisibleChange]);
  return null;
}

/**
 * Isolates pointer/keyboard idle activity from `NowPlayingView` so chrome fade transitions
 * toggle `data-chrome-hidden` on the root container without re-rendering the entire fullscreen tree.
 */
const ChromeActivityWatcher = memo(function ChromeActivityWatcher({
  containerRef,
  enabled,
  onChromeVisibleChange,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  onChromeVisibleChange?: (visible: boolean) => void;
}) {
  useEffect(() => {
    if (!enabled) {
      const el = containerRef.current;
      if (el) delete el.dataset.chromeHidden;
      onChromeVisibleChange?.(true);
    }
  }, [enabled, containerRef, onChromeVisibleChange]);

  // Leaving the view must never leave the player bar hidden.
  useEffect(() => () => onChromeVisibleChange?.(true), [onChromeVisibleChange]);

  if (!enabled) return null;
  return (
    <ActiveChromeMonitor
      containerRef={containerRef}
      onChromeVisibleChange={onChromeVisibleChange}
    />
  );
});

/** Direct child of `AnimatePresence` that pins its box in place while exiting without `<style>` injection. */
function LeavingCover({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const isPresent = useIsPresent();
  return (
    <LeaveInPlace isLeaving={!isPresent} elRef={ref} keepHeight>
      <motion.div
        ref={ref}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
        className={className}
      >
        {children}
      </motion.div>
    </LeaveInPlace>
  );
}

/** Direct child of `AnimatePresence` that pins the exiting lyrics pane in place without `popLayout` style injection. */
function LeavingLyricsSection({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const isPresent = useIsPresent();
  return (
    <LeaveInPlace isLeaving={!isPresent} elRef={ref} keepHeight>
      <motion.section
        ref={ref}
        aria-label="Song lyrics"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.35, delay: 0.2 } }}
        exit={{ opacity: 0, transition: { duration: 0.12 } }}
        className={className}
      >
        {children}
      </motion.section>
    </LeaveInPlace>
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

/**
 * Touch screens have no idle pointer to hide the controls from, so they stay put there.
 * Keyed on a coarse (finger) pointer rather than `hover: none`, which some desktop webviews
 * report even with a mouse.
 */
function shouldAutoHide(): boolean {
  return typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches;
}

/** Whatever Esc puts away before this view. */
const BEFORE_VIEW = '.bside-popover, .now-side, [role="menu"], [role="dialog"]:not(.lyrics-fullscreen)';

function NowPlayingView({
  onClose,
  avatarMap,
  profile = null,
  onChromeVisibleChange,
  topActionsRef,
  keepChrome = false,
  lyricsOpen = false,
  onToggleLyrics,
  side = null,
  canMove = true,
  onOpenPlayerSettings,
}: Omit<NowPlayingFullscreenProps, 'open'>) {
  const player = usePlayerState();
  const listenAlong = useListenAlongState();
  const soloist = useSoloist();
  const offerBuiltInPlayer = canOfferBuiltInPlayer(soloist.status) && Boolean(onOpenPlayerSettings);

  const { track, activeDevice, seek } = player;
  const palette = useCoverAccent(track?.cover_url, track?.uri || track?.name);
  const hostPalette = useCoverAccent(
    listenAlong.target?.cover_url,
    listenAlong.target?.track_uri || listenAlong.target?.user_uri,
  );
  const contextLabel = getContextLabel(player.context);
  /** The cover goes to the corner, as it does for the words alone. */
  const isStageTaken = side === 'instead';
  const showLyricsPane = Boolean(track && lyricsOpen && !isStageTaken);
  const {
    lyrics,
    loading: lyricsLoading,
    error: lyricsError,
    retry: retryLyrics,
  } = useLyrics(track, showLyricsPane, player.queueNext[0]);
  const { layout, look } = useLyricsPrefs();
  const arrangement: Arrangement =
    isStageTaken || (showLyricsPane && layout === 'text')
      ? 'text'
      : showLyricsPane
        ? 'split'
        : 'cover';
  /** The cover glides to its place whenever this changes. */
  const place = `${arrangement}${side === 'beside' ? ' beside' : ''}`;
  const isSplit = arrangement === 'split';
  const isRecord = showLyricsPane && look === 'record';
  const canSeek = Boolean(
    canMove && track && player.durationMs > 0 && player.restrictions.can_seek,
  );
  const handleSeekLyric = useCallback(
    (ms: number) => {
      void seek(ms);
    },
    [seek],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<BackdropHandle>(null);
  const breathe = useCallback(() => backdropRef.current?.breathe(), []);
  const [autoHide] = useState(shouldAutoHide);
  const { openTrackMenu, contextMenu, isOpen: menuOpen } = useTrackContextMenu();
  const isActivelyPlaying = player.isPlaying && !player.isPaused;
  useWakeLock(isActivelyPlaying);
  // Keep the controls up while paused, a popover or context menu is open; hide them during playback when idle.
  const canAutoHideChrome = autoHide && isActivelyPlaying && !keepChrome && !menuOpen;

  const close = useCallback(() => onClose(), [onClose]);
  const { open } = useLibraryNav();
  /** The page is under this view. */
  const openThing = useCallback(
    (uri: string) => {
      close();
      open(uri);
    },
    [close, open],
  );
  const handleTrackContextMenu = useCallback(
    (event: MouseEvent) => {
      if (!track) return;
      openTrackMenu(event, {
        trackUri: track.uri,
        trackName: track.name,
        artistNames: track.all_artists,
        coverUrl: track.cover_url,
        spotifyUrl: track.spotify_url,
        artists: track.artists,
        album: track.album,
        contextUri: player.context?.uri,
        contextType: player.context?.context_type,
        contextLabel,
        onSelectPlaylist: openThing,
      });
    },
    [
      track,
      openTrackMenu,
      player.context?.uri,
      player.context?.context_type,
      contextLabel,
      openThing,
    ],
  );
  useDocumentFullscreen(close);

  // Focus the view itself (not a button) so Space keeps toggling playback.
  useEffect(() => {
    containerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // An open popover (devices, text…) or a question takes this Esc for itself. Listening in the capture
        // phase lets us see the popover before its own handler closes and unmounts it.
        if (document.querySelector(BEFORE_VIEW)) return;
        event.preventDefault();
        close();
        return;
      }
      if (isTypingTarget(event.target)) return;
      const sizeStep = lyricsOpen ? textSizeStep(event) : null;
      if (sizeStep) {
        event.preventDefault();
        updateLyricsPrefs({ size: stepSize(getLyricsPrefs().size, sizeStep) });
        return;
      }
      if (!onToggleLyrics || whatIsOnTop()) return;
      if (isLyricsHotkey(event)) {
        event.preventDefault();
        onToggleLyrics();
      } else if (isTextOnlyHotkey(event)) {
        event.preventDefault();
        const isTextOnly = lyricsOpen && getLyricsPrefs().layout === 'text';
        updateLyricsPrefs({ layout: isTextOnly ? 'cover' : 'text' });
        if (!lyricsOpen) onToggleLyrics();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [close, lyricsOpen, onToggleLyrics]);

  const hostAvatarUrl = listenAlong.target
    ? listenAlong.target.user_image_url ??
      lookupAvatar(avatarMap, listenAlong.target.user_uri, listenAlong.target.user_name)
    : null;

  const face = useRecordFace(profile, avatarMap);
  const stage = useMoodStage();
  const coverPart = useMoodPart('cover');
  const recordSong = useMemo(
    () =>
      track
        ? {
            uri: track.uri,
            name: track.name,
            artists: track.all_artists,
            coverUrl: track.cover_url,
          }
        : null,
    [track],
  );
  const view = {
    lyrics,
    loading: lyricsLoading,
    error: lyricsError,
    onRetry: retryLyrics,
    durationMs: player.durationMs,
    isActivelyPlaying,
    isBuffering: player.isBuffering,
    canSeek,
    onSeek: handleSeekLyric,
    onLine: breathe,
  };

  const idleHint = activeDevice
    ? `Ready on ${activeDevice.name}`
    : player.devices.length > 0
      ? 'Pick a device from the player to start'
      : offerBuiltInPlayer
        ? soloist.status?.phase === 'error' ? 'The built-in player stopped.'
          : soloist.status?.pairing_mode === 'manual' ? 'Finish signing in to play here.'
          : 'Play right inside bside, or open Spotify on another device'
        : builtInPlayerHint(soloist.status) ?? 'Open Spotify on any device';

  // While the controls show, the bar's strip already says who you listen along with.
  const hostChipClass =
    'opacity-0 transition-opacity duration-500 group-data-[chrome-hidden]/fullscreen:opacity-100';

  const hostChip = listenAlong.active && listenAlong.target && (
    <div
      className={cn(
        'mt-3 inline-flex max-w-full items-center gap-2 rounded-full bg-black/45 py-1 pr-3 pl-1 text-[13px] text-white/80',
        isSplit && 'max-md:hidden',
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
  );

  const chromeClass =
    'opacity-100 transition-opacity duration-500 group-data-[chrome-hidden]/fullscreen:pointer-events-none group-data-[chrome-hidden]/fullscreen:opacity-0';

  return (
    <motion.div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Now playing"
      data-side={side === 'beside' || undefined}
      tabIndex={-1}
      initial={{ opacity: 0, scale: 1.02 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.16, ease: 'easeOut' } }}
      transition={{ duration: 0.28, ease: EASE_OUT_EXPO }}
      onAnimationComplete={() => stage?.invalidateLayout()}
      className="group/fullscreen lyrics-fullscreen edge-x edge-b fixed inset-0 z-[45] flex flex-col overflow-hidden bg-[#09090b] text-white outline-none select-none data-[chrome-hidden]:cursor-none"
    >
      <ChromeActivityWatcher
        containerRef={containerRef}
        enabled={canAutoHideChrome}
        onChromeVisibleChange={onChromeVisibleChange}
      />
      <CoverBackdrop
        ref={backdropRef}
        songUri={track?.uri}
        coverUrl={track?.cover_url}
        palette={palette}
        isMoving={isActivelyPlaying}
      />

      <AnimatePresence>
        {recordSong && isRecord && (
          <motion.section
            key="record"
            aria-label="Song lyrics"
            animate={{ opacity: 1, transition: { duration: 0.16 } }}
            exit={{ opacity: 0, transition: { duration: 0.16 } }}
            className="absolute inset-0 [--lyrics-clear:env(safe-area-inset-left)]"
          >
            <LiveRecordLyrics
              {...view}
              song={recordSong}
              face={face}
              color={palette.accent}
              isTextOnly={arrangement === 'text'}
              place={place}
              sleeveLayoutId={COVER_LAYOUT_ID}
              onSongContextMenu={handleTrackContextMenu}
            >
              {hostChip}
            </LiveRecordLyrics>
          </motion.section>
        )}
      </AnimatePresence>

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
        {track && arrangement === 'text' ? (
          // The only place left that says what plays.
          <div className="flex min-w-0 flex-1 items-center max-sm:hidden">
            <div
              onContextMenu={handleTrackContextMenu}
              className="flex min-w-0 max-w-full items-center gap-3"
            >
              <motion.div
                layoutId={COVER_LAYOUT_ID}
                transition={COVER_MOVE}
                // As a style, so that the corners keep their size while the cover changes its own.
                style={{ borderRadius: 4 }}
                className="w-11 shrink-0 overflow-hidden"
              >
                <SongCover
                  uri={track.uri}
                  src={track.cover_url}
                  alt=""
                  isSpeaking={isActivelyPlaying}
                  className="rounded-none"
                />
              </motion.div>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-white">
                  <SongTitleLink track={track} onOpen={openThing} />
                </div>
                <div className="truncate text-[13px] text-white/65">
                  <ArtistLinks track={track} onOpen={openThing} />
                </div>
              </div>
            </div>
          </div>
        ) : (
          // The buttons leave no room for this on a phone, and the song is named below them.
          <div className={cn('min-w-0 flex-1', isSplit && 'max-sm:hidden')}>
            {contextLabel && (
              <>
                <div className="text-[12px] text-white/60">Playing from</div>
                <div className="truncate text-sm font-semibold text-white">
                  <ThingLink
                    uri={canOpenContext(player.context) ? player.context?.uri : null}
                    known={{ name: contextLabel, imageUrl: player.context?.image_url }}
                    onOpen={openThing}
                  >
                    {contextLabel}
                  </ThingLink>
                </div>
              </>
            )}
          </div>
        )}
        {/* The player bar renders Listen Along, queue and devices here */}
        <div ref={topActionsRef} className="flex shrink-0 items-center gap-1 sm:gap-1.5" />
      </header>
      {track && arrangement === 'text' && (
        <p
          onContextMenu={handleTrackContextMenu}
          className={cn(
            'relative z-10 truncate pt-1 text-sm text-white/65 sm:hidden',
            // In line with what is below it.
            isStageTaken ? 'px-4' : 'px-6',
          )}
        >
          <span className="font-semibold text-white">
            <SongTitleLink track={track} onOpen={openThing} />
          </span>{' '}
          <ArtistLinks track={track} onOpen={openThing} />
        </p>
      )}

      {/* Cover and track, alone in the middle or next to the lyrics, or only the lyrics */}
      <main
        className={cn(
          'relative z-10 flex min-h-0 flex-1 overflow-hidden',
          // The record has the whole screen, and the wheel over it is for its text.
          track && isRecord && 'pointer-events-none',
        )}
      >
        <AnimatePresence mode="wait" initial={false}>
          {track && isRecord ? null : track ? (
            <motion.div
              key="playing"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
              className={cn('relative flex h-full min-h-0 w-full', STAGE_CLASS[arrangement])}
            >
              <AnimatePresence initial={false}>
                {arrangement !== 'text' && (
                  <LeavingCover
                    key="cover"
                    className={
                      isSplit
                        ? 'flex shrink-0 gap-3 px-2 pt-1 text-left max-md:items-center md:w-[min(calc(var(--stage-w,100vw)*0.32),54vh)] md:flex-col md:gap-[2.6vh] md:p-0 md:short:w-[34vh] md:short:gap-2'
                        : 'flex w-full flex-col items-center gap-6 text-center sm:gap-8 short:flex-row short:justify-center short:text-left'
                    }
                  >
                    {/* The same cover in both places, so it moves there instead of coming back */}
                    <div
                      ref={coverPart}
                      onContextMenu={handleTrackContextMenu}
                      className={
                        isSplit
                          ? 'w-11 shrink-0 md:w-full'
                          : 'w-[min(84vw,50vh)] shrink short:shrink-0'
                      }
                    >
                      <motion.div
                        layoutId={COVER_LAYOUT_ID}
                        layoutDependency={place}
                        transition={COVER_MOVE}
                        style={{ borderRadius: 4 }}
                        className="overflow-hidden shadow-[0_24px_70px_rgba(0,0,0,0.45)]"
                      >
                        <SongCover
                          uri={track.uri}
                          src={track.cover_url}
                          alt={track.name}
                          isSpeaking={isActivelyPlaying}
                          className="rounded-none"
                        />
                      </motion.div>
                    </div>

                    <motion.div
                      key={track.uri}
                      layout="position"
                      layoutDependency={place}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.24, ease: EASE_OUT_EXPO, layout: COVER_MOVE }}
                      // Above the cover, whose shadow would otherwise lie on the first row.
                      className={cn(
                        'relative z-[1]',
                        isSplit
                          ? 'min-w-0 flex-1 md:w-full md:flex-none'
                          : 'flex w-full max-w-[min(92vw,68vh+30vw)] flex-col items-center short:w-auto short:min-w-0 short:items-start',
                      )}
                    >
                      <h2
                        onContextMenu={handleTrackContextMenu}
                        className={cn(
                          'font-bold tracking-tight',
                          isSplit
                            ? 'text-base max-md:truncate md:line-clamp-2 md:text-[max(22px,min(2.3vw,3.7vh))] md:leading-[1.12] md:break-words'
                            : 'line-clamp-2 text-2xl leading-tight break-words sm:text-[max(34px,min(3.4vw,5.4vh))]',
                        )}
                      >
                        <SongTitleLink track={track} onOpen={openThing} />
                      </h2>
                      <p
                        onContextMenu={handleTrackContextMenu}
                        className={cn(
                          'line-clamp-1 text-white/70',
                          isSplit
                            ? 'text-[13px] md:mt-[0.35em] md:text-[max(15px,min(1.3vw,2.1vh))]'
                            : 'mt-2 text-base sm:text-[max(18px,min(1.5vw,2.4vh))]',
                        )}
                      >
                        <ArtistLinks track={track} onOpen={openThing} />
                      </p>

                      {hostChip}
                    </motion.div>
                  </LeavingCover>
                )}

                {showLyricsPane && (
                  <LeavingLyricsSection
                    // Another size of text, so it does not move there but comes anew.
                    key={place}
                    className={cn(
                      'flex min-h-0 min-w-0 flex-col',
                      // Outside the row, so that the cover leaving it does not change the size of the
                      // text for a moment, which would let it jump.
                      isSplit
                        ? 'h-full w-full flex-1'
                        : 'absolute inset-0 px-4 pt-2 pb-40 sm:px-8 sm:pb-24 lg:px-16 short:pt-0',
                    )}
                  >
                    <LiveLyricsView {...view} room={isSplit ? 'beside' : 'screen'} />
                  </LeavingLyricsSection>
                )}
              </AnimatePresence>
            </motion.div>
          ) : isStageTaken ? null : (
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
                {!activeDevice &&
                  player.devices.length === 0 &&
                  offerBuiltInPlayer &&
                  onOpenPlayerSettings &&
                  soloist.status && (
                    <button
                      type="button"
                      onClick={onOpenPlayerSettings}
                      className="tactile-press mt-5 inline-flex h-10 cursor-pointer items-center gap-2 rounded-full bg-white/12 px-5 text-sm font-medium text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                    >
                      {builtInPlayerActionLabel(soloist.status)}
                    </button>
                  )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Thin progress line that stays when the controls fade out */}
      {track && <FullscreenProgressLine accentColor={palette.accent} />}
      {contextMenu}
    </motion.div>
  );
}
