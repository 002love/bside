import type { MoodKind, SongDrop, TrackMood } from '@/types/player';

/**
 * How the background, the cover and the record move at one moment of a song. It only depends on the
 * moment, so seeking and pausing need nothing of their own.
 */
export interface MoodFrame {
  /** How much of the light is gone, from 0 to 1. */
  shade: number;
  /** How much brighter it is than usual, from 0 to 1. */
  flare: number;
  /** How much larger the light is, 0.1 for a tenth. */
  zoom: number;
  /** Where the light leans to, from -1 (left) to 1. */
  swing: number;
  /** A hit that the cover and the record feel, 1 for a strong one. */
  kick: number;
  /** Sideways and down, with a hit. */
  shake: readonly [number, number];
  /** How fast the light drifts, and the record turns. 1 is their usual speed. */
  speed: number;
  spin: number;
  /** Grooves that run outwards from the cover. */
  rings: readonly { size: number; opacity: number }[];
}

interface Hit {
  flare: number;
  zoom: number;
  kick: number;
  /** Until it is there in full. */
  attackMs: number;
  /** Until a third of it is left. */
  fadeMs: number;
}

interface MoodStyle {
  beat: Hit;
  drop: Hit;
  /** How dark it is before a drop. */
  build: number;
  /** How dark it is where the song is quiet. */
  dim: number;
  swing: number;
  shake: number;
  rings: boolean;
}

const STYLES: Record<MoodKind, MoodStyle> = {
  // The room of a club: dark before the drop, and then every beat sends out a groove.
  dance: {
    beat: { flare: 0.2, zoom: 0.03, kick: 0.3, attackMs: 40, fadeMs: 200 },
    drop: { flare: 1, zoom: 0.2, kick: 1.2, attackMs: 40, fadeMs: 700 },
    build: 0.9,
    dim: 0.45,
    swing: 0,
    shake: 0,
    rings: true,
  },
  // Short and hard, and it shakes.
  hard: {
    beat: { flare: 0.14, zoom: 0.045, kick: 0.45, attackMs: 30, fadeMs: 130 },
    drop: { flare: 1, zoom: 0.28, kick: 1.6, attackMs: 30, fadeMs: 450 },
    build: 0.7,
    dim: 0.35,
    swing: 0,
    shake: 1,
    rings: false,
  },
  // Nods along, from one side to the other.
  rap: {
    beat: { flare: 0.1, zoom: 0.02, kick: 0.5, attackMs: 40, fadeMs: 190 },
    drop: { flare: 0.8, zoom: 0.16, kick: 1.3, attackMs: 40, fadeMs: 600 },
    build: 0.85,
    dim: 0.4,
    swing: 1,
    shake: 0,
    rings: false,
  },
  warm: {
    beat: { flare: 0.1, zoom: 0.014, kick: 0, attackMs: 90, fadeMs: 330 },
    drop: { flare: 0.65, zoom: 0.12, kick: 0.5, attackMs: 120, fadeMs: 1_500 },
    build: 0.45,
    dim: 0.3,
    swing: 0.4,
    shake: 0,
    rings: false,
  },
  // No beats: the light opens up slowly, and goes with the voice.
  soft: {
    beat: { flare: 0, zoom: 0, kick: 0, attackMs: 1, fadeMs: 1 },
    drop: { flare: 0.6, zoom: 0.14, kick: 0, attackMs: 1_100, fadeMs: 3_800 },
    build: 0.35,
    dim: 0.5,
    swing: 0,
    shake: 0,
    rings: false,
  },
};

/** The calm version has a part of everything, and none of what jumps. */
const CALM = 0.45;

export const RING_COUNT = 5;
const RING_LIFE_MS = 2_300;

