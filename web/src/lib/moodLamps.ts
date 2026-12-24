import { CHORD_COUNT, type MoodFrame } from '@/lib/mood';

/** The size of `.mood-lamp`, before its transform. */
const LAMP_PX = 256;
/** Below this a lamp is off, and costs nothing. */
const MIN_LIGHT = 0.004;

interface Room {
  width: number;
  height: number;
}

/** Where a lamp is and how large, in shares of the room. */
interface Lamp {
  x: number;
  y: number;
  width: number;
  height: number;
  light: number;
}

/** How bright each kind of lamp gets at most. The words in front of them stay easy to read. */
const FLOOR_LIGHT = 0.95;
const SIDE_LIGHT = 0.9;
const CHORD_LIGHT = 0.8;
const NOTE_LIGHT = 1;

/** One corner for each harmony, those that are most often next to each other far apart. */
const CHORD_PLACES = [
  [0.16, 0.2],
  [0.86, 0.78],
  [0.84, 0.16],
  [0.18, 0.86],
] as const;

/**
 * The twelve notes go around the edge of the room like the hours of a clock. So a tune that goes up
 * by a step moves on by a step, and a riff draws the same figure every time it comes back.
 */
function placeOf(name: number): readonly [number, number] {
  const angle = (name / 12) * 2 * Math.PI - Math.PI / 2;
  return [0.5 + 0.49 * Math.cos(angle), 0.5 + 0.48 * Math.sin(angle)];
}

/** The lamps for a frame, in the order of `MoodLamps`. */
export function lampsOf(frame: MoodFrame, room: Room): Lamp[] {
  const long = Math.max(room.width, room.height);
  const short = Math.min(room.width, room.height);
  const side = (light: number, x: number): Lamp => ({
    x: x < 0.5 ? x + 0.09 * frame.close : x - 0.09 * frame.close,
    y: 0.5,
    width: 0.5 + 0.24 * frame.close + 0.1 * light,
    height: 1.5,
    light: light * SIDE_LIGHT,
  });
  return [
    {
      x: 0.5,
      y: 1.06,
      width: 1.7,
      height: 0.62 + 0.36 * frame.floor,
      light: frame.floor * FLOOR_LIGHT,
    },
    side(frame.left, -0.06),
    side(frame.right, 1.06),
    ...Array.from({ length: CHORD_COUNT }, (_, index): Lamp => {
      const [x, y] = CHORD_PLACES[index];
      return {
        x,
        y,
        width: (0.95 * long) / room.width,
        height: (0.95 * long) / room.height,
        light: (frame.chords[index] ?? 0) * CHORD_LIGHT,
      };
    }),
    ...frame.notes.map((note): Lamp => {
      if (!note) return { x: 0, y: 0, width: 0, height: 0, light: 0 };
      const [x, y] = placeOf(note.name);
      const size = short * (0.4 + 0.2 * note.age + 0.12 * note.light);
      return {
        x,
        y,
        width: size / room.width,
        height: size / room.height,
        light: note.light * NOTE_LIGHT,
      };
    }),
  ];
}

/** Turns the lamps of a room on and off, only by transform and opacity. */
export function drawLamps(
  children: readonly HTMLElement[],
  frame: MoodFrame,
  room: Room,
  hold: number,
) {
  if (room.width === 0 || room.height === 0) return;
  const lamps = lampsOf(frame, room);
  for (let index = 0; index < children.length; index++) {
    const { style } = children[index];
    const lamp = lamps[index];
    const light = (lamp?.light ?? 0) * hold;
    if (!lamp || light < MIN_LIGHT) {
      if (style.visibility !== 'hidden') {
        style.visibility = 'hidden';
        style.opacity = '0';
        style.willChange = 'auto';
      }
      continue;
    }
    if (style.visibility !== 'visible') {
      style.visibility = 'visible';
      style.willChange = 'transform, opacity';
    }
    const x = (lamp.x * room.width).toFixed(1);
    const y = (lamp.y * room.height).toFixed(1);
    const wide = ((lamp.width * room.width) / LAMP_PX).toFixed(3);
    const high = ((lamp.height * room.height) / LAMP_PX).toFixed(3);
    style.opacity = light.toFixed(3);
    style.transform = `translate3d(${x}px, ${y}px, 0) scale(${wide}, ${high})`;
  }
}
