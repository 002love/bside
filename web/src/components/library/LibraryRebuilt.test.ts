import { describe, expect, it } from 'vitest';
import { asCsv, asM3u8, fileNameOf, openLabelOf } from '@/components/library/LibraryRebuilt';
import type { RebuiltTrack } from '@/types/api';

const ID = '4aawyAB9vmqN3uQ7FjRGTy';

const track = (more: Partial<RebuiltTrack> = {}): RebuiltTrack => ({
  track_uri: 'spotify:track:1',
  track_name: 'Myth',
  all_artists: 'Beach House',
  album_name: 'Bloom',
  duration_ms: 258_400,
  release_date: '2012-05-11',
  popularity: 60,
  play_count: 3,
  first_seen_ms: 1,
  last_seen_ms: 2,
  spotify_url: 'https://open.spotify.com/track/1',
  ...more,
});

describe('openLabelOf', () => {
  it('names the page that Spotify has', () => {
    expect(openLabelOf(`spotify:playlist:${ID}`, false)).toBe('Open playlist');
    expect(openLabelOf(`spotify:album:${ID}`, false)).toBe('Open album');
    expect(openLabelOf(`spotify:artist:${ID}`, false)).toBe('Open artist');
  });

  it('leads nowhere from what is private or has no page', () => {
    expect(openLabelOf(`spotify:playlist:${ID}`, true)).toBeNull();
    expect(openLabelOf('spotify:user:someone:collection', false)).toBeNull();
    expect(openLabelOf(null, false)).toBeNull();
  });
});

describe('taking the songs elsewhere', () => {
  it('writes a playlist file with lengths in seconds', () => {
    expect(asM3u8('late', [track(), track({ duration_ms: null, spotify_url: 'https://b' })])).toBe(
      '#EXTM3U\n#PLAYLIST:late\n#EXTINF:258,Beach House - Myth\nhttps://open.spotify.com/track/1\n#EXTINF:-1,Beach House - Myth\nhttps://b\n',
    );
  });

  it('writes a table and keeps commas inside their cell', () => {
    const [header, row] = asCsv([track({ all_artists: 'A, B', album_name: null, popularity: null })]).split('\n');
    expect(header).toBe('track_name,artists,album,play_count,duration_ms,release_date,popularity,spotify_url');
    expect(row).toBe('Myth,"A, B",,3,258400,2012-05-11,,https://open.spotify.com/track/1');
  });

  it('always has a name for the file', () => {
    expect(fileNameOf('Late Night / 3am!')).toBe('late-night-3am');
    expect(fileNameOf('ночь')).toBe('playlist');
  });
});
