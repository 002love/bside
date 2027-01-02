import { useEffect, useLayoutEffect, useRef } from 'react';
import { isTypingTarget } from '@/lib/nowPlaying';
import { whatIsOnTop } from '@/lib/onTop';

/** Set on a dialog that has nothing to press, so that Space keeps pausing the music. */
export const SPACE_PLAYS = 'data-space-plays';

const PRESSED_BY_SPACE = 'button, a, summary, select, [role="button"], [role="slider"]';

/**
 * Space pauses and plays. Whoever goes from button to button with Tab presses them with it, as
 * everywhere. After a click with the mouse the button has the focus as well, but nobody means it
 * with the next Space.
 */
export function useSpaceKey(onSpace: () => void, isOn: boolean): void {
  const act = useRef(onSpace);
  useLayoutEffect(() => {
    act.current = onSpace;
  }, [onSpace]);

  useEffect(() => {
    if (!isOn) return;
    let isMouse = false;
    let isTaken = false;
    const handlePointer = () => {
      isMouse = true;
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space') {
        if (event.key === 'Tab' || event.key.startsWith('Arrow')) isMouse = false;
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (isTypingTarget(event.target)) return;
      const top = whatIsOnTop();
      if (top && !top.hasAttribute(SPACE_PLAYS)) return;
      const { target } = event;
      if (!isMouse && target instanceof Element && target.closest(PRESSED_BY_SPACE)) return;
      event.preventDefault();
      isTaken = true;
      if (!event.repeat) act.current();
    };
    // Firefox presses a button when Space goes up again.
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !isTaken) return;
      isTaken = false;
      event.preventDefault();
    };
    window.addEventListener('pointerdown', handlePointer, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('pointerdown', handlePointer, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [isOn]);
}
