import { memo, useEffect, useState, type ReactNode, type SyntheticEvent } from 'react';
import { decodeImage, isImageReady, loadImage } from '@/lib/imageCache';
import {
  frontLayer,
  initLayers,
  markFailed,
  markReady,
  settle,
  showSource,
} from '@/lib/imageLayers';
import { cn } from '@/lib/utils';

/** Matches `.animate-cover-in` in index.css. */
const FADE_MS = 240;

export interface CrossfadeImageProps {
  src?: string | null;
  alt: string;
  /** Shown when there's no image or it fails to load. Should fill its box. */
  fallback: ReactNode;
  /** Classes for each `<img>` (they're absolutely positioned to fill the parent). */
  imgClassName?: string;
  /**
   * Render a plain single `<img>` without crossfade state/timers/decode promises.
   * Use for static list rows (e.g. virtualized History) where `src` never swaps in place.
   */
  disableCrossfade?: boolean;
}

function StaticImage({
  src,
  alt,
  fallback,
  imgClassName,
}: Omit<CrossfadeImageProps, 'disableCrossfade'>) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const target = src || null;

  if (!target || failedSrc === target) {
    return <div className="absolute inset-0">{fallback}</div>;
  }

  return (
    <img
      src={target}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailedSrc(target)}
      className={cn('absolute inset-0 h-full w-full object-cover', imgClassName)}
    />
  );
}

/**
 * An image that never blanks when `src` changes: the current picture stays on
 * screen until the new one has loaded and decoded, then the new one fades in over
 * it. Renders absolutely positioned layers, so the parent must be `relative` (and
 * usually `overflow-hidden`).
 */
export const CrossfadeImage = memo(function CrossfadeImage({
  src,
  alt,
  fallback,
  imgClassName,
  disableCrossfade = false,
}: CrossfadeImageProps) {
  if (disableCrossfade) {
    return (
      <StaticImage
        src={src}
        alt={alt}
        fallback={fallback}
        imgClassName={imgClassName}
      />
    );
  }
  return (
    <AnimatedCrossfadeImage
      src={src}
      alt={alt}
      fallback={fallback}
      imgClassName={imgClassName}
    />
  );
});

function AnimatedCrossfadeImage({
  src,
  alt,
  fallback,
  imgClassName,
}: Omit<CrossfadeImageProps, 'disableCrossfade'>) {
  const target = src || null;
  const [state, setState] = useState(() => initLayers(target, isImageReady(target)));

  // Adjust state while rendering (rather than in an effect), so the old picture
  // is never committed without the incoming layer on top of it.
  if (state.target !== target) {
    setState(showSource(state, target, isImageReady(target)));
  }

  const front = frontLayer(state);
  const bottomId = state.layers[0]?.id;

  // Drop the old layers once the front one has faded in. `animationend` normally
  // does this; the timer covers boxes that don't animate (e.g. inside `display: none`).
  useEffect(() => {
    if (!front || front.id === bottomId) return;
    const id = front.id;
    const timer = window.setTimeout(() => setState((s) => settle(s, id)), FADE_MS + 120);
    return () => window.clearTimeout(timer);
  }, [front, bottomId]);

  const handleLoad = (id: number, url: string) => (event: SyntheticEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    void decodeImage(img).then(() => setState((s) => markReady(s, id)));
    // Register it so a remount (or the color extractor) finds it ready.
    void loadImage(url).catch(() => undefined);
  };

  return (
    <>
      {state.layers.map((layer) => {
        const isFront = layer.id === front?.id;
        const className = cn(
          'absolute inset-0',
          !layer.ready ? 'opacity-0' : layer.fade && 'animate-cover-in',
        );
        const onAnimationEnd = (event: SyntheticEvent) => {
          if (event.target === event.currentTarget) setState((s) => settle(s, layer.id));
        };

        if (layer.src === null) {
          return (
            <div
              key={layer.id}
              aria-hidden={!isFront}
              className={className}
              onAnimationEnd={onAnimationEnd}
            >
              {fallback}
            </div>
          );
        }

        return (
          <img
            key={layer.id}
            src={layer.src}
            alt={isFront ? alt : ''}
            aria-hidden={isFront ? undefined : true}
            loading="lazy"
            draggable={false}
            onLoad={layer.ready ? undefined : handleLoad(layer.id, layer.src)}
            onError={() => setState((s) => markFailed(s, layer.id))}
            onAnimationEnd={onAnimationEnd}
            className={cn('h-full w-full object-cover', className, imgClassName)}
          />
        );
      })}
    </>
  );
}
