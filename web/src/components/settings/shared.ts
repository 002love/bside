import { createContext, useContext } from 'react';
import { cn } from '@/lib/utils';

/**
 * Settings apply as soon as they change. Pages hand their save promises to `track`, which tells
 * when one takes long or fails. Resolve to `false` on failure.
 */
export interface SettingsSaveApi {
  track: (save: Promise<boolean>) => void;
}

export const SettingsSaveContext = createContext<SettingsSaveApi>({ track: () => {} });

export function useSettingsSave(): SettingsSaveApi {
  return useContext(SettingsSaveContext);
}

export const TEXT_INPUT_CLASS =
  'h-10 w-full rounded-[10px] bg-[var(--surface-raised)] px-3.5 text-[14px] text-white transition-shadow placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.45)] focus:outline-none';

/** Text that does something, next to or under other text. */
export const TEXT_LINK_CLASS =
  "relative inline-flex cursor-pointer items-center gap-1.5 text-[14px] font-medium text-[var(--ink-secondary)] transition-colors after:absolute after:-inset-x-2 after:-inset-y-2.5 after:content-[''] hover:text-white focus-visible:rounded-[4px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--bg-canvas)] disabled:pointer-events-none disabled:opacity-45";

export type SettingsButtonVariant = 'default' | 'accent' | 'danger' | 'spotify';

const BUTTON_VARIANTS: Record<SettingsButtonVariant, string> = {
  default: 'bg-[var(--surface-raised)] text-white hover:bg-[#2a2a32]',
  accent:
    'bg-[var(--accent-ember)] font-semibold text-[var(--ink-on-accent)] hover:bg-[var(--accent-hover)]',
  danger: 'bg-[var(--surface-raised)] text-[#ff8f94] hover:bg-[var(--danger-soft)]',
  spotify: 'bg-[var(--spotify)] font-semibold text-[#04140a] hover:bg-[#22cc5e]',
};

export function settingsButtonClass(variant: SettingsButtonVariant = 'default', className?: string) {
  return cn(
    'tactile-press inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-full px-4 text-[13.5px] font-medium whitespace-nowrap select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)] disabled:pointer-events-none disabled:opacity-45 max-sm:h-10',
    BUTTON_VARIANTS[variant],
    className,
  );
}
