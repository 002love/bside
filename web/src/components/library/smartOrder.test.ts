import { describe, expect, it } from 'vitest';
import { smartOrder } from '@/components/library/smartOrder';
import { testSong } from '@/components/library/testSongs';
import type { Song } from '@/types/library';

const song = (id: string, bpm?: number, camelot?: string, more: Partial<Song> = {}) =>
  testSong(id, {
    artists: [{ uri: `spotify:artist:${id}`, name: `Artist ${id}` }],
    bpm,
    key: camelot ? { name: camelot, camelot, color: '#fff' } : undefined,
    ...more,
  });
const ids = (songs: readonly Song[]) => songs.map((it) => it.row_id).join(' ');

/** Numbers that look random and are the same every time. */
function dice(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}
function manySongs(count: number): Song[] {
  const roll = dice(7);
  return Array.from({ length: count }, (_, index) =>
    song(String(index), 70 + roll(110), `${1 + roll(12)}${'AB'[roll(2)]}`, {
      artists: [{ uri: `spotify:artist:${roll(count / 4)}`, name: 'Somebody' }],
    }),
  );
}

const fits = (a: Song, b: Song) => {
  const times = Math.max(a.bpm! / b.bpm!, b.bpm! / a.bpm!);
  const steps = Math.abs(parseInt(a.key!.camelot, 10) - parseInt(b.key!.camelot, 10));
  const isSameKind = a.key!.camelot.at(-1) === b.key!.camelot.at(-1);
  return (
    Math.min(times - 1, Math.abs(2 / times - 1)) <= 0.06 &&
    Math.min(steps, 12 - steps) + Number(!isSameKind) <= 1
  );
};
/** The part of the neighbors that go well together. */
const share = (songs: readonly Song[]) =>
  songs.filter((it, index) => index > 0 && fits(songs[index - 1], it)).length / (songs.length - 1);

describe('smartOrder', () => {
  it('puts songs next to each other that are as fast and in a close key', () => {
    const songs = [
      song('a', 100, '8A'),
      song('far', 135, '2B'),
      song('b', 101, '9A'),
      song('double', 202, '9B'),
      song('near', 134, '3B'),
    ];
    expect(ids(smartOrder(songs))).toBe('a b double near far');
  });

  it('takes 12 and 1 as neighbors', () => {
    const songs = [song('a', 100, '12A'), song('b', 100, '6A'), song('c', 100, '1A')];
    expect(ids(smartOrder(songs))).toBe('a c b');
  });

  it('does not put songs of one artist in a row if others fit as well', () => {
    const artists = [{ uri: 'spotify:artist:one', name: 'One' }];
    const songs = [
      song('a', 100, '8A', { artists }),
      song('b', 100, '8A', { artists }),
      song('c', 100, '8A'),
    ];
    expect(ids(smartOrder(songs))).toBe('a c b');
  });

  it('leaves what cannot be mixed for the end', () => {
    const songs = [
      song('gone', 100, '8A', { playable: false }),
      song('a', 100, '8A'),
      song('file', undefined, undefined, { uri: 'spotify:local:file' }),
      song('far', 135, '2B'),
      song('unknown'),
      song('b', 101, '9A'),
    ];
    const order = smartOrder(songs);
    expect(ids(order).startsWith('a b ')).toBe(true);
    expect(ids(order).endsWith(' gone file')).toBe(true);
  });

  it('makes most neighbors of a long list fit, and has nothing to add then', () => {
    const songs = manySongs(400);
    const order = smartOrder(songs);
    expect(new Set(order)).toEqual(new Set(songs));
    expect(order[0]).toBe(songs[0]);
    expect(share(songs)).toBeLessThan(0.1);
    expect(share(order)).toBeGreaterThan(0.6);
    expect(smartOrder(order)).toBe(order);
  });

  it('is quick with the longest playlists', () => {
    const songs = manySongs(8_000);
    const start = performance.now();
    expect(share(smartOrder(songs))).toBeGreaterThan(0.6);
    // Less than a second on a computer. This is only about minutes.
    expect(performance.now() - start).toBeLessThan(10_000);
  });

  it.each([0, 1, 2])('leaves %i songs alone', (count) => {
    const songs = manySongs(400).slice(0, count);
    expect(smartOrder(songs)).toBe(songs);
  });
});
