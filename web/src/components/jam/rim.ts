import type { JamPerson } from '@/types/jam';

/** Where the record of a Jam's room is, and how much room its people have. */
export interface RoomPlan {
  /** The record comes in from the left, next to the text. Otherwise from the top, above it. */
  isSide: boolean;
  /** The record: its diameter and its center. */
  size: number;
  x: number;
  y: number;
  /** Diameter of a face. */
  face: number;
  /** How many faces fit on the part of the rim that shows. */
  seats: number;
  /** The space the record takes from the text: its width at the side, its height on top. */
  space: number;
  height: number;
  width: number;
}

const GUTTER = 32;
/** Between a face on the rim and the text: the name. */
const NAME_SPACE = 62;
/** The record goes on under the edge. This much of its width is left of there at most. */
const MOST_OF_IT = 0.314;
const LEAST_OF_IT = 0.06;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Fits the record into the page, which is `width` by `height` between the bars of the app. */
export function planRoom(width: number, height: number): RoomPlan {
  if (width < 760 || height < 430) {
    const size = clamp(width * 1.03, 340, 470);
    // Phones that are not tall see less of the record and more of the queue.
    const y = size * clamp((height - 400) / 1500, 0.05, 0.17);
    const face = clamp(size * 0.148, 52, 68);
    const space = Math.round(y + size / 2 + face / 2 + 42);
    return { isSide: false, size, x: width / 2, y, face, seats: 5, space, height: space, width };
  }
  const column = clamp(width * 0.42, 344, 456);
  let size = clamp(height - 120, 320, 880);
  let face = 0;
  let x = 0;
  // The faces get smaller with the record, which gives some of the width back to it.
  for (let round = 0; round < 3; round += 1) {
    face = clamp(size * 0.12, 54, 96);
    const edge = width - GUTTER - column - face - NAME_SPACE;
    x = Math.min(size * MOST_OF_IT, edge - size / 2);
    if (x < size * LEAST_OF_IT) {
      size = edge / (0.5 + LEAST_OF_IT);
      x = size * LEAST_OF_IT;
    }
  }
  const space = Math.round(x + size / 2 + face + NAME_SPACE);
  return { isSide: true, size, x, y: height / 2, face, seats: 7, space, height, width };
}

export interface Seat {
  x: number;
  y: number;
}

/** Places for `count` faces on the rim, from the top down or from left to right. */
export function placeSeats(plan: RoomPlan, count: number): Seat[] {
  const radius = plan.size / 2;
  // On top the outermost faces must not touch the edge of the window. At the
  // side, a steeper place would have its name behind the next face.
  const reach = plan.isSide
    ? 60
    : (Math.asin(clamp((plan.width / 2 - plan.face / 2 - 14) / radius, 0.3, 0.9)) * 180) / Math.PI;
  const step = count > 1 ? Math.min(plan.isSide ? 40 : 42, (2 * reach) / (count - 1)) : 0;
  return Array.from({ length: count }, (_, index) => {
    const angle = ((index - (count - 1) / 2) * step * Math.PI) / 180;
    const along = Math.cos(angle) * radius;
    const across = Math.sin(angle) * radius;
    return plan.isSide
      ? { x: plan.x + along, y: plan.y + across }
      : { x: plan.x + across, y: plan.y + along };
  });
}

/** Who sits on the rim: the host and you always, then those who listen. The rest is a number. */
export function seatPeople(
  people: JamPerson[],
  seats: number,
): { shown: JamPerson[]; more: number } {
  const rank = (person: JamPerson) => {
    if (person.is_host) return 0;
    if (person.is_you) return 1;
    return person.sync === null ? 3 : 2;
  };
  const sorted = [...people].sort((a, b) => rank(a) - rank(b));
  if (sorted.length <= seats) return { shown: sorted, more: 0 };
  return { shown: sorted.slice(0, seats - 1), more: sorted.length - (seats - 1) };
}

/** Something to tell people apart by. Those in a browser have no number of their own. */
export function personKey(person: JamPerson, index: number): string {
  return person.guest_id ?? (person.id === null ? `${person.name}-${index}` : String(person.id));
}

/**
 * Angles around the top of the record of an invitation, the host in the middle. The place at the
 * bottom stays free for whoever is asked.
 */
export function guestAngles(count: number): number[] {
  const step = count > 1 ? Math.min(90, 240 / (count - 1)) : 0;
  const angles = Array.from({ length: count }, (_, i) => -90 + (i - (count - 1) / 2) * step);
  return angles.sort((a, b) => Math.abs(a + 90) - Math.abs(b + 90) || b - a);
}
