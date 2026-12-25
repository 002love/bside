import type { ReactNode } from 'react';
import type { LibraryErrorCode } from '@/types/library';

const REASONS: Partial<Record<LibraryErrorCode, string>> = {
  busy: 'Spotify asks for a moment.',
  outdated: 'Spotify changed something. A new version of bside will fix this.',
  unauthenticated: 'bside is not signed in to Spotify.',
};

/** One quiet line where something is missing: what, why, and a way out if there is one. */
export function LibraryNotice({
  children,
  error,
  onRetry,
}: {
  children?: ReactNode;
  error?: LibraryErrorCode;
  onRetry?: () => void;
}) {
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-4 text-[15px] text-[var(--ink-secondary)]"
    >
      <span className="py-2">
        {children} {error && (REASONS[error] ?? 'Spotify did not answer.')}
      </span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-10 cursor-pointer rounded-[4px] font-medium text-white hover:underline focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
        >
          Try again
        </button>
      )}
    </p>
  );
}
