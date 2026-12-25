import { useSyncExternalStore } from 'react';
import { listenToServer } from '@/lib/appStream';

/*
 * Whether bside itself still answers. Without this a page whose server was closed looks alive:
 * friends go on playing, and every button fails with words of its own.
 */

/** A stream also breaks when bside starts anew or a laptop wakes up. Most of them are back by then. */
const FIRST_LOOK_MS = 1_500;
const NEXT_LOOK_MS = 4_000;
const LONGEST_ANSWER_MS = 8_000;
/** Something in between answers for a server that is gone. */
const FROM_IN_BETWEEN = [502, 503, 504];

let isGone = false;
let timer: number | undefined;
let stopListening: (() => void) | null = null;
const watchers = new Set<() => void>();

function set(next: boolean): void {
  if (isGone === next) return;
  isGone = next;
  for (const watcher of [...watchers]) watcher();
}

async function answers(): Promise<boolean> {
  const tooLong = new AbortController();
  const limit = window.setTimeout(() => tooLong.abort(), LONGEST_ANSWER_MS);
  try {
    const { status } = await fetch('/api/auth/status', { cache: 'no-store', signal: tooLong.signal });
    return !FROM_IN_BETWEEN.includes(status);
  } catch {
    return false;
  } finally {
    window.clearTimeout(limit);
  }
}

function lookIn(ms: number): void {
  window.clearTimeout(timer);
  const own = window.setTimeout(async () => {
    const isThere = await answers();
    // The stream came back in the meantime, or nobody watches any more.
    if (timer !== own) return;
    set(!isThere);
    if (!isThere) lookIn(NEXT_LOOK_MS);
  }, ms);
  timer = own;
}

function stopLooking(): void {
  window.clearTimeout(timer);
  timer = undefined;
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  stopListening ??= listenToServer({
    on: {},
    onOpen: () => {
      stopLooking();
      set(false);
    },
    onLost: () => {
      if (!isGone) lookIn(FIRST_LOOK_MS);
    },
  });
  return () => {
    watchers.delete(watcher);
    if (watchers.size > 0) return;
    stopLooking();
    stopListening?.();
    stopListening = null;
    isGone = false;
  };
}

/** True as long as bside does not answer. */
export const useServerGone = (): boolean => useSyncExternalStore(watch, () => isGone, () => false);
