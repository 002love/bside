import { isOnThisComputer } from '@/lib/pictures';
import type { PlayerSnapshot } from '@/types/player';

/**
 * bside says at what time of its own clock a song was where. When it runs on another computer, that
 * clock can be a little ahead or behind, and the lights and the lyrics would be just as wrong. So we
 * ask what time it is over there.
 */
const TRIES = 6;
/** Answers that took longer than this say too little about the time. */
const MAX_ROUND_TRIP_MS = 1_500;
/** Both clocks drift, and a computer that slept can come back with another time. */
export const CLOCK_CHECK_MS = 10 * 60_000;

export interface ClockAnswer {
  askedAt: number;
  serverAt: number;
  answeredAt: number;
}

/**
 * By how much the clock of the server is ahead. The quickest answer knows it best. It is 0 when the
 * difference is smaller than what the way there and back can explain, as on one computer, and null
 * when no answer is good enough.
 */
export function clockAhead(answers: readonly ClockAnswer[]): number | null {
  let best: ClockAnswer | null = null;
  for (const answer of answers) {
    const tookMs = answer.answeredAt - answer.askedAt;
    if (!Number.isFinite(answer.serverAt) || tookMs < 0 || tookMs > MAX_ROUND_TRIP_MS) continue;
    if (!best || tookMs < best.answeredAt - best.askedAt) best = answer;
  }
  if (!best) return null;
  const ahead = best.serverAt - (best.askedAt + best.answeredAt) / 2;
  const doubt = (best.answeredAt - best.askedAt) / 2 + 2;
  return Math.abs(ahead) <= doubt ? 0 : Math.round(ahead);
}

async function askServer(): Promise<ClockAnswer | null> {
  try {
    const askedAt = Date.now();
    const response = await fetch('/api/player/clock', { cache: 'no-store' });
    const answeredAt = Date.now();
    if (!response.ok) return null;
    const body = (await response.json()) as { now_ms?: unknown };
    return typeof body.now_ms === 'number' ? { askedAt, serverAt: body.now_ms, answeredAt } : null;
  } catch {
    return null;
  }
}

/** Asks the server for its time, a few times in a row, and tells by how much it is ahead. */
export async function measureClockAhead(host?: string): Promise<number | null> {
  // On loopback the browser and server share the OS clock, so the offset is 0 without any round trips.
  if (isOnThisComputer(host)) return 0;
  const answers: ClockAnswer[] = [];
  for (let index = 0; index < TRIES; index += 1) {
    const answer = await askServer();
    if (!answer) break;
    answers.push(answer);
  }
  return clockAhead(answers);
}

/** The same moment of the song on the clock of this browser. */
export function toBrowserClock(snapshot: PlayerSnapshot, aheadMs: number): PlayerSnapshot {
  if (aheadMs === 0) return snapshot;
  const shift = (atMs: number) => (atMs > 0 ? Math.max(1, atMs - aheadMs) : atMs);
  return {
    ...snapshot,
    position_timestamp_ms: shift(snapshot.position_timestamp_ms),
    updated_at_ms: shift(snapshot.updated_at_ms),
  };
}
