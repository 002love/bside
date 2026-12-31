import { sameUser } from '@/components/friend/people';
import { formatContextLabel, isSingleTrackContext } from '@/lib/utils';
import type { FriendPairOverlap } from '@/types/api';

export function genrePercent(share: number) {
  return share > 0 && share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`;
}

export interface UsualHours {
  /** First hour of the window, 0-23. */
  start: number;
  /** Hour the window ends at (exclusive), 0-23; may be smaller than `start` past midnight. */
  end: number;
  hours: number;
}

const MIN_PLAYS_FOR_HOURS = 8;
const MAX_USUAL_HOURS = 8;

/**
 * The shortest stretch of the day holding at least half of someone's plays (it may cross
 * midnight). Null when there is too little to go on or the plays are spread over the day.
 */
export function findUsualHours(hourly: readonly number[]): UsualHours | null {
  const count = hourly.length;
  const total = hourly.reduce((sum, plays) => sum + plays, 0);
  if (count === 0 || total < MIN_PLAYS_FOR_HOURS) return null;

  for (let hours = 1; hours <= Math.min(MAX_USUAL_HOURS, count); hours += 1) {
    let bestStart = -1;
    let bestPlays = 0;
    for (let start = 0; start < count; start += 1) {
      let plays = 0;
      for (let i = 0; i < hours; i += 1) plays += hourly[(start + i) % count];
      if (plays > bestPlays) {
        bestPlays = plays;
        bestStart = start;
      }
    }
    if (bestStart >= 0 && bestPlays * 2 >= total) {
      return { start: bestStart, end: (bestStart + hours) % count, hours };
    }
  }
  return null;
}

export function isUsualHour(window: UsualHours | null, hour: number, count = 24): boolean {
  if (!window) return false;
  return (hour - window.start + count) % count < window.hours;
}

export function formatHour(hour: number): string {
  return `${String(hour % 24).padStart(2, '0')}:00`;
}

/** "between 19:00 and midnight", for use inside a sentence. */
export function formatUsualHours({ start, end }: UsualHours): string {
  const say = (hour: number) => (hour === 0 ? 'midnight' : formatHour(hour));
  return `between ${say(start)} and ${say(end)}`;
}

/** "42 minutes", "6.5 hours", "35 hours": rounded, because the total is an estimate anyway. */
export function formatListeningTime(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = minutes / 60;
  const rounded = hours < 10 ? Math.round(hours * 2) / 2 : Math.round(hours);
  return `${rounded.toLocaleString()} ${rounded === 1 ? 'hour' : 'hours'}`;
}

/** "in the last 30 days", or "since 14 March 2026" when looking at everything recorded. */
export function formatPeriod(days: number | null, firstPlayedMs?: number | null): string {
  if (days != null) return days === 1 ? 'in the last day' : `in the last ${days} days`;
  if (!firstPlayedMs) return 'so far';
  return `since ${new Date(firstPlayedMs).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })}`;
}

/** "A", "A and B", "A, B and C". */
export function formatNameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Elapsed time and percent of a track that started at `startedMs`. */
export function trackProgress(
  startedMs: number,
  durationMs: number | null,
  now: number,
): { elapsedMs: number; percent: number } | null {
  if (durationMs == null || durationMs <= 0) return null;
  const elapsedMs = Math.min(Math.max(0, now - startedMs), durationMs);
  return { elapsedMs, percent: (elapsedMs / durationMs) * 100 };
}

interface ContextFields {
  type?: string | null;
  uri?: string | null;
  name?: string | null;
  isPrivate?: boolean | null;
}

/** What a track was played from, or null when it was started on its own. */
export function playedFrom({ type, uri, name, isPrivate }: ContextFields): string | null {
  if (isSingleTrackContext(type, uri)) return null;
  if (name) return name;
  if (isPrivate) return 'Private playlist';
  const normalized = (type ?? '').toLowerCase();
  if (!normalized || normalized === 'other' || normalized === 'search') return null;
  return formatContextLabel(type);
}

/** Liked Songs and DJ are always private, so a lock on them would say nothing. */
export function showsPrivateLock(isPrivate?: boolean | null, type?: string | null): boolean {
  if (!isPrivate) return false;
  const normalized = (type ?? '').toLowerCase();
  return normalized !== 'dj' && normalized !== 'liked_songs' && normalized !== 'collection';
}

export interface PairPerson {
  uri: string;
  /** Every name this person may appear under in the overlap report. */
  names: readonly (string | null | undefined)[];
}

export interface FriendPairMatch {
  pair: FriendPairOverlap;
  /** Which side of the pair is you; the other one is the friend. */
  selfSide: 'a' | 'b';
}

function hasName(person: PairPerson, name: string): boolean {
  return person.names.some((candidate) => sameUser(candidate, name));
}

/** Older reports only carry display names, ordered by name and then by URI. */
export function findFriendPair(
  pairs: readonly FriendPairOverlap[],
  self: PairPerson,
  friend: PairPerson,
): FriendPairMatch | null {
  for (const pair of pairs) {
    if (pair.friend_a_uri && pair.friend_b_uri) {
      if (sameUser(self.uri, pair.friend_a_uri) && sameUser(friend.uri, pair.friend_b_uri)) {
        return { pair, selfSide: 'a' };
      }
      if (sameUser(self.uri, pair.friend_b_uri) && sameUser(friend.uri, pair.friend_a_uri)) {
        return { pair, selfSide: 'b' };
      }
      continue;
    }
    const selfIsA = hasName(self, pair.friend_a) && hasName(friend, pair.friend_b);
    const selfIsB = hasName(self, pair.friend_b) && hasName(friend, pair.friend_a);
    if (selfIsA && selfIsB) {
      return { pair, selfSide: self.uri.toLowerCase() < friend.uri.toLowerCase() ? 'a' : 'b' };
    }
    if (selfIsA) return { pair, selfSide: 'a' };
    if (selfIsB) return { pair, selfSide: 'b' };
  }

  // The user filter also matches parts of names and ids, so several pairs may come back.
  // Only a lone pair is certain to be this one.
  if (pairs.length !== 1) return null;
  const [pair] = pairs;
  if (pair.friend_a_uri && pair.friend_b_uri) return null;
  if (hasName(self, pair.friend_a) || hasName(friend, pair.friend_b)) {
    return { pair, selfSide: 'a' };
  }
  if (hasName(self, pair.friend_b) || hasName(friend, pair.friend_a)) {
    return { pair, selfSide: 'b' };
  }
  return null;
}
