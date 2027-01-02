import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Loader2, LocateFixed } from 'lucide-react';
import { LyricsBreak } from '@/components/lyrics/LyricsBreak';
import { SungText } from '@/components/lyrics/SungText';
import { EASE_OUT_EXPO, EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { useSungLine } from '@/hooks/useSungLine';
import { useUntimedScroll } from '@/hooks/useUntimedScroll';
import { fadeIn, playGlide, prepareGlide } from '@/lib/glide';
import { formatLyricsCredit, isInstrumentalLine } from '@/lib/lyrics';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import { RETURN_AFTER_MS, type TextSize } from '@/lib/lyricsScroll';
import { FOCUS_RING } from '@/lib/playerBarLayout';
import { cn } from '@/lib/utils';
import type { LyricLine, PlayerSnapshot, TrackLyrics } from '@/types/player';

const ACTIVE_SCROLL_RATIO = 0.36;
/** A line that is alone looks better closer to the middle. */
const LONE_LINE_SCROLL_RATIO = 0.46;
const OTHER_LINE_SCALE = 0.78;
/** Most lyrics are here sooner, and then the note about looking for them would only flash by. */
const LOADING_NOTE_AFTER_S = 0.45;
/** Text that moves this soon after a key or a press was moved by it. */
const INPUT_COUNTS_MS = 1_000;

/**
 * Where the lyrics are: next to the cover, on a page of the window, with the screen to themselves,
 * or on a guest's phone.
 */
export type LyricsRoom = 'beside' | 'page' | 'screen' | 'phone';

/** The size at 100%, from the width of the lyrics themselves rather than of the window. */
const ROOM_FONT_SIZE: Record<LyricsRoom, string> = {
  beside: 'clamp(26px, 11px + 4.1cqw, 96px)',
  page: 'clamp(27px, 13px + 3.2cqw, 80px)',
  screen: 'clamp(29px, 9px + 5cqw, 132px)',
  // A phone held sideways is wide and low, so the height has a say, or only a few lines fit.
  phone: 'clamp(29px, min(9px + 5cqw, 12cqh), 132px)',
};

/** The further from the line being sung, the darker. */
const NEXT_LINES = [0.52, 0.38, 0.28, 0.2];
const PAST_LINES = [0.3, 0.22, 0.16];
/** For somebody who looks for a line, all of them are the same. */
const BROWSED_LINE = 0.6;

function brightness(distance: number): number {
  if (distance === 0) return 1;
  const steps = distance > 0 ? NEXT_LINES : PAST_LINES;
  return steps[Math.min(steps.length, Math.abs(distance)) - 1];
}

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
  /** When the song was there, see `useReportedPosition`. */
  positionAt?: number;
  /** Playback speed multiplier (default 1). */
  playbackSpeed?: number;
  /** Latest clock snapshot for >50ms drift recovery against `computeInterpolatedPositionMs`. */
  clockSnapshot?: PlayerSnapshot | null;
  /** Of the song. Without it, words without times stand still. */
  durationMs?: number;
  isActivelyPlaying: boolean;
  isBuffering: boolean;
  canSeek: boolean;
  onSeek: (positionMs: number) => void;
  room?: LyricsRoom;
  /** Opened by somebody who is looking for a line, so it does not follow the song yet. */
  startsAway?: boolean;
  /** It follows the song again after somebody has looked around. */
  onReturn?: () => void;
  /** Another line is being sung. */
  onLine?: () => void;
}

/**
 * Synced and unsynced lyrics, straight on the backdrop of whatever they are shown in. Fills its
 * parent, which has to have a height. How they look is up to `useLyricsPrefs`.
 */
