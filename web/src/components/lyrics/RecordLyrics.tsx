import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { LyricsView, type LyricsViewProps } from '@/components/LyricsView';
import { SongCover } from '@/components/SongCover';
import { AvatarPicture } from '@/components/UserAvatar';
import { LeaveInPlace } from '@/components/lyrics/LeaveInPlace';
import { LyricsBreak } from '@/components/lyrics/LyricsBreak';
import { MoodLamps } from '@/components/lyrics/MoodLamps';
import { MoodRings } from '@/components/lyrics/MoodRings';
import { SungText } from '@/components/lyrics/SungText';
import { EASE_OUT_EXPO } from '@/components/ui/motion';
import { usePlayerProgress } from '@/headless';
import { useMoodPart, useMoodStage } from '@/hooks/useMoodStage';
import { useSungLine } from '@/hooks/useSungLine';
import { fadeIn } from '@/lib/glide';
import { heroScale, isInstrumentalLine } from '@/lib/lyrics';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import { cn } from '@/lib/utils';
import type { LyricLine } from '@/types/player';

/** Who is on the label of the record. */
export interface RecordFace {
  name: string;
  imageUrl: string | null;
}

/** The song as it stands under its sleeve. */
export interface RecordSong {
  uri: string;
  name: string;
  artists: string;
  coverUrl: string | null;
}

/** How much of the lamps around the room one sees on the black of the record. */
const VINYL_SHINE = 0.45;
const FIT_CACHE_LIMIT = 128;

function watchVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

function isPageHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * Lyrics as one line at a time, over a record so large that only a part of it fits in the room. You
 * are on its label, or whoever you listen along with. Scrolling shows the whole text for a while,
 * and so do lyrics without times. Fills its positioned parent.
 */
