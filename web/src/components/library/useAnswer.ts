import { useCallback, useEffect, useState } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { libraryErrorOf } from '@/lib/libraryApi';
import { cachedResource, loadResource, type Validator } from '@/lib/resourceCache';
import type { LibraryErrorCode } from '@/types/library';

export interface Answer<T> {
  /** Stays while it is refreshed, also if that fails. Never that of another address or account. */
  data: T | null;
  /** Nothing to show yet, and none of it failed. */
  isLoading: boolean;
  /** Why there is nothing to show. */
  error: LibraryErrorCode | null;
  retry: () => void;
}

interface Known<T> {
  key: string;
  data: T | null;
  error: LibraryErrorCode | null;
}

/** Asks for `url` and keeps it current. `null` asks nothing. */
export function useAnswer<T>(url: string | null, isValid: Validator<T>): Answer<T> {
  const { selfUri, refreshTick } = useLibraryNav();
  const [known, setKnown] = useState<Known<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${selfUri ?? ''} ${url ?? ''}`;

  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    loadResource(url, isValid, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setKnown({ key, data, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const error = libraryErrorOf(err);
        setKnown((prev) => (prev?.key === key && prev.data ? prev : { key, data: null, error }));
      });
    return () => controller.abort();
  }, [key, url, isValid, refreshTick, attempt]);

  const retry = useCallback(() => {
    setKnown((prev) => (prev?.data ? prev : null));
    setAttempt((n) => n + 1);
  }, []);

  const own = known?.key === key ? known : null;
  const data = own?.data ?? (url === null ? null : cachedResource(url, isValid));
  const error = data === null ? (own?.error ?? null) : null;
  return { data, error, isLoading: url !== null && data === null && error === null, retry };
}
