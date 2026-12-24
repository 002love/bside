import type { CSSProperties } from 'react';
import { useMoodPart, useMoodStage } from '@/hooks/useMoodStage';
import { useCoverLamps } from '@/lib/extractColor';
import { CHORD_COUNT, NOTE_COUNT } from '@/lib/mood';

/** In this order, `lampsOf` counts on it: from below, the two sides, the chords, the notes. */
const EXTRA_COUNT = CHORD_COUNT + NOTE_COUNT;

const paint = (color: string) => ({ '--lamp': color }) as CSSProperties;

/**
 * The lamps around the room that the song turns on and off: one below for the bass, one at each side
 * for the snare and for guitars, one for each harmony, and a few for single notes, from below or from
 * behind the cover. They only shine in colors of the cover.
 */
export function MoodLamps({
  coverUrl,
  color = null,
  share = 1,
}: {
  coverUrl?: string | null;
  /** Of a background with one color only. */
  color?: string | null;
  /** How much of the light there is, less for a reflection of it. */
  share?: number;
}) {
  const ref = useMoodPart('lamps');
  const stage = useMoodStage();
  const colors = useCoverLamps(stage && !color ? coverUrl : null);
  if (!stage) return null;
  const single = color ? `color-mix(in oklab, ${color} 62%, white)` : null;
  const lamp = (index: number) =>
    paint(single ?? colors?.[index % colors.length] ?? 'transparent');
  return (
    <div ref={ref} data-share={share} className="pointer-events-none absolute inset-0">
      <div className="mood-lamp" style={lamp(0)} />
      <div className="mood-lamp" style={lamp(1)} />
      <div className="mood-lamp" style={lamp(2)} />
      {Array.from({ length: EXTRA_COUNT }, (_, index) => (
        <div key={index} className="mood-lamp mood-lamp-extra" style={lamp(index)} />
      ))}
    </div>
  );
}
