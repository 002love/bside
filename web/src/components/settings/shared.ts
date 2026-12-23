import { createContext, useContext } from 'react';
import { cn } from '@/lib/utils';

/**
 * Settings apply as soon as they change. Sections hand their save promises to `track`, which
 * drives the "Saving / Saved" indicator in the dialog header. Resolve to `false` on failure.
 */
export interface SettingsSaveApi {
  track: (save: Promise<boolean>) => void;
}

export const SettingsSaveContext = createContext<SettingsSaveApi>({ track: () => {} });

export function useSettingsSave(): SettingsSaveApi {
  return useContext(SettingsSaveContext);
}

export const TEXT_INPUT_CLASS =
  'h-8 w-full rounded-[8px] bg-[var(--surface-raised)] px-2.5 font-mono text-[12px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] transition-shadow placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.28),0_0_0_3px_rgba(255,255,255,0.06)] focus:outline-none sm:w-[250px]';

export type SettingsButtonVariant = 'default' | 'primary' | 'danger' | 'ghost' | 'spotify';

const BUTTON_VARIANTS: Record<SettingsButtonVariant, string> = {
  default:
    'bg-[var(--surface-raised)] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong),inset_0_1px_0_rgba(255,255,255,0.05)] hover:bg-[var(--surface-raised-hover)]',
  primary: 'bg-white text-[#09090b] hover:bg-[#e8e8ee]',
  danger:
    'bg-[var(--danger-soft)] text-[#ff8f94] shadow-[inset_0_0_0_1px_rgba(240,106,112,0.28)] hover:bg-[rgba(240,106,112,0.24)] hover:text-[#ffb1b4]',
  ghost: 'text-[var(--ink-body)] hover:bg-[var(--surface-raised)] hover:text-white',
  spotify: 'bg-[var(--spotify)] text-[#04140a] hover:bg-[#22cc5e]',
};

export function settingsButtonClass(variant: SettingsButtonVariant = 'default', className?: string) {
  return cn(
    'tactile-press inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-medium whitespace-nowrap select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-overlay)] disabled:pointer-events-none disabled:opacity-45',
    BUTTON_VARIANTS[variant],
    className,
  );
}
