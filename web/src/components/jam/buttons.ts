import { cn } from '@/lib/utils';

const BASE =
  'tactile-press inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-[9px] px-4 text-[14px] font-medium whitespace-nowrap select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35 disabled:pointer-events-none disabled:opacity-45';

/** The one thing to do on the page. */
export const JAM_ACCENT_BUTTON = cn(
  BASE,
  'bg-[var(--accent-ember)] px-5 font-semibold text-[var(--ink-on-accent)] hover:bg-[var(--accent-hover)]',
);
export const JAM_BUTTON = cn(
  BASE,
  'bg-[var(--surface-raised)] text-white hover:bg-[var(--surface-raised-hover)]',
);
export const JAM_QUIET_BUTTON = cn(BASE, 'px-3 text-[var(--ink-secondary)] hover:text-white');
