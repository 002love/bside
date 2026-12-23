import { X } from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import { syncLabel } from '@/lib/jamApi';
import { cn } from '@/lib/utils';
import type { JamPerson } from '@/types/jam';

/** Everyone in the Jam. A ring in the color of the cover means: hears the same right now. */
export function JamPeople({
  people,
  ownImageUrl,
  accent,
  onRemove,
}: {
  people: JamPerson[];
  ownImageUrl: string | null;
  accent: string;
  /** Only the host can remove people. */
  onRemove?: (guestId: string) => void;
}) {
  return (
    <ul aria-label="In this Jam" className="-ml-1.5 flex flex-wrap gap-5">
      {people.map((person, index) => {
        const label = syncLabel(person.sync);
        const guestId = person.guest_id;
        return (
          <li
            key={person.id ?? `${person.name}-${index}`}
            className="group relative w-[84px] text-center"
          >
            <UserAvatar
              name={person.name}
              imageUrl={person.is_you ? ownImageUrl : null}
              size="xl"
              isLive={person.sync === 'in_sync'}
              ringColor={person.sync === 'in_sync' ? accent : undefined}
              className={cn('transition-opacity', label && 'opacity-55')}
            />
            <div className="mt-2.5 truncate text-[13px] font-medium text-white">
              {person.is_you ? 'You' : person.name}
            </div>
            {/* Keeps its place, so that nothing below jumps when somebody has to catch up. */}
            <div className="min-h-[15px] text-[12px] leading-[15px] text-[var(--ink-secondary)]">
              {label}
            </div>
            {onRemove && guestId && (
              <button
                type="button"
                onClick={() => onRemove(guestId)}
                aria-label={`Remove ${person.name} from the Jam`}
                title="Remove from the Jam"
                className="tactile-press absolute -top-2 right-0 inline-flex h-7 w-7 cursor-pointer items-center justify-center text-[var(--ink-secondary)] opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none [@media(hover:none)]:-top-4 [@media(hover:none)]:-right-3 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10 [@media(hover:none)]:opacity-100"
              >
                <X className="h-4 w-4" strokeWidth={2.25} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
