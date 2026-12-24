import { UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';

/** Who added a song, at the end of its row. Only the face where there is little room. */
export function AddedBy({
  name,
  imageUrl = null,
  isYou = false,
  className,
}: {
  name: string;
  imageUrl?: string | null;
  isYou?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'flex max-w-[34%] shrink-0 items-center gap-2.5 text-[14px] text-[var(--ink-secondary)]',
        className,
      )}
    >
      <UserAvatar name={name} imageUrl={imageUrl} size="sm" />
      <span className="truncate max-sm:sr-only">{isYou ? 'You' : name}</span>
    </span>
  );
}