export function RecordLyrics({
  song,
  face,
  progress,
  color,
  isTextOnly = false,
  place,
  sleeveLayoutId,
  onSongContextMenu,
  children,
  ...view
}: Omit<LyricsViewProps, 'room' | 'startsAway' | 'onReturn'> & {
  song: RecordSong;
  face: RecordFace | null;
  /** How much of the song is over, from 0 to 1. Omit to subscribe inside the disc ring only. */
  progress?: number;
  color: string;
  isTextOnly?: boolean;
  /** Changes whenever the words get another room. */
  place?: string;
  /** For a cover that comes from somewhere else on the screen. */
  sleeveLayoutId?: string;
  /** Right-clicking the cover, title, or artist. */
  onSongContextMenu?: (event: MouseEvent) => void;
  /** Under the name of the song. */
  children?: ReactNode;
}) {
  const { lyrics, loading, error, onLine } = view;
  const { size, background, offsetMs } = useLyricsPrefs();
  const isPlaying = view.isActivelyPlaying && !view.isBuffering;

  // Tied to the track, so that the next one begins with its line again.
  const isSyncedLyrics = lyrics?.sync_type === 'synced';
  const trackUri = lyrics?.track_uri ?? null;
  const [readTrackUri, setReadTrackUri] = useState<string | null>(null);
  const isReading = isSyncedLyrics && readTrackUri === trackUri;
  const hasLines = isSyncedLyrics && !loading && !error;
  const showsText = !hasLines || isReading;
  const read = () => {
    if (hasLines) setReadTrackUri(trackUri);
  };

  // Stop `RecordLyrics`'s own `useSungLine` scheduling while `LyricsView` is mounted and owns sync.
  const { lines, cues, activeIndex, getPositionMs, getRenderPositionMs } = useSungLine(
    lyrics,
    view.positionMs,
    isPlaying && !showsText,
    showsText ? undefined : onLine,
    view.positionAt,
    view.playbackSpeed,
    view.clockSnapshot,
  );
  const line: LyricLine | undefined = lines[activeIndex];
  const isBreak = line != null && isInstrumentalLine(line);
  const next = lines.slice(activeIndex + 1).find((other) => !isInstrumentalLine(other));
  const isRtl = Boolean(lyrics?.is_rtl);
  const clockKey = `${view.positionMs}:${view.positionAt ?? ''}:${view.playbackSpeed ?? 1}:${offsetMs}`;

  const stage = useMoodStage();
  const coverPart = useMoodPart('cover');

  // The words get another place and size at once, which looks better if it is not seen.
  const roomBoxRef = useRef<HTMLDivElement>(null);
  const wordsRef = useRef<HTMLDivElement>(null);
  const fitCacheRef = useRef<Map<string, number>>(new Map());
  const lastMeasuredRef = useRef({ wordsW: 0, wordsH: 0, roomW: 0, roomH: 0 });
  const [roomResizeTick, setRoomResizeTick] = useState(0);
  const room = `${isTextOnly} ${place}`;
  const lastRoomRef = useRef(room);
  useLayoutEffect(() => {
    if (lastRoomRef.current === room) return;
    lastRoomRef.current = room;
    if (wordsRef.current) fadeIn(wordsRef.current);
  }, [room]);

  // Single lifted `ResizeObserver` installed in `useLayoutEffect` on both the words box and the
  // enclosing `.lyrics-record-room` container (which defines `--u`/`--hero`). Compares against
  // `lastMeasuredRef` so `0 -> non-zero` layout completion before observer creation is never lost.
  useLayoutEffect(() => {
    if (showsText) return;
    const wordsEl = wordsRef.current;
    const roomEl = roomBoxRef.current ?? wordsEl?.parentElement ?? null;
    if (!wordsEl || typeof ResizeObserver === 'undefined') return;
    const checkSize = () => {
      const nextWordsW = wordsEl.clientWidth;
      const nextWordsH = wordsEl.clientHeight;
      const nextRoomW = roomEl?.clientWidth ?? 0;
      const nextRoomH = roomEl?.clientHeight ?? 0;
      const prev = lastMeasuredRef.current;
      if (
        nextWordsW === prev.wordsW &&
        nextWordsH === prev.wordsH &&
        nextRoomW === prev.roomW &&
        nextRoomH === prev.roomH
      ) {
        return;
      }
      setRoomResizeTick((tick) => tick + 1);
    };
    const observer = new ResizeObserver(checkSize);
    observer.observe(wordsEl);
    if (roomEl && roomEl !== wordsEl) observer.observe(roomEl);
    return () => observer.disconnect();
  }, [showsText]);

  // Invalidate cached font-fit steps if webfonts finish loading after initial measurements.
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (!fonts?.addEventListener) return;
    const onFontsLoaded = () => {
      fitCacheRef.current.clear();
      setRoomResizeTick((tick) => tick + 1);
    };
    fonts.addEventListener('loadingdone', onFontsLoaded);
    return () => fonts.removeEventListener('loadingdone', onFontsLoaded);
  }, []);

  return (
    <div className="lyrics-record absolute inset-0 overflow-hidden">
      <div
        ref={roomBoxRef}
        className="lyrics-record-room absolute inset-0"
        data-text-only={isTextOnly || undefined}
        data-break={(isBreak && !showsText) || undefined}
        onWheel={read}
        onTouchMove={read}
      >
        <motion.div
          aria-hidden="true"
          initial={{ opacity: 0, x: '12%' }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.8, ease: EASE_OUT_EXPO }}
          onAnimationComplete={() => stage?.invalidateLayout()}
          className="pointer-events-none absolute inset-0"
        >
          <Disc
            face={face}
            progress={progress}
            color={color}
            isSpinning={isPlaying}
            turn={activeIndex}
          />
          {background !== 'black' && (
            <MoodLamps coverUrl={song.coverUrl} share={VINYL_SHINE} />
          )}
        </motion.div>

        {!isTextOnly && (
          <div className="absolute" style={{ left: 'var(--sleeve-x)', top: 'var(--sleeve-y)' }}>
            <div ref={coverPart} onContextMenu={onSongContextMenu}>
              <motion.div
                layoutId={sleeveLayoutId}
                transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
                // As a style, so that the corners keep their size while the cover changes its own.
                style={{ borderRadius: 4 }}
                className="w-[var(--sleeve)] overflow-hidden shadow-[calc(var(--u)*1.2)_calc(var(--u)*0.8)_calc(var(--u)*4)_rgba(0,0,0,0.5)]"
              >
                <SongCover
                  uri={song.uri}
                  src={song.coverUrl}
                  alt={song.name}
                  isSpeaking={isPlaying}
                  className="rounded-none"
                />
              </motion.div>
            </div>
            <div className="relative mt-[calc(var(--u)*1.9)] w-[var(--name-w)]">
              <h2
                onContextMenu={onSongContextMenu}
                className="line-clamp-2 text-[length:max(16px,calc(var(--u)*1.55))] leading-[1.2] font-bold tracking-[-0.02em] break-words"
              >
                {song.name}
              </h2>
              <p
                onContextMenu={onSongContextMenu}
                className="mt-[0.25em] line-clamp-2 text-[length:max(14px,calc(var(--u)*1.2))] leading-[1.35] text-white/66"
              >
                {song.artists}
              </p>
              {children}
            </div>
          </div>
        )}

        <div ref={wordsRef} className="lyrics-record-words absolute">
          <AnimatePresence initial={false}>
            {showsText ? (
              <motion.div
                key="text"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: 0.25, delay: 0.1 } }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                className="absolute inset-y-0 -inset-x-2 sm:-inset-x-4"
              >
                <LyricsView
                  {...view}
                  onLine={onLine}
                  room="beside"
                  startsAway={isReading}
                  onReturn={() => setReadTrackUri(null)}
                />
              </motion.div>
            ) : (
              <motion.div
                // Of its own for every song, so that the last words are gone before the next ones come.
                key={`line-${trackUri}`}
                dir={isRtl ? 'rtl' : 'ltr'}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: 0.25, delay: 0.1 } }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                className="absolute inset-0 flex flex-col justify-center text-start"
                style={{ fontSize: `calc(var(--hero) * ${size})` }}
              >
                <AnimatePresence initial={false}>
                  <Hero
                    key={`${trackUri}-${activeIndex}`}
                    line={line}
                    startMs={line?.start_time_ms ?? 0}
                    endMs={cues[activeIndex + 1]?.start_time_ms ?? null}
                    getPositionMs={getPositionMs}
                    getRenderPositionMs={getRenderPositionMs}
                    isRtl={isRtl}
                    isRunning={isPlaying}
                    playbackSpeed={view.playbackSpeed}
                    clockKey={clockKey}
                    isTextOnly={isTextOnly}
                    place={place ?? ''}
                    roomRef={wordsRef}
                    enclosingRoomRef={roomBoxRef}
                    roomResizeTick={roomResizeTick}
                    fitCacheRef={fitCacheRef}
                    lastMeasuredRef={lastMeasuredRef}
                  />
                </AnimatePresence>
                <p
                  key={next?.start_time_ms ?? 'end'}
                  className={cn(
                    'mt-[calc(var(--u)*2.4)] min-h-[1.3em] animate-[bsideWordIn_700ms_220ms_ease_both] text-[length:max(16px,calc(var(--u)*1.8))] leading-[1.3] font-[560] tracking-[-0.015em] text-white/60 transition-opacity duration-500',
                    isBreak && 'opacity-0',
                  )}
                >
                  {next?.text}
                </p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}

