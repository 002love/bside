import { useSyncExternalStore } from 'react';

const MINUTE_MS = 60_000;
/** Times are in whole minutes. Looking more often than that keeps them from being late. */
const LOOK_MS = 10_000;

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const month = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });

/** How long ago `ms` was, in as few letters as possible: "4 min", or "4 min ago". */
export function agoText(ms: number, nowMs: number, isSentence = false): string {
  const ago = isSentence ? ' ago' : '';
  const minutes = Math.floor((nowMs - ms) / MINUTE_MS);
  if (minutes < 1) return isSentence ? 'just now' : 'now';
  if (minutes < 60) return `${minutes} min${ago}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h${ago}`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} d${ago}`;
  const date = new Date(ms);
  const isThisYear = date.getFullYear() === new Date(nowMs).getFullYear();
  return (isThisYear ? day : month).format(date);
}

const listeners = new Set<() => void>();
let timer: number | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= window.setInterval(() => listeners.forEach((look) => look()), LOOK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.clearInterval(timer);
    timer = undefined;
  };
}

/** The same, kept current. Draws anew only when the words change, and only who asks for them. */
export function useAgo(ms: number, isSentence = false): string {
  return useSyncExternalStore(subscribe, () => agoText(ms, Date.now(), isSentence));
}
