import { describe, expect, it } from 'vitest';
import type { JamPerson } from '@/types/jam';
import { guestAngles, placeSeats, planRoom, seatPeople } from './rim';

const person = (id: number, more: Partial<JamPerson> = {}): JamPerson => ({
  id,
  name: `P${id}`,
  sync: 'in_sync',
  is_host: false,
  is_you: false,
  ...more,
});

/** What is left for a page in windows from a phone to a big screen. */
const PAGES = [
  [360, 470],
  [390, 674],
  [788, 687],
  [820, 994],
  [1044, 639],
  [1204, 539],
  [1204, 819],
  [1684, 999],
] as const;

describe('the record of a room', () => {
  it('is the one of the design in the window it was drawn for', () => {
    const plan = planRoom(1204, 820);
    expect(plan.isSide).toBe(true);
    expect(plan.size).toBe(700);
    expect(plan.face).toBe(84);
    expect(Math.round(plan.x)).toBe(220);
    expect(plan.space).toBe(716);
  });

  it.each(PAGES)('has room for its people and for the text at %i by %i', (width, height) => {
    const plan = planRoom(width, height);
    if (plan.isSide) expect(width - plan.space).toBeGreaterThanOrEqual(344);
    for (let count = 1; count <= plan.seats; count += 1) {
      const seats = placeSeats(plan, count);
      expect(seats).toHaveLength(count);
      const half = plan.face / 2;
      for (const [index, { x, y }] of seats.entries()) {
        expect(x - half).toBeGreaterThan(0);
        expect(x + half).toBeLessThan(plan.isSide ? plan.space - 40 : width);
        expect(y + half).toBeLessThan(plan.height);
        if (plan.isSide) expect(y - half).toBeGreaterThan(0);
        const next = seats[index + 1];
        if (next) expect(Math.hypot(next.x - x, next.y - y)).toBeGreaterThan(plan.face + 6);
      }
    }
  });
});

describe('somebody who paused', () => {
  it.each(PAGES)('stands apart from the others at %i by %i', (width, height) => {
    const plan = planRoom(width, height);
    const center = { x: plan.x, y: plan.y };
    const far = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      Math.hypot(a.x - b.x, a.y - b.y);
    for (let count = 2; count <= plan.seats; count += 1) {
      for (let away = 1; away < count; away += 1) {
        const seats = placeSeats(plan, count, away);
        const firstAway = count - away;
        for (const [index, seat] of seats.entries()) {
          const half = plan.face / 2;
          expect(seat.x - half).toBeGreaterThan(0);
          expect(seat.x + half).toBeLessThan(plan.isSide ? plan.space - 40 : width);
          expect(seat.y + half).toBeLessThan(plan.height);
          const next = seats[index + 1];
          if (next) expect(far(seat, next)).toBeGreaterThan(plan.face + 4);
          const offRim = far(seat, center) - plan.size / 2;
          if (index < firstAway) expect(Math.abs(offRim)).toBeLessThan(1);
          // Under the record of a phone there is no room, so there only the gap tells.
          else expect(offRim).toBeGreaterThan(plan.isSide ? plan.face / 3 : -1);
        }
        if (firstAway > 1) {
          const gap = far(seats[firstAway - 1]!, seats[firstAway]!);
          expect(gap).toBeGreaterThan(far(seats[0]!, seats[1]!) + 8);
        }
      }
    }
  });
});

describe('who sits on the rim', () => {
  const others = Array.from({ length: 9 }, (_, n) => person(n + 2));

  it('is everyone as long as they fit, those who only add songs last', () => {
    const browser = person(1, { id: null, name: 'Bob', sync: null });
    const you = person(5, { is_you: true });
    const host = person(0, { is_host: true });
    const { shown, more } = seatPeople([browser, person(2), you, host], 7);
    expect(shown.map(({ name }) => name)).toEqual(['P0', 'P5', 'P2', 'Bob']);
    expect(more).toBe(0);
  });

  it('leaves the last place to a number when there are more', () => {
    const { shown, more } = seatPeople([person(0, { is_host: true }), ...others], 7);
    expect(shown).toHaveLength(6);
    expect(more).toBe(4);
  });

  it('puts the host of an invitation on top and leaves the bottom free', () => {
    expect(guestAngles(1)).toEqual([-90]);
    expect(guestAngles(3)).toEqual([-90, 0, -180]);
    for (const count of [2, 4, 5, 6]) {
      for (const angle of guestAngles(count)) {
        const toTheBottom = Math.abs(((angle - 90 + 540) % 360) - 180);
        expect(toTheBottom).toBeGreaterThanOrEqual(60);
      }
    }
  });
});
