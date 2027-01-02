import { useCallback, useEffect, useRef, useState } from 'react';
import { useLibraryRefreshTick } from '@/components/library/libraryContexts';
import { appendHistoryPage, mergeHistoryRefresh } from '@/lib/historyPages';
import { HISTORY_PAGE_SIZE, historyUrl, isHistoryPage } from '@/lib/pageRequests';
import {
  cachedResource,
  DEFAULT_STALE_TIME_MS,
  fetchResource,
  isResourceFresh,
  loadResource,
} from '@/lib/resourceCache';
import type { ListenRecord, PaginatedHistoryResponse } from '@/types/api';

interface OwnHistory {
  items: ListenRecord[];
  hasMore: boolean;
  /** The first page is on its way, and there is nothing to show yet. */
  isLoading: boolean;
  hasFailed: boolean;
  /** Asking for more did not work. Only `loadMore` tries again. */
  hasMoreFailed: boolean;
}

interface Pages extends OwnHistory {
  seen: Set<number>;
  offset: number;
  total: number;
  firstPageTotal: number;
}

function startWith(page: PaginatedHistoryResponse | null): Pages {
  const items = page?.items ?? [];
  return {
    items,
    seen: new Set(items.map((item) => item.id)),
    offset: 0,
    total: page?.total ?? 0,
    firstPageTotal: page?.total ?? 0,
    hasMore: page?.has_more ?? false,
    isLoading: page === null,
    hasFailed: false,
    hasMoreFailed: false,
  };
}

/** What one account played, the latest first. Give the component a `key` for every account. */
export function useOwnHistory(selfUri: string): OwnHistory & { loadMore: () => void } {
  const refreshTick = useLibraryRefreshTick();
  const firstUrl = historyUrl(selfUri, null);
  const [pages, setPages] = useState(() => startWith(cachedResource(firstUrl, isHistoryPage)));
  // Both requests build on what the other one has brought, also before React shows it.
  const latest = useRef(pages);
  const pending = useRef<AbortController | null>(null);
  // None yet when the panel opens, so it also asks for what was played while it was closed.
  const lastRefresh = useRef<number | null>(null);

  const change = useCallback((next: Partial<Pages>) => {
    latest.current = { ...latest.current, ...next };
    setPages(latest.current);
  }, []);

  useEffect(() => {
    const force = lastRefresh.current !== refreshTick;
    if (!force && !latest.current.isLoading && isResourceFresh(firstUrl)) return;
    const controller = new AbortController();
    loadResource(firstUrl, isHistoryPage, controller.signal, {
      staleTimeMs: force ? 0 : DEFAULT_STALE_TIME_MS,
    })
      .then((page) => {
        if (controller.signal.aborted) return;
        lastRefresh.current = refreshTick;
        const before = latest.current;
        const next = mergeHistoryRefresh(before, page);
        // The page that is on its way was counted from where the list no longer begins.
        if (next.offset === 0 && (before.offset > 0 || page.total !== before.firstPageTotal)) {
          pending.current?.abort();
        }
        change({ ...next, firstPageTotal: page.total, isLoading: false, hasFailed: false });
      })
      .catch(() => {
        if (controller.signal.aborted || !latest.current.isLoading) return;
        change({ isLoading: false, hasFailed: true });
      });
    return () => controller.abort();
  }, [firstUrl, refreshTick, change]);

  useEffect(() => () => pending.current?.abort(), []);

  const loadMore = useCallback(async () => {
    const { isLoading, hasMore, offset } = latest.current;
    if (isLoading || !hasMore || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    try {
      const url = historyUrl(selfUri, null, { offset: offset + HISTORY_PAGE_SIZE });
      const page = await fetchResource(url, isHistoryPage, controller.signal);
      if (controller.signal.aborted) return;
      const { items, seen } = latest.current;
      change({
        items: appendHistoryPage(items, page.items, seen),
        offset: page.offset,
        total: page.total,
        hasMore: page.has_more,
        hasMoreFailed: false,
      });
    } catch {
      if (!controller.signal.aborted) change({ hasMoreFailed: true });
    } finally {
      pending.current = null;
    }
  }, [selfUri, change]);

  const { items, hasMore, isLoading, hasFailed, hasMoreFailed } = pages;
  return {
    items,
    hasMore,
    isLoading,
    hasFailed,
    hasMoreFailed,
    loadMore: useCallback(() => void loadMore(), [loadMore]),
  };
}
