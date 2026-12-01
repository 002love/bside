import { useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { AlertTriangle, Info, Minus, Plus } from 'lucide-react';
import { settingsButtonClass, type SettingsButtonVariant } from '@/components/settings/shared';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

/* ------------------------------------------------------------------------------------------ */
/* Layout                                                                                      */
/* ------------------------------------------------------------------------------------------ */

export function SettingsSection({
  title,
  description,
  aside,
  children,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('space-y-2.5', className)}>
      {(title || aside) && (
        <div className="flex items-end justify-between gap-3 px-1">
          <div className="min-w-0">
            {title && (
              <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-white">{title}</h3>
            )}
            {description && (
              <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--ink-body)]">
                {description}
              </p>
            )}
          </div>
          {aside && <div className="shrink-0 text-[12px] text-[var(--ink-body)]">{aside}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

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
        'overflow-hidden rounded-[12px] bg-[var(--surface-group)] shadow-[inset_0_0_0_1px_var(--hairline),inset_0_1px_0_rgba(255,255,255,0.03)]',
        '[&>*+*]:border-t [&>*+*]:border-[var(--hairline)]',
        'transition-opacity duration-200',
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
  description?: ReactNode;
  /** Right-hand control: a switch, button, select or stepper. */
  control?: ReactNode;
  /** Extra content stacked under the label row, full width. */
  children?: ReactNode;
  htmlFor?: string;
  icon?: ReactNode;
  /** Put a wide control (select, stepper) under the label on phone widths. */
  stack?: boolean;
  className?: string;
}

export function SettingsRow({
  label,
  description,
  control,
  children,
  htmlFor,
  icon,
  stack = false,
  className,
}: SettingsRowProps) {
  const LabelTag = htmlFor ? 'label' : 'div';
  return (
    <div className={cn('px-4 py-3.5', className)}>
      <div
        className={cn(
          'flex justify-between',
          stack
            ? 'flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-6'
            : 'items-center gap-6',
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          {icon && (
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[var(--surface-raised)] text-[var(--ink-body)] shadow-[inset_0_0_0_1px_var(--hairline)]">
              {icon}
            </span>
          )}
          <LabelTag
            {...(htmlFor ? { htmlFor } : {})}
            className={cn('block min-w-0', htmlFor && 'cursor-pointer')}
          >
            <span className="block text-[13.5px] font-medium tracking-[-0.01em] text-white">
              {label}
            </span>
            {description && (
              <span className="mt-0.5 block text-[12.5px] leading-snug text-[var(--ink-body)]">
                {description}
              </span>
            )}
          </LabelTag>
        </div>
        {control && <div className="flex shrink-0 items-center">{control}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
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

/* ------------------------------------------------------------------------------------------ */
/* Controls                                                                                    */
/* ------------------------------------------------------------------------------------------ */

export interface SettingsButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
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
    'tactile-press inline-flex h-full w-8 cursor-pointer items-center justify-center text-[var(--ink-body)] transition-colors hover:bg-[var(--surface-raised-hover)] hover:text-white focus-visible:outline-none focus-visible:bg-[var(--surface-raised-hover)] focus-visible:text-white disabled:pointer-events-none disabled:opacity-30';
  return (
    <div className="inline-flex h-8 items-stretch overflow-hidden rounded-[8px] bg-[var(--surface-raised)] shadow-[inset_0_0_0_1px_var(--hairline-strong)]">
      <button
        type="button"
        aria-label={decrementLabel}
        disabled={disabled || !canDecrement}
        onClick={onDecrement}
        className={stepButton}
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <output
        aria-live="polite"
        style={{ minWidth }}
        className="flex items-center justify-center border-x border-[var(--hairline)] px-2 font-mono text-[12px] font-medium tabular-nums text-white"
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
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function SettingsNotice({
  tone = 'info',
  children,
  action,
}: {
  tone?: 'info' | 'warning' | 'danger';
  children: ReactNode;
  action?: ReactNode;
}) {
  const Icon = tone === 'info' ? Info : AlertTriangle;
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-3 rounded-[10px] px-3.5 py-3 text-[12.5px] leading-snug',
        tone === 'info' &&
          'bg-[rgba(122,162,247,0.09)] text-[#c9d7f7] shadow-[inset_0_0_0_1px_rgba(122,162,247,0.2)]',
        tone === 'warning' &&
          'bg-[var(--warning-soft)] text-[#f5d29b] shadow-[inset_0_0_0_1px_rgba(239,179,86,0.25)]',
        tone === 'danger' &&
          'bg-[var(--danger-soft)] text-[#ffb1b4] shadow-[inset_0_0_0_1px_rgba(240,106,112,0.28)]',
      )}
    >
      <Icon
        className={cn(
          'mt-px h-4 w-4 shrink-0',
          tone === 'info' && 'text-[var(--accent-blue)]',
          tone === 'warning' && 'text-[var(--warning)]',
          tone === 'danger' && 'text-[var(--danger)]',
        )}
      />
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-6 min-w-6 items-center justify-center rounded-[6px] bg-[var(--surface-raised)] px-1.5 font-mono text-[11px] font-medium text-white shadow-[inset_0_0_0_1px_var(--hairline-strong),0_1px_0_rgba(0,0,0,0.6)]">
      {children}
    </kbd>
  );
}
