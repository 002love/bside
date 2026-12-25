import { describe, expect, it } from 'vitest';
import { lookSongs } from './lookSongs';
import type { LiveFriendItem } from '@/types/api';

const friend = (n: number) =>
  ({
    user_uri: `user:${n}`,
    user_name: `Friend ${n}`,
    user_image_url: null,
    track_name: `Song ${n}`,
    all_artists: `Artist ${n}`,
    cover_url: `https://covers.test/${n}`,
    playing: true,
  }) as unknown as LiveFriendItem;

describe('lookSongs', () => {
  it('shows both looks with samples while there are no friends', () => {
    const { people, covers } = lookSongs([]);
    expect(people.length).toBeGreaterThan(0);
    expect(covers.length).toBeGreaterThanOrEqual(8);
  });

  it('shows the songs of friends first', () => {
    const { people, covers } = lookSongs([friend(1), friend(2)]);
    expect(people.map((song) => song.title)).toEqual(['Song 1', 'Song 2']);
    expect(covers.length).toBeGreaterThanOrEqual(8);
    expect(covers.slice(0, 2).map((song) => song.title)).toEqual(['Song 1', 'Song 2']);
  });
});
