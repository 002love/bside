import { describe, expect, it } from 'vitest';
import type { ProfileEvent } from '@/types/api';
import { groupChanges, listNames } from './changes';

const NOW = new Date(2026, 11, 25, 18).getTime();
const HOUR = 3_600_000;
let id = 0;

const event = (
  name: string,
  hoursAgo: number,
  event_type: string,
  summary: string,
): ProfileEvent => ({
  id: (id += 1),
  detected_at_ms: NOW - hoursAgo * HOUR,
  detected_at_local: '',
  user_uri: `spotify:user:${name}`,
  user_name: name,
  event_type,
  summary,
});

describe('groupChanges', () => {
  it('says once what the server reports twice', () => {
    const days = groupChanges(
      [
        event('mia', 1, 'followers', 'Followers +1 (now 18)'),
        event('mia', 1, 'follower_added', 'New follower: ploverr'),
      ],
      NOW,
    );
    expect(days).toEqual([
      {
        label: 'Today',
        people: [
          { uri: 'spotify:user:mia', name: 'mia', lines: ['New follower: ploverr, 18 now'] },
        ],
      },
    ]);
  });

  it('puts one kind of change into one line, and every day under its name', () => {
    const days = groupChanges(
      [
        event('sam', 200, 'recent_artist', 'New recently played artist: Tyler, The Creator'),
        event('mia', 2, 'recent_artist', 'New recently played artist: Radiohead'),
        event('mia', 3, 'recent_artist', 'New recently played artist: SZA'),
        event('mia', 20, 'playlist_added', "Added public playlist 'it's fine'"),
        event('sam', 2.5, 'followers', 'Followers -2 (now 1200)'),
      ],
      NOW,
    );
    expect(days.map(({ label }) => label)).toEqual(['Today', 'Yesterday', 'December 17']);
    expect(days[0].people.map(({ name, lines }) => [name, ...lines])).toEqual([
      ['mia', 'New artists: Radiohead and SZA'],
      ['sam', '2 followers fewer, 1,200 now'],
    ]);
    expect(days[1].people[0].lines).toEqual(["New playlist: it's fine"]);
    expect(days[2].people[0].lines).toEqual(['New artist: Tyler, The Creator']);
  });

  it('shows what it does not know as it is', () => {
    const days = groupChanges([event('mia', 1, 'moved', 'Moved to the moon')], NOW);
    expect(days[0].people[0].lines).toEqual(['Moved to the moon']);
  });
});

describe('listNames', () => {
  it('stops before a list gets long, and never for one name', () => {
    expect(listNames(['a'])).toBe('a');
    expect(listNames(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c, d and e');
    expect(listNames(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c, d and 2 more');
  });
});
