import { useEffect, useId, useState } from 'react';
import { Disc3, Lock, Music2 } from 'lucide-react';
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

export function PlaylistCover({
  name,
  imageUrl,
  contextType,
  contextUri,
  isPrivate = false,
  size = 'md',
  className,
  hoverZoom = false,
}: PlaylistCoverProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const svgUid = useId();

  useEffect(() => {
    setImgFailed(false);
  }, [imageUrl]);

  const cfg = SIZE_MAP[size];
  const gradient = GRADIENT_STYLES[hashString(name || 'playlist') % GRADIENT_STYLES.length];
  const isLikedSongs = isLikedSongsContext(contextType, contextUri, name);
  const isDj = !isLikedSongs && isDjContext(contextType, contextUri, name);
  const isAlbum = (contextType || '').toLowerCase() === 'album';
  const FallbackIcon = isPrivate ? Lock : isAlbum ? Disc3 : Music2;
  const isTiny = size === 'xs';
  const isLarge = size === 'lg' || size === 'xl' || size === 'fluid';

  const djRingGradId = `dj-ring-${svgUid}`;
  const djGlowGradId = `dj-glow-${svgUid}`;

  return (
    <div
      className={cn(
        'relative shrink-0 overflow-hidden bg-[var(--bg-inset)] ring-1 ring-inset ring-white/10',
        cfg.box,
        className,
      )}
      title={name}
    >
      {imageUrl && !imgFailed ? (
        <img
          src={imageUrl}
          alt={name}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className={cn(
            'h-full w-full object-cover transition-transform duration-300 ease-out',
            hoverZoom && 'group-hover:scale-[1.04]',
          )}
        />
      ) : isLikedSongs ? (
        <div
          style={{
            background: 'linear-gradient(135deg, #450af5 0%, #6d5ce7 52%, #c4efd9 100%)',
          }}
          className={cn(
            'flex h-full w-full items-center justify-center transition-transform duration-300 ease-out',
            hoverZoom && 'group-hover:scale-[1.04]',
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
        <div
          style={{
            background: 'linear-gradient(145deg, #1b43e8 0%, #10288f 58%, #071346 100%)',
          }}
          className={cn(
            'relative flex h-full w-full items-center justify-center transition-transform duration-300 ease-out',
            hoverZoom && 'group-hover:scale-[1.04]',
          )}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(circle at 50% 50%, rgba(30, 215, 96, 0.26) 0%, rgba(30, 215, 96, 0.08) 44%, rgba(7, 19, 70, 0) 74%)',
            }}
          />
          <svg
            viewBox="0 0 100 100"
            aria-hidden="true"
            className={cn(
              'relative z-10',
              isTiny ? 'h-[78%] w-[78%]' : 'h-[70%] w-[70%]',
              isLarge && 'drop-shadow-[0_0_12px_rgba(30,215,96,0.45)]',
            )}
          >
            <defs>
              <linearGradient id={djRingGradId} x1="18%" y1="12%" x2="84%" y2="88%">
                <stop offset="0%" stopColor="#6cf7a8" />
                <stop offset="50%" stopColor="#1ed760" />
                <stop offset="100%" stopColor="#0eb864" />
              </linearGradient>
              <radialGradient id={djGlowGradId} cx="50%" cy="50%" r="50%">
                <stop offset="55%" stopColor="rgba(30, 215, 96, 0.34)" />
                <stop offset="80%" stopColor="rgba(30, 215, 96, 0.14)" />
                <stop offset="100%" stopColor="rgba(30, 215, 96, 0)" />
              </radialGradient>
            </defs>
            {!isTiny && <circle cx="50" cy="50" r="46" fill={`url(#${djGlowGradId})`} />}
            <circle
              cx="50"
              cy="50"
              r="31"
              fill="none"
              stroke={`url(#${djRingGradId})`}
              strokeWidth={isTiny ? 16 : 12.5}
            />
            {!isTiny && (
              <circle
                cx="50"
                cy="50"
                r="31"
                fill="none"
                stroke="rgba(186, 255, 218, 0.45)"
                strokeWidth="2.4"
              />
            )}
          </svg>
        </div>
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
      )}
    </div>
  );
}
