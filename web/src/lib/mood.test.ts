import { describe, expect, it } from 'vitest';
import type { MoodKind, TrackMood } from '@/types/player';
import { CHORD_COUNT, NOTE_COUNT, STILL, createMoodFrameBuffer, readMood, readMoodInto } from '@/lib/mood';

const KINDS: MoodKind[] = ['dance', 'hard', 'rap', 'soft', 'warm'];
const DROP_MS = 20_000;

/** Every so many milliseconds, except in the quiet part. */
const hits = (from: number, every: number, power: number): [number, number][] =>
  Array.from({ length: Math.floor(40_000 / every) }, (_, index): [number, number] => [
    from + index * every,
    power,
  ]).filter(([at]) => at < 10_000 || at >= DROP_MS);

/**
 * 40 s with two beats a second: 10 s loud, 10 s quiet, a drop, and loud again. There is a kick on
 * every beat and a snare on every second one, and in the quiet part somebody plays alone.
 */
function song(kind: MoodKind, patch: Partial<TrackMood> = {}): TrackMood {
  return {
    track_uri: 'spotify:track:test',
    kind,
    beats_ms: Array.from({ length: 80 }, (_, index) => index * 500),
    kicks: hits(0, 500, 90),
    snares: hits(500, 1_000, 80),
    notes: Array.from({ length: 8 }, (_, index) => [11_000 + index * 1_000, (index * 5) % 12, 80]),
    chords: Array.from({ length: 20 }, (_, index) => [index * 2_000, index % 4]),
    wall: [],
    energy_step_ms: 1_000,
    energy: Array.from({ length: 40 }, (_, second) => (second >= 10 && second < 20 ? 20 : 100)),
    drops: [{ at_ms: DROP_MS, quiet_from_ms: 12_000, power: 100 }],
    ...patch,
  };
}

/** A song of which only one thing is known. */
const only = (kind: MoodKind, patch: Partial<TrackMood>) =>
  song(kind, {
    beats_ms: [],
    kicks: [],
    snares: [],
    notes: [],
    chords: [],
    energy: [],
    drops: [],
    ...patch,
  });

