import { lastBefore, mixVoices, ramp, type Beat } from '@/lib/moodMix';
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
  /** Waves of light that run outwards over the grooves of the record. */
  rings: readonly { size: number; opacity: number }[];
  /** The lamps around the room, from 0 to 1: from below, and from both sides. */
  floor: number;
  left: number;
  right: number;
  /** How far the sides come in, from 0 to 1. */
  close: number;
  /** One lamp for each of the song's own harmonies. */
  chords: readonly number[];
  /** The light of single notes. A note keeps its place in the list as long as it is there. */
  notes: readonly (NoteLight | null)[];
  notesFrom: NotesFrom;
}

/** Notes shine up from below, or from behind the cover where the bass has the floor. */
export type NotesFrom = 'below' | 'cover';

export interface NoteLight {
  /** From 0 for C to 11 for B. */
  name: number;
  light: number;
  /** From 0 when it is struck to 1 when it is gone. */
  age: number;
}

interface Envelope {
  /** Until it is there in full. */
  attackMs: number;
  /** Until a third of it is left. */
  fadeMs: number;
}

interface MoodStyle {
  /** From below, with the bass. `hum` is what stays on between fast kicks. */
  kick: Envelope & { light: number; hum: number; zoom: number };
  /** From the sides, one after the other. */
  snare: Envelope & { light: number };
  /** What the cover and the record feel. */
  punch: Envelope & { kick: number };
  note: Envelope & { light: number; from: NotesFrom };
  chord: { light: number; moveMs: number };
  /** The sides while the song is a wall of sound. */
  wall: number;
  drop: Envelope & { flare: number; zoom: number; kick: number };
  /** How much darker the room is all the time, for the lamps to have something to light. */
  room: number;
  /** How dark it is before a drop. */
  build: number;
  /** How dark it is where the song is quiet, and while it stops for a moment. */
  dim: number;
  stop: number;
  swing: number;
  shake: number;
  /** Waves with every kick, and not only with a drop. */
  waves: boolean;
}

const STYLES: Record<MoodKind, MoodStyle> = {
  // The room of a club: the floor beats, the light gathers before the drop and then it opens.
  dance: {
    kick: { attackMs: 35, fadeMs: 210, light: 0.75, hum: 0.3, zoom: 0.022 },
    snare: { attackMs: 25, fadeMs: 170, light: 0.45 },
    punch: { attackMs: 30, fadeMs: 150, kick: 0.45 },
    note: { attackMs: 40, fadeMs: 480, light: 0.8, from: 'cover' },
    chord: { light: 0.5, moveMs: 700 },
    wall: 0.35,
    drop: { attackMs: 40, fadeMs: 700, flare: 1, zoom: 0.2, kick: 1.2 },
    room: 0.5,
    build: 0.9,
    dim: 0.45,
    stop: 0.7,
    swing: 0,
    shake: 0,
    waves: true,
  },
  // Drums hit from the sides, guitars close in, and it shakes.
  hard: {
    kick: { attackMs: 25, fadeMs: 140, light: 0.5, hum: 0.35, zoom: 0.02 },
    snare: { attackMs: 18, fadeMs: 150, light: 0.8 },
    punch: { attackMs: 22, fadeMs: 110, kick: 0.6 },
    note: { attackMs: 35, fadeMs: 420, light: 0.9, from: 'cover' },
    chord: { light: 0.4, moveMs: 450 },
    wall: 0.75,
    drop: { attackMs: 30, fadeMs: 450, flare: 1, zoom: 0.26, kick: 1.6 },
    room: 0.45,
    build: 0.7,
    dim: 0.4,
    stop: 0.75,
    swing: 0,
    shake: 1,
    waves: false,
  },
  // The bass swells and stays, and the light nods along.
  rap: {
    kick: { attackMs: 45, fadeMs: 420, light: 0.9, hum: 0.2, zoom: 0.024 },
    snare: { attackMs: 22, fadeMs: 170, light: 0.45 },
    punch: { attackMs: 35, fadeMs: 180, kick: 0.6 },
    note: { attackMs: 45, fadeMs: 520, light: 0.75, from: 'cover' },
    chord: { light: 0.45, moveMs: 700 },
    wall: 0.3,
    drop: { attackMs: 40, fadeMs: 600, flare: 0.8, zoom: 0.16, kick: 1.3 },
    room: 0.45,
    build: 0.8,
    dim: 0.4,
    stop: 0.7,
    swing: 1,
    shake: 0,
    waves: false,
  },
  warm: {
    kick: { attackMs: 50, fadeMs: 280, light: 0.45, hum: 0.2, zoom: 0.012 },
    snare: { attackMs: 35, fadeMs: 230, light: 0.35 },
    punch: { attackMs: 45, fadeMs: 200, kick: 0.25 },
    note: { attackMs: 50, fadeMs: 700, light: 0.85, from: 'cover' },
    chord: { light: 0.55, moveMs: 900 },
    wall: 0.45,
    drop: { attackMs: 120, fadeMs: 1_500, flare: 0.65, zoom: 0.12, kick: 0.5 },
    room: 0.25,
    build: 0.45,
    dim: 0.3,
    stop: 0.45,
    swing: 0.4,
    shake: 0,
    waves: false,
  },
  // No drums: the light opens up slowly, and goes with the chords and the single notes.
  soft: {
    kick: { attackMs: 1, fadeMs: 1, light: 0, hum: 0, zoom: 0 },
    snare: { attackMs: 1, fadeMs: 1, light: 0 },
    punch: { attackMs: 1, fadeMs: 1, kick: 0 },
    note: { attackMs: 120, fadeMs: 1_300, light: 0.7, from: 'below' },
    chord: { light: 0.45, moveMs: 1_600 },
    wall: 0.15,
    drop: { attackMs: 1_100, fadeMs: 3_800, flare: 0.6, zoom: 0.14, kick: 0 },
    room: 0,
    build: 0.35,
    dim: 0.5,
    stop: 0,
    swing: 0,
    shake: 0,
    waves: false,
  },
};

