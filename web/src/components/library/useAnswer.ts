import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useLibraryRefreshTick } from '@/components/library/libraryContexts';
import { useAsking } from '@/components/library/useAsking';
import { libraryErrorOf, retryAfterOf } from '@/lib/libraryApi';
import {
  cachedResource,
  forgetResource,
  loadResource,
  subscribeResources,
  touchedTimes,
  type Validator,
} from '@/lib/resourceCache';
import type { LibraryErrorCode } from '@/types/library';

export interface Answer<T> {
  /**
   * Stays while it is refreshed, also if that fails, unless it is gone. Never that of another
   * address or account.
   */
  data: T | null;
  /** Nothing to show yet, and none of it failed. */
  isLoading: boolean;
  /** Why there is nothing to show. */
  error: LibraryErrorCode | null;
  /** Seconds Spotify asked to wait before retrying on 429 rate limits. */
  retryAfterSecs?: number;
  retry: () => void;
}

interface Known<T> {
  key: string;
  data: T | null;
  error: LibraryErrorCode | null;
  retryAfterSecs?: number;
}

/**
 * Asks for `url` and keeps it current. `null` asks nothing. Changes made in bside show right away:
 * `changeResource` and `putResource` reach everyone who shows the address, `touchResources` makes
 * them ask again. Use `requireFresh` for answers that decide whether a press adds or removes something.
 */
export function useAnswer<T>(
  url: string | null,
  isValid: Validator<T>,
  { requireFresh = false }: { requireFresh?: boolean } = {},
): Answer<T> {
  const { selfUri } = useLibraryNav();
  const refreshTick = useLibraryRefreshTick();
  const [known, setKnown] = useState<Known<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${selfUri ?? ''} ${url ?? ''}`;
  const cached = useSyncExternalStore(subscribeResources, () =>
    url === null ? null : cachedResource(url, isValid),
  );
  const touched = useSyncExternalStore(subscribeResources, () =>
    url === null ? 0 : touchedTimes(url),
  );

  const ask = useMemo(() => {
    if (url === null) return null;
    return (signal: AbortSignal) =>
      loadResource(url, isValid, signal).then(
        (data) => {
          if (!signal.aborted) setKnown({ key, data, error: null });
        },
        (err: unknown) => {
          if (signal.aborted) return;
          const error = libraryErrorOf(err);
          const retryAfterSecs = error === 'busy' ? retryAfterOf(err) : undefined;
          const discard = requireFresh || error === 'not_found';
          if (discard) forgetResource(url);
          setKnown((prev) =>
            prev?.key === key && prev.data && !discard
              ? prev
              : { key, data: null, error, retryAfterSecs },
          );
        },
      );
    // Another attempt and a touch ask the same anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, url, isValid, attempt, touched, requireFresh]);
  useAsking(ask, refreshTick);

  const retry = useCallback(() => {
    setKnown((prev) => (prev?.data ? prev : null));
    setAttempt((n) => n + 1);
  }, []);

  const own = known?.key === key ? known : null;
  // The cache has changes made here before the server confirms them, but it does not keep all.
  const data = requireFresh && !own?.data ? null : (cached ?? own?.data ?? null);
  const error = data === null ? (own?.error ?? null) : null;
  const retryAfterSecs = error === 'busy' ? own?.retryAfterSecs : undefined;
  return {
    data,
    error,
    retryAfterSecs,
    isLoading: url !== null && data === null && error === null,
    retry,
  };
}
