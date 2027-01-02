import { memo, useEffect, useImperativeHandle, useRef, useSyncExternalStore, type Ref } from 'react';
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

const GRAIN_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACAAgMAAAC+UIlYAAAADFBMVEX////////////////1pQ5zAAAABHRSTlMAVar/oA4xLwAAD+lJREFUeNoFwQ9A0neiAPAvBIRYBgQGlA4ZKGC66lpt7W0HBAi2GhA/AswGBAhornbm1K0GBIS0DBgYoDlAQMC07HSlbe+sl616b3vmqaVre+rLsnb7e7W13e3d+3yA2x90lrzHJzP7bU09NwWTwmhwGtkaN8MGDgS2ZW6UgQ5quvLvg0/lDF/2hMCrzDIJ377mCWAUkm+OPsV2yGgg2jNG3tnRtn7+xhr0gI3Ob+T/9hmMr1vEv9ZxfcrCuQKG2ZyKMHgcsx3WtY4UH2aq2KHP+drc6bgZ3YNYgbaBM+2wXPfonoobasKoUq5MiOmMJwVJoaeFnBXoayE0oCrENo85byr1NnUhnJ/dp+LzMFhPIDCVv9f0QialBeqP0ixFuqNwrtJSs6RP/mPmqUtOM08pxVYEQLzhFQJNIK1N259zhMLwM5v8LEuNXC8eCwsb+UoHUY8pwIEDcVWlplFF4iowSU9D95Mt/yn3VcLb8l27oDM4cakRHHIHVw8lGSfNfG/TrkcbYs7+RAX8IKtB5G0uqLpk0gN6ezbh/P1c9hmRXdxxI6O+o9frr46y4thcd8lMQPQXkK/PooYTPNkkHiGkP2l6YIKURKqG0eqyJtebev+9C+w474RNnEd/f+Izx0XYp/6Nz2Hr+op4jKUMtFe0Y4FRDVZxXsLTfzpOapDG2ZSNvFkUPBUyuXA9ktQO/c2Bu61g4TJZDebdMwEHDGVPKdcRVj3aPadYzfths6fRMEoOA3fF2wNRedXl06RfnKhEEOOvDiNSeuJYdHO644uBa1mgzzzOyRUFuvH+WThZmgHpQgau4m6YS7AnZDU9PxUD94G56aD0pwxC14V59e60k3uHw6Sb7U3wzXFzVZ9hKxg2+FG3hTY5BGS+t6wr3zU2vze/94/7zx5rcC10D5upwMSPngin7SFCkaInfm8qvEfUEFVZv8MyrOD0w0hXO2CmhAU7/lmtm4uzzdqzrRFL7tfzn4CmlXMXlGWzZgsfIBnr8lrYRfn+Ykcpm3MHJ6WMfMzb5CmD4RRQm/daPvidYGQScSG3m00ysxZU0+jeRJNnFeL4VV8p/ZzvdCVoS9WBw1TZOkcajqZIvJvj5ijO8oaybkydO03M7uMCFz4oKpKIs8oKT/l9uMspEzrybu/9TjvHiz8VKLpQwLepZdxhY39KjPjPZ8kX0GsXlc7Gzq9addlbBFQ5LwzYjWGuZ8XOoOmBZNP88Radkxg3nLvnFC6HUrWiZLID+PcPyYBkK9Ik9OWkeMcfOBjsWHJIzsYh8vpolMk7wBIzDgDvVp87nY5P7/bkeIZZ+P8RH9pXjLiFwL9fTgEfbtlhvD+2+FjJSbqXnj/i+DIUpYf97F4fd3ItokM9DFZJw31nLfc6mVk+2lv2aDix5WbgIK6yPCozjqF3u0OgVly2l4UUp3PpjNXnJ4JONkO2v1QywsZYHvPrBm5DwPPmEXlLH4JeMpCw10ZsoQYa84u3kI45gVYMfURnEcFlcocvxnLmGg3etIUvt1VqO1VeuXHohgnhX0Y3I0F+i6/SlCdAnWhH/lAQXXbAr9u4xiVkkW6t9EWm7tbrAL9K77U998nrv6bdE3bq4cfH+DltqRVcswqlMsNvHMgH2RxD6eN+jLDl5q4jbsMdb68BQd1LffWvDMXrRu+Ht5kAe3JdDTFY1pIW3yQqZ1XKV+K9cnqYIApuxWhd9AQHAJh7feFn4ZcXUpUB6dtkpUHwsc3wehIpw/aKErj/2gViXC4qlA1E6FDseChOSFDsaxfVloEvXPmcRen2O4dBjVpU5G8kP24/FzCVtwvOUmFIJHn1HZBMCMXFVXEx2DdDz3peeL7VljMuqFoj1/fhijEoby0+riEHXB0ZK3DsMcVTglZy9HZ6Zc/RbbLChJM6By96Yv+49w+9P6/1gf4Pk/aDNVahcfJ+sr74Nakil4g0tLx+CPZiR5kg1CcEZ0ag6OZBQg1m4pfnTuyaibphNaH9iZCOJNr92hXJ+0igJWcVFUOAuQb/zzxs3r/EeLrrGW24X0OoXOtJht4wAML02HnvD8eGUNITpFHygR3x+9un2ksUXIXAtJFGrVaC7t6noWVP6FgdtRHlwn+dYrWR/7Q/g6BhYzvG6sBRFTg7ejVHLOJJl6aXG+ajA+qyJtTsOG/LxEEm/1X/8UoIYIJviTG+lF8oRrr+NHXPIVH43t7WaA6oJIFdjt7UNZAVVOnqcgKwqjmKd/bIE569IdhPzd75J6RzdgXXhGEA0jGLVHS/Pm7W/nm2Yq0hzsLTk/xijQRPLSzf+2gKTNySwqtO8pyE8Jybs6/sSzNPA0M1Gc3+/dGmUwx1I+BYM4F+cTBB6RltbIb6CdLRfTmFUZxz/uS1d7Ybpp6CprhXqn7nDn+GTOi4wMWwBLxCt+muMnLiLspawz8cALg3/IGLmTzJQIh79Uy3BrQY7o3+4fw3nbzow3mmHu0F/TDlXY3angpWiSEV+2U1l2dzrvreZVPaZIJCGIIISq98PCWVIutFg/Ex+GVxUqlbvNInJ/vTvj3bznPk+0CR3e2T2t3PXoDkktNx+UarQgq/qKeItSuL1F7GW1qQaW/Xheuad9ljezrtIUECZImvFSuTEZnVmHIetDkAPGxyxt1HvtbI2NBcRNuCOGDg08YJtkBTdFV3aQIOEoo3++Is8qS9dTt51CVkmi+ZbdGVLEs2LD0VSSdDQLSQaYLKcCzWKJLgkikyujG50PSzxsNjTfciIfG7oM3Ww02055a0CS5VMbNfNlJocGlcO5v17Hvn84mi7D3wFBSJ+XRHKsWo7o+ETg4aHrVbfhRrBfyX+Od0/nd/B4dMVqqFe5ySXmFk/zn1oz6o0QQGq3SqShXmw1+loccgpx5eNO63fhtC8WgHv584zPOa78MP6VIUfiyEs5xJAkFNrOamVZOrK0Gp48l2moKKDDpkiEUkpkVWMrfzEMBCPM0kCV+ROaUW5UaXm4KXM/rzDIoaiS8Lf7VwSAFsnCRvVIy2RuuaVZ6J44R8zkrGFRKkpuKuo8xLSReQeonXr4T/+za83YYU7W4GfdhdendR83dmQ0whJOYvASh3XGzVysxXodCpNQm7XlYbFBFnxHobzKD/tovRDbIj8HFx0RR+oLtZTliImbF57BKC2E9Iil0/pz89zQFJ8mb3hQSDf0DAcG33+yxVm31Q3XApJSo25VB+UT4CVnlsyz1IKePTdj4iap23ewvd3PZg1ZbrDmFju3yDCdwQw9/9SphxMpwZruDfAGn53xW45MVcR9QgQ8rXJWBAqGq9N5M/SxeVss/7nVgg7zdTU2hHjvKP8N5L5bBcMNAo+uWDLRGCx8rbYpesKEJKOFIUmnpWjyEtkWw8J3BhFLF18slS6fI5DufWyQIEyaeymChyFj37uQvN44D0jmda9WKmy/ryQp+zU5czv5clz0TCMLO+8gqdOP4Q5E+T10Ysw8ISbQJywJDqlLETLiK5pXu/FuBmCjRCwKnGH/V0qlvxwUcUYWlw/VWHM0uDF3tbOviIT+xsJvBPLs9Sas+MoNRvJ/fBh5witH1/a1gk1URsi7WBShmgTOS9QvtxuABfy4iaf62EE6DLiUYqPtGgHrU0UjIBsH37T+4Wn+ul21OhUPBSknRq98kTtZNFXoI09H6B4cUSMJjxvDdFeTEzt9WgDUGGdOWpwq3Hbe1zhqJ0bpOn3wIW/e9+NgozfbTomjUbL4fVVc/FNo14KW6+Dle15rH6JWCKl8Y5EjNR7TVn2+Nj5W40cllzsD3s51RaLI7IBmAOEJB6SJzDJkg+8ODfT6y7OZ82cEXF/jUR3gxUKgOVqOrQekStIofPJ5SYCnYm7ms36JlZmSvsX1udzBqArWeqbluszYbP/vpUrX1iX9VeuIsNwwUGHTIqFyZlgXD5+mUqWrm4Fkesx3MNuohz7beB1mOMplH8nqN6lx5Mde+uySffWZELTb+wY1z3jJkTdFrnzQt+zfMPUwZNOzhCEaqQQq0VM31JSzBLni03bv1bXB2zYnneBXJCogXVkYu89W9OkoyGWPFhSfOMPlFSxa7T15PwV7xc148c8OV6t9hEVteKAZKQ2YXdHNqDV5bXx1AarlGPw/mNQC0DCXO9YAvfoEqI+sU5QzFm3vHfp7k0Xz3teNSGBvRqpW5WYHPrpP6lM5uZpj2SzJx0guFSMOtPchAwBuAW/4s3gm81X7kukKBZBzqWDgza1R7h+N6nu7OiiokgCHl8V64ka8NJATnKOX3YVsdp+atR0qo1qWEjeCo6Bd5I0PSwBmYqhGjNIjWcGDAgZmPfieGoSttTPtQzA95ZHfTi0Zac+4u3XoXi9bDuSE8DjvCDv94yUgENrpeBgIs0X4//P5b4XmtRqXm2qF+y86jUngzj5q5aiBGRCrxXXA9Zgz5B3Jqff7SpA1HMq/9LNOTFiqBLrZEHcRdg5GMyeMd27auDNL6EO6vu67Lvvg+qSRTiK1k7i+sFtwrg0STC4XevXykni28f0emu04S48NpU+MOVoAbxABz7LaOga7TCCUrbiGeHFpeFrcodsmrytSE5kgPUR8EsVN0a0QXZSb/F4Ee5D3SFQnBaUDSAEa+wreN6+sCobbzaqpfdTGR4bVBuz4M2NywZsep+ig20275KJ0SAJD1Mf7nHiYGeDThez06BG1SL3TVb3EWeLJ/UK2g2ULxK2kyOxEz4oMHG5hiswj2BoRi16h9jCOGRTqOVBbDM9iGCMn5JqNqEr7GwimBaDKLMGJTm5JK1IuQSG9yN1hYvWRk6zdUK5TFx5ypVmDNXIDibimrx9hsnxWRwMYiGDLpSwH1Yg2U2J+k6Crffq2Vtc+ejl1IJCwdEfySQ4MyID5u/0hRV6LlvOuhRBO+D+IpUx32Owh0HXTZCc68ooMx3/i0I87ePdsZMWYQVRgFiJC6ondUBgn+/nTyO0lmpBjNeQh4PmDEOlIYaAC5lMCF+7SWg0up16xw0RI5oCKG367FnvKqHEGF3Frqwls0brcYD29Q19iq6syQ//r9Fn1tVoHYE9XCLssIp9JuxD3iQAMDQqz8gbwt8bURRSWfTrRDjHebcV/zi9DcB0vWIjHkUuGN5BGIJAn+QoRJr22xY+YLnMVNDtXcsTmy/FoL1gkGIe7T6wjU1F58ld6ci9deVw4KN3OAeIhKpHJWvNgM2t8a4L1ROJR0KN55oZzRXlXgV3/wWuX1DkzOLxtlsAKtaHERFePhWli2jVdAqvcf4ebxzo1mCTi8S3QwhQbHa2MU41IB08a72z7pQ3XNefD8ejTzBFo5woMOZzQAOBOGQq4Fb1MfYcIinh99u7gkp+Eo3qtD6uDUBNQMkkUQtkhhW/se2Qpt2H4RaJurwlnmx6A0WQ0GZu9MCsKTiWb+g2Gb/hILN2DD5Kh3Jl6+UL3ELMhoogmn9fwvtowbFGb7NAAAAAElFTkSuQmCC';