export function LyricsView({
  lyrics,
  loading,
  error,
  onRetry,
  positionMs,
  positionAt,
  playbackSpeed = 1,
  clockSnapshot = null,
  durationMs = 0,
  isActivelyPlaying,
  isBuffering,
  canSeek,
  onSeek,
  room = 'beside',
  startsAway = false,
  onReturn,
  onLine,
}: LyricsViewProps) {
  const prefs = useLyricsPrefs();
  const isRunning = isActivelyPlaying && !isBuffering;
  const { isSynced, lines, cues, activeIndex, getPositionMs, getRenderPositionMs } = useSungLine(
    lyrics,
    positionMs,
    isRunning,
    onLine,
    positionAt,
    playbackSpeed,
    clockSnapshot,
  );
  const clockKey = `${positionMs}:${positionAt ?? ''}:${playbackSpeed}:${prefs.offsetMs}`;
  const trackUri = lyrics?.track_uri ?? null;
  const credit = useMemo(() => formatLyricsCredit(lyrics), [lyrics]);
  const scrollRatio =
    prefs.otherLines === 'hidden' ? LONE_LINE_SCROLL_RATIO : ACTIVE_SCROLL_RATIO;

  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<Map<number, HTMLElement>>(new Map());
  const registerLine = useCallback((index: number, el: HTMLElement | null) => {
    if (el) lineRefs.current.set(index, el);
    else lineRefs.current.delete(index);
  }, []);
  const setCreditRef = useCallback(
    (el: HTMLElement | null) => registerLine(lines.length, el),
    [lines.length, registerLine],
  );
  /** Where every line was within the text when it was last looked at. */
  const topsRef = useRef<Map<number, number>>(new Map());
  /** Where the text was put. Anywhere else is where the listener has scrolled to. */
  const ownTopRef = useRef(0);
  const lastTrackRef = useRef<string | null>(null);

  // Tied to the track, so that the next one is followed again.
  const [awayTrackUri, setAwayTrackUri] = useState(startsAway ? trackUri : null);
  const isAway = Boolean(isSynced && trackUri && awayTrackUri === trackUri);
  const lastTouchedAtRef = useRef(0);

  // For the observer below, which would otherwise start anew with every line. Set before paint,
  // because it runs right after it, still with the last song's text.
  const latestRef = useRef({ activeIndex, isAway, isSynced });
  useLayoutEffect(() => {
    latestRef.current = { activeIndex, isAway, isSynced };
  }, [activeIndex, isAway, isSynced]);

  const measureLines = useCallback(() => {
    const container = scrollRef.current;
    const tops = new Map<number, number>();
    if (container) {
      lineRefs.current.forEach((el, index) => tops.set(index, offsetTopWithin(el, container)));
    }
    return tops;
  }, []);

  /** Puts the line at its reading place. The others go along, one after the other if asked to. */
  const focusLine = useCallback(
    (index: number, isMove: boolean): boolean => {
      const container = scrollRef.current;
      const lineEl = lineRefs.current.get(index);
      if (!container || (index >= 0 && !lineEl)) return false;

      // Pass 1 (READS ONLY): batch all DOM measurements before calling `scrollTo` so we never
      // interleave write→read forced synchronous layouts.
      const oldTops = topsRef.current;
      const oldScroll = container.scrollTop;
      const room = container.clientHeight;
      const scrollHeight = container.scrollHeight;
      const maxScroll = Math.max(0, scrollHeight - room);
      const tops = new Map<number, number>();
      const heights = new Map<number, number>();
      lineRefs.current.forEach((el, lineIndex) => {
        tops.set(lineIndex, offsetTopWithin(el, container));
        heights.set(lineIndex, el.offsetHeight);
      });

      const top = lineEl
        ? Math.max(0, tops.get(index)! - room * scrollRatio + (heights.get(index) ?? 0) / 2)
        : 0;
      const scroll = scrollHeight > 0 || room > 0 ? Math.min(top, maxScroll) : top;
      const shouldFade = isMove && Math.abs(scroll - oldScroll) > room;
      const first = Math.max(0, index - 1);
      const pendingGlide =
        isMove && !shouldFade
          ? prepareGlide(
              [...lineRefs.current].map(([line, el]) => ({
                el,
                from: (oldTops.get(line) ?? tops.get(line)!) - oldScroll,
                to: tops.get(line)! - scroll,
                order: line - first,
                height: heights.get(line),
              })),
              room,
            )
          : null;

      // Pass 2 (WRITES ONLY): apply scroll and animations after all layout reads have completed.
      topsRef.current = tops;
      ownTopRef.current = scroll;
      container.scrollTo({ top, behavior: 'instant' });
      if (!isMove) return true;

      if (shouldFade) {
        fadeIn(container);
      } else if (pendingGlide && pendingGlide.length > 0) {
        playGlide(pendingGlide);
      }
      return true;
    },
    [scrollRatio],
  );

  // Before paint: at once when the lyrics open or the track changes, then along with the song.
  const isReadable =
    !loading && !error && (lyrics?.sync_type === 'synced' || lyrics?.sync_type === 'unsynced');
  useLayoutEffect(() => {
    if (!isReadable || !trackUri) {
      lastTrackRef.current = null;
      return;
    }
    const isNew = lastTrackRef.current !== trackUri;
    if (!isSynced) {
      if (isNew) scrollRef.current?.scrollTo({ top: 0, behavior: 'instant' });
      lastTrackRef.current = trackUri;
      return;
    }
    if (isAway && !isNew) {
      topsRef.current = measureLines();
      return;
    }
    if (focusLine(activeIndex, !isNew)) lastTrackRef.current = trackUri;
  }, [activeIndex, isReadable, isSynced, trackUri, isAway, focusLine, measureLines]);

  const measureWords = useCallback((): TextSize | null => {
    const container = scrollRef.current;
    const column = columnRef.current;
    const first = lineRefs.current.get(0);
    const last = lineRefs.current.get(lines.length - 1);
    if (!container || !column || !first || !last) return null;
    const below = parseFloat(getComputedStyle(container).paddingBottom) || 0;
    return {
      wordsTop: offsetTopWithin(first, container),
      wordsBottom: offsetTopWithin(last, container) + last.offsetHeight,
      // Not `scrollHeight`, which counts text that is still gliding to its place.
      contentHeight: offsetTopWithin(column, container) + column.offsetHeight + below,
      roomHeight: container.clientHeight,
    };
  }, [lines.length]);
  const scrollsByItself = useUntimedScroll({
    isUntimed: isReadable && !isSynced,
    trackUri,
    durationMs,
    positionMs,
    positionAt,
    isRunning,
    getPositionMs,
    scrollRef,
    columnRef,
    measure: measureWords,
  });

  // Another size of the room or the text (fullscreen, settings, fonts) leaves the line in its place.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const measure = () => `${container.clientHeight}/${container.scrollHeight}`;
    let lastSize = measure();
    const observer = new ResizeObserver(() => {
      const nextSize = measure();
      if (nextSize === lastSize) return;
      lastSize = nextSize;
      const latest = latestRef.current;
      if (latest.isSynced && !latest.isAway) focusLine(latest.activeIndex, false);
    });
    observer.observe(container);
    for (const child of container.children) observer.observe(child);
    return () => observer.disconnect();
  }, [trackUri, isSynced, loading, focusLine]);

  const lastSizeRef = useRef(prefs.size);
  useEffect(() => {
    if (lastSizeRef.current === prefs.size) return;
    lastSizeRef.current = prefs.size;
    if (scrollRef.current) fadeIn(scrollRef.current, 0.35);
  }, [prefs.size]);

  /** When the listener last did something that can move the text. */
  const lastInputAtRef = useRef(-Infinity);
  const lookAround = useCallback(() => {
    lastTouchedAtRef.current = performance.now();
    if (!isSynced || !trackUri || isAway) return;
    const container = scrollRef.current;
    if (container && container.scrollHeight <= container.clientHeight + 2) return;
    setAwayTrackUri(trackUri);
  }, [isSynced, trackUri, isAway]);

  const handleScrollRef = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    handleScrollRef.current = () => {
      const top = scrollRef.current?.scrollTop ?? 0;
      if (Math.abs(top - ownTopRef.current) <= 2) return;
      if (isAway || performance.now() - lastInputAtRef.current < INPUT_COUNTS_MS) lookAround();
      // The browser moved it, for reasons of its own.
      else if (isSynced) focusLine(activeIndex, false);
    };
  }, [isAway, isSynced, activeIndex, lookAround, focusLine]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const onScroll = () => handleScrollRef.current();
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => container.removeEventListener('scroll', onScroll);
  }, [isReadable, trackUri]);

  const handleInput = () => {
    lastInputAtRef.current = performance.now();
  };

  const onReturnRef = useRef(onReturn);
  useEffect(() => {
    onReturnRef.current = onReturn;
  }, [onReturn]);
  const follow = useCallback(() => {
    setAwayTrackUri(null);
    onReturnRef.current?.();
  }, []);

  // While the song is paused or hidden there is nothing to go back to, and time to read.
  useEffect(() => {
    if (!isAway || !isRunning) return;
    lastTouchedAtRef.current = performance.now();
    let timer: number | null = null;
    const stop = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    const schedule = () => {
      stop();
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const remaining = RETURN_AFTER_MS - (performance.now() - lastTouchedAtRef.current);
      if (remaining <= 0) {
        follow();
        return;
      }
      timer = window.setTimeout(schedule, Math.ceil(remaining));
    };
    schedule();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else schedule();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [isAway, isRunning, follow]);

  // The text moves on by itself. A line that ends up under a pointer lying still is not being
  // pointed at, and lit up it would look like the one being sung.
  const pointerRef = useRef({ x: -1, y: -1 });
  const pointedDuringRef = useRef<number | null>(null);
  const [pointedDuring, setPointedDuring] = useState<number | null>(null);
  const isPointing = isAway || pointedDuring === activeIndex;
  const handlePointerMove = useCallback((event: PointerEvent) => {
    const { clientX: x, clientY: y } = event;
    const last = pointerRef.current;
    // Some browsers report a move when the page moves under the pointer.
    if (last.x === x && last.y === y) return;
    last.x = x;
    last.y = y;
    lastTouchedAtRef.current = performance.now();
    const currentActive = latestRef.current.activeIndex;
    if (pointedDuringRef.current !== currentActive) {
      pointedDuringRef.current = currentActive;
      setPointedDuring(currentActive);
    }
  }, []);

  const handleSelectLine = useCallback(
    (startTimeMs: number) => {
      follow();
      onSeek(startTimeMs);
    },
    [follow, onSeek],
  );

  if (loading) {
    return (
      <Message room={room} delay={LOADING_NOTE_AFTER_S}>
        <p className="flex items-center gap-2.5 text-[15px] text-white/60">
          <Loader2 className="h-4 w-4 animate-spin" />
          Finding lyrics…
        </p>
      </Message>
    );
  }

  if (error) {
    return (
      <Message room={room} title="Couldn’t load lyrics" text={error}>
        <button
          type="button"
          onClick={onRetry}
          className={cn(
            'mt-4 cursor-pointer rounded-[6px] text-[15px] font-semibold text-white/80 hover:text-white',
            FOCUS_RING,
          )}
        >
          Try again
        </button>
      </Message>
    );
  }

  if (!lyrics || lyrics.sync_type === 'none') {
    return (
      <Message
        room={room}
        title="No lyrics for this one"
        text="Neither Spotify nor LRCLIB has the words."
      />
    );
  }

  if (lyrics.sync_type === 'instrumental') {
    return (
      <Message room={room} title="No words in this one" text="It is instrumental.">
        {credit && <p className="mt-4 text-[13px] text-white/40">{credit}</p>}
      </Message>
    );
  }

  const isRtl = Boolean(lyrics.is_rtl);
  const isCentered = prefs.align === 'center';
  // Somebody who scrolls is looking for a line, so they have to see them.
  const areOthersHidden = prefs.otherLines === 'hidden' && !isAway;

  return (
    <motion.div
      key={`lyrics-sheet-${trackUri ?? 'unknown'}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
      className="relative flex h-full min-h-0 w-full flex-col [container-type:size]"
    >
      <div
        ref={scrollRef}
        data-autoscroll={(isSynced ? !isAway : scrollsByItself) || undefined}
        dir={isRtl ? 'rtl' : 'ltr'}
        onWheel={lookAround}
        onTouchMove={lookAround}
        onPointerMove={handlePointerMove}
        onKeyDown={handleInput}
        onPointerDown={handleInput}
        onFocus={handleInput}
        style={{ fontSize: `calc(${ROOM_FONT_SIZE[room]} * ${prefs.size})` }}
        className={cn(
          isAway && activeIndex >= 0 && 'lyrics-scroll-away',
          'lyrics-scroll relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 [overflow-anchor:none] sm:px-4',
          !isSynced
            ? 'pt-4 pb-28 select-text sm:pt-8'
            : cn('pb-[62cqh]', prefs.otherLines === 'hidden' ? 'pt-[42cqh]' : 'pt-[22cqh]'),
        )}
      >
        <div
          ref={columnRef}
          className={cn(
            'flex w-full max-w-[22em] flex-col',
            isCentered ? 'mx-auto items-center text-center' : 'items-start text-start',
            // With the screen to themselves, lines that start at the left still sit in the middle.
            room !== 'beside' && 'mx-auto',
            !isSynced && 'gap-[0.15em]',
          )}
        >
          {!isSynced && (
            <p className="mb-5 text-[13px] text-white/55">
              {scrollsByItself
                ? 'These words come without times, so the scrolling is a guess'
                : 'These words come without times, so they stay still'}
            </p>
          )}

          {lines.map((line, index) => {
            if (!isSynced) {
              return (
                <PlainLyricRow
                  key={line.text.trim().length === 0 ? `gap-${index}` : `plain-${index}`}
                  index={index}
                  text={line.text}
                  onRegisterLine={registerLine}
                />
              );
            }

            const isActive = index === activeIndex;
            const isSeekable = canSeek && line.start_time_ms != null;

            if (isInstrumentalLine(line)) {
              return (
                <BreakLyricRow
                  key={`spacer-${index}-${line.start_time_ms ?? index}`}
                  index={index}
                  startMs={line.start_time_ms ?? 0}
                  endMs={cues[index + 1]?.start_time_ms ?? null}
                  isActive={isActive}
                  isRunning={isActive && isRunning}
                  getPositionMs={getPositionMs}
                  onRegisterLine={registerLine}
                />
              );
            }

            const ink = isActive
              ? 1
              : areOthersHidden
                ? 0
                : isAway
                  ? BROWSED_LINE
                  : brightness(index - activeIndex);
            return (
              <SyncedLyricRow
                key={`line-${index}-${line.start_time_ms ?? index}`}
                index={index}
                line={line}
                isActive={isActive}
                ink={ink}
                isSeekable={isSeekable}
                isPointing={isPointing}
                isRtl={isRtl}
                isCentered={isCentered}
                isRunning={isActive && isRunning}
                playbackSpeed={isActive ? playbackSpeed : 1}
                clockKey={isActive ? clockKey : undefined}
                getPositionMs={getPositionMs}
                getRenderPositionMs={isActive ? getRenderPositionMs : undefined}
                onSelectLine={handleSelectLine}
                onRegisterLine={registerLine}
              />
            );
          })}

          {credit && (
            <p ref={setCreditRef} className="mt-8 text-[13px] text-white/45">
              {credit}
            </p>
          )}
        </div>
      </div>

      <AnimatePresence>
        {isAway && activeIndex >= 0 && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            // Gone at once, because the text comes back to where it is.
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            transition={{ duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT }}
            className="pointer-events-none absolute inset-x-2 bottom-2 flex justify-center sm:inset-x-4"
          >
            <button
              type="button"
              onClick={follow}
              className={cn(
                'pointer-events-auto inline-flex h-10 cursor-pointer items-center gap-2 rounded-[9px] px-3 text-[14px] font-semibold text-white/75 hover:text-white',
                FOCUS_RING,
              )}
            >
              <LocateFixed className="h-4 w-4 shrink-0" />
              Back to the song
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

const preventMouseDown = (event: MouseEvent) => event.preventDefault();

const PlainLyricRow = memo(function PlainLyricRow({
  index,
  text,
  onRegisterLine,
}: {
  index: number;
  text: string;
  onRegisterLine: (index: number, el: HTMLElement | null) => void;
}) {
  const setRef = useCallback(
    (el: HTMLElement | null) => onRegisterLine(index, el),
    [index, onRegisterLine],
  );
  if (text.trim().length === 0) {
    return <div ref={setRef} className="h-[0.4em]" aria-hidden="true" />;
  }
  return (
    <p ref={setRef} className="text-[0.62em] leading-[1.6] font-medium text-white/88">
      {text}
    </p>
  );
});

const BreakLyricRow = memo(function BreakLyricRow({
  index,
  startMs,
  endMs,
  isActive,
  isRunning,
  getPositionMs,
  onRegisterLine,
}: {
  index: number;
  startMs: number;
  endMs: number | null;
  isActive: boolean;
  isRunning: boolean;
  getPositionMs: () => number;
  onRegisterLine: (index: number, el: HTMLElement | null) => void;
}) {
  const setRef = useCallback(
    (el: HTMLElement | null) => onRegisterLine(index, el),
    [index, onRegisterLine],
  );
  return (
    <LyricsBreak
      ref={setRef}
      startMs={startMs}
      endMs={endMs}
      isActive={isActive}
      isRunning={isRunning}
      getPositionMs={getPositionMs}
    />
  );
});

const SyncedLyricRow = memo(function SyncedLyricRow({
  index,
  line,
  isActive,
  ink,
  isSeekable,
  isPointing,
  isRtl,
  isCentered,
  isRunning,
  playbackSpeed,
  clockKey,
  getPositionMs,
  getRenderPositionMs,
  onSelectLine,
  onRegisterLine,
}: {
  index: number;
  line: LyricLine;
  isActive: boolean;
  ink: number;
  isSeekable: boolean;
  isPointing: boolean;
  isRtl: boolean;
  isCentered: boolean;
  isRunning: boolean;
  playbackSpeed: number;
  clockKey?: string;
  getPositionMs: () => number;
  getRenderPositionMs?: () => number;
  onSelectLine: (startTimeMs: number) => void;
  onRegisterLine: (index: number, el: HTMLElement | null) => void;
}) {
  const setRef = useCallback(
    (el: HTMLElement | null) => onRegisterLine(index, el),
    [index, onRegisterLine],
  );
  const handleClick = useCallback(() => {
    if (line.start_time_ms == null) return;
    onSelectLine(line.start_time_ms);
  }, [line.start_time_ms, onSelectLine]);

  return (
    <button
      ref={setRef}
      type="button"
      disabled={!isSeekable}
      // Keeps the focus where it was, so that Space still pauses the song.
      onMouseDown={preventMouseDown}
      onClick={handleClick}
      aria-current={isActive ? 'true' : undefined}
      style={
        {
          '--ink': ink,
          transform: `scale(${isActive ? 1 : OTHER_LINE_SCALE})`,
        } as CSSProperties
      }
      className={cn(
        'w-fit max-w-full rounded-[6px] py-[0.14em] leading-[1.18] font-bold text-[rgb(255_255_255/var(--ink))] text-balance transition-[color,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none',
        // Arabic letters hold on to each other, and closer together they would overlap.
        !isRtl && 'tracking-[-0.028em]',
        isCentered
          ? 'origin-center text-center'
          : cn('text-start', isRtl ? 'origin-right' : 'origin-left'),
        isSeekable ? 'cursor-pointer' : 'cursor-default',
        isSeekable && isPointing && !isActive && 'hover:text-white/75',
      )}
    >
      {isActive && line.syllables?.length ? (
        <SungText
          syllables={line.syllables}
          getPositionMs={getPositionMs}
          getRenderPositionMs={getRenderPositionMs}
          isRtl={isRtl}
          isRunning={isRunning}
          playbackSpeed={playbackSpeed}
          clockKey={clockKey}
        />
      ) : (
        line.text
      )}
    </button>
  );
});

/** Instead of the words, at the place where they would begin. */
function Message({
  room,
  title,
  text,
  delay = 0,
  children,
}: {
  room: LyricsRoom;
  title?: string;
  text?: string;
  /** In seconds. */
  delay?: number;
  children?: ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.22, delay, ease: EASE_OUT_EXPO }}
      className={cn(
        'flex h-full flex-col justify-center px-2 sm:px-4',
        room === 'beside' ? 'items-center text-center md:items-start md:text-start' : 'items-center text-center',
      )}
    >
      {title && <p className="text-2xl font-bold tracking-tight text-white">{title}</p>}
      {text && <p className="mt-2 max-w-sm text-[15px] text-white/60">{text}</p>}
      {children}
    </motion.div>
  );
}
