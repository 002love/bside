import type { TrackMood } from '@/types/player';

/**
 * Who is heard, and how much light each of them gets.
 *
 * Everything in a song could flash, and then nothing would be seen. So a hit counts by how much it
 * stands out of what is around it: in a stream of kicks every single one gets less, and the light
 * stays on between them instead. What was silent and comes in gets more. A melody has the light to
 * itself where the drums leave room, and steps back where they do not.
 */
export interface Beat {
  at: number;
  /** From 0 to 1, more only for the very first one after a silence. */
  light: number;
}

export interface SideBeat extends Beat {
  side: 'left' | 'right';
}

export interface NoteBeat extends Beat {
  /** From 0 for C to 11 for B. */
  name: number;
}

export interface Voices {
  kicks: Beat[];
  /** Only those that may flash. */
  snares: SideBeat[];
  /** What the cover feels: every hit, as moving is not flashing. */
  punches: Beat[];
  notes: NoteBeat[];
  /** How much of a steady light the kicks leave on, from 0 to 1. */
  humAt: (ms: number) => number;
}

/** No two flashes are closer than this, so there are never more than three in a second. */
export const FLASH_GAP_MS = 340;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
/** From 0 to 1 while a value goes from one limit to the other. */
export const ramp = (from: number, to: number, value: number) =>
  clamp01((value - from) / (to - from));
const mix = (from: number, to: number, share: number) => from + (to - from) * share;

/** The last one that is not after `ms`, or -1. */
export function lastBefore(count: number, at: (index: number) => number, ms: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at(middle) <= ms) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

type Hit = readonly [at: number, ...rest: number[]];
const powerOf = (hit: Hit) => hit[hit.length - 1] / 100;

/** How much there is of something in a stretch of time, in full hits a second. */
function rateOf(hits: readonly Hit[]): (from: number, to: number) => number {
  const sums = [0];
  for (const hit of hits) sums.push(sums[sums.length - 1] + powerOf(hit));
  const before = (ms: number) => sums[lastBefore(hits.length, (index) => hits[index][0], ms) + 1];
  return (from, to) => ((before(to) - before(from)) / (to - from)) * 1_000;
}

/**
 * Every hit compared with the strongest ones around it. Behind a wall of guitars the drums are hard
 * to hear for Spotify, and still they are the drums one nods to.
 */
function standingOut<T extends Hit>(hits: readonly T[]): { hit: T; power: number }[] {
  const AROUND_MS = 6_000;
  /** What is weaker than this everywhere around is not much of a hit. */
  const LEAST = 0.35;
  let first = 0;
  return hits.map((hit) => {
    while (hits[first][0] < hit[0] - AROUND_MS) first++;
    let strongest = LEAST;
    for (let i = first; i < hits.length && hits[i][0] <= hit[0] + AROUND_MS; i++) {
      strongest = Math.max(strongest, powerOf(hits[i]));
    }
    return { hit, power: powerOf(hit) / strongest ** 0.7 };
  });
}

/** More for what was not there for a while. */
function news(rate: (from: number, to: number) => number, at: number): number {
  const now = rate(at - 50, at + 2_000);
  const past = rate(at - 8_000, at - 100);
  return 1 + 0.4 * (1 - clamp01(past / Math.max(0.2, now)));
}

/**
 * One side and then the other, as the drums go around in their bars. The place in the bar decides
 * it, so what is hit at the same place two bars later comes from the same side again, even if a
 * hit was missed in between.
 */
function sidesOf(flashes: readonly number[], beats: readonly number[]): SideBeat['side'][] {
  const sideOf = (step: number) => (step % 2 === 0 ? 'left' : 'right');
  if (beats.length < 2) return flashes.map((_, index) => sideOf(index));
  const places = flashes.map((at) => {
    const index = Math.min(beats.length - 2, Math.max(0, lastBefore(beats.length, (i) => beats[i], at)));
    const place = index + (at - beats[index]) / (beats[index + 1] - beats[index]);
    return Math.round(place * 4) / 4;
  });
  const AROUND = 8;
  return places.map((place, index) => {
    // How many beats there usually are between two of them here.
    const around = places.slice(Math.max(0, index - AROUND), index + AROUND + 1);
    const gaps = around.slice(1).map((next, i) => next - around[i]);
    const gap = gaps.sort((a, b) => a - b)[gaps.length >> 1] ?? 2;
    const step = [0.5, 1, 2, 4].find((beats) => gap < beats * 1.5) ?? 4;
    return sideOf(Math.abs(Math.floor(place / step)));
  });
}

