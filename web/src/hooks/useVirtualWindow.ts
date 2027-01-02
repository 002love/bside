import { useLayoutEffect, useRef, useState, type Key, type RefObject } from 'react';

/** Rows this far above and below the viewport are rendered too, so fast scrolling shows no gaps. */
const OVERSCAN_PX = 280;
const PLACED = 'bside:placed';

/**
 * Puts a page somewhere before it is seen. The lists on it are told at once and have the rows for
 * that place in the next picture, and not only in the one after it.
 */
export function placePage(scroller: HTMLElement, top: number) {
  scroller.scrollTop = top;
  scroller.dispatchEvent(new Event(PLACED));
}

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
  resetKey?: Key,
): VirtualWindow {
  const count = Array.isArray(layout) ? layout.length - 1 : layout.count;
  const hasRows = count > 0;
  const [state, setState] = useState(() => ({
    key: resetKey,
    range: visibleRange(layout, 0, viewportHeight(), overscanPx),
  }));
  let range = state.range;
  if (state.key !== resetKey) {
    range = visibleRange(layout, 0, viewportHeight(), overscanPx);
    setState({ key: resetKey, range });
  }
  const latest = useRef({ layout, overscanPx, resetKey });
  const schedule = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    latest.current = { layout, overscanPx, resetKey };
    schedule.current?.();
  }, [layout, overscanPx, resetKey]);

  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || !hasRows) return;
    const scroller = findScrollContainer(listEl);
    let rafId: number | null = null;
    let cachedOffsetTop = 0;
    let cachedViewportHeight = viewportHeight();
    let metricsDirty = true;
    let hadListWidth = listEl.clientWidth > 0;
    let hadScrollerWidth = (scroller?.clientWidth ?? 0) > 0;
    let hadScrollerHeight = (scroller?.clientHeight ?? 0) > 0;

    // Ignore measurements while an ancestor hides layout (e.g. `content-visibility: hidden`),
    // so scrolled lists keep their cached metrics and range until revealed again.
    const isCollapsed = () => {
      if (listEl.clientWidth > 0) hadListWidth = true;
      if (scroller) {
        if (scroller.clientWidth > 0) hadScrollerWidth = true;
        if (scroller.clientHeight > 0) hadScrollerHeight = true;
        if (hadScrollerWidth && scroller.clientWidth === 0) return true;
        if (hadScrollerHeight && scroller.clientHeight === 0) return true;
      }
      return hadListWidth && listEl.clientWidth === 0;
    };

    const refreshMetrics = () => {
      metricsDirty = false;
      if (scroller) {
        cachedOffsetTop =
          listEl.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop;
        cachedViewportHeight = scroller.clientHeight || viewportHeight();
      } else {
        cachedOffsetTop = listEl.getBoundingClientRect().top + window.scrollY;
        cachedViewportHeight = viewportHeight();
      }
    };

    const showRange = (isEnough: (range: VirtualWindow, next: VirtualWindow) => boolean) => {
      if (isCollapsed()) return;
      if (metricsDirty) refreshMetrics();
      const { layout, overscanPx, resetKey } = latest.current;
      const scrollTop = scroller ? scroller.scrollTop : window.scrollY;
      const top = scrollTop - cachedOffsetTop;
      const next = visibleRange(layout, top, cachedViewportHeight, overscanPx);
      setState((prev) =>
        prev.key === resetKey && isEnough(prev.range, next)
          ? prev
          : { key: resetKey, range: next },
      );
    };
    const measure = () => {
      rafId = null;
      showRange((range, next) => range.start === next.start && range.end === next.end);
    };

    const scheduleMeasure = () => {
      if (rafId === null) rafId = window.requestAnimationFrame(measure);
    };

    const invalidateMetrics = () => {
      metricsDirty = true;
      if (!isCollapsed()) scheduleMeasure();
    };

    /** Adds what is missing on the page before the next picture. Rows too many have time. */
    const fillPage = () => {
      metricsDirty = true;
      showRange((range, next) => range.start <= next.start && range.end >= next.end);
    };

    schedule.current = invalidateMetrics;
    // A list that begins above the page would be empty in its first picture. The page itself is put
    // in its place after this, as effects of a parent come later. Then it asks again.
    fillPage();
    invalidateMetrics();

    const scrollTarget: EventTarget = scroller ?? window;
    scrollTarget.addEventListener(PLACED, fillPage);
    scrollTarget.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', invalidateMetrics, { passive: true });
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          if (entries?.length && entries.every((entry) => entry.contentRect?.width === 0)) {
            return;
          }
          if (isCollapsed()) return;
          invalidateMetrics();
        })
      : null;
    if (observer) {
      if (scroller) {
        observer.observe(scroller);
        const contentEl = scroller.firstElementChild;
        if (contentEl instanceof HTMLElement && contentEl !== listEl && contentEl !== scroller) {
          observer.observe(contentEl);
        }
      }
      observer.observe(listEl);
    }

    return () => {
      schedule.current = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener(PLACED, fillPage);
      scrollTarget.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', invalidateMetrics);
      observer?.disconnect();
    };
  }, [listRef, hasRows]);

  if (!hasRows || range.end === 0 || range.start >= count) {
    return visibleRange(layout, 0, viewportHeight(), overscanPx);
  }
  return { start: range.start, end: Math.min(range.end, count) };
}
