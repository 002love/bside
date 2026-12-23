import { describe, expect, it } from 'vitest';
import { spotifyHistoryShare } from './spotifyHistory';

describe('spotifyHistoryShare', () => {
  it('says nothing while every play was recorded by bside', () => {
    expect(spotifyHistoryShare({ total_plays: 40, imported_plays: 0 })).toBeNull();
  });

  it('says how many plays Spotify already knew about', () => {
    expect(spotifyHistoryShare({ total_plays: 2_400, imported_plays: 1_180 })).toBe(
      '1,180 of them from your Spotify history',
    );
  });

  it('says so when nothing has been recorded yet', () => {
    expect(spotifyHistoryShare({ total_plays: 312, imported_plays: 312 })).toBe(
      'all from your Spotify history',
    );
  });

  it('does not say "all" about a single play', () => {
    expect(spotifyHistoryShare({ total_plays: 1, imported_plays: 1 })).toBe(
      'from your Spotify history',
    );
  });
});
