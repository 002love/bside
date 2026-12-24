import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Rows this far above and below the viewport are rendered too, so fast scrolling shows no gaps. */
const OVERSCAN_PX = 280;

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

type RowLayout = number[] | { count: number; rowHeight: number };

function viewportHeight() {
  return (typeof window !== 'undefined' && window.innerHeight) || 800;
}

function visibleRange(layout: RowLayout, top: number, height: number, overscan: number): VirtualWindow {
  const count = Array.isArray(layout) ? layout.length - 1 : layout.count;
  if (count <= 0) return { start: 0, end: 0 };
  const from = Math.max(0, top - overscan);
  const to = Math.max(0, top + height + overscan);
  const start = Array.isArray(layout)
    ? findStartIndex(layout, from)
    : Math.min(count - 1, Math.floor(from / layout.rowHeight));
  const end = Array.isArray(layout)
    ? findEndIndex(layout, to)
    : Math.ceil(to / layout.rowHeight);
  return { start, end: Math.min(count, Math.max(start + 1, end)) };
}

/** Fixed rows need only their height and count. Variable rows use offsets including total height. */
export function useVirtualWindow(
  listRef: RefObject<HTMLElement | null>,
  layout: RowLayout,
  overscanPx = OVERSCAN_PX,
): VirtualWindow {
  const count = Array.isArray(layout) ? layout.length - 1 : layout.count;
  const hasRows = count > 0;
  const [range, setRange] = useState(() => visibleRange(layout, 0, viewportHeight(), overscanPx));
  const latest = useRef({ layout, overscanPx });
  const schedule = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    latest.current = { layout, overscanPx };
    schedule.current?.();
  }, [layout, overscanPx]);

  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || !hasRows) return;
    const scroller = findScrollContainer(listEl);
    let rafId: number | null = null;

    const measure = () => {
      rafId = null;
      const { layout, overscanPx } = latest.current;
      const top = (scroller?.getBoundingClientRect().top ?? 0) - listEl.getBoundingClientRect().top;
      const next = visibleRange(layout, top, scroller?.clientHeight || viewportHeight(), overscanPx);
      setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };

    const scheduleMeasure = () => {
      if (rafId === null) rafId = window.requestAnimationFrame(measure);
    };
    schedule.current = scheduleMeasure;
    scheduleMeasure();

    const scrollTarget: EventTarget = scroller ?? window;
    scrollTarget.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure, { passive: true });
    const observer = scroller && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(scheduleMeasure)
      : null;
    if (scroller) observer?.observe(scroller);

    return () => {
      schedule.current = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      observer?.disconnect();
    };
  }, [listRef, hasRows]);

  if (!hasRows || range.end === 0 || range.start >= count) {
    return visibleRange(layout, 0, viewportHeight(), overscanPx);
  }
  return { start: range.start, end: Math.min(range.end, count) };
}
