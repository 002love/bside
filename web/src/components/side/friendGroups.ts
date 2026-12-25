import type { LiveFriendItem } from '@/types/api';

/**
 * Those who do not play, the latest first. What they played last does not change until they play
 * again, so nobody trades places while one reads.
 */
export function earlierFriends(friends: readonly LiveFriendItem[]): LiveFriendItem[] {
  return friends
    .filter((friend) => !friend.playing)
    .sort((a, b) => b.timestamp_ms - a.timestamp_ms || a.user_uri.localeCompare(b.user_uri));
}
