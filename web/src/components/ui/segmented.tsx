import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: ReactNode;
  /** Accessible name when `label` is not plain text. */
  ariaLabel?: string;
  disabled?: boolean;
  title?: string;
}

export interface SegmentedControlProps<T extends string | number> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  'aria-label': string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  /** `plain` has no track: only the chosen option stands out. For a value at the end of a row. */
  variant?: 'track' | 'plain';
  /** Tint for the selected label, e.g. a live cover accent. */
  accentColor?: string;
  className?: string;
}

/**
 * Single-choice segmented control (radiogroup semantics) with a pure-CSS GPU-composited sliding
 * pill (zero JS layout measurement). Arrow keys move the selection, as in a native radio group.
 */
export function SegmentedControl<T extends string | number>({
  value,
  options,
  onChange,
  'aria-label': ariaLabel,
  disabled = false,
  size = 'md',
  variant = 'track',
  accentColor,
  className,
}: SegmentedControlProps<T>) {
  const isPlain = variant === 'plain';
  const buttonsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = options.findIndex((o) => o.value === value);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (!delta || disabled) return;
    event.preventDefault();
    const from = selectedIndex < 0 ? 0 : selectedIndex;
    for (let step = 1; step <= options.length; step++) {
      const next = (from + delta * step + options.length) % options.length;
      if (!options[next].disabled) {
        onChange(options[next].value);
        buttonsRef.current[next]?.focus();
        break;
      }
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      onKeyDown={handleKeyDown}
      className={cn(
        isPlain
          ? 'relative isolate inline-flex gap-0.5'
          : 'relative isolate grid auto-cols-fr grid-flow-col gap-0.5 rounded-[10px] bg-[var(--surface-nav)] p-[3px] shadow-[inset_0_0_0_1px_var(--hairline)]',
        disabled && 'pointer-events-none opacity-45',
        className,
      )}
    >
      {!isPlain && selectedIndex >= 0 && options.length > 0 && (
        <div
          aria-hidden="true"
          data-segmented-thumb-track=""
          className="pointer-events-none absolute inset-[3px] z-0"
          style={
            {
              '--active-idx': selectedIndex,
              '--count': options.length,
            } as CSSProperties
          }
        >
          <div
            data-segmented-thumb=""
            className="h-full rounded-[7px] bg-[var(--surface-raised-hover)] shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_1px_2px_rgba(0,0,0,0.5)] transition-transform duration-150 ease-out motion-reduce:transition-none"
            style={{
              width: 'calc((100% - (var(--count) - 1) * 2px) / var(--count))',
              transform: 'translateX(calc(var(--active-idx) * (100% + 2px)))',
            }}
          />
        </div>
      )}
      {options.map((option, index) => {
        const active = option.value === value;
        const isOptionDisabled = disabled || Boolean(option.disabled);
        const firstEnabled = options.findIndex((o) => !o.disabled);
        const focusable =
          (!isOptionDisabled && active) ||
          ((selectedIndex < 0 || Boolean(options[selectedIndex]?.disabled)) &&
            index === (firstEnabled < 0 ? 0 : firstEnabled));
        return (
          <button
            key={String(option.value)}
            ref={(el) => {
              buttonsRef.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={option.ariaLabel}
            title={option.title}
            tabIndex={focusable ? 0 : -1}
            disabled={isOptionDisabled}
            onClick={() => {
              if (!isOptionDisabled) onChange(option.value);
            }}
            className={cn(
              'relative z-10 cursor-pointer select-none font-medium whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25 disabled:cursor-not-allowed disabled:opacity-40',
              isPlain
                ? 'h-8 rounded-[8px] px-[11px] text-[14.5px] transition-[color,background-color] duration-150 ease-out max-sm:h-10'
                : cn(
                    'rounded-[7px] px-2 transition-colors duration-150 ease-out',
                    size === 'sm' ? 'h-7 text-[12px]' : 'h-8 text-[12.5px]',
                  ),
              active
                ? isPlain
                  ? 'bg-[#24242b] text-white'
                  : 'text-white'
                : 'text-[var(--ink-body)] hover:text-white',
            )}
          >
            <span style={active && accentColor ? { color: accentColor } : undefined}>
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
