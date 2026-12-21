import { SegmentedControl } from '@/components/ui/segmented';

export type StatsScope = 'me' | 'everyone';

const OPTIONS: { value: StatsScope; label: string }[] = [
  { value: 'me', label: 'Just you' },
  { value: 'everyone', label: 'Everyone' },
];

/** Whose numbers the You section shows. */
export function ScopeControl({
  value,
  onChange,
}: {
  value: StatsScope;
  onChange: (next: StatsScope) => void;
}) {
  return (
    <SegmentedControl
      aria-label="Whose listening to show"
      value={value}
      options={OPTIONS}
      onChange={onChange}
      className="max-sm:w-full sm:[&_button]:px-3 [&_button]:text-[13px] max-sm:[&_button]:h-10"
    />
  );
}
