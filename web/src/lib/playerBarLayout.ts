import { cn } from '@/lib/utils';

export const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]';

/** Buttons of the strips above the bar. */
export const STRIP_BUTTON = cn(
  'tactile-press inline-flex h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium disabled:opacity-50 @dock/bar:h-8 @dock/bar:min-w-8',
  FOCUS_RING,
);

/**
 * The three columns of the full bar, shared with the strips above it. The outer two are equally
 * wide, so the play button is always in the middle of the window. `--side` is the least they need
 * at that width (the buttons on the right have to fit); the middle takes the rest.
 */
export const BAR_COLUMNS =
  '[--side:max(14.25rem,28cqw)] @wide/bar:[--side:max(19.5rem,28cqw)] @roomy/bar:[--side:max(26.5rem,28cqw)] @dock/bar:grid-cols-[minmax(var(--side),1fr)_minmax(0,max(45rem,34cqw))_minmax(var(--side),1fr)] @dock/bar:gap-4 @dock/bar:px-4 @wide/bar:gap-5 @wide/bar:px-5';
