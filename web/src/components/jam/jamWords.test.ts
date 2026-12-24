import { describe, expect, it } from 'vitest';
import type { JamLook } from '@/types/jam';
import { joinTitle, listNames, togetherWith } from './jamWords';

const look = (names: string[], more: Partial<JamLook> = {}): JamLook => ({
  status: 'open',
  name: "maya's Jam",
  people: names.map((name, index) => ({ name, image_url: null, is_host: index === 0 })),
  track: {
    uri: 'spotify:track:1',
    name: 'Video Games',
    artist_name: 'Lana Del Rey',
    cover_url: null,
    duration_ms: 282_000,
  },
  is_playing: true,
  position_ms: 0,
  position_timestamp_ms: 0,
  ...more,
});

describe('the words of an invitation', () => {
  it('list any number of names', () => {
    expect(listNames([])).toBe('');
    expect(listNames(['kiki'])).toBe('kiki');
    expect(listNames(['kiki', 'Theo'])).toBe('kiki and Theo');
    expect(listNames(['kiki', 'Theo', 'lou'])).toBe('kiki, Theo and lou');
    expect(listNames(['kiki', 'Theo', 'lou', 'sam'])).toBe('kiki, Theo and 2 others');
  });

  it('name the Jam', () => {
    expect(joinTitle(null)).toBe('Join this Jam?');
    expect(joinTitle(look([], { name: ' ' }))).toBe('Join this Jam?');
    expect(joinTitle(look(['maya']))).toBe('Join maya’s Jam?');
    expect(joinTitle(look([], { status: 'over' }))).toBe('This Jam is over');
  });

  it('say with whom, and leave out the host unless nobody else is there', () => {
    expect(togetherWith(look([]))).toBe('You hear it at the same time as everyone else.');
    expect(togetherWith(look(['maya']))).toBe('You hear it together with maya.');
    expect(togetherWith(look(['maya', 'kiki', 'Theo']))).toBe(
      'You hear it together with kiki and Theo.',
    );
    const silent = { track: null, is_playing: false };
    expect(togetherWith(look(['maya', 'kiki'], silent))).toBe(
      'When something plays, you hear it together with kiki.',
    );
    expect(togetherWith(look([], silent))).toBe(
      'When something plays, everyone hears it at the same time.',
    );
  });
});
