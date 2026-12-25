import { describe, expect, it } from 'vitest';
import { matchFriends } from './SearchFriends';
import type { AvatarMap, LiveFriendItem } from '@/types/api';

const friend = (name: string, playing = false) =>
  ({ user_uri: `spotify:user:${name}`, user_name: name, user_image_url: null, playing }) as LiveFriendItem;

const map = (...people: [string, boolean?][]): AvatarMap =>
  Object.fromEntries(
    people.flatMap(([name, isSelf]) => {
      const entry = { user_uri: `spotify:user:${name}`, name, imageUrl: `${name}.jpg`, isSelf };
      return [
        [entry.user_uri, entry],
        [name.toLowerCase(), entry],
      ];
    }),
  );
const names = (typed: string, friends: LiveFriendItem[], people: AvatarMap = {}) =>
  matchFriends(typed, friends, people).map((match) => match.name);

describe('matchFriends', () => {
  it('lists the closest names first, and among those the ones who play something', () => {
    const friends = [friend('Emma'), friend('Ana Marie'), friend('marco'), friend('Maya', true)];
    expect(names('ma', friends)).toEqual(['Maya', 'marco', 'Ana Marie', 'Emma']);
    expect(matchFriends('ma', friends, {}).map((match) => match.isStart)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('does not mind accents, capitals and spaces', () => {
    expect(names(' ZOE ', [friend('Zoë')])).toEqual(['Zoë']);
    expect(names('rené', [friend('Rene')])).toEqual(['Rene']);
  });

  it('finds friends who are not in the live feed, once, and never the account itself', () => {
    const people = map(['Maya'], ['Marco'], ['Max', true]);
    const found = matchFriends('ma', [friend('Maya')], people);
    expect(found.map((match) => match.name)).toEqual(['Marco', 'Maya']);
    expect(found.map((match) => match.imageUrl)).toEqual(['Marco.jpg', 'Maya.jpg']);
    expect(found[0].live).toBeNull();
  });

  it('finds nobody without a text', () => {
    expect(names('  ', [friend('Maya')])).toEqual([]);
  });
});
