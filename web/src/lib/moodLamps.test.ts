// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { CHORD_COUNT, NOTE_COUNT, STILL, type MoodFrame } from '@/lib/mood';
import { drawLamps, lampsOf } from '@/lib/moodLamps';

const COUNT = 3 + CHORD_COUNT + NOTE_COUNT;
const ROOM = { width: 1_600, height: 900 };
const lampElements = () => Array.from({ length: COUNT }, () => document.createElement('div'));
const withNote = (name: number): MoodFrame => ({
  ...STILL,
  notes: STILL.notes.map((_, index) => (index === 2 ? { name, light: 0.8, age: 0.1 } : null)),
});

describe('the lamps of the room', () => {
  it('has a place for every lamp, and all of them are off when nothing happens', () => {
    const lamps = lampsOf(STILL, ROOM);
    expect(lamps).toHaveLength(COUNT);
    expect(lamps.every((lamp) => lamp.light === 0)).toBe(true);
  });

  it('shows the same note at the same place, and the next one next to it, all at the edges', () => {
    const places = Array.from({ length: 12 }, (_, name) => {
      const lamp = lampsOf(withNote(name), ROOM)[3 + CHORD_COUNT + 2];
      return [lamp.x, lamp.y] as const;
    });
    const apart = (a: number, b: number) =>
      Math.hypot(places[a][0] - places[b][0], places[a][1] - places[b][1]);
    places.forEach(([x, y], name) => {
      expect(Math.max(Math.abs(x - 0.5), Math.abs(y - 0.5))).toBeGreaterThan(0.33);
      expect(apart(name, (name + 1) % 12)).toBeLessThan(apart(name, (name + 6) % 12));
    });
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
    expect(lamps[0].style.visibility).toBe('visible');
    expect(Number(lamps[0].style.opacity)).toBeGreaterThan(0.4);
    expect(lamps[0].style.transform).toContain('translate3d(800px');
    expect(lamps.slice(1).every((lamp) => lamp.style.visibility === 'hidden')).toBe(true);
    drawLamps(lamps, { ...STILL, floor: 0.6 }, ROOM, 0);
    expect(lamps[0].style.visibility).toBe('hidden');
    expect(lamps[0].style.willChange).toBe('auto');
  });

  it('draws nothing in a room that is not there yet', () => {
    const lamps = lampElements();
    drawLamps(lamps, { ...STILL, floor: 1 }, { width: 0, height: 0 }, 1);
    expect(lamps[0].style.transform).toBe('');
  });
});
