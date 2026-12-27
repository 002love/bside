import type { LiveSnapshot } from '@/types/api';

/**
 * Who is connected and what friends play, asked for together with the password and not after it, so
 * that the app begins with the account and what was kept for it.
 */

let asked: Promise<LiveSnapshot | null> | null = null;
let answer: LiveSnapshot | null = null;

export function isLiveSnapshot(value: unknown): value is LiveSnapshot {
  return (
    typeof value === 'object' &&
    value !== null &&
    'friends' in value &&
    Array.isArray((value as LiveSnapshot).friends) &&
    'status' in value
  );
}

/**
 * Asks, unless that is known or on its way. The answer is `null` if there is none, or the dashboard
 * is locked.
 */
export function askFirstLive(): Promise<LiveSnapshot | null> {
  if (asked) return asked;
  const own = fetch('/api/live')
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null)
    .then((data: unknown) => {
      const live = isLiveSnapshot(data) ? data : null;
      if (asked === own) {
        answer = live;
        if (!live) asked = null;
      }
      return live;
    });
  asked = own;
  return own;
}

/** What the live feed begins with, if it is there by now. */
export const firstLive = (): LiveSnapshot | null => answer;

/** Hands it over to the live feed. It is only good for the start. */
export function takeFirstLive(): Promise<LiveSnapshot | null> | null {
  const taken = asked;
  asked = null;
  answer = null;
  return taken;
}