/** The calm version has a part of everything, and none of what jumps. */
const CALM = 0.45;

export const RING_COUNT = 5;
const RING_LIFE_MS = 2_300;
export const CHORD_COUNT = 4;
export const NOTE_COUNT = 6;
/** Below this the song only opens up, as it does with a chorus. From there on it is a drop. */
const DROP_POWER = 45;
/** Everything goes dark for a moment before it hits. */
const HUSH_MS = 380;
/** For so long the room stays brighter after a drop. */
const HEAT_MS = 7_000;
/** Faster than this, one nods to every second beat. */
const FASTEST_NOD_MS = 410;

const NO_CHORDS: readonly number[] = Array.from({ length: CHORD_COUNT }, () => 0);
const NO_NOTES: readonly null[] = Array.from({ length: NOTE_COUNT }, () => null);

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
  floor: 0,
  left: 0,
  right: 0,
  close: 0,
  chords: NO_CHORDS,
  notes: NO_NOTES,
  notesFrom: 'below',
};

const smoothstep = (from: number, to: number, value: number) => {
  const share = ramp(from, to, value);
  return share * share * (3 - 2 * share);
};

/** How much of a hit is there so long after it, from 0 to 1. */
function strike({ attackMs, fadeMs }: Envelope, sinceMs: number): number {
  if (sinceMs < 0) return 0;
  if (sinceMs < attackMs) return smoothstep(0, attackMs, sinceMs);
  return Math.exp(-(sinceMs - attackMs) / fadeMs);
}

/** The light of the last few hits. A soft one does not cut off a hard one before it. */
function lightOf(beats: readonly Beat[], envelope: Envelope): (ms: number) => number {
  return (ms) => {
    const last = lastBefore(beats.length, (index) => beats[index].at, ms);
    let light = 0;
    for (let i = last; i >= 0 && i > last - 4; i--) {
      light = Math.max(light, beats[i].light * strike(envelope, ms - beats[i].at));
    }
    return light;
  };
}

/** Reads a curve with a value from 0 to 100 every so many milliseconds. */
function curveOf(values: readonly number[], stepMs: number, unknown: number) {
  return (ms: number): number => {
    if (values.length === 0) return unknown;
    const at = Math.min(values.length - 1, Math.max(0, ms / stepMs - 0.5));
    const left = Math.floor(at);
    const right = Math.min(values.length - 1, left + 1);
    return (values[left] + (values[right] - values[left]) * (at - left)) / 100;
  };
}

/** The average around every value. */
function smoothed(values: readonly number[], around: number): number[] {
  const sums = [0];
  for (const value of values) sums.push(sums[sums.length - 1] + value);
  return values.map((_, index) => {
    const from = Math.max(0, index - around);
    const to = Math.min(values.length, index + around + 1);
    return (sums[to] - sums[from]) / (to - from);
  });
}

export interface MutableMoodRing {
  size: number;
  opacity: number;
}

