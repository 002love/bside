import { useMoodPart, useMoodStage } from '@/hooks/useMoodStage';
import { RING_COUNT } from '@/lib/mood';

/** Waves of light for `MoodStage` to send outwards over the grooves of the record. */
export function MoodRings() {
  const ref = useMoodPart('grooves');
  const stage = useMoodStage();
  if (!stage?.hasRings) return null;
  return (
    <div ref={ref} className="absolute top-1/2 left-1/2">
      {Array.from({ length: RING_COUNT }, (_, index) => (
        <div key={index} className="mood-ring" style={{ visibility: 'hidden' }} />
      ))}
    </div>
  );
}
