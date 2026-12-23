import { useState, type ReactNode } from 'react';
import { SettingsHint, SettingsRow } from '@/components/settings/primitives';
import { TEXT_INPUT_CLASS, TEXT_LINK_CLASS } from '@/components/settings/shared';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented';
import { bareAddress } from '@/lib/addresses';
import { cn } from '@/lib/utils';

/** A row with a few answers, of which one is on. */
export function Pick<T extends string | number>({
  label,
  value,
  options,
  onChange,
  children,
}: {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  children?: ReactNode;
}) {
  return (
    <SettingsRow
      label={label}
      // Three long answers do not fit next to their question on phones.
      stack={options.length > 2 && options.some((o) => String(o.label).length > 10)}
      control={
        <SegmentedControl
          aria-label={label}
          variant="plain"
          value={value}
          options={options}
          onChange={onChange}
        />
      }
    >
      {children}
    </SettingsRow>
  );
}

/** An address that is saved when the field is left. */
export function AddressRow({
  label,
  saved,
  placeholder,
  isValid,
  problem,
  onSave,
  children,
}: {
  label: string;
  saved: string | null;
  placeholder: string;
  isValid: (address: string) => boolean;
  /** Shown while what is typed is not valid. */
  problem: string;
  onSave: (address: string | null) => void;
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = draft?.trim() ?? '';
  const isInvalid = typed !== '' && !isValid(typed);

  const commit = () => {
    if (draft === null || isInvalid) return;
    setDraft(null);
    if ((typed || null) !== saved) onSave(typed || null);
  };

  return (
    <SettingsRow
      label={label}
      stack
      control={
        <input
          type="url"
          value={draft ?? saved ?? ''}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          placeholder={placeholder}
          aria-label={label}
          aria-invalid={isInvalid || undefined}
          autoComplete="off"
          spellCheck={false}
          className={cn(TEXT_INPUT_CLASS, 'sm:w-[260px]')}
        />
      }
    >
      {isInvalid ? <SettingsHint tone="warning">{problem}</SettingsHint> : children}
    </SettingsRow>
  );
}

/** The address in use, and the way to the page where it is entered. */
export function AddressLine({
  address,
  onChange,
  children,
}: {
  address: string | null;
  onChange?: () => void;
  /** What there is to know about it. */
  children?: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-5">
        <span
          className={cn(
            'min-w-0 text-[14px] break-words',
            address ? 'text-white' : 'text-[var(--warning)]',
          )}
        >
          {address ? bareAddress(address) : 'No address yet'}
        </span>
        {onChange && (
          <button type="button" onClick={onChange} className={cn(TEXT_LINK_CLASS, 'shrink-0')}>
            {address ? 'Change' : 'Enter it'}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}
