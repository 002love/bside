import { describe, expect, it } from 'vitest';
import {
  addedAgo,
  keepLabel,
  keptText,
  knowSongs,
  monthlyListeners,
  nameWidth,
  playingNow,
  queuedText,
  releaseDay,
  songCount,
  songLength,
  spotifyPlays,
  totalLength,
} from '@/components/library/words';

describe('words of the library', () => {
  it('counts and measures', () => {
    expect(songCount(1)).toBe('1 song');
    expect(songCount(1204)).toBe('1,204 songs');
    expect(monthlyListeners(1)).toBe('1 monthly listener');
    expect(monthlyListeners(28_544_257)).toBe('28,544,257 monthly listeners');
    expect(spotifyPlays(1_026_996_905)).toBe('1,026,996,905');
    expect(songLength(217_000)).toBe('3:37');
    expect(songLength(45_000)).toBe('0:45');
    expect(songLength(754_000)).toBe('12:34');
    expect(totalLength(20_000)).toBe('1 min');
    expect(totalLength(7_680_000)).toBe('2 h 8 min');
    expect(totalLength(7_200_000)).toBe('2 h');
  });

  it('says what went into the queue and into the library', () => {
    expect(queuedText({ added: 1, total: 1 })).toBe('Added 1 song to the queue');
    expect(queuedText({ added: 100, total: 1204 })).toBe(
      'Added the first 100 of 1,204 songs to the queue',
    );
    expect(keepLabel('spotify:artist:r', false)).toBe('Follow');
    expect(keepLabel('spotify:album:r', true)).toBe('Remove from your library');
    expect(keptText('spotify:artist:r', 'Radiohead', true)).toBe('You follow Radiohead now');
    expect(keptText('spotify:album:r', 'Kid A', true)).toBe('Saved Kid A to your library');
  });

  it('says who plays songs of a playlist', () => {
    expect(knowSongs(['kiki'])).toBe('kiki plays songs from here');
    expect(knowSongs(['kiki', 'maya'])).toBe('kiki and maya play songs from here');
    expect(knowSongs(['kiki', 'maya', 'lou', 'ren'])).toBe(
      'kiki, maya and 2 more play songs from here',
    );
  });

  it('says when a song was added by the days of the calendar', () => {
    const now = new Date(2026, 11, 25, 1).getTime();
    const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 23).getTime();
    expect(addedAgo(now, now)).toBe('today');
    expect(addedAgo(day(2026, 12, 24), now)).toBe('yesterday');
    expect(addedAgo(day(2026, 12, 23), now)).toBe('2 days ago');
    expect(addedAgo(day(2026, 12, 17), now)).toBe('last week');
    expect(addedAgo(day(2026, 11, 20), now)).toBe('last month');
    expect(addedAgo(day(2023, 6, 1), now)).toBe('3 years ago');
    expect(addedAgo(day(2026, 12, 25), now)).toBe('today');
  });

  it('gives as much of a release date as is known', () => {
    expect(releaseDay('2015-07-17')).toBe('July 17, 2015');
    expect(releaseDay('2015-07')).toBe('July 2015');
    expect(releaseDay('2015')).toBe('2015');
    expect(releaseDay('')).toBe('');
  });

  it('names who plays it', () => {
    expect(playingNow([], 'artist')).toBeNull();
    expect(playingNow(['kiki'], 'artist')).toBe('kiki is playing them right now.');
    expect(playingNow(['kiki', 'maya'], 'album')).toBe('kiki and maya are playing it right now.');
    expect(playingNow(['a', 'b', 'c', 'd'], 'playlist')).toBe(
      'a, b and 2 more are playing from it right now.',
    );
  });

  it('makes long names smaller, but not beyond two lines, and lets the longest word fit', () => {
    expect(nameWidth('U2')).toBeLessThan(nameWidth('Tame Impala'));
    const long = 'birthday, add your songs';
    expect(nameWidth(long)).toBeLessThan(nameWidth(long.replaceAll(' ', '')));
    expect(nameWidth('Donaudampfschifffahrt und mehr')).toBeGreaterThanOrEqual(
      nameWidth('Donaudampfschifffahrt') * 0.99,
    );
    // Repeated calls and bounded cache eviction return identical widths.
    const first = nameWidth('Discovery');
    for (let i = 0; i < 600; i += 1) nameWidth(`Playlist #${i}`);
    expect(nameWidth('Discovery')).toBe(first);
  });
});
