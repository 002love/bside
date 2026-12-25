import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { libraryErrorOf } from '@/lib/libraryApi';
import {
  cachedResource,
  loadResource,
  subscribeResources,
  touchedTimes,
  type Validator,
} from '@/lib/resourceCache';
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

/**
 * Asks for `url` and keeps it current. `null` asks nothing. Changes made in bside show right away:
 * `changeResource` and `putResource` reach everyone who shows the address, `touchResources` makes
 * them ask again.
 */
export function useAnswer<T>(url: string | null, isValid: Validator<T>): Answer<T> {
  const { selfUri, refreshTick } = useLibraryNav();
  const [known, setKnown] = useState<Known<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${selfUri ?? ''} ${url ?? ''}`;
  const cached = useSyncExternalStore(subscribeResources, () =>
    url === null ? null : cachedResource(url, isValid),
  );
  const touched = useSyncExternalStore(subscribeResources, () =>
    url === null ? 0 : touchedTimes(url),
  );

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
  }, [key, url, isValid, refreshTick, attempt, touched]);

  const retry = useCallback(() => {
    setKnown((prev) => (prev?.data ? prev : null));
    setAttempt((n) => n + 1);
  }, []);

  const own = known?.key === key ? known : null;
  // The cache has changes made here before the server confirms them, but it does not keep all.
  const data = cached ?? own?.data ?? null;
  const error = data === null ? (own?.error ?? null) : null;
  return { data, error, isLoading: url !== null && data === null && error === null, retry };
}
