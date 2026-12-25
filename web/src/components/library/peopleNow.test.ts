import { describe, expect, it } from 'vitest';
import {
  fansOf,
  playsFrom,
  rimAngles,
  rimPlace,
  songFaces,
  songFans,
  type Playable,
} from '@/components/library/peopleNow';
import type { LiveFriendItem } from '@/types/api';
import type { Listener } from '@/types/library';

const live = (name: string, song: Partial<LiveFriendItem> = {}) =>
  ({
    user_uri: `spotify:user:${name}`,
    user_name: name,
    user_image_url: null,
    playing: true,
    track_uri: 'spotify:track:other',
    track_name: 'Other',
    all_artists: 'Somebody',
    album_name: null,
    context_uri: null,
    ...song,
  }) as LiveFriendItem;

const listener = (name: string, plays: number): Listener => ({
  user_uri: `spotify:user:${name}`,
  user_name: name,
  image_url: null,
  plays,
  last_played_ms: 0,
  top_song: null,
});

const tyler: Playable = { kind: 'artist', uri: 'spotify:artist:t', name: 'Tyler, The Creator' };
const hits: Playable = {
  kind: 'album',
  uri: 'spotify:album:h',
  name: 'Greatest Hits',
  artists: [{ uri: 'spotify:artist:q', name: 'Queen' }],
};
const mix: Playable = { kind: 'playlist', uri: 'spotify:playlist:m' };

describe('playsFrom', () => {
  it('finds an artist among others, also with a comma in the name', () => {
    expect(playsFrom(live('a', { all_artists: 'Kali Uchis, Tyler, The Creator' }), tyler)).toBe(true);
    expect(playsFrom(live('a', { all_artists: 'tyler, the creator' }), tyler)).toBe(true);
    expect(playsFrom(live('a', { all_artists: 'Tyler' }), tyler)).toBe(false);
  });

  it('does not take one name for a part of another', () => {
    const queen: Playable = { kind: 'artist', uri: 'spotify:artist:q', name: 'Queen' };
    expect(playsFrom(live('a', { all_artists: 'Queens of the Stone Age' }), queen)).toBe(false);
  });

  it('needs the artist for an album with a common name', () => {
    const song = { album_name: 'Greatest Hits' };
    expect(playsFrom(live('a', { ...song, all_artists: 'Queen' }), hits)).toBe(true);
    expect(playsFrom(live('a', { ...song, all_artists: 'ABBA' }), hits)).toBe(false);
  });

  it('knows a playlist by where the song is played from', () => {
    expect(playsFrom(live('a', { context_uri: mix.uri }), mix)).toBe(true);
    expect(playsFrom(live('a'), mix)).toBe(false);
  });
});

describe('fansOf', () => {
  const here = { context_uri: mix.uri };

  it('puts whoever plays it right now first, then the ones with most plays', () => {
    const fans = fansOf(
      mix,
      [listener('maya', 41), listener('kiki', 8), listener('theo', 20)],
      [live('kiki', here), live('maya')],
    );
    expect(fans.map((fan) => [fan.name, fan.live !== null])).toEqual([
      ['kiki', true],
      ['maya', false],
      ['theo', false],
    ]);
  });

  it('adds a friend who plays it for the first time', () => {
    const fans = fansOf(mix, [listener('maya', 41)], [live('lou', here)]);
    expect(fans.map((fan) => [fan.name, fan.plays])).toEqual([
      ['lou', 0],
      ['maya', 41],
    ]);
  });
});

describe('songFaces', () => {
  const avatars = Object.fromEntries(
    ['maya', 'kiki'].map((name) => {
      const uri = `spotify:user:${name}`;
      return [uri, { user_uri: uri, name, imageUrl: null }];
    }),
  );

  it('shows whoever plays the song first and nobody twice or without a name', () => {
    const faces = songFaces(
      'spotify:track:s',
      ['spotify:user:maya', 'spotify:user:kiki', 'spotify:user:gone'],
      [live('kiki', { track_uri: 'spotify:track:s' }), live('lou')],
      avatars,
    );
    expect(faces.map((face) => [face.name, face.live !== null])).toEqual([
      ['kiki', true],
      ['maya', false],
    ]);
  });
});

describe('songFans', () => {
  it('begins with whoever plays most of the songs, without oneself and the unknown', () => {
    const person = (name: string, isSelf = false) => [
      `spotify:user:${name}`,
      { user_uri: `spotify:user:${name}`, name, imageUrl: null, isSelf },
    ];
    const songs = [
      { listeners: ['spotify:user:maya', 'spotify:user:me'] },
      null,
      { listeners: ['spotify:user:kiki', 'spotify:user:maya', 'spotify:user:gone'] },
    ];
    const avatars = Object.fromEntries([person('maya'), person('kiki'), person('me', true)]);
    expect(songFans(songs, avatars).map((fan) => fan.name)).toEqual(['maya', 'kiki']);
  });
});

describe('places on the rim', () => {
  it('are even around the right side', () => {
    expect(rimAngles(0)).toEqual([]);
    expect(rimAngles(1)).toEqual([0]);
    expect(rimAngles(4)).toEqual([-48, -16, 16, 48]);
  });

  it('are on the edge of the record', () => {
    expect(rimPlace(0)).toEqual({ x: 1, y: 0.5 });
    for (const degrees of rimAngles(4)) {
      const { x, y } = rimPlace(degrees);
      expect(Math.hypot(x - 0.5, y - 0.5)).toBeCloseTo(0.5);
    }
  });
});
