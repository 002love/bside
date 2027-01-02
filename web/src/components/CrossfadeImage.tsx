import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { isThumbClassName, spotifyCoverUrl } from '@/lib/coverUrl';
import { decodeImage, isImageReady, markImageReady } from '@/lib/imageCache';
import {
  frontLayer,
  initLayers,
  markFailed,
  markReady,
  settle,
  showSource,
  type LayerState,
} from '@/lib/imageLayers';
import { pictureUrl } from '@/lib/pictures';
import { cn } from '@/lib/utils';

/** Matches `.animate-cover-in` in index.css. */
const FADE_MS = 240;

export type CrossfadeImageSize = 'thumb' | 'full';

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
  /**
   * Hint for Spotify cover resolution. `'thumb'` uses 300x300 (falling back to the
   * original URL on error); `'full'` always uses the original URL. When omitted,
   * conservatively inferred from explicit small (`<= 96px`) container classes.
   */
  imageSize?: CrossfadeImageSize;
}

function hasFullBoxClasses(className: string): boolean {
  const tokens = className.trim().split(/\s+/);
  return tokens.includes('w-full') && tokens.includes('h-full');
}

/**
 * Conservatively checks the enclosing container's Tailwind classes without forcing
 * layout/reflow. Walks up at most one `h-full w-full` fill wrapper (e.g. `UserAvatar`).
 */
function detectThumbFromParent(el: HTMLElement | null): boolean {
  const parent = el?.parentElement;
  if (!parent) return false;
  const parentClass = typeof parent.className === 'string' ? parent.className : '';
  if (isThumbClassName(parentClass)) return true;
  if (hasFullBoxClasses(parentClass)) {
    const grand = parent.parentElement;
    if (!grand) return false;
    const grandClass = typeof grand.className === 'string' ? grand.className : '';
    return isThumbClassName(grandClass);
  }
  return false;
}

function resolveStaticImageSize(
  imageSize: CrossfadeImageSize | undefined,
  imgClassName: string | undefined,
): CrossfadeImageSize | null {
  if (imageSize) return imageSize;
  if (imgClassName && isThumbClassName(imgClassName)) return 'thumb';
  if (typeof window === 'undefined') return 'full';
  return null;
}

function useContainerImageSize(
  src: string | null,
  imageSize: CrossfadeImageSize | undefined,
  imgClassName: string | undefined,
): {
  resolvedSize: CrossfadeImageSize | null;
  waitingDetect: boolean;
  probeRef: RefObject<HTMLElement | null>;
} {
  const staticSize = resolveStaticImageSize(imageSize, imgClassName);
  const [detectedSize, setDetectedSize] = useState<CrossfadeImageSize | null>(null);
  const probeRef = useRef<HTMLElement | null>(null);
  const resolvedSize = staticSize ?? detectedSize;
  // Skip URL rewrite check completely when `imageSize` is already known statically.
  const canRewrite =
    resolvedSize === null && Boolean(src && spotifyCoverUrl(src, 'thumb') !== src);
  const waitingDetect = canRewrite;

  // Detect once as soon as a probe or mounted element exists so late `src` changes never double-commit.
  useLayoutEffect(() => {
    if (resolvedSize !== null || !probeRef.current) return;
    setDetectedSize(detectThumbFromParent(probeRef.current) ? 'thumb' : 'full');
  }, [resolvedSize, waitingDetect]);

  return { resolvedSize, waitingDetect, probeRef };
}

