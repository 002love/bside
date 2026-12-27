import { ROOM_BUTTON } from '@/components/room/buttons';
import { cn } from '@/lib/utils';

/** The pieces that fly when somebody joins. */
export const GUEST_COLORS = [
  '#ff9f7a',
  '#ffd166',
  '#8ee6a8',
  '#7ad7f0',
  '#9db4ff',
  '#c9a7ff',
  '#ff9ec7',
];

export const PRIMARY = cn(ROOM_BUTTON, 'h-[52px] w-full text-[16px] font-semibold');

// The look of the search fields in the app, a little taller for a finger. 16px keeps iOS from zooming.
export const FIELD =
  'flex min-h-12 w-full items-center gap-3 rounded-full bg-[var(--surface-control)] pl-4 text-[16px] text-white transition-colors focus-within:bg-[var(--surface-control-hover)] focus-within:ring-1 focus-within:ring-[var(--border-active)] hover:bg-[var(--surface-control-hover)]';
export const INPUT =
  'h-12 min-w-0 flex-1 appearance-none bg-transparent text-ellipsis outline-none placeholder:text-[var(--ink-body)] [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none';
