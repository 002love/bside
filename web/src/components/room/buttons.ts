import { cn } from '@/lib/utils';

/** The buttons of the Jam and Party rooms and of the window that asks somebody into a Jam. */
const BASE =
  'tactile-press inline-flex h-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-medium whitespace-nowrap select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)] disabled:pointer-events-none disabled:opacity-45';

/** The one thing to do. Takes the color of the song, unless the page says otherwise. */
export const ROOM_ACCENT_BUTTON = cn(
  BASE,
  'bg-[var(--accent-ember)] px-6 font-semibold text-[var(--ink-on-accent)] hover:brightness-110',
);
export const ROOM_BUTTON = cn(
  BASE,
  'bg-[var(--surface-raised)] text-white hover:bg-[var(--surface-raised-hover)]',
);
export const ROOM_QUIET_BUTTON = cn(BASE, 'px-3 text-[var(--ink-secondary)] hover:text-white');
