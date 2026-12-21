import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Loader2, LocateFixed, MicVocal, Music2, RotateCcw } from 'lucide-react';
import { EASE_OUT_EXPO, EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import type { AccentPalette } from '@/lib/extractColor';
import {
  findActiveLyricIndex,
  formatLyricsCredit,
  isInstrumentalLine,
} from '@/lib/lyrics';
import { cn } from '@/lib/utils';
import type { TrackLyrics } from '@/types/player';

const ACTIVE_TICK_MS = 60;
const PROGRAMMATIC_SCROLL_SMOOTH_MS = 1400;
const PROGRAMMATIC_SCROLL_INSTANT_MS = 240;
const ACTIVE_SCROLL_RATIO = 0.36;

function offsetTopWithin(el: HTMLElement, ancestor: HTMLElement): number {
  let top = 0;
  let current: HTMLElement | null = el;
  while (current && current !== ancestor) {
    top += current.offsetTop;
    current = current.offsetParent as HTMLElement | null;
  }
  return top;
}

export interface LyricsViewProps {
  lyrics: TrackLyrics | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  positionMs: number;
  isActivelyPlaying: boolean;
  isBuffering: boolean;
  canSeek: boolean;
  onSeek: (positionMs: number) => void;
  palette: AccentPalette;
}

/**
 * Full-height synced & unsynced lyrics sheet designed to sit directly on the fullscreen
 * backdrop beside the album cover.
 */
export function LyricsView({
  lyrics,
  loading,
  error,
  onRetry,
  positionMs,
  isActivelyPlaying,
  isBuffering,
  canSeek,
  onSeek,
  palette,
}: LyricsViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<Map<number, HTMLElement>>(new Map());
  const programmaticScrollRef = useRef({ active: false, expiresAt: 0 });
  const lastScrolledTrackRef = useRef<string | null>(null);

  const isSynced = lyrics?.sync_type === 'synced';
  const trackUri = lyrics?.track_uri ?? null;
  const lines = useMemo(() => lyrics?.lines ?? [], [lyrics]);
  const credit = useMemo(() => formatLyricsCredit(lyrics), [lyrics]);

  // Anchor player position in an effect so the 60ms tick interpolates smoothly between 250ms polls.
  const anchorRef = useRef({ baseMs: positionMs, anchoredAt: 0 });
  useEffect(() => {
    anchorRef.current = { baseMs: positionMs, anchoredAt: performance.now() };
  }, [positionMs]);

  const baseActiveIndex = useMemo(
    () => (isSynced ? findActiveLyricIndex(lines, positionMs) : -1),
    [isSynced, lines, positionMs],
  );
  const [tickActive, setTickActive] = useState<{
    trackUri: string | null;
    baseMs: number;
    index: number;
  } | null>(null);

  const activeIndex =
    isSynced &&
    tickActive &&
    tickActive.trackUri === trackUri &&
    tickActive.baseMs === positionMs
      ? tickActive.index
      : baseActiveIndex;

  // Scoped to the current track URI so switching tracks automatically clears manual scroll lock.
  const [manualScrollTrackUri, setManualScrollTrackUri] = useState<string | null>(null);
  const userScrolled = Boolean(isSynced && trackUri && manualScrollTrackUri === trackUri);

  // Mirror latest values in refs for the ResizeObserver without re-subscribing on every line tick.
  const activeIndexRef = useRef(activeIndex);
  const userScrolledRef = useRef(userScrolled);
  const isSyncedRef = useRef(isSynced);
  useEffect(() => {
    activeIndexRef.current = activeIndex;
    userScrolledRef.current = userScrolled;
    isSyncedRef.current = isSynced;
  }, [activeIndex, userScrolled, isSynced]);

  // High-frequency interpolation while actively playing; only updates state when the line changes.
  useEffect(() => {
    if (!isSynced || !isActivelyPlaying || isBuffering || lines.length === 0) {
      return;
    }
    const timer = window.setInterval(() => {
      const anchor = anchorRef.current;
      if (anchor.anchoredAt <= 0) return;
      const elapsed = Math.max(0, performance.now() - anchor.anchoredAt);
      const interpolated = anchor.baseMs + elapsed;
      const next = findActiveLyricIndex(lines, interpolated);
      setTickActive((prev) =>
        prev &&
        prev.trackUri === trackUri &&
        prev.baseMs === anchor.baseMs &&
        prev.index === next
          ? prev
          : { trackUri, baseMs: anchor.baseMs, index: next },
      );
    }, ACTIVE_TICK_MS);
    return () => window.clearInterval(timer);
  }, [isSynced, isActivelyPlaying, isBuffering, lines, trackUri]);

  const scrollLineIntoFocus = useCallback(
    (index: number, behavior: ScrollBehavior): boolean => {
      const container = scrollRef.current;
      if (!container) return false;

      const windowMs =
        behavior === 'smooth' ? PROGRAMMATIC_SCROLL_SMOOTH_MS : PROGRAMMATIC_SCROLL_INSTANT_MS;

      if (index < 0) {
        programmaticScrollRef.current = {
          active: true,
          expiresAt: performance.now() + windowMs,
        };
        container.scrollTo({ top: 0, behavior });
        return true;
      }

      const lineEl = lineRefs.current.get(index);
      if (!lineEl) return false;

      const lineTop = offsetTopWithin(lineEl, container);
      const targetTop = Math.max(
        0,
        lineTop - container.clientHeight * ACTIVE_SCROLL_RATIO + lineEl.offsetHeight / 2,
      );
      programmaticScrollRef.current = {
        active: true,
        expiresAt: performance.now() + windowMs,
      };
      container.scrollTo({ top: targetTop, behavior });
      return true;
    },
    [],
  );

  // Immediately focus the current line before paint when opening or switching tracks,
  // and smoothly follow subsequent line changes unless the user scrolled away manually.
  useLayoutEffect(() => {
    if (loading || error || !trackUri || !lyrics || lyrics.sync_type === 'none' || lyrics.sync_type === 'instrumental') {
      lastScrolledTrackRef.current = null;
      return;
    }
    if (!isSynced) {
      if (lastScrolledTrackRef.current !== trackUri && scrollRef.current) {
        lastScrolledTrackRef.current = trackUri;
        scrollRef.current.scrollTo({ top: 0, behavior: 'auto' });
      }
      return;
    }
    if (userScrolled) return;

    const isTrackFirstScroll = lastScrolledTrackRef.current !== trackUri;
    const scrolled = scrollLineIntoFocus(activeIndex, isTrackFirstScroll ? 'auto' : 'smooth');
    if (scrolled) {
      lastScrolledTrackRef.current = trackUri;
    }
  }, [activeIndex, error, isSynced, loading, lyrics, trackUri, userScrolled, scrollLineIntoFocus]);

  // Clear programmatic scroll guard as soon as smooth scrolling finishes, and keep the
  // active line centered if viewport size changes (e.g. entering browser fullscreen).
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const handleScrollEnd = () => {
      programmaticScrollRef.current.active = false;
    };
    container.addEventListener('scrollend', handleScrollEnd);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      let lastHeight = container.clientHeight;
      observer = new ResizeObserver(() => {
        const nextHeight = container.clientHeight;
        if (nextHeight === lastHeight) return;
        lastHeight = nextHeight;
        if (isSyncedRef.current && !userScrolledRef.current) {
          scrollLineIntoFocus(activeIndexRef.current, 'auto');
        }
      });
      observer.observe(container);
    }

    return () => {
      container.removeEventListener('scrollend', handleScrollEnd);
      observer?.disconnect();
    };
  }, [trackUri, isSynced, loading, scrollLineIntoFocus]);

  const handleManualScrollIntent = useCallback(() => {
    if (!isSynced || !trackUri) return;
    const container = scrollRef.current;
    if (container && container.scrollHeight <= container.clientHeight + 2) return;
    programmaticScrollRef.current.active = false;
    setManualScrollTrackUri(trackUri);
  }, [isSynced, trackUri]);

  const handleScroll = useCallback(() => {
    if (!isSynced || !trackUri) return;
    const prog = programmaticScrollRef.current;
    if (prog.active) {
      if (performance.now() < prog.expiresAt) return;
      prog.active = false;
    }
    setManualScrollTrackUri(trackUri);
  }, [isSynced, trackUri]);

  const handleResync = useCallback(() => {
    setManualScrollTrackUri(null);
  }, []);

  const handleLineClick = useCallback(
    (startTimeMs: number | null) => {
      if (!canSeek || startTimeMs == null) return;
      setManualScrollTrackUri(null);
      onSeek(startTimeMs);
    },
    [canSeek, onSeek],
  );

  if (loading) {
    return (
      <motion.div
        key="lyrics-loading"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
        className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 text-center"
      >
        <Loader2 className="h-5 w-5 animate-spin text-white/60" />
        <p className="text-sm text-white/55">Finding lyrics…</p>
      </motion.div>
    );
  }

  if (error) {
    return (
      <motion.div
        key="lyrics-error"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
        className="flex h-full min-h-[240px] flex-col items-center justify-center gap-4 px-6 text-center"
      >
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.06] ring-1 ring-inset ring-white/[0.1]">
          <MicVocal className="h-5 w-5 text-white/60" />
        </div>
        <div className="max-w-sm space-y-1">
          <p className="text-base font-semibold text-white">Couldn’t load lyrics</p>
          <p className="text-sm text-white/55">{error}</p>
        </div>
        <button
          type="button"
          onClick={onRetry}
          className="tactile-press inline-flex cursor-pointer items-center gap-2 rounded-full bg-[var(--surface-raised)] px-4 py-2 text-xs font-medium text-white ring-1 ring-inset ring-[var(--hairline-strong)] transition-colors hover:bg-[var(--surface-raised-hover)]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Try again
        </button>
      </motion.div>
    );
  }

  if (!lyrics || lyrics.sync_type === 'none') {
    return (
      <motion.div
        key="lyrics-none"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
        className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.06] ring-1 ring-inset ring-white/[0.1]">
          <MicVocal className="h-5 w-5 text-white/50" />
        </div>
        <div className="max-w-sm space-y-1">
          <p className="text-base font-semibold text-white/90">No lyrics available</p>
          <p className="text-sm text-white/50">
            We couldn’t find lyrics for this track on Spotify or LRCLIB.
          </p>
        </div>
      </motion.div>
    );
  }

  if (lyrics.sync_type === 'instrumental') {
    return (
      <motion.div
        key="lyrics-instrumental"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
        className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.06] ring-1 ring-inset ring-white/[0.1]">
          <Music2 className="h-5 w-5" style={{ color: palette.accent }} />
        </div>
        <div className="max-w-sm space-y-1">
          <p className="text-base font-semibold text-white/90">Instrumental track</p>
          <p className="text-sm text-white/50">Enjoy the music.</p>
        </div>
        {credit && <p className="mt-2 text-xs text-white/35">{credit}</p>}
      </motion.div>
    );
  }

  const isRtl = Boolean(lyrics.is_rtl);

  return (
    <motion.div
      key={`lyrics-sheet-${trackUri ?? 'unknown'}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
      className="relative flex h-full min-h-0 w-full flex-col"
    >
      <div
        ref={scrollRef}
        dir={isRtl ? 'rtl' : 'ltr'}
        onWheel={handleManualScrollIntent}
        onTouchMove={handleManualScrollIntent}
        onScroll={handleScroll}
        className={cn(
          'lyrics-scroll relative min-h-0 flex-1 overflow-y-auto px-2 sm:px-4',
          isSynced ? 'pt-[14vh] pb-[42vh] sm:pt-[18vh]' : 'pt-4 pb-28 sm:pt-8 select-text',
        )}
      >
        {!isSynced && (
          <p className="mb-6 text-xs text-white/45">
            Lyrics aren’t time-synced for this track
          </p>
        )}

        <div className={cn('flex flex-col items-start', isSynced ? 'gap-3 sm:gap-4' : 'gap-2')}>
          {lines.map((line, index) => {
            if (!isSynced) {
              if (line.text.trim().length === 0) {
                return <div key={`gap-${index}`} className="h-4" aria-hidden="true" />;
              }
              return (
                <p
                  key={`plain-${index}`}
                  className="text-start text-lg leading-[1.6] font-medium text-white/88 sm:text-xl lg:text-[23px]"
                >
                  {line.text}
                </p>
              );
            }

            const isActive = index === activeIndex;
            const isPast = activeIndex >= 0 && index < activeIndex;
            const isSpacer = isInstrumentalLine(line);
            const isSeekable = canSeek && line.start_time_ms != null;

            if (isSpacer) {
              return (
                <div
                  key={`spacer-${index}-${line.start_time_ms ?? index}`}
                  ref={(el) => {
                    if (el) {
                      lineRefs.current.set(index, el);
                    } else {
                      lineRefs.current.delete(index);
                    }
                  }}
                  aria-hidden="true"
                  className="flex items-center gap-2.5 py-2.5"
                >
                  {[0, 1, 2].map((dot) => (
                    <span
                      key={dot}
                      className="h-2.5 w-2.5 rounded-full transition-[background-color,opacity,transform] duration-300 ease-out"
                      style={{
                        backgroundColor: isActive ? palette.accent : 'rgba(255,255,255,0.24)',
                        opacity: isActive ? 0.95 : isPast ? 0.2 : 0.35,
                        transform: isActive ? 'scale(1.15)' : 'scale(1)',
                      }}
                    />
                  ))}
                </div>
              );
            }

            return (
              <button
                key={`line-${index}-${line.start_time_ms ?? index}`}
                ref={(el) => {
                  if (el) {
                    lineRefs.current.set(index, el);
                  } else {
                    lineRefs.current.delete(index);
                  }
                }}
                type="button"
                disabled={!isSeekable}
                onClick={() => handleLineClick(line.start_time_ms)}
                aria-current={isActive ? 'true' : undefined}
                style={
                  isActive
                    ? { textShadow: `0 0 28px rgba(${palette.rgb}, 0.42)` }
                    : undefined
                }
                className={cn(
                  'w-fit max-w-full rounded-[6px] py-1 text-start text-[22px] leading-[1.34] font-bold tracking-[-0.02em] transition-[color,opacity,text-shadow] duration-300 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:ring-offset-4 focus-visible:ring-offset-transparent sm:text-[26px] lg:text-[30px] xl:text-[34px]',
                  isSeekable ? 'cursor-pointer active:opacity-80' : 'cursor-default',
                  isActive
                    ? 'text-white'
                    : isPast
                      ? cn('text-white/30', isSeekable && 'hover:text-white/90')
                      : cn('text-white/48', isSeekable && 'hover:text-white'),
                )}
              >
                {line.text}
              </button>
            );
          })}
        </div>

        {credit && (
          <p className="mt-10 text-start text-xs text-white/35">
            {credit}
          </p>
        )}
      </div>

      {/* Floating resync pill shown only after the user scrolls away from the active line */}
      <AnimatePresence>
        {isSynced && userScrolled && activeIndex >= 0 && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.96 }}
            animate={{
              opacity: 1,
              y: 0,
              scale: 1,
              transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
            }}
            exit={{
              opacity: 0,
              y: 4,
              scale: 0.98,
              transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
            }}
            className="pointer-events-none absolute inset-x-0 bottom-5 flex justify-center"
          >
            <button
              type="button"
              onClick={handleResync}
              className="tactile-press pointer-events-auto inline-flex h-10 cursor-pointer items-center gap-2 rounded-full bg-white px-5 text-[13.5px] font-semibold text-[#09090b] shadow-[0_12px_32px_rgba(0,0,0,0.55),0_2px_8px_rgba(0,0,0,0.3)] transition-[transform,background-color,box-shadow] duration-150 hover:scale-[1.03] hover:bg-white/95 active:scale-[0.97]"
            >
              <LocateFixed className="h-4 w-4 shrink-0" />
              Sync to current line
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
