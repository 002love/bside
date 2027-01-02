import { CHORD_COUNT, NOTE_COUNT, type MoodFrame, type NoteLight, type NotesFrom } from '@/lib/mood';

/** The size of `.mood-lamp`, before its transform. */
const LAMP_PX = 64;
/** Below this a lamp is off, and costs nothing. */
const MIN_LIGHT = 0.004;

export const LAMP_COUNT = 3 + CHORD_COUNT + NOTE_COUNT;

export interface Room {
  width: number;
  height: number;
  /** The middle and the size of the cover, if there is a large one. */
  cover: { x: number; y: number; size: number } | null;
}

/** Where a lamp is and how large, in shares of the room. */
export interface Lamp {
  x: number;
  y: number;
  width: number;
  height: number;
  light: number;
}

/** Allocates a reusable lamp buffer of length `LAMP_COUNT` for zero-allocation rAF updates. */
export function createLampBuffer(): Lamp[] {
  return Array.from({ length: LAMP_COUNT }, () => ({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    light: 0,
  }));
}

/** How bright each kind of lamp gets at most. The words in front of them stay easy to read. */
const FLOOR_LIGHT = 0.95;
const SIDE_LIGHT = 0.9;
const CHORD_LIGHT = 0.8;

/** One corner for each harmony, those that are most often next to each other far apart. */
const CHORD_PLACES = [
  [0.16, 0.2],
  [0.86, 0.78],
  [0.84, 0.16],
  [0.18, 0.86],
] as const;

function writeOffLamp(out: Lamp): void {
  out.x = 0;
  out.y = 0;
  out.width = 0;
  out.height = 0;
  out.light = 0;
}

/**
 * A note is not a thing on the screen, it is light from somewhere: its lamp is always hidden, below
 * the room or behind the cover, and as wide as that. Which note it is only moves the light, by a step
 * for a step, so a riff draws the same figure every time it comes back.
 */
function writeNoteLamp(
  { name, light, age }: NoteLight,
  from: NotesFrom,
  room: Room,
  out: Lamp,
): void {
  if (from === 'below' || !room.cover) {
    out.x = 0.06 + (0.88 * (name + 0.5)) / 12;
    out.y = 1.05;
    out.width = 0.6 + 0.12 * age;
    out.height = 0.6 + 0.45 * light;
    out.light = light * 0.95;
    return;
  }
  const { x, y, size } = room.cover;
  const angle = (name / 12) * 2 * Math.PI - Math.PI / 2;
  const wide = size * (2.25 + 0.4 * age + 0.35 * light);
  out.x = (x + 0.36 * size * Math.cos(angle)) / room.width;
  out.y = (y + 0.36 * size * Math.sin(angle)) / room.height;
  out.width = wide / room.width;
  out.height = wide / room.height;
  out.light = light;
}

function writeSideLamp(light: number, x: number, close: number, out: Lamp): void {
  out.x = x < 0.5 ? x + 0.09 * close : x - 0.09 * close;
  out.y = 0.5;
  out.width = 0.5 + 0.24 * close + 0.1 * light;
  out.height = 1.5;
  out.light = light * SIDE_LIGHT;
}

/**
 * Writes the lamps for a frame into `out`, in the order of `MoodLamps`, with zero allocations.
 */
export function lampsOfInto(frame: MoodFrame, room: Room, out: Lamp[]): Lamp[] {
  const long = Math.max(room.width, room.height);
  const floor = out[0];
  floor.x = 0.5;
  floor.y = 1.06;
  floor.width = 1.7;
  floor.height = 0.62 + 0.36 * frame.floor;
  floor.light = frame.floor * FLOOR_LIGHT;

  writeSideLamp(frame.left, -0.06, frame.close, out[1]);
  writeSideLamp(frame.right, 1.06, frame.close, out[2]);

  const chordWidth = (0.95 * long) / room.width;
  const chordHeight = (0.95 * long) / room.height;
  for (let index = 0; index < CHORD_COUNT; index += 1) {
    const lamp = out[3 + index];
    const [x, y] = CHORD_PLACES[index];
    lamp.x = x;
    lamp.y = y;
    lamp.width = chordWidth;
    lamp.height = chordHeight;
    lamp.light = (frame.chords[index] ?? 0) * CHORD_LIGHT;
  }

  const noteOffset = 3 + CHORD_COUNT;
  for (let index = 0; index < NOTE_COUNT; index += 1) {
    const note = frame.notes[index];
    const lamp = out[noteOffset + index];
    if (note) writeNoteLamp(note, frame.notesFrom, room, lamp);
    else writeOffLamp(lamp);
  }

  return out;
}

/** The lamps for a frame, in the order of `MoodLamps` (pure, allocates a fresh array). */
export function lampsOf(frame: MoodFrame, room: Room): Lamp[] {
  return lampsOfInto(frame, room, createLampBuffer());
}

const lastOpacity = new WeakMap<HTMLElement, string>();
const lastTransform = new WeakMap<HTMLElement, string>();

function setOpacity(el: HTMLElement, value: string): void {
  if (lastOpacity.get(el) === value) return;
  lastOpacity.set(el, value);
  el.style.opacity = value;
}

function setTransform(el: HTMLElement, value: string): void {
  if (lastTransform.get(el) === value) return;
  lastTransform.set(el, value);
  el.style.transform = value;
}

/** Applies precomputed lamps to DOM elements, only by transform and opacity. */
export function drawLampsFrom(
  children: readonly HTMLElement[],
  lamps: readonly Lamp[],
  room: Room,
  hold: number,
): void {
  if (room.width === 0 || room.height === 0) return;
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    const lamp = lamps[index];
    const light = (lamp?.light ?? 0) * hold;
    if (!lamp || light < MIN_LIGHT) {
      setOpacity(child, '0');
      continue;
    }
    const x = (lamp.x * room.width).toFixed(1);
    const y = (lamp.y * room.height).toFixed(1);
    const wide = ((lamp.width * room.width) / LAMP_PX).toFixed(3);
    const high = ((lamp.height * room.height) / LAMP_PX).toFixed(3);
    setOpacity(child, light.toFixed(3));
    setTransform(child, `translate3d(${x}px, ${y}px, 0) scale(${wide}, ${high})`);
  }
}

const scratchLamps = createLampBuffer();

/** Turns the lamps of a room on and off, only by transform and opacity. */
export function drawLamps(
  children: readonly HTMLElement[],
  frame: MoodFrame,
  room: Room,
  hold: number,
) {
  if (room.width === 0 || room.height === 0) return;
  lampsOfInto(frame, room, scratchLamps);
  drawLampsFrom(children, scratchLamps, room, hold);
}
