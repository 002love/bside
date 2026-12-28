import { lookupAvatar } from '@/components/UserAvatar';
import { jamButtons } from '@/lib/jamApi';
import { isDjVoiceClip } from '@/lib/utils';
import type { AvatarMap } from '@/types/api';
import type { JamState } from '@/types/jam';
import type { NamedUri } from '@/types/library';
import type { PartyQueueEntry } from '@/types/party';
import type { PlayerQueueItem } from '@/types/player';

export interface Adder {
  name: string;
  imageUrl: string | null;
  /** A guest of the party, who has the face their name gives them. */
  isGuest?: boolean;
}

export type QueueMoveHandle =
  | { jamId: number }
  | { queueId: string; index: number }
  | { index: number };

export interface QueuedSong {
  /** Stays with the song when others before it are gone. */
  key: string;
  orderIndex?: number;
  uri: string;
  name: string;
  artist: string;
  coverUrl: string | null;
  /** The pages it leads to, as far as they are known. */
  artists: readonly NamedUri[];
  album: NamedUri | null;
  /** Who added it, if that is known. */
  addedBy: Adder | null;
  /** Smart Shuffle put it between the songs of the playlist. */
  isPick: boolean;
  /** How to take it out. Null for what follows by itself, and for what others added to their Jam. */
  removal: { jamId: number } | { queueId: string } | null;
  /** How to move it in the queue. Null when this queue or song cannot be reordered. */
  move: QueueMoveHandle | null;
}

export interface QueueParts {
  /** The queue of a Jam that everyone hears. Its songs cannot be played one by one. */
  isShared: boolean;
  /** What somebody put into the queue. Spotify plays it first. */
  added: QueuedSong[];
  /** What follows from the playlist or album. */
  next: QueuedSong[];
}

/** The same song can be in the queue more than once. */
function keysByUri() {
  const seen = new Map<string, number>();
  return (uri: string) => {
    const nth = seen.get(uri) ?? 0;
    seen.set(uri, nth + 1);
    return `${uri} ${nth}`;
  };
}

/** Takes the guests' songs one by one, so that two who added the same song both show. */
function guestsOf(requests: readonly PartyQueueEntry[]) {
  const waiting = requests
    .filter((entry) => entry.status === 'pending')
    .sort((a, b) => a.queued_at_ms - b.queued_at_ms);
  return (uri: string): Adder | null => {
    const index = waiting.findIndex((entry) => entry.track_uri === uri);
    if (index === -1) return null;
    const [entry] = waiting.splice(index, 1);
    // Anybody can call themselves like one of your friends, so guests have no picture.
    return { name: entry.guest_name, imageUrl: null, isGuest: true };
  };
}

function queueOfJam(jam: JamState, avatarMap: AvatarMap, selfUri: string | null): QueueParts {
  const imageOf = (name: string, isMine: boolean) => {
    const person = jam.people.find((one) => (isMine ? one.is_you : !one.is_you && one.name === name));
    return person?.image_url ?? (isMine ? lookupAvatar(avatarMap, selfUri) : null);
  };
  return {
    isShared: true,
    added: jam.queue.map((song) => ({
      key: `jam:${song.id}`,
      uri: song.uri,
      name: song.name,
      artist: song.artist_name,
      coverUrl: song.cover_url,
      artists: [],
      album: null,
      removal: jam.can_control || song.is_mine ? { jamId: song.id } : null,
      move: jam.can_control ? { jamId: song.id } : null,
      isPick: false,
      addedBy: { name: song.added_by, imageUrl: imageOf(song.added_by, song.is_mine) },
    })),
    next: [],
  };
}

export function queueParts({
  jam,
  queueNext,
  queued,
  requests,
  avatarMap,
  selfUri,
}: {
  /** The Jam that is on, if any. */
  jam: JamState | null;
  queueNext: readonly PlayerQueueItem[];
  /** How many of them somebody put there. */
  queued: number;
  /** What the guests of the party added. */
  requests: readonly PartyQueueEntry[];
  avatarMap: AvatarMap;
  selfUri: string | null;
}): QueueParts {
  // Whoever left the music of a Jam has a player and a queue of their own again.
  if (jam && jamButtons(jam).areForEveryone) return queueOfJam(jam, avatarMap, selfUri);

  const keyOf = keysByUri();
  const guestOf = guestsOf(requests);
  const isPreview = queueNext.some((item, index) => index >= queued && item.order_index !== undefined);
  const songs = queueNext.map((item, index) => {
    const isQueued = index < queued;
    return {
      key: isQueued && item.queue_id ? `q:${item.queue_id}` : keyOf(item.uri),
      orderIndex: isQueued ? undefined : item.order_index,
      uri: item.uri,
      name: item.name,
      artist: item.artist_name,
      coverUrl: item.cover_url,
      artists: item.artists ?? [],
      album:
        item.album_uri && item.album_name ? { uri: item.album_uri, name: item.album_name } : null,
      removal: item.queue_id ? { queueId: item.queue_id } : null,
      move: isDjVoiceClip(item.uri)
        ? null
        : isQueued
          ? item.queue_id
            ? { queueId: item.queue_id, index }
            : { index }
          : isPreview
            ? null
            : { index },
      addedBy: isQueued ? guestOf(item.uri) : null,
      isPick: item.is_pick ?? false,
    };
  });
  return { isShared: false, added: songs.slice(0, queued), next: songs.slice(queued) };
}
