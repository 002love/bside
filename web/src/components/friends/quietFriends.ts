import { isPlaying, sameUser, type FriendPerson } from '@/components/friend/people';
import type { FriendSummary, LiveFriendItem } from '@/types/api';

/** Somebody who is not playing, and the account itself, with the last song known. */
export interface QuietFriend {
  uri: string;
  name: string;
  imageUrl: string | null;
  isSelf: boolean;
  song: { name: string; artists: string } | null;
  /** When that was. Null while it plays, which only the account itself can do here. */
  atMs: number | null;
  live: LiveFriendItem | null;
}

function lastSong(
  person: FriendPerson,
  summary: FriendSummary | undefined,
): Pick<QuietFriend, 'song' | 'atMs'> {
  const { live } = person;
  // Spotify forgets what somebody played after a while. The archive does not.
  const fromArchive =
    summary?.latest_track_name && summary.last_active_ms > (live?.timestamp_ms ?? 0);
  if (live?.track_name && !fromArchive) {
    return {
      song: { name: live.track_name, artists: live.all_artists },
      atMs: live.playing ? null : live.timestamp_ms,
    };
  }
  if (!summary?.latest_track_name) return { song: null, atMs: null };
  return {
    song: { name: summary.latest_track_name, artists: summary.latest_artist_name },
    atMs: summary.last_active_ms,
  };
}

/** Everyone who is not among the records above, the ones who played last first and oneself at the end. */
export function quietFriends(
  people: readonly FriendPerson[],
  summaries: readonly FriendSummary[],
): QuietFriend[] {
  return people
    .filter((person) => person.isSelf || !isPlaying(person))
    .map((person) => ({
      uri: person.uri,
      name: person.name,
      imageUrl: person.imageUrl,
      isSelf: person.isSelf,
      live: person.live,
      ...lastSong(
        person,
        summaries.find((summary) => sameUser(summary.user_uri, person.uri)),
      ),
    }))
    .sort((a, b) => Number(a.isSelf) - Number(b.isSelf) || (b.atMs ?? 0) - (a.atMs ?? 0));
}
