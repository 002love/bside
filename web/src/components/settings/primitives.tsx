import { useId, type ComponentPropsWithRef, type ReactNode } from 'react';
import { AlertTriangle, Minus, Plus } from 'lucide-react';
import { settingsButtonClass, type SettingsButtonVariant } from '@/components/settings/shared';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

/* ------------------------------------------------------------------------------------------ */
/* Layout                                                                                      */
/* ------------------------------------------------------------------------------------------ */

export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2.5 text-[17px] font-semibold tracking-[-0.02em] text-white">{title}</h3>
      {children}
    </section>
  );
}

/** Rows on the bare background, with a hairline between them. */
export function SettingsGroup({
  children,
  className,
  disabled = false,
}: {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <div
      aria-disabled={disabled || undefined}
      className={cn(
        'border-b border-[var(--hairline)] transition-opacity duration-200',
        disabled && 'pointer-events-none opacity-45 select-none',
        className,
      )}
    >
      {children}
    </div>
  );
}

export interface SettingsRowProps {
  label: ReactNode;
  /** Only for what the label and the control cannot say themselves. */
  description?: ReactNode;
  /** Right-hand control: a switch, button, choice or stepper. */
  control?: ReactNode;
  /** Extra content stacked under the label row, full width. */
  children?: ReactNode;
  htmlFor?: string;
  /** Put a wide control (select, text field) under the label on phone widths. */
  stack?: boolean;
}

export function SettingsRow({
  label,
  description,
  control,
  children,
  htmlFor,
  stack = false,
}: SettingsRowProps) {
  const LabelTag = htmlFor ? 'label' : 'div';
  return (
    <div className="border-t border-[var(--hairline)] py-2">
      <div
        className={cn(
          'flex min-h-9 justify-between gap-x-6 max-sm:min-h-10',
          stack ? 'flex-col gap-y-2 sm:flex-row sm:items-center' : 'items-center',
          // Without a description a choice that is too wide moves under its label.
          !stack && !description && 'flex-wrap',
        )}
      >
        <LabelTag
          {...(htmlFor ? { htmlFor } : {})}
          className={cn('block min-w-0', htmlFor && 'cursor-pointer')}
        >
          <span className="block text-[15.5px] leading-snug text-white">{label}</span>
          {description && (
            <span className="mt-0.5 block text-[13.5px] leading-snug text-[var(--ink-secondary)]">
              {description}
            </span>
          )}
        </LabelTag>
        {control && (
          <div className={cn('flex max-w-full items-center', !stack && 'shrink-0')}>{control}</div>
        )}
      </div>
      {children && <div className="pt-2 pb-1.5 empty:hidden">{children}</div>}
    </div>
  );
}

export function SettingsSwitchRow({
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <SettingsRow
      htmlFor={id}
      label={label}
      description={description}
      control={
        <Switch
          id={id}
          size="md"
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
        />
      }
    >
      {children}
    </SettingsRow>
  );
}

/** A line of help or trouble under the rows. */
export function SettingsHint({
  tone = 'help',
  children,
  className,
}: {
  tone?: 'help' | 'warning' | 'danger';
  children: ReactNode;
  className?: string;
}) {
  return (
    <p
      role={tone === 'danger' ? 'alert' : undefined}
      className={cn(
        'max-w-[62ch] text-[14px] leading-relaxed',
        tone === 'help' && 'text-[var(--ink-secondary)]',
        tone === 'warning' && 'text-[var(--warning)]',
        tone === 'danger' && 'text-[#ff9ea2]',
        className,
      )}
    >
      {children}
    </p>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* Controls                                                                                    */
/* ------------------------------------------------------------------------------------------ */

export interface SettingsButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: SettingsButtonVariant;
}

export function SettingsButton({
  variant = 'default',
  className,
  type = 'button',
  ...props
}: SettingsButtonProps) {
  return <button type={type} className={settingsButtonClass(variant, className)} {...props} />;
}

export function SettingsStepper({
  value,
  onDecrement,
  onIncrement,
  canDecrement,
  canIncrement,
  decrementLabel,
  incrementLabel,
  disabled,
  minWidth = 64,
}: {
  value: ReactNode;
  onDecrement: () => void;
  onIncrement: () => void;
  canDecrement: boolean;
  canIncrement: boolean;
  decrementLabel: string;
  incrementLabel: string;
  disabled?: boolean;
  minWidth?: number;
}) {
  const stepButton =
    'tactile-press inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-raised)] text-white hover:bg-[#2a2a32] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:pointer-events-none disabled:opacity-30 max-sm:h-10 max-sm:w-10';
  return (
    <div className="inline-flex items-center">
      <button
        type="button"
        aria-label={decrementLabel}
        disabled={disabled || !canDecrement}
        onClick={onDecrement}
        className={stepButton}
      >
        <Minus className="h-4 w-4" />
      </button>
      <output
        aria-live="polite"
        style={{ minWidth }}
        className="px-2 text-center text-[15px] font-medium text-white tabular-nums"
      >
        {value}
      </output>
      <button
        type="button"
        aria-label={incrementLabel}
        disabled={disabled || !canIncrement}
        onClick={onIncrement}
        className={stepButton}
      >
        <Plus className="h-4 w-4" />
      </button>
    </div>
  );
}

export function SettingsNotice({
  tone,
  children,
  action,
}: {
  tone: 'warning' | 'danger';
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-3 rounded-[10px] px-3.5 py-3 text-[13px] leading-snug',
        tone === 'warning' && 'bg-[var(--warning-soft)] text-[#f5d29b]',
        tone === 'danger' && 'bg-[var(--danger-soft)] text-[#ffb1b4]',
      )}
    >
      <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