export interface MutableMoodFrame {
  shade: number;
  flare: number;
  zoom: number;
  swing: number;
  kick: number;
  shake: [number, number];
  speed: number;
  spin: number;
  rings: MutableMoodRing[];
  floor: number;
  left: number;
  right: number;
  close: number;
  chords: number[];
  notes: (NoteLight | null)[];
  notesFrom: NotesFrom;
}

/** Pre-allocated scratch buffers so 60fps `MoodStage` frames perform zero heap allocations. */
export interface MoodFrameBuffer {
  frame: MutableMoodFrame;
  ringPool: MutableMoodRing[];
  notePool: NoteLight[];
}

export function createMoodFrameBuffer(): MoodFrameBuffer {
  const ringPool: MutableMoodRing[] = Array.from({ length: RING_COUNT }, () => ({
    size: 0,
    opacity: 0,
  }));
  const notePool: NoteLight[] = Array.from({ length: NOTE_COUNT }, () => ({
    name: 0,
    light: 0,
    age: 0,
  }));
  return {
    frame: {
      shade: 0,
      flare: 0,
      zoom: 0,
      swing: 0,
      kick: 0,
      shake: [0, 0],
      speed: 1,
      spin: 1,
      rings: [],
      floor: 0,
      left: 0,
      right: 0,
      close: 0,
      chords: Array.from({ length: CHORD_COUNT }, () => 0),
      notes: Array.from({ length: NOTE_COUNT }, () => null),
      notesFrom: 'below',
    },
    ringPool,
    notePool,
  };
}

/** Whether anything is known about a song that could move the page. */
export function hasMood(mood: TrackMood): boolean {
  return [mood.beats_ms, mood.energy, mood.drops, mood.kicks, mood.notes, mood.chords].some(
    (part) => part.length > 0,
  );
}

/**
 * Reads what happens at a moment of the song into a caller-owned `MoodFrameBuffer`,
 * reusing all nested objects and arrays for zero per-frame allocations in rAF loops.
 */
