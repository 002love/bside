import { describe, expect, it } from 'vitest';
import type { AvatarMap, LiveFriendItem } from '@/types/api';
import type { JamSong, JamState } from '@/types/jam';
import type { PartyQueueEntry } from '@/types/party';
import type { PlayerContext, PlayerQueueItem } from '@/types/player';
import { agoText } from './ago';
import { earlierFriends } from './friendGroups';
import { canOpenContext, playsFrom } from './playsFrom';
import { queueLanding, reorderKeys } from './queueDrag';
import { queueParts, type QueuedSong } from './queueParts';

const SELF = 'spotify:user:robin';

const item = (id: string) =>
  ({ uri: `spotify:track:${id}`, name: id, artist_name: 'Artist', cover_url: null }) as PlayerQueueItem;

const request = (id: number, song: string, guest: string, more: Partial<PartyQueueEntry> = {}) =>
  ({
    id,
    track_uri: `spotify:track:${song}`,
    guest_name: guest,
    queued_at_ms: id,
    status: 'pending',
    ...more,
  }) as PartyQueueEntry;

const jamSong = (
  id: number | null,
  addedBy: string | null,
  more: Partial<JamSong> = {},
): JamSong =>
  ({
    ...item(id !== null ? `jam${id}` : `ctx${more.context_uid ?? '1'}`),
    id,
    is_queued: id !== null,
    added_by: addedBy,
    is_mine: false,
    ...more,
  }) as unknown as JamSong;

const JAM = {
  role: 'member',
  sync: 'in_sync',
  on_a_break: false,
  can_control: false,
  context: {
    uri: 'spotify:playlist:gold',
    name: 'golden hour',
    context_type: 'playlist',
    image_url: null,
  },
  shuffle: false,
  smart_shuffle: false,
  repeat_mode: 'off',
  people: [
    { id: 0, name: 'Maya', image_url: 'maya.jpg', sync: 'in_sync', is_host: true, is_you: false },
    { id: 1, name: 'Robin', image_url: null, sync: 'in_sync', is_host: false, is_you: true },
    { id: null, name: 'Sam', sync: null, is_host: false, is_you: false },
  ],
  queue: [
    jamSong(1, 'Maya', {
      queue_id: 'q1',
      artists: [{ uri: 'spotify:artist:a', name: 'Artist A' }],
      album_uri: 'spotify:album:al',
      album_name: 'Album A',
    }),
    jamSong(2, 'Robin', { is_mine: true, queue_id: 'q2' }),
    jamSong(null, null, {
      is_queued: true,
      queue_id: 'q-host',
      name: 'hostApp',
      uri: 'spotify:track:hostApp',
    }),
    jamSong(null, null, {
      is_queued: false,
      context_uid: 'c1',
      name: 'upcoming1',
      uri: 'spotify:track:up',
      is_pick: true,
    }),
    jamSong(null, null, {
      is_queued: false,
      context_uid: null,
      name: 'upcomingDup',
      uri: 'spotify:track:up',
    }),
  ],
} as unknown as JamState;

const NOTHING = {
  jam: null,
  queueNext: [item('a'), item('b'), item('c')],
  queued: 0,
  requests: [],
  avatarMap: {} as AvatarMap,
  selfUri: SELF,
};
const names = (songs: QueuedSong[]) => songs.map((song) => song.name);
const adders = (songs: QueuedSong[]) => songs.map((song) => song.addedBy?.name ?? null);