export const STILL: MoodFrame = {
  shade: 0,
  flare: 0,
  zoom: 0,
  swing: 0,
  kick: 0,
  shake: [0, 0],
  speed: 1,
  spin: 1,
  rings: [],
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smoothstep = (from: number, to: number, value: number) => {
  const share = clamp01((value - from) / (to - from));
  return share * share * (3 - 2 * share);
};

/** The last one that is not after `ms`, or -1. */
function lastBefore(count: number, at: (index: number) => number, ms: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at(middle) <= ms) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** How much of a hit is there so long after it, from 0 to 1. */
function strike({ attackMs, fadeMs }: Hit, sinceMs: number): number {
  if (sinceMs < 0) return 0;
  if (sinceMs < attackMs) return smoothstep(0, attackMs, sinceMs);
  return Math.exp(-(sinceMs - attackMs) / fadeMs);
}

/** Always the same direction for the same beat. */
function directionOf(index: number): readonly [number, number] {
  const angle = (index * 2.4) % (2 * Math.PI);
  return [Math.cos(angle), Math.sin(angle)];
}

/** Reads what happens at a moment of the song. */
export function readMood(mood: TrackMood, isCalm = false): (ms: number) => MoodFrame {
  const { beats_ms: beats, drops, energy, energy_step_ms: stepMs } = mood;
  const style = STYLES[mood.kind] ?? STYLES.warm;
  const amount = isCalm ? CALM : 1;
  if (!energy.length && !drops.length && !beats.length) return () => STILL;

  const energyAt = (ms: number): number => {
    if (energy.length === 0) return 1;
    const at = Math.min(energy.length - 1, Math.max(0, ms / stepMs - 0.5));
    const left = Math.floor(at);
    const right = Math.min(energy.length - 1, left + 1);
    return (energy[left] + (energy[right] - energy[left]) * (at - left)) / 100;
  };
  // Keep the first loud sample from lighting the end of a quiet passage early.
  const levelAt = (ms: number, next?: SongDrop) =>
    energyAt(next ? Math.min(ms, next.at_ms - stepMs) : ms);
  // Beats are for the loud parts. In the others they would only be restless.
  const beatWeight = (level: number) => smoothstep(0.5, 0.92, level);

  const powerOf = (drop: SongDrop) => 0.35 + 0.65 * (drop.power / 100);
  // Dim whatever light is left, even if the song was already quiet before the build.
  const shadeAt = (level: number, build: number) => {
    const dim = style.dim * (1 - level);
    return dim + (1 - dim) * style.build * build;
  };
  // A drop can fall between beats, or have no reliable beat grid at all. Give it its
  // own wave at the exact hit and skip any beat close enough to double it.
  const waves: { at: number; opacity: number }[] = [];
  if (style.rings && !isCalm) {
    let index = 0;
    for (const at of beats) {
      while (index < drops.length && drops[index].at_ms < at) index++;
      const next = drops[index];
      const previous = drops[index - 1];
      if ((next && next.at_ms - at < 120) || (previous && at - previous.at_ms < 120)) continue;
      const opacity = 0.26 * beatWeight(levelAt(at, next));
      if (opacity > 0) waves.push({ at, opacity });
    }
    for (const hit of drops) waves.push({ at: hit.at_ms, opacity: 0.8 * powerOf(hit) });
    waves.sort((a, b) => a.at - b.at);
  }

  return (ms) => {
    const beatIndex = lastBefore(beats.length, (index) => beats[index], ms);
    const beatAt = beats[beatIndex] ?? -Infinity;
    const dropIndex = lastBefore(drops.length, (index) => drops[index].at_ms, ms);
    const last = drops[dropIndex];
    const next = drops[dropIndex + 1];
    const level = levelAt(ms, next);
    const loud = beatWeight(level);
    const beat = strike(style.beat, ms - beatAt) * loud;
    const drop = last ? strike(style.drop, ms - last.at_ms) * powerOf(last) : 0;

    let build = 0;
    if (next && ms > next.quiet_from_ms) {
      build = clamp01((ms - next.quiet_from_ms) / (next.at_ms - next.quiet_from_ms));
    }
    const shade = shadeAt(level, next ? powerOf(next) * build ** 1.6 : 0);
    // A drop that takes its time lets go of the dark just as slowly.
    const leftOver =
      last && ms - last.at_ms < style.drop.attackMs
        ? shadeAt(levelAt(last.at_ms, last), powerOf(last)) *
          (1 - smoothstep(0, style.drop.attackMs, ms - last.at_ms))
        : 0;

    const nextBeatAt = beats[beatIndex + 1] ?? Infinity;
    const phase = clamp01((ms - beatAt) / (nextBeatAt - beatAt));
    const side = beatIndex % 2 === 0 ? 1 : -1;
    const swing = beatIndex < 0 ? 0 : side * (1 - 2 * smoothstep(0, 1, phase)) * loud * style.swing;

    const kick = Math.max(beat * style.beat.kick, drop * style.drop.kick);
    const [x, y] = directionOf(beatIndex);
    const shake = kick * style.shake * (isCalm ? 0 : 1);

    const rings: { size: number; opacity: number }[] = [];
    const latest = lastBefore(waves.length, (index) => waves[index].at, ms);
    for (let i = latest; i >= 0 && rings.length < RING_COUNT; i--) {
      const wave = waves[i];
      const age = (ms - wave.at) / RING_LIFE_MS;
      if (age >= 1) break;
      rings.push({
        size: 0.06 + 0.94 * (1 - (1 - age) ** 1.7),
        opacity: (1 - age) ** 1.6 * wave.opacity,
      });
    }

    return {
      shade: amount * Math.max(leftOver, shade * (1 - drop)),
      flare: amount * clamp01(Math.max(beat * style.beat.flare, drop * style.drop.flare)),
      zoom: amount * Math.max(beat * style.beat.zoom, drop * style.drop.zoom),
      swing: amount * swing,
      kick: amount * kick,
      shake: [x * shake, y * shake],
      speed: Math.max(0.1, 1 + amount * (level * 1.6 - build * 1.4 + drop * 4)),
      // Held back like a DJ would, and let go.
      spin: Math.max(0.1, 1 + amount * (drop * 3 - build ** 1.6 * 0.9)),
      rings,
    };
  };
}