export function readMoodInto(
  mood: TrackMood,
  isCalm = false,
): (ms: number, out: MoodFrameBuffer) => MoodFrame {
  if (!hasMood(mood)) return () => STILL;
  const { drops, chords, energy, energy_step_ms: stepMs } = mood;
  const style = STYLES[mood.kind] ?? STYLES.warm;
  const amount = isCalm ? CALM : 1;

  const voices = mixVoices(mood);
  const kickLight = lightOf(voices.kicks, style.kick);
  const leftLight = lightOf(voices.snares.filter((beat) => beat.side === 'left'), style.snare);
  const rightLight = lightOf(voices.snares.filter((beat) => beat.side === 'right'), style.snare);
  const punchOf = lightOf(voices.punches, style.punch);
  const hasDrums = voices.kicks.length > 0 || voices.snares.length > 0;

  // How loud the part is, without its single drums, and how loud it is right now.
  const partAt = curveOf(smoothed(energy, Math.round(700 / stepMs)), stepMs, 1);
  const nowAt = curveOf(energy, stepMs, 1);
  const wallAt = curveOf(mood.wall, stepMs, 0);
  // Keep the first loud sample from lighting the end of a quiet passage early.
  const levelAt = (ms: number, next?: SongDrop) => {
    const until = next ? next.at_ms - stepMs : Infinity;
    return ms > until - 700 ? Math.min(partAt(ms), nowAt(Math.min(ms, until))) : partAt(ms);
  };
  const stopAt = (ms: number) => {
    if (!style.stop || energy.length === 0 || ms < 2_000) return 0;
    return smoothstep(0.35, 0.75, partAt(ms - 1_100) - nowAt(ms));
  };

  // A song may nod at every second beat only.
  const gaps = mood.beats_ms.slice(1).map((at, index) => at - mood.beats_ms[index]);
  const gap = [...gaps].sort((a, b) => a - b)[gaps.length >> 1] ?? 0;
  const beats = gap < FASTEST_NOD_MS ? mood.beats_ms.filter((_, i) => i % 2 === 0) : mood.beats_ms;

  const powerOf = (drop: SongDrop) => 0.35 + 0.65 * (drop.power / 100);
  const isDrop = (drop: SongDrop) => drop.power >= DROP_POWER;
  // A warm song may still have a sudden drum entrance. Give it the attack of
  // the drum, keeping the long fade. Choruses and quiet songs still open slowly.
  const openings = drops.map((drop): Envelope => {
    if (!isDrop(drop)) {
      return { attackMs: Math.max(420, style.drop.attackMs), fadeMs: Math.max(1_600, style.drop.fadeMs) };
    }
    if (!isCalm && mood.kind === 'warm') {
      const i = lastBefore(mood.kicks.length, (index) => mood.kicks[index][0], drop.at_ms + 40);
      if (i >= 0 && mood.kicks[i][0] >= drop.at_ms - 40 && mood.kicks[i][1] >= 50) {
        return { attackMs: style.snare.attackMs, fadeMs: style.drop.fadeMs };
      }
    }
    return style.drop;
  });
  // Dim whatever light is left, even if the song was already quiet before the build.
  const shadeAt = (level: number, build: number) => {
    const dim = style.room + (1 - style.room) * style.dim * (1 - level);
    return dim + (1 - dim) * style.build * build;
  };

  // A wave for every drop, and for every kick on the beat where one dances.
  const waves: Beat[] = [];
  if (!isCalm && mood.kind !== 'soft') {
    if (style.waves) {
      for (const kick of voices.kicks) {
        const isNextToDrop = drops.some((drop) => Math.abs(drop.at_ms - kick.at) < 400);
        const last = waves[waves.length - 1];
        if (isNextToDrop || kick.light < 0.35 || (last && kick.at - last.at < 400)) continue;
        waves.push({ at: kick.at, light: 0.3 * Math.min(1, kick.light) });
      }
    }
    for (const drop of drops) {
      if (isDrop(drop)) waves.push({ at: drop.at_ms, light: 0.8 * powerOf(drop) });
    }
    waves.sort((a, b) => a.at - b.at);
  }

  const writeChords = (ms: number, light: number, lamps: number[]): void => {
    for (let i = 0; i < CHORD_COUNT; i += 1) lamps[i] = 0;
    const index = lastBefore(chords.length, (i) => chords[i][0], ms);
    if (index < 0) return;
    const [at, chord] = chords[index];
    const until = chords[index + 1]?.[0] ?? Infinity;
    // It is there in full before the next one comes, so nothing ever jumps.
    const moved = smoothstep(0, Math.min(style.chord.moveMs, until - at), ms - at);
    if (index > 0) lamps[chords[index - 1][1] % CHORD_COUNT] += (1 - moved) * light;
    lamps[chord % CHORD_COUNT] += moved * light;
  };

  const noteLifeMs = style.note.attackMs + style.note.fadeMs * 3.2;
  const writeNotes = (
    ms: number,
    light: number,
    lights: (NoteLight | null)[],
    notePool: NoteLight[],
  ): void => {
    for (let i = 0; i < NOTE_COUNT; i += 1) lights[i] = null;
    const { notes } = voices;
    const last = lastBefore(notes.length, (index) => notes[index].at, ms);
    for (let i = last; i >= 0 && i > last - NOTE_COUNT; i--) {
      const since = ms - notes[i].at;
      if (since >= noteLifeMs) break;
      const age = since / noteLifeMs;
      // To nothing at the end, not only to a third.
      const left = strike(style.note, since) * (1 - age ** 4);
      const slotIndex = i % NOTE_COUNT;
      const slot = notePool[slotIndex];
      slot.name = notes[i].name;
      slot.light = Math.min(1, notes[i].light) * left * light;
      slot.age = age;
      lights[slotIndex] = slot;
    }
  };

  return (ms, out) => {
    const dropIndex = lastBefore(drops.length, (index) => drops[index].at_ms, ms);
    const last = drops[dropIndex];
    const next = drops[dropIndex + 1];
    const level = levelAt(ms, next);
    const stop = stopAt(ms) * style.stop;
    const wall = wallAt(ms) * style.wall;
    const opening = openings[dropIndex];
    const drop = last ? strike(opening, ms - last.at_ms) * powerOf(last) : 0;
    const flare = last && !isDrop(last) ? drop * 0.55 : drop;
    // It comes up with the drop, or a slow song would jump.
    const heat =
      last && isDrop(last)
        ? strike({ attackMs: opening.attackMs, fadeMs: HEAT_MS }, ms - last.at_ms) * powerOf(last)
        : 0;

    let build = 0;
    let hush = 0;
    if (next && isDrop(next) && ms > next.quiet_from_ms) {
      const length = next.at_ms - next.quiet_from_ms;
      if (length > HUSH_MS) {
        build = ramp(0, length, ms - next.quiet_from_ms) * powerOf(next);
        if (mood.kind !== 'soft') hush = smoothstep(next.at_ms - HUSH_MS, next.at_ms - 120, ms);
      }
    }
    const gathered = build ** 1.6;
    // A slow song does not let go of what has gathered in one moment.
    const isLettingGo = last && mood.kind === 'soft' && isDrop(last) && last.quiet_from_ms < last.at_ms;
    const tight = isLettingGo
      ? Math.max(build, powerOf(last) * (1 - smoothstep(0, style.drop.attackMs, ms - last.at_ms)))
      : build;
    const shade = Math.max(shadeAt(level, gathered), stop, hush * style.build);
    // A drop that takes its time lets go of the dark just as slowly.
    const openMs = opening?.attackMs ?? 0;
    const leftOver =
      last && ms - last.at_ms < openMs
        ? shadeAt(levelAt(last.at_ms, last), isDrop(last) && last.quiet_from_ms < last.at_ms ? powerOf(last) : 0) *
          (1 - smoothstep(0, openMs, ms - last.at_ms))
        : 0;

    const beatIndex = lastBefore(beats.length, (index) => beats[index], ms);
    const beatAt = beats[beatIndex] ?? -Infinity;
    const phase = ramp(beatAt, beats[beatIndex + 1] ?? Infinity, ms);
    const side = beatIndex % 2 === 0 ? 1 : -1;
    const loud = smoothstep(0.4, 0.85, level);
    const swing = beatIndex < 0 ? 0 : side * (1 - 2 * smoothstep(0, 1, phase)) * loud * style.swing;

    // In the dark before a drop and in a stop there is nobody left to hit anything.
    const lamps = amount * (1 - Math.max(hush, stop));
    const thump = isCalm ? 0 : kickLight(ms);
    const punch = isCalm ? 0 : punchOf(ms);
    const hum = hasDrums ? voices.humAt(ms) * style.kick.hum : 0;
    const gather = tight ** 1.6 * (isCalm ? 0.6 : 1);
    const held = Math.max(wall, gather * 0.95);
    const sideOf = (light: number) =>
      lamps * Math.min(1, held * 0.75 + light * style.snare.light * (1 + 0.3 * heat));

    const kick = Math.max(punch * style.punch.kick, drop * style.drop.kick);
    const punches = lastBefore(voices.punches.length, (index) => voices.punches[index].at, ms);
    const angle = (punches * 2.4) % (2 * Math.PI);
    const shake = isCalm ? 0 : kick * style.shake;

    const { frame, ringPool, notePool } = out;
    const rings = frame.rings;
    rings.length = 0;
    const latest = lastBefore(waves.length, (index) => waves[index].at, ms);
    for (let i = latest; i >= 0 && rings.length < RING_COUNT; i--) {
      const wave = waves[i];
      const age = (ms - wave.at) / RING_LIFE_MS;
      if (age >= 1) break;
      const slot = ringPool[rings.length];
      slot.size = 0.06 + 0.94 * (1 - (1 - age) ** 1.7);
      slot.opacity = (1 - age) ** 1.6 * wave.light;
      rings.push(slot);
    }

    const chordLight = style.chord.light * (0.45 + 0.55 * level) * (1 + 0.6 * heat) * (1 - 0.8 * tight);
    frame.shade = amount * Math.max(leftOver, shade * (1 - drop) * (1 - 0.35 * Math.max(wall, heat)));
    frame.flare = amount * Math.min(1, Math.max(flare * style.drop.flare, heat * 0.2, wall * 0.3));
    frame.zoom = amount * Math.max(thump * style.kick.zoom, flare * style.drop.zoom);
    frame.swing = amount * swing;
    frame.kick = amount * kick;
    frame.shake[0] = Math.cos(angle) * shake;
    frame.shake[1] = Math.sin(angle) * shake;
    frame.speed = Math.max(0.1, 1 + amount * (level * 1.6 - build * 1.4 + drop * 4));
    // Held back like a DJ would, and let go.
    frame.spin = Math.max(0.1, 1 + amount * (drop * 3 - gathered * 0.9 - stop * 0.9));
    frame.floor = lamps * Math.min(1, Math.max(hum, gather * 0.6) + thump * style.kick.light * (1 - hum));
    frame.left = isCalm ? lamps * held * 0.75 : sideOf(leftLight(ms));
    frame.right = isCalm ? lamps * held * 0.75 : sideOf(rightLight(ms));
    frame.close = Math.max(wall, gather);
    writeChords(ms, lamps * Math.min(1, chordLight), frame.chords);
    writeNotes(ms, lamps * style.note.light, frame.notes, notePool);
    frame.notesFrom = style.note.from;
    return frame;
  };
}

/** Reads what happens at a moment of the song, returning a fresh independent snapshot. */
export function readMood(mood: TrackMood, isCalm = false): (ms: number) => MoodFrame {
  if (!hasMood(mood)) return () => STILL;
  const into = readMoodInto(mood, isCalm);
  return (ms) => into(ms, createMoodFrameBuffer());
}
