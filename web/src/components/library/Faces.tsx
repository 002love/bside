import { useLibraryNav } from '@/components/library/LibraryNav';
import { useLiveColor } from '@/components/library/useLiveColor';
import { UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';
import type { LiveFriendItem } from '@/types/api';

export interface FaceProps {
  name: string;
  imageUrl: string | null;
  live: LiveFriendItem | null;
  /** Its size. */
  className: string;
}

/** Somebody's picture, with a ring in the color of the cover while they play what it stands for. */
export function Face({ name, imageUrl, live, className }: FaceProps) {
  const color = useLiveColor(live);
  return (
    <UserAvatar
      name={name}
      imageUrl={imageUrl}
      size="sm"
      isLive={color !== null}
      ringColor={color ?? undefined}
      disableCrossfade
      className={className}
    />
  );
}

/** Faces that overlap, for a row. Pressing one opens the friend. */
export function FaceStack({
  faces,
  limit = 3,
  faceClassName = 'h-[22px] w-[22px]',
  className,
}: {
  faces: readonly (Omit<FaceProps, 'className'> & { uri: string })[];
  limit?: number;
  faceClassName?: string;
  className?: string;
}) {
  const { open } = useLibraryNav();
  if (faces.length === 0) return null;
  const rest = faces.length - limit;
  const names = faces.slice(0, limit).map((face) => face.name).join(', ');
  return (
    <span
      role="group"
      aria-label={rest > 0 ? `${names} and ${rest} more play it` : `${names} play it`}
      className={cn('flex shrink-0', className)}
    >
      {faces.slice(0, limit).map((face, index) => (
        // With the keyboard, people are reached from the top of the page and from their list.
        <button
          key={face.uri}
          type="button"
          tabIndex={-1}
          title={face.name}
          onClick={() => open(face.uri)}
          className={cn(
            'relative flex cursor-pointer rounded-full bg-[var(--bg-canvas)] shadow-[0_0_0_2px_var(--bg-canvas)] hover:z-10',
            // A ring needs its room.
            index > 0 && (face.live || faces[index - 1].live ? 'ml-1' : '-ml-1.5'),
          )}
        >
          <Face
            name={face.name}
            imageUrl={face.imageUrl}
            live={face.live}
            className={faceClassName}
          />
        </button>
      ))}
    </span>
  );
}
