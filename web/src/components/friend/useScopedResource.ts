import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRefreshTickOr } from '@/components/library/libraryContexts';
import {
  cachedResource,
  DEFAULT_STALE_TIME_MS,
  loadResource,
  type Validator,
} from '@/lib/resourceCache';

export interface ResourceState<T> {
  /** Whose data this is. Anything else on screen must never be filled from it. */
  owner: string;
  data: T | null;
  loadedUrl: string | null;
  /** Period the data covers, which can lag behind the selected one while it reloads. */
  loadedDays: number | null;
  failedUrl: string | null;
}

export interface ResourceView<T> {
  data: T | null;
  dataDays: number | null;
  /** Nothing to show yet. */
  loading: boolean;
  /** The request for what is selected now failed and there is nothing current to show. */
  failed: boolean;
  /** Showing the previous period while the new one loads. */
  stale: boolean;
}

export function resourceLoaded<T>(
  owner: string,
  url: string,
  days: number | null,
  data: T,
): ResourceState<T> {
  return { owner, data, loadedUrl: url, loadedDays: days, failedUrl: null };
}

/** A failed refresh keeps what the same person already had on screen. */
export function resourceFailed<T>(
  prev: ResourceState<T> | null,
  owner: string,
  url: string,
): ResourceState<T> {
  if (prev && prev.owner === owner) return { ...prev, failedUrl: url };
  return { owner, data: null, loadedUrl: null, loadedDays: null, failedUrl: url };
}

/** What may be shown for `owner` and `url`. Data of another owner is never let through. */
export function viewResource<T>(
  state: ResourceState<T> | null,
  owner: string,
  url: string,
): ResourceView<T> {
  const own = state && state.owner === owner ? state : null;
  const current = own?.loadedUrl === url;
  const failed = own?.failedUrl === url && !current;
  const data = own && !failed ? own.data : null;
  return {
    data,
    dataDays: own?.loadedDays ?? null,
    loading: data == null && !failed,
    failed,
    stale: data != null && !current,
  };
}

export interface ScopedResourceOptions<T> {
  /** User URI the request is about, or any fixed string for data about everyone. */
  owner: string;
  url: string;
  days?: number | null;
  /** That of the app when omitted. */
  refreshTick?: number;
  /** Reuse fresh cached data on mount / Activity reactivation when not invalidated or forced. */
  staleTimeMs?: number;
  /** Set to false to hold requests back; data already loaded stays available. */
  enabled?: boolean;
  isValid: Validator<T>;
}

/**
 * Loads JSON for one person. Switching person or period aborts the running request; background
 * refreshes (`refreshTick`) swap the data in place without going back to a loading state. What was
 * loaded before, here or on another page, is shown right away and then refreshed the same way.
 * When React `<Activity>` re-runs effects on tab reactivation without a `refreshTick` change or
 * cache invalidation, fresh cached data (`DEFAULT_STALE_TIME_MS`) is preserved without refetching.
 */
export function useScopedResource<T>({
  owner,
  url,
  days = null,
  refreshTick,
  staleTimeMs,
  enabled = true,
  isValid,
}: ScopedResourceOptions<T>): ResourceView<T> & { retry: () => void } {
  const effectiveRefreshTick = useRefreshTickOr(refreshTick);
  const [state, setState] = useState<ResourceState<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** What was answered last, and when it was asked. */
  const answered = useRef<{ url: string; refreshTick: number; attempt: number } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const last = answered.current?.url === url ? answered.current : null;
    // Another tick or attempt means that what is known is out of date. Without one, only a page that
    // was hidden and is shown again comes here with the same address.
    const isForced =
      last !== null && (last.refreshTick !== effectiveRefreshTick || last.attempt !== attempt);
    const maxAgeMs = isForced ? 0 : (staleTimeMs ?? (last === null ? 0 : DEFAULT_STALE_TIME_MS));

    const controller = new AbortController();
    loadResource(url, isValid, controller.signal, { staleTimeMs: maxAgeMs })
      .then((json) => {
        if (controller.signal.aborted) return;
        answered.current = { url, refreshTick: effectiveRefreshTick, attempt };
        setState((prev) => {
          const isKnown =
            prev?.owner === owner &&
            prev.data === json &&
            prev.loadedUrl === url &&
            prev.loadedDays === days &&
            prev.failedUrl === null;
          return isKnown ? prev : resourceLoaded(owner, url, days, json);
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState((prev) => resourceFailed(prev, owner, url));
      });

    return () => controller.abort();
  }, [owner, url, days, enabled, isValid, effectiveRefreshTick, attempt, staleTimeMs]);

  const retry = useCallback(() => {
    setState((prev) => (prev ? { ...prev, failedUrl: null } : prev));
    setAttempt((n) => n + 1);
  }, []);

  const isCurrent = state?.owner === owner && state.loadedUrl === url;
  const cached = isCurrent ? null : cachedResource(url, isValid);
  return useMemo(() => {
    const shown = cached === null ? state : resourceLoaded(owner, url, days, cached);
    return { ...viewResource(shown, owner, url), retry };
  }, [cached, state, owner, url, days, retry]);
}
