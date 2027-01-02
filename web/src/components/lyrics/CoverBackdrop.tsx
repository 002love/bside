import { memo, useImperativeHandle, useRef, useSyncExternalStore, type Ref } from 'react';
import { CrossfadeImage } from '@/components/CrossfadeImage';
import { MoodLamps } from '@/components/lyrics/MoodLamps';
import { useMoodPart, useMoodStage } from '@/hooks/useMoodStage';
import { useCoverGlow, type AccentPalette } from '@/lib/extractColor';
import { prefersReducedMotion } from '@/lib/glide';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import { cn, isDjVoiceClip } from '@/lib/utils';

export interface BackdropHandle {
  /** One breath, for something that happens in the song. */
  breathe: () => void;
}

const BREATH_MS = 1_800;
const LIFT_OPACITY = 0.28;

function watchVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

function isPageHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * Behind the fullscreen player and the lyrics: the light of the cover, slowly moving while the song
 * plays, or its one color, or nothing. The listener chooses in the settings. Inside a `MoodStage`
 * the song moves it. While the DJ speaks it is black, like the DJ's own cover.
 */
export const CoverBackdrop = memo(function CoverBackdrop({
  ref,
  songUri,
  coverUrl: pictureUrl,
  palette,
  isMoving = false,
}: {
  ref?: Ref<BackdropHandle>;
  songUri?: string | null;
  coverUrl?: string | null;
  palette: AccentPalette;
  isMoving?: boolean;
}) {
  // Spotify's picture for what the DJ says is blue.
  const isDj = isDjVoiceClip(songUri);
  const coverUrl = isDj ? null : pictureUrl;
  const field = isDj ? 'var(--bg-canvas)' : palette.field;
  const { background } = useLyricsPrefs();
  const stage = useMoodStage();
  const pageHidden = useSyncExternalStore(watchVisibility, isPageHidden, () => false);
  const isDrifting = isMoving && !pageHidden;
  const movesAnyway = stage?.movesAnyway || undefined;
  const isGradient = background === 'gradient';
  const glow = useCoverGlow(isGradient ? coverUrl : null);
  const flare = useCoverGlow(isGradient && stage?.isMoving ? coverUrl : null, true);
  const liftRef = useRef<HTMLDivElement>(null);
  const lightPart = useMoodPart('light');
  const driftPart = useMoodPart('drift');
  const flarePart = useMoodPart('flare');
  const shadePart = useMoodPart('shade');

  useImperativeHandle(
    ref,
    () => ({
      breathe: () => {
        const lift = liftRef.current;
        if (!lift?.animate || prefersReducedMotion() || stage?.isMoving || pageHidden) return;
        lift.animate(
          [
            { opacity: 0.7, offset: 0.22 },
            { opacity: LIFT_OPACITY },
          ],
          { duration: BREATH_MS, easing: 'ease-out' },
        );
      },
    }),
    [stage?.isMoving, pageHidden],
  );

  if (background === 'black') return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden transition-[background-color] duration-700"
      style={{ backgroundColor: field, contain: 'strict' }}
    >
      {isGradient && (
        <div ref={lightPart} className={cn('absolute inset-0', !isDrifting && 'glow-still')}>
          {/* Small, and stretched: there is nothing sharp in it, and WebKit keeps every layer in the size
              it has here. In the size of the screen they take over 100 MB. */}
          <div className="absolute top-0 left-0 h-1/4 w-1/4 origin-top-left scale-[4]">
            <div ref={driftPart} data-moves={movesAnyway} className="glow-drift absolute inset-[-16%]">
              <CrossfadeImage src={glow} alt="" fallback={null} imageSize="full" />
              {/* A layer of its own, or a flash would paint everything in here again for every frame. */}
              <div ref={flarePart} className="absolute inset-0 opacity-0 will-change-[opacity]">
                <CrossfadeImage src={flare} alt="" fallback={null} imageSize="full" />
              </div>
            </div>
            <div ref={liftRef} className="absolute inset-0" style={{ opacity: LIFT_OPACITY }}>
              <div ref={driftPart} data-moves={movesAnyway} className="glow-drift-back absolute inset-[-35%]">
                <CrossfadeImage src={glow} alt="" fallback={null} imageSize="full" />
              </div>
            </div>
          </div>
        </div>
      )}
      {background === 'color' && (
        <div ref={flarePart} className="absolute inset-0 bg-white/20 opacity-0" />
      )}
      <div ref={shadePart} className="absolute inset-0 bg-[#050507] opacity-0" />
      <MoodLamps coverUrl={coverUrl} color={isGradient || isDj ? null : field} />
      {isGradient && <div className="glow-grain absolute inset-0" />}
    </div>
  );
});
