import type { ReactNode } from 'react';
import { ThingArt } from '@/components/library/ThingArt';
import { SAMPLE_FRIENDS } from '@/components/onboarding/art';
import { UserAvatar } from '@/components/UserAvatar';
import type { LiveFriendItem } from '@/types/api';

/** Somebody with the song they play, for the pictures of the app. */
export interface LookSong {
  key: string;
  title: string;
  /** `null` for a song that is made up. */
  artist: string | null;
  cover: ReactNode;
  name: string;
  face: ReactNode;
  isPlaying: boolean;
}

/** So many covers fill every list without a repeat that shows. */
const ENOUGH = 8;

const SAMPLES: readonly LookSong[] = SAMPLE_FRIENDS.map((friend, index) => ({
  key: `sample-${friend.name}`,
  title: friend.track,
  artist: null,
  cover: friend.sleeve,
  name: friend.name,
  face: friend.face,
  isPlaying: index < 5,
}));

const fromFriend = (friend: LiveFriendItem): LookSong => ({
  key: friend.user_uri,
  title: friend.track_name,
  artist: friend.all_artists,
  cover: (
    <ThingArt kind="album" imageUrl={friend.cover_url} isStill className="h-full w-full" />
  ),
  name: friend.user_name,
  face: (
    <UserAvatar
      name={friend.user_name}
      imageUrl={friend.user_image_url}
      disableCrossfade
      className="h-full w-full"
    />
  ),
  isPlaying: friend.playing,
});

/** Your friends, or made-up ones for somebody who has none here yet, and enough covers. */
export function lookSongs(friends: readonly LiveFriendItem[]): {
  people: readonly LookSong[];
  covers: readonly LookSong[];
} {
  const own = friends.map(fromFriend);
  // The same cover twice in a row would look like a mistake.
  const byCover = new Map(
    friends.flatMap((friend, index) => (friend.cover_url ? [[friend.cover_url, own[index]]] : [])),
  );
  const covers = [...byCover.values()];
  return {
    people: own.length > 0 ? own : SAMPLES,
    covers: [...covers, ...SAMPLES.slice(0, Math.max(0, ENOUGH - covers.length))],
  };
}