let grainTile: HTMLImageElement | null = null;
function getGrainTile(): HTMLImageElement | null {
  if (typeof Image === 'undefined') return null;
  if (!grainTile) {
    const img = new Image();
    img.decoding = 'async';
    img.src = GRAIN_DATA_URI;
    grainTile = img;
  }
  return grainTile;
}

/**
 * Tiles the 128x128 film grain into a 1x-CSS-pixel canvas so WebKit allocates ~1/4 the backing
 * memory of a 2x Retina CSS background layer while rendering pixel-identically.
 */
const GlowGrain = memo(function GlowGrain() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const img = getGrainTile();
    if (!img) return;

    let paintedW = 0;
    let paintedH = 0;

    const paint = () => {
      const nextW = Math.round(canvas.clientWidth);
      const nextH = Math.round(canvas.clientHeight);
      if (nextW <= 0 || nextH <= 0) return;
      if (!img.complete || img.naturalWidth === 0) return;

      let ctx: CanvasRenderingContext2D | null;
      try {
        ctx = canvas.getContext('2d');
      } catch {
        return;
      }
      if (!ctx) return;

      const targetW = Math.max(1, nextW);
      const targetH = Math.max(1, nextH);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      } else if (paintedW === targetW && paintedH === targetH) {
        return;
      }
      paintedW = targetW;
      paintedH = targetH;

      const pattern = ctx.createPattern(img, 'repeat');
      if (!pattern) return;
      ctx.clearRect(0, 0, targetW, targetH);
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, targetW, targetH);
    };

    paint();
    if (!img.complete) img.addEventListener('load', paint, { once: true });

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(paint);
    observer?.observe(canvas);

    return () => {
      img.removeEventListener('load', paint);
      observer?.disconnect();
      if (paintedW > 0 || paintedH > 0) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="glow-grain pointer-events-none absolute inset-0 h-full w-full"
    />
  );
});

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
          <div className="absolute top-0 left-0 h-1/8 w-1/8 origin-top-left scale-[8]">
            <div ref={driftPart} data-moves={movesAnyway} className="glow-drift absolute inset-[-16%]">
              <CrossfadeImage src={glow} alt="" fallback={null} imageSize="full" />
              {/* A layer of its own, or a flash would paint everything in here again for every frame. */}
              {stage != null && (
                <div ref={flarePart} className="absolute inset-0 opacity-0 will-change-[opacity]">
                  <CrossfadeImage src={flare} alt="" fallback={null} imageSize="full" />
                </div>
              )}
            </div>
            <div ref={liftRef} className="absolute inset-0" style={{ opacity: LIFT_OPACITY }}>
              <div ref={driftPart} data-moves={movesAnyway} className="glow-drift-back absolute inset-[-35%]">
                <CrossfadeImage src={glow} alt="" fallback={null} imageSize="full" />
              </div>
            </div>
          </div>
        </div>
      )}
      {background === 'color' && stage != null && (
        <div ref={flarePart} className="absolute inset-0 bg-white/20 opacity-0" />
      )}
      <div ref={shadePart} className="absolute inset-0 bg-[#050507] opacity-0" />
      <MoodLamps coverUrl={coverUrl} color={isGradient || isDj ? null : field} />
      {isGradient && <GlowGrain />}
    </div>
  );
});
