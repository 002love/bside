// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { CHORD_COUNT, NOTE_COUNT, STILL, type MoodFrame } from '@/lib/mood';
import { createLampBuffer, drawLamps, lampsOf, lampsOfInto } from '@/lib/moodLamps';

const COUNT = 3 + CHORD_COUNT + NOTE_COUNT;
const ROOM = { width: 1_600, height: 900, cover: { x: 400, y: 400, size: 300 } };
const lampElements = () => Array.from({ length: COUNT }, () => document.createElement('div'));
const withNote = (name: number, notesFrom: MoodFrame['notesFrom'] = 'cover'): MoodFrame => ({
  ...STILL,
  notesFrom,
  notes: STILL.notes.map((_, index) => (index === 2 ? { name, light: 0.8, age: 0.1 } : null)),
});

describe('the lamps of the room', () => {
  it('has a place for every lamp, and all of them are off when nothing happens', () => {
    const lamps = lampsOf(STILL, ROOM);
    expect(lamps).toHaveLength(COUNT);
    expect(lamps.every((lamp) => lamp.light === 0)).toBe(true);
  });

  const noteOf = (frame: MoodFrame, room: Parameters<typeof lampsOf>[1] = ROOM) =>
    lampsOf(frame, room)[3 + CHORD_COUNT + 2];

  it('keeps the light of a note behind the cover, at another side for each', () => {
    const places = Array.from({ length: 12 }, (_, name) => {
      const { x, y, width } = noteOf(withNote(name));
      expect(width * ROOM.width).toBeGreaterThan(2 * ROOM.cover.size);
      return [x * ROOM.width - ROOM.cover.x, y * ROOM.height - ROOM.cover.y] as const;
    });
    const apart = (a: number, b: number) =>
      Math.hypot(places[a][0] - places[b][0], places[a][1] - places[b][1]);
    places.forEach(([x, y], name) => {
      // Its brightest point is never seen.
      expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThan(ROOM.cover.size / 2);
      expect(apart(name, (name + 1) % 12)).toBeLessThan(apart(name, (name + 6) % 12));
    });
  });

  it('shines up from below in a calm song, or when there is no large cover', () => {
    const lamps = [
      ...Array.from({ length: 12 }, (_, name) => noteOf(withNote(name, 'below'))),
      noteOf(withNote(11), { ...ROOM, cover: null }),
    ];
    for (const lamp of lamps) {
      expect(lamp.y).toBeGreaterThan(1);
      expect(lamp.width).toBeGreaterThan(0.5);
    }
    const from = lamps.slice(0, 12).map((lamp) => lamp.x);
    expect(from).toEqual([...from].sort((a, b) => a - b));
    expect(lamps[12]).toEqual(lamps[11]);
  });

  it('comes in from the sides when it gets tight', () => {
    const [, left, right] = lampsOf({ ...STILL, left: 0.5, right: 0.5, close: 0 }, ROOM);
    const [, closeLeft, closeRight] = lampsOf({ ...STILL, left: 0.5, right: 0.5, close: 1 }, ROOM);
    expect(closeLeft.x).toBeGreaterThan(left.x);
    expect(closeRight.x).toBeLessThan(right.x);
    expect(closeLeft.width).toBeGreaterThan(left.width);
  });

  it('only shows the lamps that are on, and lets go of them', () => {
    const lamps = lampElements();
    drawLamps(lamps, { ...STILL, floor: 0.6 }, ROOM, 1);
    expect(Number(lamps[0].style.opacity)).toBeGreaterThan(0.4);
    expect(lamps[0].style.visibility).toBe('');
    expect(lamps[0].style.willChange).toBe('');
    // Scales against 64px base `.mood-lamp` (1.7 * 1600 / 64 = 42.5).
    expect(lamps[0].style.transform).toContain('translate3d(800px');
    expect(lamps[0].style.transform).toContain('scale(42.5');
    expect(lamps.slice(1).every((lamp) => lamp.style.opacity === '0')).toBe(true);
    expect(lamps.slice(1).every((lamp) => lamp.style.visibility === '' && lamp.style.willChange === '')).toBe(true);
    drawLamps(lamps, { ...STILL, floor: 0.6 }, ROOM, 0);
    expect(lamps[0].style.opacity).toBe('0');
    expect(lamps[0].style.visibility).toBe('');
    expect(lamps[0].style.willChange).toBe('');
  });

  it('skips redundant DOM style writes when opacity and transform are unchanged', () => {
    const lamps = lampElements();
    const frame = { ...STILL, floor: 0.6 };
    drawLamps(lamps, frame, ROOM, 1);

    let opacityWrites = 0;
    let transformWrites = 0;
    const style = lamps[0].style;
    const origOpacity = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'opacity');
    const origTransform = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'transform');
    Object.defineProperty(style, 'opacity', {
      configurable: true,
      get: () => origOpacity?.get?.call(style) ?? '',
      set: (v: string) => {
        opacityWrites += 1;
        origOpacity?.set?.call(style, v);
      },
    });
    Object.defineProperty(style, 'transform', {
      configurable: true,
      get: () => origTransform?.get?.call(style) ?? '',
      set: (v: string) => {
        transformWrites += 1;
        origTransform?.set?.call(style, v);
      },
    });

    // Identical frame writes nothing.
    drawLamps(lamps, frame, ROOM, 1);
    expect(opacityWrites).toBe(0);
    expect(transformWrites).toBe(0);

    // Turning off writes opacity once, then skips subsequent off frames.
    drawLamps(lamps, frame, ROOM, 0);
    expect(opacityWrites).toBe(1);
    expect(transformWrites).toBe(0);
    drawLamps(lamps, frame, ROOM, 0);
    expect(opacityWrites).toBe(1);
  });

  it('draws nothing in a room that is not there yet', () => {
    const lamps = lampElements();
    drawLamps(lamps, { ...STILL, floor: 1 }, { width: 0, height: 0, cover: null }, 1);
    expect(lamps[0].style.transform).toBe('');
  });

  it('lampsOfInto matches lampsOf identically while reusing its buffer', () => {
    const buf = createLampBuffer();
    const frameA = { ...withNote(4, 'cover'), floor: 0.7, left: 0.4, right: 0.6, close: 0.5, chords: [0.2, 0.5, 0, 0.3] };
    const first = lampsOfInto(frameA, ROOM, buf);
    expect(first).toBe(buf);
    expect(first).toEqual(lampsOf(frameA, ROOM));

    const frameB = { ...withNote(9, 'below'), floor: 0.1, left: 0.8, right: 0.2, close: 0.9, chords: [0, 0.1, 0.9, 0] };
    const second = lampsOfInto(frameB, { ...ROOM, cover: null }, buf);
    expect(second).toBe(buf);
    expect(second).toEqual(lampsOf(frameB, { ...ROOM, cover: null }));
  });
});
