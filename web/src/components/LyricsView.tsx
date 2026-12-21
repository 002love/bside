import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Loader2, LocateFixed, MicVocal, Music2, RotateCcw } from 'lucide-react';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import type { AccentPalette } from '@/lib/extractColor';
import {
  findActiveLyricIndex,
  formatLyricsCredit,
  isInstrumentalLine,
} from '@/lib/lyrics';
import { cn } from '@/lib/utils';
import type { TrackLyrics } from '@/types/player';

const ACTIVE_TICK_MS = 60;
const PROGRAMMATIC_SCROLL_WINDOW_MS = 750;
const ACTIVE_SCROLL_RATIO = 0.36;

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
  const lineRefs = useRef<Array<HTMLElement | null>>([]);
  const programmaticUntilRef = useRef(0);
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

  // Reset DOM line refs and unsynced scroll position when the track changes.
  useEffect(() => {
    lineRefs.current = [];
    if (scrollRef.current && !isSynced) {
      scrollRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [trackUri, isSynced]);

  const scrollLineIntoFocus = useCallback((index: number, behavior: ScrollBehavior) => {
    const container = scrollRef.current;
    if (!container) return;

    if (index < 0) {
      programmaticUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
      container.scrollTo({ top: 0, behavior });
      return;
    }

    const lineEl = lineRefs.current[index];
    if (!lineEl) return;

    const targetTop = Math.max(
      0,
      lineEl.offsetTop - container.clientHeight * ACTIVE_SCROLL_RATIO + lineEl.offsetHeight / 2,
    );
    programmaticUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    container.scrollTo({ top: targetTop, behavior });
  }, []);

  // Auto-scroll to active line unless the user scrolled away manually.
  useEffect(() => {
    if (!isSynced || !trackUri || userScrolled) return;
    const isTrackFirstScroll = lastScrolledTrackRef.current !== trackUri;
    lastScrolledTrackRef.current = trackUri;
    scrollLineIntoFocus(activeIndex, isTrackFirstScroll ? 'auto' : 'smooth');
  }, [activeIndex, isSynced, trackUri, userScrolled, scrollLineIntoFocus]);

  const handleManualScrollIntent = useCallback(() => {
    if (!isSynced || !trackUri) return;
    programmaticUntilRef.current = 0;
    setManualScrollTrackUri(trackUri);
  }, [isSynced, trackUri]);

  const handleScroll = useCallback(() => {
    if (!isSynced || !trackUri) return;
    if (performance.now() < programmaticUntilRef.current) return;
    setManualScrollTrackUri(trackUri);
  }, [isSynced, trackUri]);

  const handleResync = useCallback(() => {
    setManualScrollTrackUri(null);
    scrollLineIntoFocus(activeIndex, 'smooth');
  }, [activeIndex, scrollLineIntoFocus]);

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
      <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 text-center">
        <Loader2 className="h-5 w-5 animate-spin text-white/60" />
        <p className="text-sm text-white/55">Finding lyrics…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-4 px-6 text-center">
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
      </div>
    );
  }

  if (!lyrics || lyrics.sync_type === 'none') {
    return (
      <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.06] ring-1 ring-inset ring-white/[0.1]">
          <MicVocal className="h-5 w-5 text-white/50" />
        </div>
        <div className="max-w-sm space-y-1">
          <p className="text-base font-semibold text-white/90">No lyrics available</p>
          <p className="text-sm text-white/50">
            We couldn’t find lyrics for this track on Spotify or LRCLIB.
          </p>
        </div>
      </div>
    );
  }

  if (lyrics.sync_type === 'instrumental') {
    return (
      <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.06] ring-1 ring-inset ring-white/[0.1]">
          <Music2 className="h-5 w-5" style={{ color: palette.accent }} />
        </div>
        <div className="max-w-sm space-y-1">
          <p className="text-base font-semibold text-white/90">Instrumental track</p>
          <p className="text-sm text-white/50">Enjoy the music.</p>
        </div>
        {credit && <p className="mt-2 text-xs text-white/35">{credit}</p>}
      </div>
    );
  }

  const isRtl = Boolean(lyrics.is_rtl);

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col">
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

        <div className={cn('flex flex-col', isSynced ? 'gap-2.5 sm:gap-3.5' : 'gap-2')}>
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

            if (isSpacer) {
              return (
                <div
                  key={`spacer-${index}-${line.start_time_ms ?? index}`}
                  ref={(el) => {
                    lineRefs.current[index] = el;
                  }}
                  aria-hidden="true"
                  className="flex items-center gap-2 py-3"
                >
                  {[0, 1, 2].map((dot) => (
                    <span
                      key={dot}
                      className="h-2 w-2 rounded-full transition-[transform,opacity,background-color] duration-300"
                      style={{
                        backgroundColor: isActive ? palette.accent : 'rgba(255,255,255,0.22)',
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
                  lineRefs.current[index] = el;
                }}
                type="button"
                disabled={!canSeek || line.start_time_ms == null}
                onClick={() => handleLineClick(line.start_time_ms)}
                aria-current={isActive ? 'true' : undefined}
                style={
                  isActive
                    ? { textShadow: `0 0 28px rgba(${palette.rgb}, 0.45)` }
                    : undefined
                }
                className={cn(
                  'group -mx-3 rounded-[10px] px-3 py-1.5 text-start text-[22px] leading-[1.34] tracking-[-0.02em] transition-[color,opacity,transform,background-color] duration-300 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 sm:text-[26px] lg:text-[30px] xl:text-[34px]',
                  isRtl ? 'origin-right' : 'origin-left',
                  canSeek && line.start_time_ms != null
                    ? 'cursor-pointer hover:bg-white/[0.045]'
                    : 'cursor-default',
                  isActive
                    ? 'font-bold text-white opacity-100'
                    : isPast
                      ? 'font-semibold text-white/32 hover:text-white/75'
                      : 'font-semibold text-white/48 hover:text-white/85',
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
            initial={{ opacity: 0, y: 10 }}
            animate={{
              opacity: 1,
              y: 0,
              transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
            }}
            exit={{
              opacity: 0,
              y: 4,
              transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
            }}
            className="pointer-events-none absolute inset-x-0 bottom-5 flex justify-center sm:justify-start sm:pl-4"
          >
            <button
              type="button"
              onClick={handleResync}
              className="tactile-press pointer-events-auto inline-flex cursor-pointer items-center gap-2 rounded-full bg-[var(--surface-raised)] px-3.5 py-1.5 text-xs font-medium text-white shadow-[var(--shadow-popover)] ring-1 ring-inset ring-[var(--hairline-strong)] transition-colors hover:bg-[var(--surface-raised-hover)]"
            >
              <LocateFixed className="h-3.5 w-3.5" style={{ color: palette.accent }} />
              Sync to current line
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
