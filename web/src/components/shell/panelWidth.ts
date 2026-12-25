import { useCallback, useState } from 'react';

export interface WidthLimits {
  /** Where the width is remembered on this computer. */
  key: string;
  usual: number;
  min: number;
  max: number;
}

export const LEFT_WIDTH: WidthLimits = { key: 'bside:left-width', usual: 248, min: 200, max: 420 };
export const RIGHT_WIDTH: WidthLimits = { key: 'bside:right-width', usual: 236, min: 220, max: 420 };
/** The left panel with nothing but covers and icons. */
export const STRIP_WIDTH = 72;
/** What the page keeps between the panels. The frame has the same number in a class. */
export const PAGE_MIN_WIDTH = 480;

/** Narrower than this the left panel is not worth its place. */
const SNAP_WIDTH = 160;
const KEY_STEP = 16;

export type PanelSide = 'left' | 'right';

/** `wanted` as far as the limits and the `room` in the window go. */
export function widthWithin(limits: WidthLimits, wanted: number, room = Infinity): number {
  const max = Math.max(limits.min, Math.min(limits.max, room));
  return Math.round(Math.min(Math.max(wanted, limits.min), max));
}

/** What the left panel is when its edge is pulled to `wanted`. */
export function leftFromDrag(wanted: number): { isStrip: boolean; width: number } {
  return wanted < SNAP_WIDTH
    ? { isStrip: true, width: STRIP_WIDTH }
    : { isStrip: false, width: widthWithin(LEFT_WIDTH, wanted) };
}

/** The width an arrow key asks for. The edge goes where the arrow points. */
export function widthFromKey(side: PanelSide, width: number, key: string): number | null {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  return width + ((key === 'ArrowRight') === (side === 'left') ? KEY_STEP : -KEY_STEP);
}

export function readWidth(limits: WidthLimits, saved: string | null): number {
  const width = Number(saved);
  return saved && Number.isFinite(width) ? widthWithin(limits, width) : limits.usual;
}

/** The chosen width of a panel, remembered on this computer. */
export function usePanelWidth(limits: WidthLimits): [number, (width: number) => void] {
  const [width, setWidth] = useState(() => {
    try {
      return readWidth(limits, window.localStorage.getItem(limits.key));
    } catch {
      return limits.usual;
    }
  });
  const choose = useCallback(
    (next: number) => {
      setWidth(next);
      try {
        window.localStorage.setItem(limits.key, String(next));
      } catch {
        // Ignore storage errors (private mode / restricted webviews).
      }
    },
    [limits],
  );
  return [width, choose];
}
