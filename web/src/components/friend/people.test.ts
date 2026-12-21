import { describe, expect, it } from 'vitest';
import { buildPeople, findPerson, resolveHeroTrack, unknownPerson } from './people';
import type {
  AvatarMap,
  LiveFriendItem,
  LiveSnapshot,
  OverviewResponse,
  StoredProfile,
} from '@/types/api';

const user = (id: string) => `spotify:user:${id}`;

function profile(id: string, extra: Partial<StoredProfile> = {}): StoredProfile {
  return {
    user_uri: user(id),
    user_name: id,
    image_url: null,
    color: null,
    followers_count: null,
    following_count: null,
    recently_played_artists: [],
    public_playlists: [],
    first_seen_ms: 0,
    updated_at_ms: 0,
    ...extra,
  };
}

function live(id: string, extra: Partial<LiveFriendItem> = {}): LiveFriendItem {
  return {
    user_uri: user(id),
    user_name: id,
    user_image_url: null,
    playing: true,
    timestamp_ms: 1_000,
    item_type: 'track',
    track_uri: 'spotify:track:live',
    track_name: 'Live track',
    all_artists: 'Artist',
    album_name: null,
    cover_url: null,
    duration_ms: null,
    popularity: null,
    explicit: null,
    release_date: null,
    context_name: null,
    context_uri: null,
    context_type: null,
    context_owner: null,
    context_is_private: false,
    spotify_url: '',
    ...extra,
  };
}

function snapshot(friends: LiveFriendItem[]): LiveSnapshot {
  return {
    connected: true,
    status: 'live',
    message: null,
    account: null,
    updated_at_ms: null,
    poll_interval_secs: 30,
    friends,
  };
}

function overview(data: { recent?: object[]; friends?: object[] }): OverviewResponse {
  return {
    recent_listens: data.recent ?? [],
    friends_summary: data.friends ?? [],
  } as unknown as OverviewResponse;
}

describe('buildPeople', () => {
  it('puts playing friends first and you last, even when you are playing', () => {
    const people = buildPeople({
      profiles: [profile('anna'), profile('me'), profile('zoe'), profile('bob')],
      avatarMap: {},
      snapshot: snapshot([live('zoe'), live('me'), live('bob', { playing: false })]),
      selfUri: user('me'),
    });
    expect(people.map((p) => p.name)).toEqual(['zoe', 'anna', 'bob', 'me']);
    expect(people.at(-1)?.isSelf).toBe(true);
  });

  it('includes people without a stored profile', () => {
    const avatarMap: AvatarMap = {
      [user('cleo')]: { user_uri: user('cleo'), name: 'Cleo', imageUrl: 'cleo.jpg' },
      cleo: { user_uri: user('cleo'), name: 'Cleo', imageUrl: 'cleo.jpg' },
    };
    const people = buildPeople({
      profiles: [],
      avatarMap,
      snapshot: snapshot([live('dan')]),
      selfUri: null,
    });
    expect(people.map((p) => [p.name, p.imageUrl, p.profile])).toEqual([
      ['dan', null, null],
      ['Cleo', 'cleo.jpg', null],
    ]);
  });

  it('merges one person known under differently cased URIs', () => {
    const people = buildPeople({
      profiles: [profile('Anna', { image_url: 'profile.jpg' })],
      avatarMap: {},
      snapshot: snapshot([live('anna', { user_image_url: 'live.jpg' })]),
      selfUri: null,
    });
    expect(people).toHaveLength(1);
    expect(people[0].imageUrl).toBe('profile.jpg');
    expect(people[0].live?.playing).toBe(true);
  });
});

describe('findPerson', () => {
  const people = buildPeople({
    profiles: [profile('anna123', { user_name: 'Other' }), profile('anna', { user_name: 'Anna' })],
    avatarMap: {},
    snapshot: null,
    selfUri: null,
  });

  it('matches whole URIs and names only', () => {
    expect(findPerson(people, user('anna'))?.name).toBe('Anna');
    expect(findPerson(people, 'anna')?.uri).toBe(user('anna'));
    expect(findPerson(people, user('ann'))).toBeNull();
    expect(findPerson(people, null)).toBeNull();
  });
});

describe('resolveHeroTrack', () => {
  const anna = unknownPerson(user('anna'));

  it('prefers the live feed', () => {
    const track = resolveHeroTrack({ ...anna, live: live('anna') }, null);
    expect(track).toMatchObject({ playing: true, trackName: 'Live track', startedMs: 1_000 });
  });

  it('falls back to their latest play, skipping rows of somebody else', () => {
    const row = { track_uri: 'spotify:track:1', all_artists: 'A', played_at_ms: 5 };
    const track = resolveHeroTrack(
      anna,
      overview({
        recent: [
          { ...row, user_uri: user('anna123'), track_name: 'Not hers' },
          { ...row, user_uri: user('anna'), track_name: 'Hers' },
        ],
      }),
    );
    expect(track).toMatchObject({ playing: false, trackName: 'Hers' });
  });

  it('uses the all-time summary when the period is empty', () => {
    const track = resolveHeroTrack(
      anna,
      overview({
        friends: [
          {
            user_uri: user('anna'),
            latest_track_name: 'Old one',
            latest_track_uri: 'spotify:track:2',
            latest_artist_name: 'B',
            last_active_ms: 9,
          },
        ],
      }),
    );
    expect(track).toMatchObject({ playing: false, trackName: 'Old one', startedMs: 9 });
  });

  it('has nothing for someone who never played', () => {
    expect(resolveHeroTrack(anna, overview({}))).toBeNull();
    expect(resolveHeroTrack(anna, null)).toBeNull();
  });
});
