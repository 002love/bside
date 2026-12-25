import type { ProfileEvent } from '@/types/api';

/** What changed about one person on one day, each thing in one line. */
export interface PersonChanges {
  uri: string;
  name: string;
  lines: string[];
}

export interface DayOfChanges {
  /** "Today", "Yesterday" or a date. */
  label: string;
  people: PersonChanges[];
}

const MOST_NAMES = 4;

/** "Mia, Sam and 3 more" */
export function listNames(names: readonly string[], most = MOST_NAMES): string {
  const rest = names.length - most;
  if (rest > 1) return `${names.slice(0, most).join(', ')} and ${rest} more`;
  return names.length > 1
    ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
    : (names[0] ?? '');
}

/** The name in what the server wrote about it, like "New follower: Mia". */
const NAMES: Record<string, RegExp> = {
  follower_added: /^New follower: (.+)$/s,
  follower_removed: /^Lost follower: (.+)$/s,
  following_added: /^Started following (.+)$/s,
  following_removed: /^Unfollowed (.+)$/s,
  playlist_added: /^Added public playlist '(.*)'$/s,
  playlist_removed: /^Removed public playlist '(.*)'$/s,
  recent_artist: /^New recently played artist: (.+)$/s,
  rename: /^Renamed from '.*' to '(.*)'$/s,
};
const FOLLOWERS = /^Followers ([+-]\d+)(?: \(now (\d+)\))?$/;

function linesOf(events: readonly ProfileEvent[]): string[] {
  const names = new Map<string, string[]>();
  const others: string[] = [];
  let delta = 0;
  let total: string | null = null;
  // The newest event comes first, and it knows how many followers there are now.
  for (const event of events) {
    const count = event.event_type === 'followers' ? FOLLOWERS.exec(event.summary) : null;
    const name = NAMES[event.event_type]?.exec(event.summary)?.[1];
    if (count) {
      delta += Number(count[1]);
      total ??= count[2] ? Number(count[2]).toLocaleString() : null;
    } else if (name) {
      const known = names.get(event.event_type) ?? [];
      if (!known.includes(name)) known.push(name);
      names.set(event.event_type, known);
    } else {
      others.push(event.summary);
    }
  }

  const lines: string[] = [];
  const add = (type: string, one: string, many: string) => {
    const known = names.get(type);
    if (known) lines.push(`${known.length === 1 ? one : many} ${listNames(known)}`);
  };
  add('rename', 'Now called', 'Now called');
  add('follower_added', 'New follower:', 'New followers:');
  add('follower_removed', 'Lost a follower:', 'Lost followers:');
  // Spotify counts everybody, but names only some. Without a name the number has to do.
  if (!names.has('follower_added') && !names.has('follower_removed') && delta !== 0) {
    const by = Math.abs(delta);
    const who = by === 1 ? 'follower' : 'followers';
    lines.push(delta > 0 ? `${by} new ${who}` : `${by} ${who} fewer`);
  }
  if (total !== null && lines.length > 0) lines[lines.length - 1] += `, ${total} now`;
  add('following_added', 'Now follows', 'Now follows');
  add('following_removed', 'No longer follows', 'No longer follows');
  add('playlist_added', 'New playlist:', 'New playlists:');
  add('playlist_removed', 'Removed playlist:', 'Removed playlists:');
  add('recent_artist', 'New artist:', 'New artists:');
  return [...lines, ...others];
}

const dayOf = (ms: number) => new Date(ms).toDateString();

function dayLabel(ms: number, now: number): string {
  const day = dayOf(ms);
  if (day === dayOf(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === yesterday.toDateString()) return 'Yesterday';
  const date = new Date(ms);
  const isThisYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: isThisYear ? undefined : 'numeric',
  });
}

/** Puts together what belongs together: one line for one change, one entry for a person and a day. */
export function groupChanges(events: readonly ProfileEvent[], now: number): DayOfChanges[] {
  const days = new Map<string, { label: string; people: Map<string, ProfileEvent[]> }>();
  for (const event of [...events].sort((a, b) => b.detected_at_ms - a.detected_at_ms)) {
    const key = dayOf(event.detected_at_ms);
    const day = days.get(key) ?? {
      label: dayLabel(event.detected_at_ms, now),
      people: new Map<string, ProfileEvent[]>(),
    };
    days.set(key, day);
    day.people.set(event.user_uri, [...(day.people.get(event.user_uri) ?? []), event]);
  }
  return [...days.values()].map(({ label, people }) => ({
    label,
    people: [...people].map(([uri, own]) => ({
      uri,
      name: own[0].user_name,
      lines: linesOf(own),
    })),
  }));
}
