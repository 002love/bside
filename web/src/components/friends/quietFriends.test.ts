import { expect, it } from 'vitest';
import type { FriendPerson } from '@/components/friend/people';
import type { FriendSummary, LiveFriendItem } from '@/types/api';
import { quietFriends } from './quietFriends';

const person = (name: string, live: Partial<LiveFriendItem> | null, isSelf = false): FriendPerson => ({
  uri: `spotify:user:${name}`,
  name,
  imageUrl: null,
  color: null,
  isSelf,
  live: live as LiveFriendItem | null,
  profile: null,
});
const summary = (name: string, track: string, last_active_ms: number) =>
  ({
    user_uri: `spotify:user:${name}`,
    user_name: name,
    latest_track_name: track,
    latest_artist_name: 'Somebody',
    last_active_ms,
  }) as FriendSummary;

it('lists everyone who is not playing, also those Spotify no longer tells about', () => {
  const friends = quietFriends(
    [
      person('plays', { playing: true, track_name: 'On', all_artists: 'A', timestamp_ms: 99 }),
      person('me', { playing: true, track_name: 'Mine', all_artists: 'B', timestamp_ms: 98 }, true),
      person('new', null),
      person('archived', null),
      person('recent', { playing: false, track_name: 'Late', all_artists: 'C', timestamp_ms: 50 }),
    ],
    [summary('archived', 'Long ago', 10), summary('recent', 'Older', 40)],
  );
  expect(friends.map(({ name, song, atMs }) => [name, song?.name ?? null, atMs])).toEqual([
    ['recent', 'Late', 50],
    ['archived', 'Long ago', 10],
    ['new', null, null],
    ['me', 'Mine', null],
  ]);
});
