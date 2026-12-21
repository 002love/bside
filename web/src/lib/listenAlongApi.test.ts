import { describe, expect, it } from 'vitest';
import type { ListenAlongTarget } from '@/types/listenAlong';
import { computeEstimatedHostPositionMs, normalizeSpotifyUserId } from './listenAlongApi';

describe('normalizeSpotifyUserId', () => {
  it('makes every way of writing a user compare equal', () => {
    for (const form of [
      ' Jörg ',
      'spotify:user:Jörg',
      'SPOTIFY:USER:jörg',
      'https://open.spotify.com/user/j%C3%B6rg?si=abc123',
      'https://open.spotify.com/intl-de/user/j%C3%B6rg/playlists',
    ]) {
      expect(normalizeSpotifyUserId(form), form).toBe('jörg');
    }
  });
});

describe('computeEstimatedHostPositionMs', () => {
  const target = {
    playing: true,
    timestamp_ms: 1_000_000,
    track_uri: 'spotify:track:abc',
    duration_ms: 180_000,
  } as ListenAlongTarget;

  it('follows the host inside the track', () => {
    expect(computeEstimatedHostPositionMs(target, 1_012_345)).toBe(12_345);
    // A local clock behind the host, and a track that should have ended.
    expect(computeEstimatedHostPositionMs(target, 990_000)).toBe(0);
    expect(computeEstimatedHostPositionMs(target, 1_500_000)).toBe(180_000);
  });

  it('is unknown while the host is not playing', () => {
    expect(computeEstimatedHostPositionMs(null, 1_012_345)).toBeNull();
    expect(computeEstimatedHostPositionMs({ ...target, playing: false }, 1_012_345)).toBeNull();
    expect(computeEstimatedHostPositionMs({ ...target, timestamp_ms: 0 }, 1_012_345)).toBeNull();
  });
});
