import { useSyncExternalStore } from 'react';

const DURATION_MS = 650;
const EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const STAGGER_MS = 35;
const MAX_STAGGERED = 8;

export function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function watchReducedMotion(onChange: () => void): () => void {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  media?.addEventListener?.('change', onChange);
  return () => media?.removeEventListener?.('change', onChange);
}

/** The same for components, also when the system setting changes. */
export const useReducedMotion = (): boolean =>
  useSyncExternalStore(watchReducedMotion, prefersReducedMotion, () => false);

/** How far a glide that is still going on has moved the element away from its place. */
function offsetNow(el: HTMLElement): number {
  return parseFloat(getComputedStyle(el).translate?.split(' ')[1] ?? '') || 0;
}

export interface GlidingLine {
  el: HTMLElement;
  /** Where its upper edge was and is, seen from the upper edge of the room. */
  from: number;
  to: number;
  /** How many lines below the first one that moves. */
  order: number;
}

/**
 * Lets lines that already are at their new place arrive there from their old one, each a little
 * after the one above it. The browser moves them, so it stays smooth while the page is busy.
 */
export function glide(lines: readonly GlidingLine[], roomHeight: number): void {
  if (prefersReducedMotion()) return;
  // Pass 1: read geometry and computed translate for every line before starting any animations
  // so DOM reads and writes never interleave into forced synchronous layouts.
  const pending: { el: HTMLElement; delta: number; delay: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const { el, from, to, order } = lines[i];
    if (typeof el.animate !== 'function') return;
    if (from === to) continue;
    const height = el.offsetHeight;
    const isSeen = (top: number) => top < roomHeight && top + height > 0;
    if (!isSeen(from) && !isSeen(to)) continue;
    const left = offsetNow(el);
    pending.push({
      el,
      delta: from - to + left,
      // A line that is still moving goes on at once, otherwise it would stop for a moment.
      delay: left === 0 ? Math.min(MAX_STAGGERED, Math.max(0, order)) * STAGGER_MS : 0,
    });
  }
  // Pass 2: write all animations after all reads have completed.
  for (let i = 0; i < pending.length; i++) {
    const { el, delta, delay } = pending[i];
    el.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }], {
      duration: DURATION_MS,
      easing: EASING,
      delay,
      fill: 'backwards',
    });
  }
}

/** For places too far apart to glide between, and for text that got another size. */
export function fadeIn(el: HTMLElement, from = 0): void {
  if (prefersReducedMotion() || typeof el.animate !== 'function') return;
  el.animate([{ opacity: from }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
}
