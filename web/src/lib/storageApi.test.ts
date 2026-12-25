import { describe, expect, it } from 'vitest';
import { limitLabel, songsThatFit } from '@/lib/storageApi';

describe('limits', () => {
  it('reads like people say it', () => {
    expect([256, 512, 1024, 10240].map(limitLabel)).toEqual(['256 MB', '512 MB', '1 GB', '10 GB']);
  });

  it('says how many songs that is', () => {
    expect(songsThatFit(512)).toBe('Room for about 50 songs, or 15 in lossless');
    expect(songsThatFit(256)).toBe('Room for about 30 songs, or 10 in lossless');
    expect(songsThatFit(10240)).toBe('Room for about 1050 songs, or 350 in lossless');
  });
});
