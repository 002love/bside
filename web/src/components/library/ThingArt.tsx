import { Disc3, Folder, FolderOpen, ListMusic, UserRound } from 'lucide-react';
import { CrossfadeImage } from '@/components/CrossfadeImage';
import { DjCoverArt } from '@/components/DjCoverArt';
import { LikedCoverArt } from '@/components/LikedCoverArt';
import { cn } from '@/lib/utils';

export type ThingArtKind =
  | 'liked'
  | 'dj'
  | 'folder'
  | 'folder-open'
  | 'playlist'
  | 'album'
  | 'artist';

const ICONS = {
  folder: Folder,
  'folder-open': FolderOpen,
  playlist: ListMusic,
  album: Disc3,
  artist: UserRound,
} satisfies Record<Exclude<ThingArtKind, 'dj' | 'liked'>, typeof Folder>;

/** The picture of something in the library, or its sign if it has none. Fills its box: give it a size. */
export function ThingArt({
  kind,
  imageUrl = null,
  isStill = false,
  isSmall = false,
  speaking = false,
  className,
}: {
  kind: ThingArtKind;
  imageUrl?: string | null;
  /** One of many, where fading in is too much work. */
  isStill?: boolean;
  /** As small as in a list, where fine lines would only blur. */
  isSmall?: boolean;
  /** For `kind="dj"`: animates the orb as if the DJ is speaking. */
  speaking?: boolean;
  className?: string;
}) {
  if (kind === 'dj') {
    return (
      <DjCoverArt
        simplified={isSmall}
        speaking={speaking}
        className={cn('shrink-0 rounded-[4px]', className)}
      />
    );
  }
  if (kind === 'liked') {
    return (
      <LikedCoverArt
        simplified={isSmall}
        className={cn('shrink-0 rounded-[4px]', className)}
      />
    );
  }
  const Icon = ICONS[kind];
  const sign = (
    <Icon
      className="absolute top-1/2 left-1/2 h-[44%] w-[44%] -translate-x-1/2 -translate-y-1/2 text-[#c3c3cc]"
      strokeWidth={1.75}
    />
  );
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative block shrink-0 overflow-hidden rounded-[4px] bg-[#1b1b21]',
        kind === 'artist' && 'rounded-full',
        className,
      )}
    >
      {imageUrl ? (
        <>
          <CrossfadeImage
            src={imageUrl}
            alt=""
            fallback={sign}
            imgClassName="object-cover"
            disableCrossfade={isStill}
            // Sharp enough for a tile on most screens, and a quarter of the pixels.
            imageSize={isStill && window.devicePixelRatio < 1.5 ? 'thumb' : undefined}
          />
          <span className="absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]" />
        </>
      ) : (
        sign
      )}
    </span>
  );
}
