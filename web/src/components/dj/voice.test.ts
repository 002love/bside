import { describe, expect, it } from 'vitest';
import { song, turn } from '@/components/dj/testTalk';
import { namedAt, saidIn, wordsOf, wordStarts } from '@/components/dj/voice';
import type { Song } from '@/types/library';

const clip = (id: string) => `spotify:media:${id}`;
const NOTHING = clip('0000000000000000000000');

describe('what the DJ says in a clip', () => {
  const talk = turn(1, { says: 'Moving on.', announces: 'Loud ones.', closes: null });

  it('depends on the song the clip belongs to', () => {
    expect(saidIn(NOTHING, talk)).toBe('says');
    expect(saidIn(clip('1a'), talk)).toBe('announces');
    // The last words come up when it says them.
    expect(saidIn(clip('1b'), talk)).toBeNull();
    expect(saidIn(clip('1b'), { ...talk, closes: 'That was SZA.' })).toBe('closes');
  });

  it('is what it has said so far, if there is nothing else', () => {
    expect(saidIn(clip('1a'), { ...talk, announces: null })).toBe('says');
    // Nobody knows yet what this clip is about.
    expect(saidIn(clip('1a'), { ...talk, announces: undefined, songs: [] })).toBeNull();
    expect(saidIn(NOTHING, { ...talk, says: null })).toBeNull();
    expect(saidIn(clip('other'), talk)).toBeNull();
  });
});

describe('when each word begins', () => {
  const words = wordsOf("Alright, let's move on. OK, a few loud ones.");

  it('fits the clip, with a breath after a sentence', () => {
    const starts = wordStarts(words, 4_000);
    expect(starts).toHaveLength(words.length);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(starts[0]).toBeLessThan(300);
    expect(starts.at(-1)).toBeLessThan(3_800);
    const gap = (index: number) => starts[index + 1] - starts[index];
    // "on." and "few" have three letters each.
    expect(gap(words.indexOf('on.'))).toBeGreaterThan(gap(words.indexOf('few')) + 200);
  });

  it('stays a voice if the length is odd or not known', () => {
    const own = wordStarts(words, 0).at(-1)!;
    expect(wordStarts(words, 60_000).at(-1)).toBeLessThan(own * 2);
    expect(wordStarts(words, 500).at(-1)).toBeGreaterThan(own * 0.4);
    expect(wordStarts([], 1_000)).toEqual([]);
  });
});

describe('where the DJ names a song', () => {
  const by = (name: string, ...artists: string[]): Song => ({
    ...song(name),
    artists: artists.map((artist) => ({ uri: '', name: artist })),
  });
  const words = wordsOf('Stay with me. Beyoncé’s up first, then “Kill Bill” and Tyler, The Creator.');

  it('finds the artist or the title, however they are written', () => {
    expect(namedAt(words, by('Halo', 'Beyonce'))).toBe(3);
    expect(namedAt(words, by('Kill Bill (Remastered)', 'SZA'))).toBe(7);
    expect(namedAt(words, by('Kill Bill - Live', 'SZA'))).toBe(7);
    expect(namedAt(words, by('EARFQUAKE', 'Tyler, The Creator'))).toBe(10);
    expect(namedAt(wordsOf('Here is Simon & Garfunkel.'), by('x', 'Simon and Garfunkel'))).toBe(2);
  });

  it('takes no other word for a name', () => {
    expect(namedAt(words, by('Me', 'Somebody'))).toBe(-1);
    expect(namedAt(wordsOf('Songs to stay up for.'), by('Stay', 'Rihanna'))).toBe(-1);
    expect(namedAt(words, by('!!!', '???'))).toBe(-1);
  });
});
