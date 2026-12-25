import { expect, it } from 'vitest';
import type { CircleConnection } from '@/types/api';
import { groupFollows } from './follows';

const follow = (from: string, to: string, is_mutual = false): CircleConnection => ({
  from_uri: from,
  from_name: from,
  from_image_url: null,
  to_uri: to,
  to_name: to,
  to_image_url: null,
  is_mutual,
  first_seen_ms: 0,
});

it('has one line for a person, however many pairs there are', () => {
  const people = groupFollows(
    [
      // Both sides report the same pair.
      follow('mia', 'sam', true),
      follow('sam', 'mia', true),
      follow('me', 'mia', true),
      follow('zoe', 'mia'),
      follow('me', 'zoe'),
    ],
    'me',
  );
  expect(people.map(({ name, line }) => [name, line])).toEqual([
    ['mia', 'Mutual with sam and you · Followed by zoe'],
    ['You', 'Mutual with mia · Follow zoe'],
    ['sam', 'Mutual with mia'],
    ['zoe', 'Follows mia · Followed by you'],
  ]);
});
