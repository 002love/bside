import { placePage } from '@/hooks/useVirtualWindow';

/** How long a page that somebody came back to waits for its content to be as long as it was. */
const PATIENCE_MS = 8_000;
const HANDS = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

/** How far each visit to a page was scrolled, by `stepKey` of the router. */
const places = new Map<string, number>();

export const placeOf = (step: string): number => places.get(step) ?? 0;

/**
 * Puts `scroller` where it was during this visit, which is the top for a new one, and remembers it
 * from then on. Content that is still loading makes the page too short at first: it gets there once
 * the page is long enough, unless somebody scrolls first. Returns what to call when leaving.
 */
export function keepScroll(scroller: HTMLElement, step: string): () => void {
  const wanted = placeOf(step);
  const goThere = () => {
    placePage(scroller, wanted);
    return scroller.scrollTop >= wanted - 1;
  };

  let waiting: ResizeObserver | null = null;
  let patience: number | undefined;
  const stopWaiting = () => {
    window.clearTimeout(patience);
    waiting?.disconnect();
    waiting = null;
  };
  const remember = () => {
    if (!waiting) places.set(step, scroller.scrollTop);
  };

  const content = scroller.firstElementChild;
  if (!goThere() && content && typeof ResizeObserver !== 'undefined') {
    waiting = new ResizeObserver(() => {
      if (goThere()) stopWaiting();
    });
    waiting.observe(content);
    patience = window.setTimeout(stopWaiting, PATIENCE_MS);
  }

  scroller.addEventListener('scroll', remember, { passive: true });
  for (const hand of HANDS) scroller.addEventListener(hand, stopWaiting, { passive: true });
  return () => {
    stopWaiting();
    scroller.removeEventListener('scroll', remember);
    for (const hand of HANDS) scroller.removeEventListener(hand, stopWaiting);
  };
}
