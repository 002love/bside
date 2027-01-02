import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { fadeIn, playGlide, prepareGlide, useReducedMotion } from '@/lib/glide';
import {
  RETURN_AFTER_MS,
  maxScrollTop,
  scrollTopFor,
  shareAt,
  sungShare,
  type SungPlace,
  type TextSize,
} from '@/lib/lyricsScroll';

/** A report this far from where the song should be by now is a jump, not a late report. */
const SEEK_MS = 1_500;
/** While nothing moves, it is enough to look this often whether it is time to go on. */
const LOOK_AGAIN_MS = 100;
/** Steps this small cannot be seen. Moving with every frame would only cost more, not look better. */
const STEP_PX = 0.25;
const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];

function watchVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

const isPageHidden = () => document.visibilityState === 'hidden';

interface Options {
  /** Whether there are words without times to scroll. */
  isUntimed: boolean;
  trackUri: string | null;
  /** 0 if nobody knows, and then nothing scrolls. */
  durationMs: number;
  positionMs: number;
  /** Changes with every report about the position, even if it is the same one. */
  positionAt?: number;
  isRunning: boolean;
  getPositionMs: () => number;
  /** The room, which scrolls, and everything in it as one element. */
  scrollRef: RefObject<HTMLElement | null>;
  columnRef: RefObject<HTMLElement | null>;
  measure: () => TextSize | null;
}

/**
 * Lets words without times go along with the song, by a guess at how much of them is over. Whoever
 * scrolls them knows better, and from there they go on. Returns whether they move by themselves.
 */
