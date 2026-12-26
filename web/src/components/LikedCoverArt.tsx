import { useId } from 'react';
import { cn } from '@/lib/utils';

/** Spotify's plump filled heart on a 16x16 coordinate grid. */
export const LIKED_HEART_PATH =
  'M15.724 4.22A4.313 4.313 0 0 0 12.192.814a4.269 4.269 0 0 0-3.622 1.13.837.837 0 0 1-1.14 0 4.272 4.272 0 0 0-6.21 5.855l5.916 7.05a1.128 1.128 0 0 0 1.727 0l5.916-7.05a4.228 4.228 0 0 0 .945-3.577z';

/** Diagonal lilac-rose-violet gradient in bside's prism palette for the wide Liked Songs tile. */
export const LIKED_TILE_GRADIENT =
  'bg-[linear-gradient(138deg,#4b31b8_0%,#7d5ce6_46%,#c8b6ff_84%,#ffb8c9_100%)]';

export function LikedHeart({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={cn('block fill-current', className)}>
      <path d={LIKED_HEART_PATH} />
    </svg>
  );
}

export interface LikedCoverArtProps {
  /** Scales the heart slightly larger so it stays crisp at tiny sizes (<= 38px). */
  simplified?: boolean;
  className?: string;
}

/** Liked Songs cover in bside's pastel-prism palette (violet, lilac, rose, mint) with a crisp white heart. */
export function LikedCoverArt({ simplified = false, className }: LikedCoverArtProps) {
  const uid = useId().replace(/:/g, '');
  const baseId = `${uid}-lk-base`;
  const roseId = `${uid}-lk-rose`;
  const transform = simplified
    ? 'translate(23.5 25) scale(3.3125)'
    : 'translate(27 28.5) scale(2.875)';

  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={cn('block', className)}>
      <defs>
        <linearGradient id={baseId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#4e32c8" />
          <stop offset="48%" stopColor="#8b6cf0" />
          <stop offset="82%" stopColor="#c8b6ff" />
          <stop offset="100%" stopColor="#b8f2e6" />
        </linearGradient>
        <radialGradient id={roseId} cx="88%" cy="18%" r="68%">
          <stop offset="0%" stopColor="#ffb8c9" stopOpacity="0.58" />
          <stop offset="55%" stopColor="#c8b6ff" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#c8b6ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${baseId})`} />
      <rect width="100" height="100" fill={`url(#${roseId})`} />
      <g transform={transform}>
        <path fill="#ffffff" d={LIKED_HEART_PATH} />
      </g>
    </svg>
  );
}
