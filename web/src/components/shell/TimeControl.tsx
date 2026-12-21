import { SegmentedControl } from '@/components/ui/segmented';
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
    <SegmentedControl
      aria-label="Time range"
      value={value}
      options={TIMEFRAMES}
      onChange={onChange}
      className="max-sm:w-full sm:[&_button]:px-3 [&_button]:text-[13px] max-sm:[&_button]:h-10"
    />
  );
}