describe('the queue', () => {
  it('keeps playback order and identifies a manual copy anywhere in it', () => {
    const { songs, isShared } = queueParts({
      ...NOTHING,
      queued: 1,
      queueNext: [
        { ...item('a'), is_queued: false },
        { ...item('a'), is_queued: true, queue_id: 'q1' },
        item('b'),
      ],
      requests: [request(1, 'a', 'Robin')],
    });
    expect(names(songs)).toEqual(['a', 'a', 'b']);
    expect(songs.map((song) => song.isQueued)).toEqual([false, true, false]);
    expect(adders(songs)).toEqual([null, 'Robin', null]);
    expect(songs.map((song) => song.removal)).toEqual([null, { queueId: 'q1' }, null]);
    expect(isShared).toBe(false);
  });

  it('knows which guest of the party added a song', () => {
    const { songs } = queueParts({
      ...NOTHING,
      queueNext: [item('a'), item('b'), item('a'), item('c'), item('d')],
      queued: 4,
      requests: [
        request(5, 'a', 'Second'),
        request(2, 'a', 'First'),
        request(1, 'b', 'Too early', { status: 'played' }),
        request(3, 'd', 'Not in the queue'),
      ],
      avatarMap: { first: { imageUrl: 'friend.jpg' } } as unknown as AvatarMap,
    });
    expect(adders(songs)).toEqual(['First', null, 'Second', null, null]);
    expect(songs[0].addedBy!.imageUrl).toBeNull();
  });

  it('knows what Smart Shuffle put between the songs of the playlist', () => {
    const queueNext = [item('a'), { ...item('b'), is_pick: true }, item('c')];
    const { songs } = queueParts({ ...NOTHING, queueNext });
    expect(songs.map((song) => song.isPick)).toEqual([false, true, false]);
  });

  it('gives every song a key that stays when the ones before it are gone', () => {
    const keys = (queue: string[]) =>
      queueParts({ ...NOTHING, queueNext: queue.map(item) }).songs.map((song) => song.key);
    const [, second, third] = keys(['x', 'a', 'b', 'a']);
    expect(keys(['a', 'b', 'a']).slice(0, 2)).toEqual([second, third]);
    expect(new Set(keys(['a', 'b', 'a'])).size).toBe(3);
  });

  it('is the one of the Jam while the buttons are for everyone', () => {
    const avatarMap = { [SELF]: { imageUrl: 'me.jpg' } } as unknown as AvatarMap;
    const shared = queueParts({ ...NOTHING, jam: JAM, avatarMap });
    expect(shared.isShared).toBe(true);
    expect(names(shared.songs)).toEqual(['jam1', 'jam2', 'hostApp', 'upcoming1', 'upcomingDup']);
    expect(shared.songs.map((song) => song.isQueued)).toEqual([true, true, true, false, false]);
    expect(shared.songs.map((song) => song.isPick)).toEqual([false, false, false, true, false]);
    expect(shared.songs[0].artists).toEqual([{ uri: 'spotify:artist:a', name: 'Artist A' }]);
    expect(shared.songs[0].album).toEqual({ uri: 'spotify:album:al', name: 'Album A' });
    expect(shared.songs.map((song) => song.uid)).toEqual(['q1', 'q2', 'q-host', 'c1', undefined]);
    expect(new Set(shared.songs.map((song) => song.key)).size).toBe(5);
    expect(shared.songs.map((song) => song.addedBy)).toEqual([
      { name: 'Maya', imageUrl: 'maya.jpg' },
      { name: 'Robin', imageUrl: 'me.jpg' },
      null,
      null,
      null,
    ]);

    // Everybody takes out their own manual songs, and whoever has control takes out any manual song
    // (including unattributed host-Spotify-app additions), never upcoming context tracks.
    const canGo = (jam: JamState) =>
      queueParts({ ...NOTHING, jam }).songs.filter((song) => song.removal).map((song) => song.name);
    expect(canGo(JAM)).toEqual(['jam2']);
    expect(canGo({ ...JAM, can_control: true })).toEqual(['jam1', 'jam2', 'hostApp']);

    // Only whoever has control can reorder the Jam queue (manual + upcoming context tracks).
    const canMove = (jam: JamState) =>
      queueParts({ ...NOTHING, jam }).songs.filter((song) => song.move).map((song) => song.name);
    expect(canMove(JAM)).toEqual([]);
    expect(canMove({ ...JAM, can_control: true })).toEqual([
      'jam1',
      'jam2',
      'hostApp',
      'upcoming1',
      'upcomingDup',
    ]);

    const left = queueParts({ ...NOTHING, jam: { ...JAM, sync: 'stepped_out' } });
    expect(left.isShared).toBe(false);
    expect(names(left.songs)).toEqual(['a', 'b', 'c']);
  });

  it('computes landing targets and reordered keys across queued and upcoming songs', () => {
    const queued = (id: string) => ({ ...item(id), queue_id: `q-${id}` });
    const { songs } = queueParts({
      ...NOTHING,
      queueNext: [queued('a'), queued('b'), queued('c'), item('d')],
      queued: 3,
    });
    const added = songs.slice(0, 3);
    expect(added.map((s) => s.move)).toEqual([
      { queueId: 'q-a', index: 0 },
      { queueId: 'q-b', index: 1 },
      { queueId: 'q-c', index: 2 },
    ]);
    expect(songs[3].move).toEqual({ index: 3 });

    // In a Smart Reorder preview, upcoming playlist songs are not individually movable.
    const preview = queueParts({
      ...NOTHING,
      queueNext: [queued('a'), { ...item('d'), order_index: 1 }],
      queued: 1,
    });
    expect(preview.songs[1].move).toBeNull();

    // Same place is a no-op; moving before another song or to the end lands cleanly.
    expect(queueLanding(added, added[0].key, 0)).toBeNull();
    expect(queueLanding(added, added[0].key, 1)).toBeNull();
    expect(queueLanding(added, added[0].key, 2)).toEqual({ toIndex: 2, before: added[2] });
    expect(queueLanding(added, added[0].key, 3)).toEqual({ toIndex: 3, before: null });
    expect(queueLanding(added, added[2].key, 0)).toEqual({ toIndex: 0, before: added[0] });
    expect(queueLanding(songs, songs[3].key, 0)).toEqual({ toIndex: 0, before: added[0] });
    expect(queueLanding(preview.songs, preview.songs[1].key, 0)).toBeNull();

    const keys = added.map((s) => s.key);
    expect(reorderKeys(keys, keys[2], keys[0])).toEqual([keys[2], keys[0], keys[1]]);
    expect(reorderKeys(keys, keys[0], null)).toEqual([keys[1], keys[2], keys[0]]);
    expect(reorderKeys(keys, keys[1], keys[1])).toEqual(keys);
  });
});

