import * as RadixSelect from '@radix-ui/react-select';
import { ArrowDownUp } from 'lucide-react';
import type { SongOrder } from '@/components/library/songParts';
import { Select, SelectContent, SelectItem } from '@/components/ui/select';
import { cn } from '@/lib/utils';

const LABELS = {
  own: 'Playlist order',
  added: 'Last added',
  title: 'Title',
  artist: 'Artist',
  tempo: 'Tempo',
  key: 'Key',
} satisfies Record<SongOrder, string>;

/** In which order the songs of a playlist are shown. */
export function SongOrderMenu({
  order,
  isLiked,
  isBlend,
  isSmart,
  hasTuning,
  onChange,
}: {
  order: SongOrder;
  /** Liked Songs have the newest first by themselves. */
  isLiked: boolean;
  /** All songs of a blend are as old as its last update. */
  isBlend: boolean;
  /** The songs are in a smart order instead of the one of the playlist. */
  isSmart: boolean;
  /** Tempo and key of the songs are known. */
  hasTuning: boolean;
  onChange: (order: SongOrder) => void;
}) {
  const label = (option: SongOrder) => {
    if (option !== 'own') return LABELS[option];
    return isSmart ? 'Smart order' : isLiked ? LABELS.added : LABELS.own;
  };
  const options: SongOrder[] = [
    'own',
    ...(isLiked || isBlend ? [] : (['added'] as const)),
    'title',
    'artist',
    ...(hasTuning ? (['tempo', 'key'] as const) : []),
  ];
  return (
    <Select value={order} onValueChange={(value) => onChange(value as SongOrder)}>
      <RadixSelect.Trigger
        aria-label="Order of the songs"
        className="flex h-10 min-w-6 shrink-0 cursor-pointer items-center justify-end gap-2 rounded-[4px] text-[14px] whitespace-nowrap text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none data-[state=open]:text-white"
      >
        <ArrowDownUp aria-hidden="true" className="h-4 w-4" />
        {/* On a narrow page there is no room for what goes without saying. */}
        <span className={cn(order === 'own' && 'hidden @min-[720px]/page:inline')}>
          {label(order)}
        </span>
      </RadixSelect.Trigger>
      <SelectContent align="end">
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {label(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
