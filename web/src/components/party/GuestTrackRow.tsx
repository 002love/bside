import type { ReactNode } from 'react';
import { Link2 } from 'lucide-react';
import { CoverArt } from '@/components/CoverArt';
import { cn } from '@/lib/utils';

export function GuestTrackRow({
  coverUrl,
  isLink = false,
  title,
  subtitle,
  meta,
  action,
  muted = false,
  place = 0,
}: {
  coverUrl?: string | null;
  isLink?: boolean;
  title: ReactNode;
  subtitle: ReactNode;
  /** Short trailing detail (a duration) that never gets cut off by a long artist list. */
  meta?: string;
  action?: ReactNode;
  muted?: boolean;
  /** In its list: each row appears a moment after the one above it. */
  place?: number;
}) {
  return (
    // The wrapper does the appearing, or it would undo the dimming of a played song.
    <div className="animate-fade-up" style={{ animationDelay: `${Math.min(place, 8) * 40}ms` }}>
      <div className={cn('flex min-h-[64px] items-center gap-3 py-2', muted && 'opacity-50')}>
        {isLink ? (
          <span className="flex size-12 shrink-0 items-center justify-center rounded-[6px] bg-[var(--surface-raised)]">
            <Link2 className="size-5" />
          </span>
        ) : (
          <CoverArt src={coverUrl} alt="" size="md" className="rounded-[6px]" />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-medium tracking-[-0.01em] text-white">
            {title}
          </div>
          <div className="mt-0.5 flex min-w-0 text-[14px] text-[var(--ink-secondary)]">
            <span className="truncate">{subtitle}</span>
            {meta && <span className="shrink-0 text-[var(--ink-muted)]">&nbsp;· {meta}</span>}
          </div>
        </div>
        {action}
      </div>
    </div>
  );
}

/** The shape of rows that are still on their way. Whoever shows it makes it breathe. */
export function GuestRowPlaceholders({ count }: { count: number }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex min-h-[64px] items-center gap-3 py-2">
          <span className="size-12 shrink-0 rounded-[6px] bg-white/[0.06]" />
          <span className="min-w-0 flex-1 space-y-2">
            <span
              className={cn('block h-3.5 rounded bg-white/[0.07]', index % 2 ? 'w-2/5' : 'w-3/5')}
            />
            <span
              className={cn('block h-3 rounded bg-white/[0.05]', index % 2 ? 'w-1/3' : 'w-1/4')}
            />
          </span>
        </div>
      ))}
    </div>
  );
}
