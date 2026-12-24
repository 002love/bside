import { describe, expect, it } from 'vitest';
import type { MoodKind, TrackMood } from '@/types/player';
import { STILL, readMood } from '@/lib/mood';

const KINDS: MoodKind[] = ['dance', 'hard', 'rap', 'soft', 'warm'];
const DROP_MS = 20_000;

/** Half a minute of beats, two of them a second: 10 s loud, 10 s quiet, a drop, and loud again. */
function song(kind: MoodKind, patch: Partial<TrackMood> = {}): TrackMood {
  return {
    track_uri: 'spotify:track:test',
    kind,
    beats_ms: Array.from({ length: 80 }, (_, index) => index * 500),
    energy_step_ms: 1_000,
    energy: Array.from({ length: 40 }, (_, second) => (second >= 10 && second < 20 ? 20 : 100)),
    drops: [{ at_ms: DROP_MS, quiet_from_ms: 12_000, power: 100 }],
    ...patch,
  };
}

describe('readMood', () => {
  it.each(KINDS)('gets darker before a drop and bright after it: %s', (kind) => {
    const at = readMood(song(kind));
    expect(at(19_900).shade).toBeGreaterThan(at(15_000).shade);
    expect(at(19_900).flare).toBeLessThan(0.05);
    const isSlow = kind === 'soft';
    const after = at(DROP_MS + (isSlow ? 1_200 : 150));
    expect(after.shade).toBeLessThan(0.05);
    expect(after.flare).toBeGreaterThan(0.4);
    expect(after.zoom).toBeGreaterThan(0.05);
    // And then it is over.
    expect(at(DROP_MS + 14_900).flare).toBeLessThan(0.05);
  });

  it('lets a slow song open up slowly, without a jump in the light', () => {
    const at = readMood(song('soft'));
    for (let ms = DROP_MS - 200; ms < DROP_MS + 3_000; ms += 16) {
      expect(Math.abs(at(ms + 16).shade - at(ms).shade)).toBeLessThan(0.03);
      expect(Math.abs(at(ms + 16).flare - at(ms).flare)).toBeLessThan(0.03);
    }
  });

  it('feels the beat where the song is loud, and not where it is quiet', () => {
    const at = readMood(song('dance'));
    expect(at(5_050).kick).toBeGreaterThan(0.2);
    expect(at(5_450).kick).toBeLessThan(at(5_050).kick / 2);
    expect(at(14_050).kick).toBe(0);
    expect(readMood(song('soft'))(5_050).kick).toBe(0);
  });

  it('never flashes with the beat as it does with a drop', () => {
    for (const kind of KINDS) {
      const at = readMood(song(kind, { drops: [] }));
      const flares = Array.from({ length: 300 }, (_, frame) => at(4_000 + frame * 16).flare);
      expect(Math.max(...flares)).toBeLessThanOrEqual(0.2);
    }
  });

  it('holds the record back before a drop and lets it go', () => {
    const at = readMood(song('dance'));
    expect(at(19_900).spin).toBeLessThan(0.2);
    expect(at(DROP_MS + 60).spin).toBeGreaterThan(3);
    expect(at(39_000).spin).toBeCloseTo(1, 1);
  });

  it('sends waves out with the beats, only for music to dance to', () => {
    const { rings } = readMood(song('dance'))(5_100);
    expect(rings.filter((ring) => ring.opacity > 0)).toHaveLength(5);
    // The later it was sent, the smaller it still is.
    const sizes = rings.map((ring) => ring.size);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    for (const kind of KINDS.slice(1)) expect(readMood(song(kind))(5_100).rings).toEqual([]);
  });

  it('sends exactly one wave at a drop even with missing or slightly early beats', () => {
    for (const beats_ms of [[], [DROP_MS - 60, DROP_MS + 50]]) {
      const at = readMood(song('dance', { beats_ms, energy: [] }));
      expect(at(DROP_MS - 1).rings).toEqual([]);
      expect(at(DROP_MS).rings).toHaveLength(1);
      expect(at(DROP_MS + 100).rings).toHaveLength(1);
      expect(at(DROP_MS + 2_500).rings).toEqual([]);
    }
  });

  it('does less when it should be calm', () => {
    const [full, calm] = [readMood(song('hard')), readMood(song('hard'), true)];
    const ms = DROP_MS + 60;
    expect(calm(ms).flare).toBeLessThan(full(ms).flare / 2);
    expect(calm(19_900).shade).toBeLessThan(full(19_900).shade / 2);
    expect(calm(ms).shake.map(Math.abs)).toEqual([0, 0]);
    expect(readMood(song('dance'), true)(5_100).rings).toEqual([]);
  });

  it('only depends on the moment, so seeking back shows the same', () => {
    const at = readMood(song('rap'));
    const first = at(5_200);
    at(DROP_MS + 100);
    expect(at(5_200)).toEqual(first);
  });

  it('stays still with what is not known', () => {
    const at = readMood(song('dance', { beats_ms: [], energy: [], drops: [] }));
    expect(at(5_000)).toEqual(STILL);
    // A drop alone is enough for a drop.
    expect(readMood(song('dance', { beats_ms: [], energy: [] }))(DROP_MS + 60).flare).toBeGreaterThan(0.8);
  });

  it('gives only numbers, at any moment', () => {
    for (const kind of KINDS) {
      for (const patch of [{}, { beats_ms: [] }, { energy: [] }, { drops: [] }]) {
        const at = readMood(song(kind, patch));
        for (const ms of [-500, 0, 11_999, 12_000, DROP_MS, 39_999, 500_000]) {
          expect(JSON.stringify(at(ms))).not.toContain('null');
        }
      }
    }
  });
});
