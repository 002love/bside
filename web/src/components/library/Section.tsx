import type { ReactNode } from 'react';
import { problemText } from '@/components/library/words';
import { cn } from '@/lib/utils';
import type { LibraryErrorCode } from '@/types/library';

/** A button that is only its words. */
export function TextButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-my-2 cursor-pointer rounded-[4px] py-2 text-[14px] whitespace-nowrap text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none"
    >
      {children}
    </button>
  );
}

/** A part of a page with its title, and what can be done with all of it at the right end. */
export function Section({
  title,
  action,
  className,
  children,
}: {
  title: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn('min-w-0', className)}>
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="truncate text-[20px] font-semibold tracking-[-0.025em] text-white">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Why something is not there, in one line, with a way to try again. */
export function Problem({
  error,
  thing,
  onRetry,
  className,
}: {
  error: LibraryErrorCode;
  /** What was looked for, as in `album`. */
  thing: string;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <p
      role="status"
      className={cn('flex flex-wrap gap-x-3 text-[14px] text-[var(--ink-secondary)]', className)}
    >
      {problemText(error, thing)}
      <button
        type="button"
        onClick={onRetry}
        className="cursor-pointer rounded-[4px] text-white underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none"
      >
        Try again
      </button>
    </p>
  );
}