export function useUntimedScroll({
  isUntimed,
  trackUri,
  durationMs,
  positionMs,
  positionAt,
  isRunning,
  getPositionMs,
  scrollRef,
  columnRef,
  measure,
}: Options): boolean {
  const isCalm = useReducedMotion();
  const isHidden = useSyncExternalStore(watchVisibility, isPageHidden, () => false);
  const [fits, setFits] = useState(false);
  const isOn = isUntimed && durationMs > 0 && !isCalm && !fits;

  const sizeRef = useRef<TextSize | null>(null);
  const correctedRef = useRef<SungPlace | null>(null);
  /** Where the text belongs, where it was put, and how much of that the browser has scrolled. */
  const topRef = useRef({ wanted: 0, shown: 0, scrolled: 0 });
  /** `touchedAt` is null while the text follows the song. */
  const readerRef = useRef({
    touchedAt: null as number | null,
    isPressing: false,
    isSelecting: false,
    isHolding: false,
  });

  /** Takes the text as it is, wherever the reader or the browser has moved it. */
  const settle = useCallback(() => {
    // Read scrollTop BEFORE clearing transform so we never trigger a write→read forced layout.
    const top = scrollRef.current?.scrollTop ?? 0;
    if (columnRef.current) columnRef.current.style.transform = '';
    topRef.current = { wanted: top, shown: top, scrolled: top };
  }, [scrollRef, columnRef]);

  /** Puts the text where the song is, unless the reader has it. Returns whether it is on its way. */
  const follow = useCallback(
    (glides = false): boolean => {
      const container = scrollRef.current;
      const column = columnRef.current;
      const size = sizeRef.current;
      if (!container || !column || !size) return false;

      const reader = readerRef.current;
      const { touchedAt } = reader;
      if (
        reader.isPressing ||
        reader.isSelecting ||
        (touchedAt != null && performance.now() - touchedAt < RETURN_AFTER_MS)
      ) {
        if (!reader.isHolding) settle();
        reader.isHolding = true;
        return false;
      }
      const wasHeld = reader.isHolding;
      reader.isHolding = false;

      const position = getPositionMs();
      let share = sungShare(position, durationMs, correctedRef.current);
      if (touchedAt != null) {
        reader.touchedAt = null;
        settle();
        share = shareAt(topRef.current.scrolled, size, share);
        correctedRef.current = { positionMs: position, share };
      }

      const wanted = scrollTopFor(share, size);
      const isOnItsWay = wanted !== topRef.current.wanted;
      topRef.current.wanted = wanted;
      const from = topRef.current.shown;
      const top = Math.round(wanted / STEP_PX) * STEP_PX;
      if (top === from) return isOnItsWay;
      topRef.current.shown = top;

      const shouldScroll = Math.round(top) !== Math.round(from);
      const maxInt = Math.floor(maxScrollTop(size));
      const nextScrolled = Math.min(maxInt, Math.max(0, Math.round(top)));
      const shouldAnimate = (glides || wasHeld) && Math.abs(top - from) >= 1;
      const shouldFade = shouldAnimate && Math.abs(top - from) > size.roomHeight;

      // Pass 1 (READS ONLY): read computed translate before mutating scrollTop/transform.
      const pendingGlide =
        shouldAnimate && !shouldFade
          ? prepareGlide(
              [{ el: column, from: -from, to: -top, order: 0, height: size.contentHeight }],
              size.roomHeight,
            )
          : null;

      // Pass 2 (WRITES ONLY): apply scroll and sub-pixel transform without reading back scrollTop.
      if (shouldScroll) {
        topRef.current.scrolled = nextScrolled;
        container.scrollTo({ top: nextScrolled, behavior: 'instant' });
      }
      // Browsers scroll by whole pixels, and this slowly each of them would be seen as a jerk.
      column.style.transform = `translateY(${topRef.current.scrolled - top}px)`;

      if (shouldFade) {
        fadeIn(container);
      } else if (pendingGlide && pendingGlide.length > 0) {
        playGlide(pendingGlide);
      }
      return isOnItsWay;
    },
    [durationMs, getPositionMs, scrollRef, columnRef, settle],
  );
  const followRef = useRef(follow);
  useLayoutEffect(() => {
    followRef.current = follow;
  }, [follow]);

  // Before paint: at once when the words appear.
  useLayoutEffect(() => {
    if (!isOn) return;
    correctedRef.current = null;
    Object.assign(readerRef.current, {
      touchedAt: null,
      isPressing: false,
      isSelecting: false,
      isHolding: false,
    });
    sizeRef.current = measure();
    settle();
    followRef.current();
  }, [isOn, trackUri, measure, settle]);

  // Every report about the position. A jump forgets what the reader has corrected.
  const reportRef = useRef({ positionMs, positionAt, isRunning, at: 0 });
  useLayoutEffect(() => {
    const now = performance.now();
    const last = reportRef.current;
    // Text that fits or no longer does is no news about the song.
    const isReport =
      last.positionMs !== positionMs ||
      last.positionAt !== positionAt ||
      last.isRunning !== isRunning;
    if (!isReport) return;
    reportRef.current = { positionMs, positionAt, isRunning, at: now };
    if (!isOn) return;
    const expectedMs = last.positionMs + (last.isRunning ? now - last.at : 0);
    const isSeek = Math.abs(positionMs - expectedMs) > SEEK_MS;
    if (isSeek) {
      correctedRef.current = null;
      readerRef.current.touchedAt = null;
    }
    if (isSeek || isRunning) followRef.current(true);
  }, [isOn, positionMs, positionAt, isRunning]);

  // Another size of the room or the text leaves the words in their place.
  useEffect(() => {
    const container = scrollRef.current;
    const column = columnRef.current;
    if (!isUntimed || !container || !column || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const size = measure();
      sizeRef.current = size;
      setFits(size != null && maxScrollTop(size) <= 2);
      settle();
      followRef.current();
    });
    observer.observe(container);
    observer.observe(column);
    return () => observer.disconnect();
  }, [isUntimed, trackUri, measure, settle, scrollRef, columnRef]);

  // What the reader does with the text.
  useEffect(() => {
    const container = scrollRef.current;
    if (!isOn || !container) return;
    const reader = readerRef.current;
    const touch = () => {
      reader.touchedAt = performance.now();
    };
    const onScroll = () => {
      if (Math.abs(container.scrollTop - topRef.current.scrolled) > 1) touch();
    };
    // Before the text moves: WebKit begins so slowly that our next step would undo it.
    const pressKey = ({ key, target }: KeyboardEvent) => {
      const isForText = target === document.body || container.contains(target as Node);
      if (isForText && SCROLL_KEYS.includes(key)) touch();
    };
    const press = (event: Event) => {
      if (event instanceof MouseEvent && event.button !== 0) return;
      reader.isPressing = true;
    };
    const release = () => {
      // Letting go of text that was moved counts as well.
      if (reader.isPressing && reader.touchedAt != null) touch();
      reader.isPressing = false;
    };
    const readSelection = () => {
      const selection = document.getSelection();
      const isSelecting =
        selection != null &&
        !selection.isCollapsed &&
        selection.getRangeAt(0).intersectsNode(container);
      if (reader.isSelecting && !isSelecting) touch();
      reader.isSelecting = isSelecting;
    };
    reader.isSelecting = false;
    readSelection();

    const passive = { passive: true };
    container.addEventListener('wheel', touch, passive);
    container.addEventListener('touchmove', touch, passive);
    container.addEventListener('scroll', onScroll, passive);
    container.addEventListener('mousedown', press, passive);
    container.addEventListener('touchstart', press, passive);
    document.addEventListener('keydown', pressKey);
    document.addEventListener('selectionchange', readSelection);
    // Some of them can come without the others, for example at the end of dragging text away.
    const releases = ['mouseup', 'touchend', 'touchcancel', 'dragend', 'contextmenu'];
    releases.forEach((name) => window.addEventListener(name, release, passive));
    return () => {
      release();
      container.removeEventListener('wheel', touch);
      container.removeEventListener('touchmove', touch);
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('mousedown', press);
      container.removeEventListener('touchstart', press);
      document.removeEventListener('keydown', pressKey);
      document.removeEventListener('selectionchange', readSelection);
      releases.forEach((name) => window.removeEventListener(name, release));
    };
  }, [isOn, trackUri, scrollRef]);

  const isMoving = isOn && isRunning && !isHidden;
  useEffect(() => {
    if (!isMoving) return;
    const column = columnRef.current;
    if (column) column.style.willChange = 'transform';
    let frame = 0;
    let timer = 0;
    const step = () => {
      if (followRef.current()) frame = requestAnimationFrame(step);
      else timer = window.setTimeout(step, LOOK_AGAIN_MS);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      settle();
      if (column) column.style.willChange = '';
    };
  }, [isMoving, trackUri, settle, columnRef]);

  return isOn;
}
