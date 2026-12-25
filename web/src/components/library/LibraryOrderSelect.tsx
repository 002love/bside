import * as RadixSelect from '@radix-ui/react-select';
import { ArrowDownUp } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectValue } from '@/components/ui/select';

/** The chosen order as a quiet word, which opens the others. */
export function LibraryOrderSelect<T extends string>({
  label,
  value,
  options,
  align = 'end',
  isShort = false,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  align?: 'start' | 'end';
  /** Only the sign on phones. */
  isShort?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)}>
      <RadixSelect.Trigger
        aria-label={label}
        className="tactile-press flex h-10 cursor-pointer items-center gap-2 rounded-[4px] text-[14px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none data-[state=open]:text-white"
      >
        {isShort ? (
          <span className="flex items-center gap-2 max-sm:h-11 max-sm:w-11 max-sm:justify-center">
            <ArrowDownUp aria-hidden="true" className="h-4 w-4 max-sm:h-[21px] max-sm:w-[21px]" />
            <span className="max-sm:sr-only">
              <SelectValue />
            </span>
          </span>
        ) : (
          <>
            <ArrowDownUp aria-hidden="true" className="h-4 w-4" />
            <SelectValue />
          </>
        )}
      </RadixSelect.Trigger>
      <SelectContent align={align}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} className="min-h-10 pl-3 text-[14px]">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
