import { memo, useId } from 'react';
import { Disc3, Lock, Music2 } from 'lucide-react';
import { CrossfadeImage } from '@/components/CrossfadeImage';
import { cn, isDjContext, isLikedSongsContext } from '@/lib/utils';

export interface PlaylistCoverProps {
  name: string;
  imageUrl?: string | null;
  contextType?: string | null;
  contextUri?: string | null;
  isPrivate?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'fluid';
  className?: string;
  hoverZoom?: boolean;
  disableCrossfade?: boolean;
}

const SIZE_MAP = {
  xs: { box: 'h-5 w-5 rounded-[4px]', icon: 'h-2.5 w-2.5' },
  sm: { box: 'h-9 w-9 rounded-[6px]', icon: 'h-3.5 w-3.5' },
  md: { box: 'h-12 w-12 rounded-[8px]', icon: 'h-4 w-4' },
  lg: { box: 'h-[72px] w-[72px] rounded-[10px]', icon: 'h-6 w-6' },
  xl: { box: 'h-32 w-32 rounded-[12px]', icon: 'h-8 w-8' },
  fluid: { box: 'aspect-square w-full rounded-[10px]', icon: 'h-7 w-7' },
} as const;

const GRADIENT_STYLES = [
  'from-[#2b201c] via-[#1c1614] to-[#121216]',
  'from-[#1e2636] via-[#161a24] to-[#121216]',
  'from-[#202c25] via-[#171d1a] to-[#121216]',
  'from-[#2d241b] via-[#1d1915] to-[#121216]',
  'from-[#252130] via-[#191720] to-[#121216]',
  'from-[#2d1f24] via-[#1c1618] to-[#121216]',
] as const;

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

/** Turntable for Spotify's DJ, which has no artwork of its own. */
function DjCoverArt({ simplified, className }: { simplified: boolean; className?: string }) {
  const uid = useId();
  const baseId = `dj-base-${uid}`;
  const lightId = `dj-light-${uid}`;
  const labelId = `dj-label-${uid}`;

  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={cn('block', className)}>
      <defs>
        <linearGradient id={baseId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#3d6bff" />
          <stop offset="55%" stopColor="#1f35c9" />
          <stop offset="100%" stopColor="#0d1457" />
        </linearGradient>
        <radialGradient id={lightId} cx="22%" cy="12%" r="80%">
          <stop offset="0%" stopColor="#8fd0ff" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#8fd0ff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={labelId} x1="10%" y1="0%" x2="90%" y2="100%">
          <stop offset="0%" stopColor="#d6ffe6" />
          <stop offset="45%" stopColor="#3df58a" />
          <stop offset="100%" stopColor="#12b866" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${baseId})`} />
      <rect width="100" height="100" fill={`url(#${lightId})`} />

      <circle cx="46" cy="55" r="31" fill="#0a0e2e" />
      {!simplified && (
        <>
          <g fill="none" stroke="#ffffff" strokeOpacity="0.13">
            <circle cx="46" cy="55" r="26.5" />
            <circle cx="46" cy="55" r="22.5" />
            <circle cx="46" cy="55" r="18.5" />
          </g>
          {/* Light catching the grooves */}
          <path
            fill="#ffffff"
            fillOpacity="0.1"
            d="M46 55 24.1 33.1A31 31 0 0 1 37.4 25.2ZM46 55 67.9 76.9A31 31 0 0 1 54.6 84.8Z"
          />
        </>
      )}
      <circle cx="46" cy="55" r={simplified ? 14 : 12.5} fill={`url(#${labelId})`} />
      <circle cx="46" cy="55" r={simplified ? 4 : 2.6} fill="#0a0e2e" />

      <path
        d="M82 20V47L66 63"
        fill="none"
        stroke="#ffffff"
        strokeWidth={simplified ? 7 : 4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {!simplified && (
        <>
          <circle cx="82" cy="20" r="6.5" fill="#ffffff" />
          <circle cx="82" cy="20" r="2.4" fill="#1f35c9" />
        </>
      )}
    </svg>
  );
}

export const PlaylistCover = memo(function PlaylistCover({
  name,
  imageUrl,
  contextType,
  contextUri,
  isPrivate = false,
  size = 'md',
  className,
  hoverZoom = false,
  disableCrossfade = false,
}: PlaylistCoverProps) {
  const cfg = SIZE_MAP[size];
  const gradient = GRADIENT_STYLES[hashString(name || 'playlist') % GRADIENT_STYLES.length];
  const isLikedSongs = isLikedSongsContext(contextType, contextUri, name);
  const isDj = !isLikedSongs && isDjContext(contextType, contextUri, name);
  const isAlbum = (contextType || '').toLowerCase() === 'album';
  const FallbackIcon = isPrivate ? Lock : isAlbum ? Disc3 : Music2;
  const isTiny = size === 'xs';
  const isLarge = size === 'lg' || size === 'xl' || size === 'fluid';

  const fallback = isLikedSongs ? (
    <div
      style={{
        background: 'linear-gradient(135deg, #450af5 0%, #6d5ce7 52%, #c4efd9 100%)',
      }}
      className={cn(
        'flex h-full w-full items-center justify-center',
        hoverZoom && 'transition-transform duration-300 ease-out group-hover:scale-[1.04]',
      )}
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className={cn(
          isTiny ? 'h-[54%] w-[54%]' : 'h-[46%] w-[46%]',
          isLarge
            ? 'drop-shadow-[0_6px_14px_rgba(24,8,84,0.36)]'
            : 'drop-shadow-[0_1px_3px_rgba(24,8,84,0.28)]',
        )}
      >
        <path
          fill="#ffffff"
          d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
        />
      </svg>
    </div>
  ) : isDj ? (
    <DjCoverArt
      simplified={isTiny}
      className={cn(
        'h-full w-full',
        hoverZoom && 'transition-transform duration-300 ease-out group-hover:scale-[1.04]',
      )}
    />
  ) : (
    <div
      className={cn(
        'flex h-full w-full items-center justify-center bg-gradient-to-br',
        gradient,
      )}
    >
      <FallbackIcon
        className={cn(
          cfg.icon,
          isPrivate ? 'text-[var(--warning)]/80' : 'text-white/35',
        )}
      />
    </div>
  );

  return (
    <div
      className={cn(
        'relative shrink-0 overflow-hidden bg-[var(--bg-inset)] ring-1 ring-inset ring-white/10',
        cfg.box,
        className,
      )}
      title={name}
    >
      <CrossfadeImage
        src={imageUrl}
        alt={name}
        disableCrossfade={disableCrossfade}
        imgClassName={
          hoverZoom
            ? 'transition-transform duration-300 ease-out group-hover:scale-[1.04]'
            : undefined
        }
        fallback={fallback}
      />
    </div>
  );
});