function StaticImage({
  src,
  alt,
  fallback,
  imgClassName,
  imageSize,
}: Omit<CrossfadeImageProps, 'disableCrossfade'>) {
  const rawTarget = src || null;
  const { resolvedSize, waitingDetect, probeRef } = useContainerImageSize(
    rawTarget,
    imageSize,
    imgClassName,
  );
  const [fallbackToOriginalFor, setFallbackToOriginalFor] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (waitingDetect) {
    return (
      <span
        ref={probeRef as RefObject<HTMLSpanElement | null>}
        className="hidden"
        aria-hidden="true"
      />
    );
  }

  const preferredSrc =
    rawTarget && resolvedSize === 'thumb' ? spotifyCoverUrl(rawTarget, 'thumb') : rawTarget;
  const target =
    preferredSrc &&
    rawTarget &&
    preferredSrc !== rawTarget &&
    fallbackToOriginalFor === preferredSrc
      ? rawTarget
      : preferredSrc;

  if (!target || failedSrc === target) {
    return (
      <div ref={probeRef as RefObject<HTMLDivElement | null>} className="absolute inset-0">
        {fallback}
      </div>
    );
  }

  return (
    <img
      ref={probeRef as RefObject<HTMLImageElement | null>}
      src={pictureUrl(target)}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => {
        if (preferredSrc && rawTarget && target === preferredSrc && preferredSrc !== rawTarget) {
          setFallbackToOriginalFor(preferredSrc);
        } else {
          setFailedSrc(target);
        }
      }}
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
export const CrossfadeImage = memo(
  function CrossfadeImage({
    src,
    alt,
    fallback,
    imgClassName,
    disableCrossfade = false,
    imageSize,
  }: CrossfadeImageProps) {
    if (disableCrossfade) {
      return (
        <StaticImage
          src={src}
          alt={alt}
          fallback={fallback}
          imgClassName={imgClassName}
          imageSize={imageSize}
        />
      );
    }
    return (
      <AnimatedCrossfadeImage
        src={src}
        alt={alt}
        fallback={fallback}
        imgClassName={imgClassName}
        imageSize={imageSize}
      />
    );
  },
  (prev, next) =>
    prev.src === next.src &&
    prev.alt === next.alt &&
    prev.imgClassName === next.imgClassName &&
    prev.disableCrossfade === next.disableCrossfade &&
    prev.imageSize === next.imageSize &&
    (Boolean(next.src) || prev.fallback === next.fallback),
);

const EMPTY_LAYERS: LayerState = { target: null, layers: [], nextId: 0 };

function AnimatedCrossfadeImage({
  src,
  alt,
  fallback,
  imgClassName,
  imageSize,
}: Omit<CrossfadeImageProps, 'disableCrossfade'>) {
  const rawTarget = src || null;
  const { resolvedSize, waitingDetect, probeRef } = useContainerImageSize(
    rawTarget,
    imageSize,
    imgClassName,
  );
  const [fallbackToOriginalFor, setFallbackToOriginalFor] = useState<string | null>(null);

  const preferredSrc =
    rawTarget && resolvedSize === 'thumb' ? spotifyCoverUrl(rawTarget, 'thumb') : rawTarget;
  const target =
    preferredSrc &&
    rawTarget &&
    preferredSrc !== rawTarget &&
    fallbackToOriginalFor === preferredSrc
      ? rawTarget
      : preferredSrc;

  const [state, setState] = useState<LayerState>(() =>
    waitingDetect ? EMPTY_LAYERS : initLayers(target, isImageReady(target)),
  );

  // Adjust state while rendering (rather than in an effect), so the old picture
  // is never committed without the incoming layer on top of it.
  if (!waitingDetect) {
    if (state.layers.length === 0) {
      setState(initLayers(target, isImageReady(target)));
    } else if (state.target !== target) {
      setState(showSource(state, target, isImageReady(target)));
    }
  }

  const front = frontLayer(state);
  const frontId = front?.id;
  const frontFade = front?.fade ?? false;
  const bottomId = state.layers[0]?.id;

  // Drop old layers and clear `.animate-cover-in` once the front layer has faded in.
  // `animationend` normally does this; the timer covers boxes that don't animate (e.g. inside `display: none`).
  useEffect(() => {
    if (frontId === undefined || (frontId === bottomId && !frontFade)) return;
    const timer = window.setTimeout(() => setState((s) => settle(s, frontId)), FADE_MS + 120);
    return () => window.clearTimeout(timer);
  }, [frontId, frontFade, bottomId]);

  if (state.layers.length === 0) {
    return (
      <span
        ref={probeRef as RefObject<HTMLSpanElement | null>}
        className="hidden"
        aria-hidden="true"
      />
    );
  }

  const handleLoad = (id: number, url: string) => (event: SyntheticEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    void decodeImage(img).then(() => {
      markImageReady(url, img);
      setState((s) => markReady(s, id));
    });
  };

  return (
    <>
      {state.layers.map((layer, index) => {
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
              ref={index === 0 ? (probeRef as RefObject<HTMLDivElement | null>) : undefined}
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
            ref={index === 0 ? (probeRef as RefObject<HTMLImageElement | null>) : undefined}
            src={pictureUrl(layer.src)}
            alt={isFront ? alt : ''}
            aria-hidden={isFront ? undefined : true}
            // One that was ready before it was shown is there with the page, not a few frames later.
            loading={layer.eager ? 'eager' : 'lazy'}
            decoding={layer.eager ? 'sync' : 'async'}
            draggable={false}
            onLoad={layer.ready ? undefined : handleLoad(layer.id, layer.src)}
            onError={() => {
              if (
                preferredSrc &&
                rawTarget &&
                layer.src === preferredSrc &&
                preferredSrc !== rawTarget &&
                fallbackToOriginalFor !== preferredSrc
              ) {
                setFallbackToOriginalFor(preferredSrc);
              } else {
                setState((s) => markFailed(s, layer.id));
              }
            }}
            onAnimationEnd={onAnimationEnd}
            className={cn('h-full w-full object-cover', className, imgClassName)}
          />
        );
      })}
    </>
  );
}