describe('readMood', () => {
  it.each(KINDS)('gets darker before a drop and bright after it: %s', (kind) => {
    const at = readMood(song(kind));
    expect(at(19_900).shade).toBeGreaterThan(at(15_000).shade);
    expect(at(19_900).flare).toBeLessThan(0.05);
    const isSlow = kind === 'soft';
    const after = at(DROP_MS + (isSlow ? 1_200 : 130));
    expect(after.shade).toBeLessThan(0.1);
    expect(after.flare).toBeGreaterThan(0.4);
    expect(after.zoom).toBeGreaterThan(0.05);
    // And then it is over.
    expect(at(DROP_MS + 14_900).flare).toBeLessThan(0.05);
  });

  it('opens a warm track quickly only for a strong drum at the drop in Full', () => {
    const peak = (offset: number, power: number, calm = false) => {
      const at = readMood(song('warm', { kicks: [[DROP_MS + offset, power]] }), calm);
      return at(DROP_MS + 35).flare / at(DROP_MS + 120).flare;
    };
    expect(peak(-10, 90)).toBeGreaterThan(1);
    expect(peak(10, 90)).toBeGreaterThan(1);
    expect(peak(100, 90)).toBeLessThan(0.3);
    expect(peak(0, 20)).toBeLessThan(0.3);
    expect(peak(0, 90, true)).toBeLessThan(0.3);
  });

  it('gathers the light at the sides before a drop, and turns it off right before it hits', () => {
    for (const kind of ['dance', 'hard', 'rap', 'warm'] as const) {
      const at = readMood(song(kind));
      const [early, late] = [at(14_000), at(DROP_MS - 420)];
      expect(late.left).toBeGreaterThan(early.left + 0.2);
      expect(late.left).toBeCloseTo(late.right);
      expect(late.close).toBeGreaterThan(early.close);
      const hush = at(DROP_MS - 60);
      expect(Math.max(hush.left, hush.right, hush.floor, ...hush.chords)).toBeLessThan(0.02);
    }
  });

  it('only opens up at a chorus, without going dark before it', () => {
    const chorus = [{ at_ms: DROP_MS, quiet_from_ms: 12_000, power: 35 }];
    const [soft, hard] = [readMood(song('dance', { drops: chorus })), readMood(song('dance'))];
    expect(soft(19_900).shade).toBeLessThan(hard(19_900).shade - 0.2);
    const flares = (at: typeof soft) =>
      Array.from({ length: 150 }, (_, frame) => at(DROP_MS + frame * 16).flare);
    expect(Math.max(...flares(soft))).toBeLessThan(Math.max(...flares(hard)) / 2);
    const steps = flares(soft).map((flare, index, all) => Math.abs(flare - (all[index - 1] ?? 0)));
    expect(Math.max(...steps)).toBeLessThan(0.05);
  });

  it('lights the floor with the kick and one side after the other with the snare', () => {
    const at = readMood(song('hard'));
    expect(at(5_040).floor).toBeGreaterThan(at(5_480).floor + 0.1);
    expect(at(14_050).floor).toBeLessThan(at(5_040).floor / 4);
    const [one, two] = [at(4_525), at(5_525)];
    expect(Math.max(one.left, one.right)).toBeGreaterThan(0.3);
    expect(Math.min(one.left, one.right)).toBeLessThan(0.05);
    expect(one.left > one.right).toBe(two.left < two.right);
  });

  it('closes in while the guitars are a wall', () => {
    const wall = Array.from({ length: 40 }, (_, second) => (second >= 25 ? 100 : 0));
    const at = readMood(song('hard', { wall, snares: [], drops: [] }));
    expect(at(24_000).close).toBeLessThan(0.05);
    expect(at(30_250).close).toBeGreaterThan(0.6);
    expect(at(30_250).left).toBeGreaterThan(0.4);
  });

  it('has one light for each harmony, and moves from one to the next without a jump', () => {
    for (const kind of KINDS) {
      const at = readMood(song(kind, { drops: [] }));
      const lit = (ms: number) => at(ms).chords.map((light, index) => (light > 0.1 ? index : -1));
      expect(lit(5_900)).toEqual([-1, -1, 2, -1]);
      expect(lit(7_900)).toEqual([-1, -1, -1, 3]);
      expect(lit(9_900)).toEqual([0, -1, -1, -1]);
      for (let ms = 4_000; ms < 9_000; ms += 16) {
        const [now, next] = [at(ms).chords, at(ms + 16).chords];
        next.forEach((light, index) => expect(Math.abs(light - now[index])).toBeLessThan(0.05));
      }
    }
  });

  it('gives a note its own light, more where it is alone', () => {
    const notes: [number, number, number][] = [5_250, 15_000, 15_200].map((at, index) => [at, index, 80]);
    const at = readMood(song('hard', { notes }));
    const light = (ms: number, name: number) =>
      at(ms).notes.find((note) => note?.name === name)?.light ?? 0;
    expect(light(15_030, 1)).toBeGreaterThan(2 * light(5_280, 0));
    // Two at once, each in its own place, and later none.
    expect(at(15_230).notes.filter(Boolean)).toHaveLength(2);
    expect(at(15_230).notes.findIndex((note) => note?.name === 1)).toBe(
      at(15_030).notes.findIndex((note) => note?.name === 1),
    );
    expect(at(17_500).notes.filter(Boolean)).toHaveLength(0);
  });

  it('holds its breath when the song stops for a moment', () => {
    const energy = Array.from({ length: 200 }, (_, step) => (step >= 40 && step < 45 ? 0 : 100));
    const at = readMood(song('rap', { energy, energy_step_ms: 200, drops: [] }));
    expect(at(8_600).shade).toBeGreaterThan(at(7_000).shade + 0.15);
    expect(at(8_600).floor).toBeLessThan(at(7_000).floor);
    expect(at(8_600).spin).toBeLessThan(0.5);
    expect(at(10_000).shade).toBeCloseTo(at(7_000).shade, 1);
  });

  it('lets a slow song open up slowly, without a jump in the light', () => {
    const at = readMood(song('soft'));
    const lights = (ms: number) => {
      const { shade, flare, floor, left, right, close, chords } = at(ms);
      return [shade, flare, floor, left, right, close, ...chords];
    };
    for (let ms = DROP_MS - 200; ms < DROP_MS + 3_000; ms += 16) {
      const before = lights(ms);
      lights(ms + 16).forEach((light, index) => {
        expect(Math.abs(light - before[index]), `light ${index} at ${ms}`).toBeLessThan(0.03);
      });
    }
  });

  it('feels the drums and not where they should be', () => {
    const at = readMood(song('dance'));
    expect(at(5_050).kick).toBeGreaterThan(0.2);
    expect(at(5_450).kick).toBeLessThan(at(5_050).kick / 2);
    // The beats go on through the quiet part, but nobody hits anything.
    expect(at(14_050).kick).toBeLessThan(0.001);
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

  it('sends waves out with the kick, only for music to dance to', () => {
    const { rings } = readMood(song('dance'))(5_100);
    expect(rings.filter((ring) => ring.opacity > 0)).toHaveLength(5);
    // The later it was sent, the smaller it still is.
    const sizes = rings.map((ring) => ring.size);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    for (const kind of KINDS.slice(1)) expect(readMood(song(kind))(5_100).rings).toEqual([]);
  });

  it('sends one wave at a drop whatever the kick does there, and none in a slow song', () => {
    for (const kind of KINDS) {
      const at = readMood(song(kind, { kicks: [[DROP_MS - 60, 90], [DROP_MS + 50, 90]] }));
      expect(at(DROP_MS + 100).rings).toHaveLength(kind === 'soft' ? 0 : 1);
    }
    for (const kicks of [[], [[DROP_MS - 60, 90], [DROP_MS + 50, 90]] as [number, number][]]) {
      const at = readMood(song('dance', { kicks, energy: [] }));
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
    expect(readMood(only('dance', {}))(5_000)).toEqual(STILL);
    // One thing alone is enough for what it does.
    const drops = song('dance').drops;
    expect(readMood(only('dance', { drops }))(DROP_MS + 60).flare).toBeGreaterThan(0.8);
    const notes: TrackMood['notes'] = [[5_000, 3, 90]];
    expect(readMood(only('soft', { notes }))(5_150).notes.find(Boolean)?.name).toBe(3);
  });

  it('never flashes when it should be calm, and still goes along with the harmony', () => {
    const at = readMood(song('hard'), true);
    for (let ms = 4_000; ms < 9_000; ms += 16) {
      expect(Math.abs(at(ms + 16).floor - at(ms).floor)).toBeLessThan(0.02);
      expect(Math.abs(at(ms + 16).left - at(ms).left)).toBeLessThan(0.02);
    }
    expect(Math.max(...at(5_500).chords)).toBeGreaterThan(0.05);
  });

  it('gives only numbers, at any moment', () => {
    for (const kind of KINDS) {
      for (const patch of [
        {},
        { beats_ms: [] },
        { kicks: [], snares: [] },
        { notes: [], chords: [] },
        { energy: [] },
        { drops: [] },
      ]) {
        const at = readMood(song(kind, patch));
        for (const ms of [-500, 0, 11_999, 12_000, DROP_MS, 39_999, 500_000]) {
          const { notes, ...frame } = at(ms);
          expect(JSON.stringify([frame, notes.filter(Boolean)])).not.toContain('null');
          expect(notes).toHaveLength(NOTE_COUNT);
          expect(frame.chords).toHaveLength(CHORD_COUNT);
          for (const light of [frame.floor, frame.left, frame.right, ...frame.chords]) {
            expect(light).toBeGreaterThanOrEqual(0);
            expect(light).toBeLessThanOrEqual(1);
          }
        }
      }
    }
  });

  it('readMoodInto produces identical frames to readMood while reusing buffers across frames', () => {
    for (const kind of KINDS) {
      for (const calm of [false, true]) {
        const track = song(kind);
        const pure = readMood(track, calm);
        const pooled = readMoodInto(track, calm);
        const buffer = createMoodFrameBuffer();
        const firstRef = pooled(5_100, buffer);
        expect(firstRef).toEqual(pure(5_100));
        const secondRef = pooled(DROP_MS + 100, buffer);
        expect(secondRef).toBe(firstRef);
        expect(secondRef.chords).toBe(firstRef.chords);
        expect(secondRef.notes).toBe(firstRef.notes);
        expect(secondRef.rings).toBe(firstRef.rings);
        expect(secondRef).toEqual(pure(DROP_MS + 100));
      }
    }
  });
});