export function mixVoices(mood: TrackMood): Voices {
  const { kicks, snares, notes } = mood;
  const kickRate = rateOf(kicks);
  const snareRate = rateOf(snares);
  const noteRate = rateOf(notes);
  // Count candidates, including weak ones. A burst of guesses on every syllable
  // can have the same total power as a few well-spaced kicks.
  const busyRap = (at: number) => {
    if (mood.kind !== 'rap') return false;
    const until = (ms: number) => lastBefore(kicks.length, (i) => kicks[i][0], ms);
    return until(at + 2_000) - until(at - 2_000) >= 12;
  };
  const isNear = (hits: readonly Hit[], at: number, reach: number, least: number) => {
    for (let i = lastBefore(hits.length, (index) => hits[index][0], at + reach); i >= 0; i--) {
      if (hits[i][0] < at - reach) return false;
      if (powerOf(hits[i]) >= least) return true;
    }
    return false;
  };

  const lowBeats = standingOut(kicks).map(({ hit, power }): Beat => {
    const at = hit[0];
    const crowd = ramp(1, 2.6, kickRate(at - 2_000, at + 2_000));
    // A snare on top of it is what one hears.
    const under = isNear(snares, at, 60, 0.6) ? 0.6 : 1;
    // Let weak guesses blend into the continuous bass instead of pulsing on every syllable.
    const accent = busyRap(at) ? ramp(0.15, 0.3, power) : 1;
    return { at, light: power * accent * mix(1, 0.6, crowd) * under * news(kickRate, at) };
  });

  // Of snares too close together the stronger one flashes.
  const flashes: { at: number; power: number }[] = [];
  // In rap, a quiet vocal consonant can look like a snare. Keep strong backbeats
  // and softer accents supported by a low hit, including those between beats.
  const cracks = standingOut(snares).filter(
    ({ hit, power }) => power >= 0.6 || !busyRap(hit[0]) || isNear(kicks, hit[0], 50, 0.3),
  );
  // Without a beat there are no bars that could speak for a hit, so it has to be a clear one.
  const least = mood.beats_ms.length > 0 ? 0.4 : 0.6;
  for (const { hit, power } of cracks) {
    const next = { at: hit[0], power };
    if (power < least) continue;
    const last = flashes[flashes.length - 1];
    if (!last || next.at - last.at >= FLASH_GAP_MS) flashes.push(next);
    else if (next.power > last.power) {
      const earlier = flashes[flashes.length - 2];
      if (!earlier || next.at - earlier.at >= FLASH_GAP_MS) flashes[flashes.length - 1] = next;
    }
  }
  const sides = sidesOf(
    flashes.map((flash) => flash.at),
    mood.beats_ms,
  );
  const sideBeats = flashes.map(({ at, power }, index): SideBeat => {
    const crowd = ramp(0.8, 2.2, snareRate(at - 2_000, at + 2_000));
    return {
      at,
      light: ramp(0.25, 0.95, power) * mix(1, 0.65, crowd) * news(snareRate, at),
      side: sides[index],
    };
  });

  const punches = [...lowBeats, ...cracks.map(({ hit, power }) => ({ at: hit[0], light: 0.8 * power }))]
    .filter((beat) => beat.light > 0.2)
    .sort((a, b) => a.at - b.at);

  const noteBeats = notes.map((hit): NoteBeat => {
    const [at, name] = hit;
    const drums = kickRate(at - 1_500, at + 1_500) + snareRate(at - 1_500, at + 1_500);
    const tune = noteRate(at - 1_500, at + 1_500);
    const lead = ramp(0.12, 0.5, tune / Math.max(0.05, tune + drums));
    return { at, name, light: powerOf(hit) * mix(0.3, 1, lead) * news(noteRate, at) };
  });

  return {
    kicks: lowBeats,
    snares: sideBeats,
    punches,
    notes: noteBeats,
    humAt: (ms) => ramp(0.8, 2.6, kickRate(ms - 1_600, ms + 400)),
  };
}
