import { GuestAvatar } from '@/components/party/GuestAvatar';
import { UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';

/** Who added a song, at the end of its row. Only the face where there is little room. */
export function AddedBy({
  name,
  imageUrl = null,
  isYou = false,
  isGuest = false,
  className,
}: {
  name: string;
  imageUrl?: string | null;
  isYou?: boolean;
  /** A guest of the party, who has the face their name gives them. */
  isGuest?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'flex max-w-[34%] shrink-0 items-center gap-2.5 text-[14px] text-[var(--ink-secondary)]',
        className,
      )}
    >
      {isGuest ? (
        <GuestAvatar name={name} className="size-8" />
      ) : (
        <UserAvatar name={name} imageUrl={imageUrl} size="sm" />
      )}
      <span className="truncate max-sm:sr-only">{isYou ? 'You' : name}</span>
    </span>
  );
}
