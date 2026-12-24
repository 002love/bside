import { UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';

/** Somebody on the rim of a record. The ring means: hears the same right now. */
export function JamFace({
  name,
  imageUrl,
  size,
  ring = null,
  isDimmed = false,
  ground = 'var(--bg-canvas)',
}: {
  name: string;
  imageUrl: string | null | undefined;
  size: number;
  /** Its color. */
  ring?: string | null;
  isDimmed?: boolean;
  /** What is behind the record. It separates the face from the grooves. */
  ground?: string;
}) {
  const gap = size > 64 ? 4 : 3;
  return (
    <span
      className="relative block rounded-full transition-shadow duration-300"
      style={{
        width: size,
        height: size,
        background: ground,
        boxShadow: `0 0 0 ${gap}px ${ground}, 0 0 0 ${gap + 2.5}px ${ring ?? 'transparent'}`,
      }}
    >
      <UserAvatar
        name={name}
        imageUrl={imageUrl}
        size={size > 76 ? '2xl' : 'xl'}
        className={cn(
          'h-full w-full transition-opacity duration-300',
          isDimmed ? 'opacity-45' : 'opacity-100',
        )}
      />
    </span>
  );
}
