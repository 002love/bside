import * as RadixSelect from '@radix-ui/react-select';
import { ArrowDownUp } from 'lucide-react';
import type { SongOrder } from '@/components/library/songParts';
import { Select, SelectContent, SelectItem } from '@/components/ui/select';

const LABELS = {
  own: 'Playlist order',
  added: 'Last added',
  title: 'Title',
  artist: 'Artist',
} satisfies Record<SongOrder, string>;

/** In which order the songs of a playlist are shown. */
export function SongOrderMenu({
  order,
  isLiked,
  isBlend,
  isWaiting,
  onChange,
}: {
  order: SongOrder;
  /** Liked Songs have the newest first by themselves. */
  isLiked: boolean;
  /** All songs of a blend are as old as its last update. */
  isBlend: boolean;
  /** Not all songs are there yet, so they still have the order from before. */
  isWaiting: boolean;
  onChange: (order: SongOrder) => void;
}) {
  const label = (option: SongOrder) => (isLiked && option === 'own' ? LABELS.added : LABELS[option]);
  const options: SongOrder[] =
    isLiked || isBlend ? ['own', 'title', 'artist'] : ['own', 'added', 'title', 'artist'];
  return (
    <div className="flex items-center gap-4">
      {isWaiting && (
        <span
          role="status"
          className="animate-fade-up text-[13px] text-[var(--ink-muted)] [animation-delay:400ms]"
        >
          Loading all songs
        </span>
      )}
      <Select value={order} onValueChange={(value) => onChange(value as SongOrder)}>
        <RadixSelect.Trigger
          aria-label="Order of the songs"
          className="flex h-10 cursor-pointer items-center gap-2 rounded-[4px] text-[14px] whitespace-nowrap text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none data-[state=open]:text-white"
        >
          <ArrowDownUp aria-hidden="true" className="h-4 w-4" />
          {label(order)}
        </RadixSelect.Trigger>
        <SelectContent align="end">
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {label(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
