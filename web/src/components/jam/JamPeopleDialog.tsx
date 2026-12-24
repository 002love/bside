import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { JamDialog } from '@/components/jam/JamDialog';
import { personKey, seatPeople } from '@/components/jam/rim';
import { UserAvatar } from '@/components/UserAvatar';
import { syncLabel } from '@/lib/jamApi';
import { cn } from '@/lib/utils';
import type { JamPerson } from '@/types/jam';

/** Everyone in the Jam, also those the record has no place for. The host can remove them here. */
export function JamPeopleDialog({
  open,
  people,
  ownImageUrl,
  accent,
  onRemove,
  onClose,
}: {
  open: boolean;
  people: JamPerson[];
  ownImageUrl: string | null;
  accent: string;
  /** Only the host can remove people. */
  onRemove?: (guestId: string) => void;
  onClose: () => void;
}) {
  const { shown } = seatPeople(people, people.length);
  return (
    <JamDialog open={open} onClose={onClose}>
      <div className="flex items-center justify-between gap-3 pt-5 pr-3 pl-6">
        <Dialog.Title className="font-display text-[22px] font-bold tracking-[-0.03em] text-white">
          In this Jam
        </Dialog.Title>
        <Dialog.Close
          aria-label="Close"
          className="tactile-press inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
        >
          <X className="h-5 w-5" />
        </Dialog.Close>
      </div>
      <Dialog.Description className="sr-only">Everyone who is here right now</Dialog.Description>
      <ul className="px-6 pt-2 pb-5">
        {shown.map((person, index) => {
          const label = syncLabel(person.sync);
          const guestId = person.guest_id;
          return (
            <li key={personKey(person, index)} className="flex min-h-16 items-center gap-4 py-2">
              <UserAvatar
                name={person.name}
                imageUrl={person.is_you ? ownImageUrl : person.image_url}
                size="lg"
                isLive={person.sync === 'in_sync'}
                ringColor={person.sync === 'in_sync' ? accent : undefined}
                className={cn(label && 'opacity-55')}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium text-white">
                  {person.is_you ? `${person.name} (you)` : person.name}
                </span>
                <span className="block truncate text-[13px] text-[var(--ink-secondary)]">
                  {label ?? (person.sync === 'in_sync' ? 'In sync' : 'Listens')}
                  {person.is_host && ', started the Jam'}
                </span>
              </span>
              {onRemove && guestId && (
                <button
                  type="button"
                  onClick={() => onRemove(guestId)}
                  aria-label={`Remove ${person.name} from the Jam`}
                  className="tactile-press -mr-3 inline-flex h-11 shrink-0 cursor-pointer items-center rounded-full px-3 text-[14px] font-medium text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
                >
                  Remove
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </JamDialog>
  );
}
