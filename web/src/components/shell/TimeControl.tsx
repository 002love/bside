import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { TimeframeKey } from '@/types/api';

export const DEFAULT_TIMEFRAME: TimeframeKey = '30';

export const TIMEFRAMES: { value: TimeframeKey; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
];

export interface TimeControlProps {
  value: TimeframeKey;
  onChange: (next: TimeframeKey) => void;
}

/** The period a page's numbers cover, always visible next to what it changes. */
export function TimeControl({ value, onChange }: TimeControlProps) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as TimeframeKey)}>
      <SelectTrigger
        aria-label="Time range"
        className="h-10 w-fit gap-1.5 bg-transparent px-1 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-transparent hover:text-white focus:bg-transparent focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" className="min-w-[144px]">
        {TIMEFRAMES.map((option) => (
          <SelectItem key={option.value} value={option.value} className="min-h-9 text-[13px]">
            {option.value === 'all' ? option.label : `Last ${option.label}`}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
