import { useImperativeHandle, useRef, type Ref } from 'react';
import { CrossfadeImage } from '@/components/CrossfadeImage';
import { useCoverGlow, type AccentPalette } from '@/lib/extractColor';
import { prefersReducedMotion } from '@/lib/glide';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import { cn } from '@/lib/utils';

export interface BackdropHandle {
  /** One breath, for something that happens in the song. */
  breathe: () => void;
}

const BREATH_MS = 1_800;
const LIFT_OPACITY = 0.28;

/**
 * Behind the fullscreen player and the lyrics: the light of the cover, slowly moving while the song
 * plays, or its one color, or nothing. The listener chooses in the settings.
 */
export function CoverBackdrop({
  ref,
  coverUrl,
  palette,
  isMoving = false,
}: {
  ref?: Ref<BackdropHandle>;
  coverUrl?: string | null;
  palette: AccentPalette;
  isMoving?: boolean;
}) {
  const { background } = useLyricsPrefs();
  const glow = useCoverGlow(background === 'gradient' ? coverUrl : null);
  const liftRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => ({
    breathe: () => {
      const lift = liftRef.current;
      if (!lift?.animate || prefersReducedMotion()) return;
      lift.animate(
        [
          { opacity: Number(getComputedStyle(lift).opacity) },
          { opacity: 0.7, offset: 0.22 },
          { opacity: LIFT_OPACITY },
        ],
        { duration: BREATH_MS, easing: 'ease-out' },
      );
    },
  }));

  if (background === 'black') return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden transition-[background-color] duration-700"
      style={{ backgroundColor: palette.field }}
    >
      {background === 'gradient' && (
        <div className={cn('absolute inset-0', !isMoving && 'glow-still')}>
          <div className="glow-drift absolute inset-[-16%]">
            <CrossfadeImage src={glow} alt="" fallback={null} />
          </div>
          <div ref={liftRef} className="absolute inset-0" style={{ opacity: LIFT_OPACITY }}>
            <div className="glow-drift-back absolute inset-[-35%]">
              <CrossfadeImage src={glow} alt="" fallback={null} />
            </div>
          </div>
          <div className="glow-grain absolute inset-0" />
        </div>
      )}
    </div>
  );
}
