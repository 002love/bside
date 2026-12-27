import type { ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Text buttons and links: 32px tall with a mouse, 40px on phones. */
export const TEXT_BUTTON_CLASS =
  'tactile-press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] sm:min-h-8';

/** Rows of tracks, artists and plays, all the same height so side-by-side lists line up. */
export const LIST_ROW_CLASS =
  'group -mx-2.5 flex min-h-[56px] items-center gap-3 rounded-[8px] px-2.5 py-1.5 transition-colors hover:bg-white/[0.055]';

export function SectionHeading({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
        <h2 className="text-[clamp(18px,2.7cqw,23px)] font-semibold tracking-[-0.03em] text-white">{title}</h2>
        {detail && <span className="text-[13px] text-[var(--ink-secondary)]">{detail}</span>}
      </div>
      {action}
    </div>
  );
}

export function EmptyNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('max-w-prose py-2 text-[14px] leading-relaxed text-[var(--ink-secondary)]', className)}>
      {children}
    </p>
  );
}

export function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <span className="text-[14px] text-white">Couldn&rsquo;t load {what}.</span>
      <button type="button" onClick={onRetry} className={cn(TEXT_BUTTON_CLASS, '-ml-2.5 text-white')}>
        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        Try again
      </button>
    </div>
  );
}

export function SkeletonRows({ count, cover = true }: { count: number; cover?: boolean }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex h-[56px] items-center gap-3">
          {cover && <div className="h-10 w-10 shrink-0 rounded-[6px] bg-white/[0.05]" />}
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3 w-2/5 rounded bg-white/[0.06]" />
            <div className="h-2.5 w-1/4 rounded bg-white/[0.04]" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SkeletonCovers({ count }: { count: number }) {
  return (
    <div aria-hidden="true" className={COVER_GRID_CLASS}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="space-y-2.5">
          <div className="aspect-square w-full rounded-[10px] bg-white/[0.05]" />
          <div className="h-3 w-3/4 rounded bg-white/[0.05]" />
        </div>
      ))}
    </div>
  );
}

export const COVER_GRID_CLASS =
  'grid grid-cols-3 gap-x-3 gap-y-5 @min-[600px]/page:grid-cols-5 @min-[600px]/page:gap-x-5';
