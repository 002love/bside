import { useEffect, useMemo, useRef, type MouseEvent, type PointerEvent } from 'react';

const HOLD_MS = 450;
/** A finger is never still. Further than this, it scrolls. */
const STILL_PX = 10;

export interface LongPressHandlers {
  onPointerDown: (event: PointerEvent) => void;
  onPointerMove: (event: PointerEvent) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onClickCapture: (event: MouseEvent) => void;
  onContextMenu: (event: MouseEvent) => void;
}

/**
 * A finger that stays, or a right click. Android tells of the finger as if it was a right click,
 * iPhones do not at all. The press that ends it does not count as one.
 */
export function useLongPress(
  onLongPress: (place: { x: number; y: number }) => void,
): LongPressHandlers {
  const latest = useRef(onLongPress);
  useEffect(() => {
    latest.current = onLongPress;
  }, [onLongPress]);
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const isDone = useRef(false);

  const handlers = useMemo<LongPressHandlers>(() => {
    const stop = () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      start.current = null;
    };
    const fire = (place: { x: number; y: number }) => {
      stop();
      if (isDone.current) return;
      isDone.current = true;
      latest.current(place);
    };
    return {
      onPointerDown: ({ pointerType, clientX: x, clientY: y }) => {
        stop();
        isDone.current = false;
        if (pointerType === 'mouse') return;
        start.current = { x, y };
        timer.current = window.setTimeout(() => fire({ x, y }), HOLD_MS);
      },
      onPointerMove: ({ clientX, clientY }) => {
        const from = start.current;
        if (from && Math.hypot(clientX - from.x, clientY - from.y) > STILL_PX) stop();
      },
      onPointerUp: stop,
      onPointerCancel: stop,
      onClickCapture: (event) => {
        if (!isDone.current) return;
        isDone.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
      onContextMenu: (event) => {
        event.preventDefault();
        fire({ x: event.clientX, y: event.clientY });
      },
    };
  }, []);

  useEffect(() => handlers.onPointerCancel, [handlers]);
  return handlers;
}
