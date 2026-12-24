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

// Only penalise isolated hits when there is enough rhythm information to
// compare the same point in neighbouring bars, including between beats.
function flashThreshold(beats: readonly number[], hits: readonly Hit[], at: number): number {
  const i = lastBefore(beats.length, (j) => beats[j], at);
  if (i < 0 || i + 1 >= beats.length || beats[i + 1] <= beats[i]) return 0;
  const phase = (at - beats[i]) / (beats[i + 1] - beats[i]);
  let checked = 0;
  let repeats = 0;
  for (const step of [-8, -4, 4, 8]) {
    const j = i + step;
    if (j < 0 || j + 1 >= beats.length) continue;
    checked++;
    const target = mix(beats[j], beats[j + 1], phase);
    const k = lastBefore(hits.length, (index) => hits[index][0], target + 35);
    if (k >= 0 && hits[k][0] >= target - 35 && powerOf(hits[k]) >= 0.4) repeats++;
  }
  if (checked < 2) return 0;
  return repeats >= 2 ? 0.45 : 0.5;
}

// A single louder hit between two spaced accents can crowd out both. Choose
// the strongest compatible sequence once per song, keeping the original times.
function selectFlashes(candidates: readonly Beat[], mood: TrackMood): Beat[] {
  // best[n] covers the first n hits. previous[i] is the length of the
  // prefix that can be kept if we light hit i.
  const best = [0];
  const previous: number[] = [];
  let end = 0;
  for (const { at, light } of candidates) {
    while (at - candidates[end].at >= FLASH_GAP_MS) end++;
    const threshold = flashThreshold(mood.beats_ms, mood.snares, at);
    // Favour distinct peaks over filling every available gap with weak hits.
    const gain = light ** 2 - threshold ** 2;
    previous.push(end);
    best.push(Math.max(best[best.length - 1], best[end] + gain));
  }
  const flashes: Beat[] = [];
  for (let i = candidates.length; i > 0; ) {
    if (best[i] === best[i - 1]) {
      i--;
    } else {
      flashes.push(candidates[i - 1]);
      i = previous[i - 1];
    }
  }
  return flashes.reverse();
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

  // In rap, a quiet vocal consonant can look like a snare. Keep strong backbeats
  // and softer accents supported by a low hit, including those between beats.
  const cracks = standingOut(snares).filter(
    ({ hit, power }) => power >= 0.6 || !busyRap(hit[0]) || isNear(kicks, hit[0], 50, 0.3),
  );
  const flashes = selectFlashes(
    cracks.filter(({ power }) => power >= 0.4).map(({ hit, power }) => ({ at: hit[0], light: power })),
    mood,
  );
  const sideBeats = flashes.map(({ at, light: power }, index): SideBeat => {
    const crowd = ramp(0.8, 2.2, snareRate(at - 2_000, at + 2_000));
    return {
      at,
      light: ramp(0.25, 0.95, power) * mix(1, 0.65, crowd) * news(snareRate, at),
      side: index % 2 === 0 ? 'left' : 'right',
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
