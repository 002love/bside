import { memo, useMemo } from 'react';
import { Disc3, Lock, Music2 } from 'lucide-react';
import { CrossfadeImage } from '@/components/CrossfadeImage';
import { DjCoverArt } from '@/components/DjCoverArt';
import { LikedCoverArt } from '@/components/LikedCoverArt';
import { cn, isDjContext, isLikedSongsContext } from '@/lib/utils';

export interface PlaylistCoverProps {
  name: string;
  imageUrl?: string | null;
  contextType?: string | null;
  contextUri?: string | null;
  isPrivate?: boolean;
  /** Animates the DJ icon when the cover represents Spotify's DJ. */
  speaking?: boolean;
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

export const PlaylistCover = memo(function PlaylistCover({
  name,
  imageUrl,
  contextType,
  contextUri,
  isPrivate = false,
  speaking = false,
  size = 'md',
  className,
  hoverZoom = false,
  disableCrossfade = false,
}: PlaylistCoverProps) {
  const cfg = SIZE_MAP[size];
  const isLikedSongs = isLikedSongsContext(contextType, contextUri, name);
  const isDj = !isLikedSongs && isDjContext(contextType, contextUri, name);
  const isAlbum = (contextType || '').toLowerCase() === 'album';
  const FallbackIcon = isPrivate ? Lock : isAlbum ? Disc3 : Music2;
  const isTiny = size === 'xs' || size === 'sm';
  const imageSize = size === 'xl' || size === 'fluid' ? 'full' : 'thumb';

  const fallback = useMemo(
    () =>
      isLikedSongs ? (
        <LikedCoverArt
          simplified={isTiny}
          className={cn(
            'h-full w-full',
            hoverZoom && 'transition-transform duration-300 ease-out group-hover:scale-[1.04]',
          )}
        />
      ) : isDj ? (
        <DjCoverArt
          simplified={isTiny}
          speaking={speaking}
          className={cn(
            'h-full w-full',
            hoverZoom && 'transition-transform duration-300 ease-out group-hover:scale-[1.04]',
          )}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-[#1b1b21]">
          <FallbackIcon className={cn(cfg.icon, 'text-[#c3c3cc]')} />
        </div>
      ),
    [isLikedSongs, isDj, isTiny, hoverZoom, speaking, FallbackIcon, cfg.icon],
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
        imageSize={imageSize}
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
