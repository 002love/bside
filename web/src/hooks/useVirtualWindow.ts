import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Rows this far above and below the viewport are rendered too, so fast scrolling shows no gaps. */
const OVERSCAN_PX = 640;

export interface VirtualWindow {
  start: number;
  /** Exclusive. */
  end: number;
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/** Binary search for the first row index whose bottom offset exceeds `targetPx`. */
export function findStartIndex(offsets: number[], targetPx: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] <= targetPx) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** Binary search for the exclusive end index whose top offset is strictly below `targetPx`. */
export function findEndIndex(offsets: number[], targetPx: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] < targetPx) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Which rows of a long list are near the viewport. `offsets` holds the top of every row and, last,
 * the height of the whole list; keep the same array while they don't change.
 */
export function useVirtualWindow(
  listRef: RefObject<HTMLElement | null>,
  offsets: number[],
): VirtualWindow {
  const [range, setRange] = useState<VirtualWindow>({ start: 0, end: 40 });

  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;

  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || offsets.length <= 1) return;

    const scroller = findScrollContainer(listEl);
    let rafId: number | null = null;

    const measure = () => {
      rafId = null;
      const curOffsets = offsetsRef.current;
      const count = curOffsets.length - 1;
      if (count <= 0) {
        setRange((prev) => (prev.start === 0 && prev.end === 0 ? prev : { start: 0, end: 0 }));
        return;
      }

      let scrollTop: number;
      let viewportHeight = window.innerHeight || 900;
      let listTop: number;

      if (scroller) {
        scrollTop = scroller.scrollTop;
        viewportHeight = scroller.clientHeight || viewportHeight;
        listTop =
          listEl.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop;
      } else {
        scrollTop = window.scrollY;
        listTop = listEl.getBoundingClientRect().top + window.scrollY;
      }

      const relStart = Math.max(0, scrollTop - listTop - OVERSCAN_PX);
      const relEnd = Math.max(0, scrollTop - listTop + viewportHeight + OVERSCAN_PX);

      const start = findStartIndex(curOffsets, relStart);
      const end = Math.min(count, Math.max(start + 1, findEndIndex(curOffsets, relEnd)));

      setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };

    const scheduleMeasure = () => {
      if (rafId != null) return;
      rafId = window.requestAnimationFrame(measure);
    };

    measure();

    const scrollTarget: EventTarget = scroller ?? window;
    scrollTarget.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (scroller && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(scroller);
    }

    return () => {
      if (rafId != null) window.cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      resizeObserver?.disconnect();
    };
  }, [listRef, offsets]);

  const count = offsets.length - 1;
  const start = Math.min(range.start, count);
  return { start, end: Math.min(Math.max(range.end, start), count) };
}
