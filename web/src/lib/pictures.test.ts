import { describe, expect, it } from 'vitest';
import { isOnThisComputer, pictureUrl } from '@/lib/pictures';

const COVER = 'https://i.scdn.co/image/ab67616d0000b273aa';

describe('pictureUrl', () => {
  it('asks the bside on the same computer for what comes from Spotify', () => {
    expect(pictureUrl(COVER, true)).toBe(
      '/api/picture?url=https%3A%2F%2Fi.scdn.co%2Fimage%2Fab67616d0000b273aa',
    );
    expect(pictureUrl('https://image-cdn-fa.spotifycdn.com/image/ab67', true)).toContain('/api/picture');
  });

  it('leaves everything else alone', () => {
    expect(pictureUrl(COVER, false)).toBe(COVER);
    for (const url of [
      '/demo-art/covers/a.jpg',
      'data:image/png;base64,AA',
      'https://example.org/a.jpg',
      'https://i.scdn.co.example.org/a.jpg',
    ]) {
      expect(pictureUrl(url, true)).toBe(url);
    }
  });

  it('knows its own computer', () => {
    expect(['localhost', '127.0.0.1', '[::1]'].every((host) => isOnThisComputer(host))).toBe(true);
    expect(['192.168.1.4', 'bside.example.org', ''].some((host) => isOnThisComputer(host))).toBe(false);
  });
});
