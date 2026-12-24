import { describe, expect, it } from 'vitest';
import { FLASH_GAP_MS, mixVoices } from '@/lib/moodMix';
import type { TrackMood } from '@/types/player';

const song = (patch: Partial<TrackMood>): TrackMood => ({
  track_uri: 'spotify:track:test',
  kind: 'hard',
  beats_ms: [],
  kicks: [],
  snares: [],
  notes: [],
  chords: [],
  energy_step_ms: 200,
  energy: [],
  wall: [],
  drops: [],
  ...patch,
});
const every = (from: number, to: number, gap: number, power: number): [number, number][] =>
  Array.from({ length: Math.ceil((to - from) / gap) }, (_, index) => [from + index * gap, power]);
const lightAt = (beats: { at: number; light: number }[], ms: number) =>
  beats.find((beat) => beat.at === ms)!.light;

describe('mixVoices', () => {
  it('gives a single kick more than each one of a fast row, and leaves a light on between those', () => {
    const slow = mixVoices(song({ kicks: every(0, 20_000, 1_500, 80) }));
    const fast = mixVoices(song({ kicks: every(0, 20_000, 300, 80) }));
    expect(lightAt(slow.kicks, 12_000)).toBeGreaterThan(1.3 * lightAt(fast.kicks, 12_000));
    expect(slow.humAt(12_000)).toBeLessThan(0.1);
    expect(fast.humAt(12_000)).toBeGreaterThan(0.6);
  });

  it('gives more to what comes in after it was silent', () => {
    const { kicks } = mixVoices(song({ kicks: every(20_000, 40_000, 500, 80) }));
    expect(lightAt(kicks, 20_000)).toBeGreaterThan(1.2 * lightAt(kicks, 32_000));
  });

  it('keeps strong and syncopated rap hits but leaves weak guesses in the background', () => {
    const track = song({
      kind: 'rap',
      beats_ms: [1_000, 1_500, 2_000, 2_500, 3_000],
      kicks: [...every(0, 2_100, 200, 15), [2_220, 75], [3_000, 100]],
      snares: [[1_000, 50], [1_600, 100], [2_230, 50]],
    });
    const rap = mixVoices(track);
    expect(rap.snares.map((hit) => hit.at)).toEqual([1_600, 2_230]);
    expect(lightAt(rap.kicks, 1_200)).toBe(0);
    expect(lightAt(rap.kicks, 2_220)).toBeGreaterThan(0.5);
    expect(rap.punches.some((hit) => hit.at === 1_000)).toBe(false);
    expect(mixVoices({ ...track, kind: 'hard' }).snares).toHaveLength(3);
    expect(mixVoices({ ...track, kicks: [[3_000, 100]] }).snares).toHaveLength(3);
  });

  it('hears quiet drums by what is around them', () => {
    const { kicks } = mixVoices(
      song({ kicks: [...every(0, 20_000, 1_000, 95), ...every(40_000, 60_000, 1_000, 45)] }),
    );
    expect(lightAt(kicks, 50_000)).toBeGreaterThan(0.6 * lightAt(kicks, 10_000));
  });

  it('never flashes more than three times a second, and always at the other side', () => {
    const roll: [number, number][] = every(5_000, 9_000, 90, 60).map(([at, power], index) => [
      at,
      index % 4 === 1 ? 95 : power,
    ]);
    const { snares, punches } = mixVoices(song({ snares: roll }));
    snares.slice(1).forEach((snare, index) => {
      expect(snare.at - snares[index].at).toBeGreaterThanOrEqual(FLASH_GAP_MS);
      expect(snare.side).not.toBe(snares[index].side);
    });
    // The hard ones of a roll are those that flash. The cover feels all of them.
    const hard = snares.filter((snare) => roll.find(([at]) => at === snare.at)![1] === 95);
    expect(hard.length).toBeGreaterThan(snares.length * 0.8);
    expect(punches.length).toBe(roll.length);
  });

  it('keeps the side of every place in the bar, even after a hit was missed', () => {
    const beats_ms = Array.from({ length: 65 }, (_, i) => i * 500);
    const missing = [4_500, 6_500, 15_500];
    const snares = every(500, 32_000, 1_000, 90).filter(([at]) => !missing.includes(at));
    const sides = (list: [number, number][], beats: number[] = beats_ms) =>
      new Map(mixVoices(song({ beats_ms: beats, snares: list })).snares.map((hit) => [hit.at, hit.side]));
    const whole = sides(every(500, 32_000, 1_000, 90));
    expect(whole.get(500)).not.toBe(whole.get(1_500));
    for (const [at, side] of sides(snares)) {
      expect(side, `${at}`).toBe(whole.get(at));
      expect(side, `${at}`).toBe(whole.get(at % 4_000));
    }
    // Once in a bar is still one side and then the other.
    const slow = [...sides(every(1_000, 32_000, 2_000, 90)).values()];
    slow.slice(1).forEach((side, index) => expect(side).not.toBe(slow[index]));
    // Spotify may count a beat or two too few.
    expect(sides(snares, [0, 500]).size).toBe(snares.length);
  });

  it('only flashes for clear hits where no beat is known', () => {
    const snares: [number, number][] = [[1_000, 90], [2_000, 40], [3_000, 90]];
    const beats_ms = Array.from({ length: 9 }, (_, i) => i * 500);
    expect(mixVoices(song({ beats_ms, snares })).snares).toHaveLength(3);
    expect(mixVoices(song({ snares })).snares.map((hit) => hit.at)).toEqual([1_000, 3_000]);
  });

  it('gives a melody the light where it is alone, and less of it behind drums', () => {
    const notes: TrackMood['notes'] = [...every(2_000, 8_000, 400, 80), ...every(22_000, 28_000, 400, 80)].map(
      ([at, power], index) => [at, index % 12, power],
    );
    const mixed = mixVoices(
      song({ notes, kicks: every(0, 10_000, 250, 95), snares: every(100, 10_000, 500, 95) }),
    ).notes;
    expect(lightAt(mixed, 26_000)).toBeGreaterThan(1.5 * lightAt(mixed, 6_000));
    expect(mixed.map((note) => note.name)).toEqual(notes.map((note) => note[1]));
  });

  it('has nothing to say about a song nothing is known of', () => {
    const voices = mixVoices(song({}));
    expect([voices.kicks, voices.snares, voices.punches, voices.notes]).toEqual([[], [], [], []]);
    expect(voices.humAt(1_000)).toBe(0);
  });
});