describe('what the next songs come from', () => {
  const context = (uri: string, type: string, name: string | null): PlayerContext => ({
    uri,
    name,
    context_type: type,
    image_url: null,
  });

  it('is called by its name and leads there if it has a page', () => {
    const playlist = context('spotify:playlist:abc', 'playlist', 'golden hour');
    expect(playsFrom(playlist)).toEqual({ name: 'golden hour', uri: 'spotify:playlist:abc' });
    const liked = context('spotify:user:robin:collection', 'liked_songs', null);
    expect(playsFrom(liked)).toEqual({ name: 'Liked Songs', uri: liked.uri });
    const radio = context('spotify:station:track:abc', 'station', 'Nights Radio');
    expect(playsFrom(radio)).toEqual({ name: 'Nights Radio', uri: radio.uri });
  });

  it('is nothing for a song on its own, and without a name', () => {
    expect(playsFrom(null)).toBeNull();
    expect(playsFrom(context('spotify:track:abc', 'track', 'Nights'))).toBeNull();
    expect(playsFrom(context('spotify:album:abc', 'album', null))).toBeNull();
    expect(canOpenContext(context('spotify:track:abc', 'track', 'Nights'))).toBe(false);
  });
});

describe('friends who do not play', () => {
  const friend = (name: string, timestamp_ms: number, playing = false) =>
    ({ user_uri: `spotify:user:${name}`, user_name: name, timestamp_ms, playing }) as LiveFriendItem;

  it('are sorted by when they did, whatever order they come in', () => {
    const [a, b, c] = [friend('a', 30), friend('b', 20), friend('c', 20)];
    const names = (friends: LiveFriendItem[]) => earlierFriends(friends).map((f) => f.user_name);
    expect(names([c, friend('live', 40, true), b, a])).toEqual(['a', 'b', 'c']);
    expect(names([a, b, c])).toEqual(['a', 'b', 'c']);
  });
});

describe('how long ago', () => {
  const now = new Date(2026, 11, 25, 12).getTime();
  const MIN = 60_000;

  it.each([
    [0, 'now', 'just now'],
    [4 * MIN + 59_000, '4 min', '4 min ago'],
    [60 * MIN, '1 h', '1 h ago'],
    [47 * 60 * MIN, '1 d', '1 d ago'],
  ])('says it in few letters: %d ms', (before, short, sentence) => {
    expect(agoText(now - before, now)).toBe(short);
    expect(agoText(now - before, now, true)).toBe(sentence);
  });

  it('says the day after a week, and the year after that', () => {
    expect(agoText(new Date(2026, 10, 3).getTime(), now, true)).toMatch(/3/);
    expect(agoText(new Date(2025, 10, 3).getTime(), now)).toMatch(/2025/);
  });

  it('does not count from the future when the clocks differ', () => {
    expect(agoText(now + 5_000, now)).toBe('now');
  });
});
