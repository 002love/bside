import { memo, useMemo } from 'react';
import { CrossfadeImage, type CrossfadeImageSize } from '@/components/CrossfadeImage';
import { HorizonAvatar } from './HorizonAvatar';
import { cn } from '@/lib/utils';
import type { AvatarMap } from '@/types/api';

export interface UserAvatarProps {
  name: string;
  imageUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  isLive?: boolean;
  isSelf?: boolean;
  /** Optional dynamic ring accent color (e.g. from useCoverAccent or Spotify profile color). */
  ringColor?: string;
  className?: string;
  disableCrossfade?: boolean;
}

const SIZE_CLASSES = {
  xs: 'h-[18px] w-[18px]',
  sm: 'h-6 w-6',
  md: 'h-8 w-8',
  lg: 'h-11 w-11',
  xl: 'h-16 w-16',
  '2xl': 'h-28 w-28',
} as const;

export function lookupAvatar(
  avatarMap: AvatarMap | undefined,
  userUri?: string | null,
  userName?: string | null,
): string | null {
  if (!avatarMap) return null;
  if (userUri && avatarMap[userUri]?.imageUrl) {
    return avatarMap[userUri].imageUrl;
  }
  if (userName) {
    if (avatarMap[userName]?.imageUrl) {
      return avatarMap[userName].imageUrl;
    }
    const lower = userName.trim().toLowerCase();
    if (lower && avatarMap[lower]?.imageUrl) {
      return avatarMap[lower].imageUrl;
    }
  }
  return null;
}

/** Fill the label or profile circle with a photo or a generated landscape. */
export function AvatarPicture({
  name,
  imageUrl,
  onRecord = false,
  disableCrossfade = false,
  imageSize = onRecord ? 'full' : 'thumb',
}: {
  name: string;
  imageUrl?: string | null;
  onRecord?: boolean;
  disableCrossfade?: boolean;
  imageSize?: CrossfadeImageSize;
}) {
  const fallback = useMemo(() => <HorizonAvatar name={name} />, [name]);
  return (
    <CrossfadeImage
      src={imageUrl}
      alt={name}
      disableCrossfade={disableCrossfade}
      imageSize={imageSize}
      fallback={fallback}
    />
  );
}

export const UserAvatar = memo(function UserAvatar({
  name,
  imageUrl,
  size = 'md',
  isLive = false,
  isSelf = false,
  ringColor,
  className,
  disableCrossfade = false,
}: UserAvatarProps) {
  const customRingStyle =
    isLive && ringColor
      ? { boxShadow: `0 0 0 1.5px #09090b, 0 0 0 3px ${ringColor}` }
      : ringColor && !isLive
        ? { boxShadow: `0 0 0 1.5px ${ringColor}` }
        : undefined;

  return (
    <span
      className={cn(
        'relative inline-flex shrink-0 select-none items-center justify-center',
        SIZE_CLASSES[size],
        className,
      )}
      title={name}
    >
      <span
        style={customRingStyle}
        className={cn(
          'relative flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-[var(--bg-elevated)] ring-1 ring-inset ring-white/12',
          isLive &&
            !ringColor &&
            'ring-[1.5px] ring-[var(--accent-ember)] ring-offset-[1.5px] ring-offset-[var(--bg-canvas)]',
          !isLive && !ringColor && isSelf && 'ring-white/25',
        )}
      >
        <AvatarPicture
          name={name}
          imageUrl={imageUrl}
          disableCrossfade={disableCrossfade}
          imageSize={size === '2xl' ? 'full' : 'thumb'}
        />
      </span>
    </span>
  );
});