/** Long lines get smaller until they fit, however large the listener wants them. */
const SHRINK_STEP = 0.88;
const MAX_SHRINKS = 10;
/** The rest of the height belongs to the next line. */
const HERO_SHARE = 0.78;
/** The line before it has to be gone first. */
const FIRST_WORD_MS = 130;
const NEXT_WORD_MS = 34;

function Hero({
  line,
  startMs,
  endMs,
  getPositionMs,
  getRenderPositionMs,
  isRtl,
  isRunning,
  playbackSpeed = 1,
  clockKey,
  isTextOnly,
  place,
  roomRef,
  enclosingRoomRef,
  roomResizeTick,
  fitCacheRef,
  lastMeasuredRef,
}: {
  line: LyricLine | undefined;
  startMs: number;
  endMs: number | null;
  getPositionMs: () => number;
  getRenderPositionMs: () => number;
  isRtl: boolean;
  isRunning: boolean;
  playbackSpeed?: number;
  clockKey: string;
  isTextOnly: boolean;
  place: string;
  roomRef: RefObject<HTMLDivElement | null>;
  enclosingRoomRef: RefObject<HTMLDivElement | null>;
  roomResizeTick: number;
  fitCacheRef: RefObject<Map<string, number>>;
  lastMeasuredRef: RefObject<{ wordsW: number; wordsH: number; roomW: number; roomH: number }>;
}) {
  const { size } = useLyricsPrefs();
  const text = line?.text ?? '';
  const hasSyllables = Boolean(line?.syllables?.length);
  const textRef = useRef<HTMLParagraphElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const isPresent = useIsPresent();

  useLayoutEffect(() => {
    const el = textRef.current;
    const wordsEl = roomRef.current ?? el?.closest<HTMLElement>('.lyrics-record-words');
    if (!el || !wordsEl) return;
    const enclosing = enclosingRoomRef.current ?? wordsEl.parentElement;
    const baseScale = heroScale(text);
    const wordsW = wordsEl.clientWidth;
    const wordsH = wordsEl.clientHeight;
    const roomW = enclosing?.clientWidth ?? 0;
    const roomH = enclosing?.clientHeight ?? 0;
    lastMeasuredRef.current = { wordsW, wordsH, roomW, roomH };

    if (wordsW <= 0 || wordsH <= 0) {
      el.style.fontSize = `${baseScale}em`;
      return;
    }

    const cacheKey = `${text}\0${hasSyllables ? 1 : 0}\0${isRtl ? 1 : 0}\0${isTextOnly ? 1 : 0}\0${place}\0${size}\0${wordsW}x${wordsH}\0${roomW}x${roomH}`;
    const cache = fitCacheRef.current;
    const cachedStep = cache.get(cacheKey);
    if (cachedStep !== undefined) {
      el.style.fontSize = `${baseScale * SHRINK_STEP ** cachedStep}em`;
      return;
    }

    const maxHeight = wordsH * HERO_SHARE;
    let lastStep = -1;
    const fitsAt = (step: number) => {
      lastStep = step;
      el.style.fontSize = `${baseScale * SHRINK_STEP ** step}em`;
      return el.offsetHeight <= maxHeight && el.scrollWidth <= el.clientWidth + 1;
    };
    let best = 0;
    if (!fitsAt(0)) {
      let low = 1;
      let high = MAX_SHRINKS - 1;
      best = MAX_SHRINKS;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (fitsAt(mid)) {
          best = mid;
          high = mid - 1;
        } else {
          low = mid + 1;
        }
      }
      if (lastStep !== best) {
        el.style.fontSize = `${baseScale * SHRINK_STEP ** best}em`;
      }
    }
    cache.delete(cacheKey);
    cache.set(cacheKey, best);
    if (cache.size > FIT_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }, [
    text,
    hasSyllables,
    isRtl,
    isTextOnly,
    place,
    size,
    roomResizeTick,
    roomRef,
    enclosingRoomRef,
    fitCacheRef,
    lastMeasuredRef,
  ]);

  return (
    <LeaveInPlace isLeaving={!isPresent} elRef={boxRef}>
      <motion.div
        ref={boxRef}
        exit={{ opacity: 0, y: '-0.28em', transition: { duration: 0.17, ease: 'easeIn' } }}
        className="w-full"
      >
        {line && isInstrumentalLine(line) ? (
          <LyricsBreak
            startMs={startMs}
            endMs={endMs}
            isActive
            isRunning={isRunning}
            getPositionMs={getPositionMs}
          />
        ) : (
          <p
            ref={textRef}
            aria-live="off"
            className={cn(
              'font-[780] text-balance',
              // Arabic letters hold on to each other, and closer together they would overlap.
              isRtl ? 'leading-[1.3]' : 'leading-[1.04] tracking-[-0.042em]',
            )}
          >
            {line?.syllables?.length ? (
              <span
                className="lyrics-record-word inline-block leading-[1.12]"
                style={{ animationDelay: `${FIRST_WORD_MS}ms` }}
              >
                <SungText
                  syllables={line.syllables}
                  getPositionMs={getPositionMs}
                  getRenderPositionMs={getRenderPositionMs}
                  isRtl={isRtl}
                  isRunning={isRunning}
                  playbackSpeed={playbackSpeed}
                  clockKey={clockKey}
                />
              </span>
            ) : (
              (text.match(/\S+\s*/g) ?? []).map((word, index) => (
                <span
                  key={index}
                  className="lyrics-record-word inline-block whitespace-pre"
                  style={{ animationDelay: `${FIRST_WORD_MS + index * NEXT_WORD_MS}ms` }}
                >
                  {word}
                </span>
              ))
            )}
          </p>
        )}
      </motion.div>
    </LeaveInPlace>
  );
}

