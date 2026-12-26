import { useEffect, useState } from 'react';

/** Minimum interval between pointermove idle-timer resets while already active. */
const ACTIVITY_THROTTLE_MS = 250;

/** True while the user has recently moved the pointer or pressed a key. */
export function useRecentActivity(idleMs: number): boolean {
  const [active, setActive] = useState(true);

  useEffect(() => {
    let isCurrentlyActive = true;
    let lastWakeAt = performance.now();
    let lastPointer: { x: number; y: number } | null = null;
    let timer = window.setTimeout(() => {
      isCurrentlyActive = false;
      setActive(false);
    }, idleMs);

    const wake = () => {
      if (!isCurrentlyActive) {
        isCurrentlyActive = true;
        setActive(true);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        isCurrentlyActive = false;
        setActive(false);
      }, idleMs);
      lastWakeAt = performance.now();
    };

    const onPointerOver = (event: PointerEvent) => {
      if (lastPointer === null && isCurrentlyActive && event.pointerType !== 'touch') {
        lastPointer = { x: event.clientX, y: event.clientY };
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') {
        const { clientX: x, clientY: y } = event;
        // Some browsers report a move when scrolling or animating text under a still pointer.
        if (lastPointer && lastPointer.x === x && lastPointer.y === y) return;
        lastPointer = { x, y };
      }
      if (isCurrentlyActive && performance.now() - lastWakeAt < ACTIVITY_THROTTLE_MS) return;
      wake();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') {
        lastPointer = { x: event.clientX, y: event.clientY };
      }
      wake();
    };

    window.addEventListener('pointerover', onPointerOver, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerover', onPointerOver);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', wake);
    };
  }, [idleMs]);

  return active;
}
