import { useMoodPart, useMoodStage } from '@/hooks/useMoodStage';
import { RING_COUNT } from '@/lib/mood';

/** Waves of light for `MoodStage` to send outwards, over the room or over the record. */
export function MoodRings({ part }: { part: 'rings' | 'grooves' }) {
  const ref = useMoodPart(part);
  const stage = useMoodStage();
  if (!stage?.hasRings) return null;
  return (
    <div
      ref={ref}
      className={part === 'rings' ? 'absolute top-0 left-0' : 'absolute top-1/2 left-1/2'}
    >
      {Array.from({ length: RING_COUNT }, (_, index) => (
        <div key={index} className="mood-ring" style={{ visibility: 'hidden' }} />
      ))}
    </div>
  );
}