const RING_RADIUS = 48.6;

function DiscProgressCircle({ progress, color }: { progress: number; color: string }) {
  return (
    <circle
      cx="50"
      cy="50"
      r={RING_RADIUS}
      pathLength="1"
      fill="none"
      stroke={color}
      strokeWidth="1.8"
      strokeDasharray={`${Math.min(1, Math.max(0, progress))} 1`}
      className="transition-[stroke] duration-700"
    />
  );
}

const LiveDiscProgress = memo(function LiveDiscProgress({ color }: { color: string }) {
  const { progress } = usePlayerProgress();
  return <DiscProgressCircle progress={progress} color={color} />;
});

function Disc({
  face,
  progress,
  color,
  isSpinning,
  turn,
}: {
  face: RecordFace | null;
  progress?: number;
  color: string;
  isSpinning: boolean;
  /** The light on the record moves a little whenever this changes. */
  turn: number;
}) {
  const stage = useMoodStage();
  const pageHidden = useSyncExternalStore(watchVisibility, isPageHidden, () => false);
  const discPart = useMoodPart('disc');
  const spinPart = useMoodPart('spin');
  return (
    <div className="lyrics-record-disc absolute top-0 left-0">
      <div ref={discPart} className="absolute inset-0">
        <div className="lyrics-record-vinyl absolute inset-0 rounded-full" />
        <div
          className="record-sheen lyrics-record-sheen absolute inset-0 rounded-full"
          style={{ transform: `rotate(${((turn * 7) % 36) - 18}deg)` }}
        />
        <MoodRings />
        <div className="lyrics-record-face absolute top-1/2 left-1/2">
          {/* Scale from the label's center so the ring never depends on intrinsic SVG sizing. */}
          <svg viewBox="0 0 100 100" className="absolute inset-0 size-full scale-[1.14] -rotate-90">
            <circle cx="50" cy="50" r="49.4" fill="#0d0d11" />
            <circle
              cx="50"
              cy="50"
              r={RING_RADIUS}
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="1.8"
            />
            {progress !== undefined ? (
              <DiscProgressCircle progress={progress} color={color} />
            ) : (
              <LiveDiscProgress color={color} />
            )}
          </svg>
          <div
            ref={spinPart}
            data-moves={stage?.movesAnyway || undefined}
            className="record-label lyrics-record-spin absolute inset-0 overflow-hidden rounded-full bg-[#17171c]"
            style={{ animationPlayState: isSpinning && !pageHidden ? 'running' : 'paused' }}
          >
            {face && <AvatarPicture name={face.name} imageUrl={face.imageUrl} onRecord />}
          </div>
          <div className="record-spindle absolute inset-[47.2%] rounded-full bg-[#09090b]" />
        </div>
      </div>
    </div>
  );
}
