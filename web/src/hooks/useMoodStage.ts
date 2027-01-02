import { createContext, useCallback, useContext, type RefCallback } from 'react';

/** What the song can move. Every part is moved on its own, and only by transform and opacity. */
export type MoodPart =
  /** The light behind everything, as a whole. */
  | 'light'
  /** What drifts inside of it, with a CSS animation of its own. */
  | 'drift'
  | 'flare'
  | 'shade'
  /** Holds the lamps around the room, see `MoodLamps`. */
  | 'lamps'
  /** Holds the waves of light that run outwards over the grooves of the record. */
  | 'grooves'
  | 'cover'
  | 'disc'
  /** What turns on the record, with a CSS animation of its own. */
  | 'spin';

export type MoodParts = Map<MoodPart, Set<HTMLElement>>;

export interface MoodStageHandle {
  parts: MoodParts;
  /** Whether the song moves the light, which then does nothing on its own. */
  isMoving: boolean;
  hasRings: boolean;
  /** The listener chose it, so what turns and drifts does so even if the system wants less motion. */
  movesAnyway: boolean;
  /** Marks cached stage geometry dirty (e.g. once an animated ancestor transform finishes). */
  invalidateLayout: () => void;
}

export const MoodStageContext = createContext<MoodStageHandle | null>(null);

/** Lets the song move an element, if there is a stage around it. */
export function useMoodPart(name: MoodPart): RefCallback<HTMLElement> {
  const parts = useContext(MoodStageContext)?.parts;
  return useCallback(
    (el: HTMLElement | null) => {
      if (!parts || !el) return;
      if (!parts.has(name)) parts.set(name, new Set());
      parts.get(name)!.add(el);
      return () => {
        parts.get(name)?.delete(el);
      };
    },
    [parts, name],
  );
}

export function useMoodStage(): MoodStageHandle | null {
  return useContext(MoodStageContext);
}
