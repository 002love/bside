import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LibraryErrorCode } from '@/types/library';

const REASONS: Partial<Record<LibraryErrorCode, string>> = {
  busy: 'Spotify asks for a moment.',
  outdated: 'Spotify changed something. A new version of bside will fix this.',
  unauthenticated: 'bside is not signed in to Spotify.',
};

function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
}

/** One quiet line where something is missing: what, why, and a way out if there is one. */
export function LibraryNotice({
  children,
  error,
  retryAfterSecs,
  onRetry,
}: {
  children?: ReactNode;
  error?: LibraryErrorCode;
  retryAfterSecs?: number;
  onRetry?: () => void;
}) {
  const initialSecs =
    error === 'busy' &&
    typeof retryAfterSecs === 'number' &&
    Number.isFinite(retryAfterSecs) &&
    retryAfterSecs > 0
      ? Math.ceil(retryAfterSecs)
      : 0;

  const key = `${error ?? ''}:${initialSecs}`;
  const [prevKey, setPrevKey] = useState(key);
  const [remaining, setRemaining] = useState(initialSecs);
  if (prevKey !== key) {
    setPrevKey(key);
    setRemaining(initialSecs);
  }

  const onRetryRef = useRef(onRetry);
  useEffect(() => {
    onRetryRef.current = onRetry;
  }, [onRetry]);

  useEffect(() => {
    if (initialSecs <= 0) return;
    let left = initialSecs;
    let retried = false;
    const timer = window.setInterval(() => {
      left -= 1;
      if (left <= 0) {
        window.clearInterval(timer);
        setRemaining(0);
        if (!retried) {
          retried = true;
          onRetryRef.current?.();
        }
      } else {
        setRemaining(left);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [key, initialSecs]);

  const isCountingDown = remaining > 0;
  const waitText = formatWait(remaining);
  const reason =
    error === 'busy' && isCountingDown
      ? onRetry
        ? `Spotify asks for a moment. Retrying in ${waitText}.`
        : `Spotify asks for a moment. Try again in ${waitText}.`
      : error && (REASONS[error] ?? 'Spotify did not answer.');

  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-4 text-[15px] text-[var(--ink-secondary)]"
    >
      <span className="py-2">
        {children} {reason}
      </span>
      {onRetry && (
        <button
          type="button"
          disabled={isCountingDown}
          onClick={onRetry}
          className={
            isCountingDown
              ? 'min-h-10 cursor-not-allowed rounded-[4px] font-medium text-[var(--ink-muted)] opacity-60 focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none'
              : 'min-h-10 cursor-pointer rounded-[4px] font-medium text-white hover:underline focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none'
          }
        >
          Try again
        </button>
      )}
    </p>
  );
}
