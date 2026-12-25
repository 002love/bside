import { useEffect, useMemo, useState } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { playedAtOf, type PlayedAt } from '@/components/library/LibraryOrder';
import { contextsUrl, isContextList } from '@/lib/pageRequests';
import { cachedResource, loadResource } from '@/lib/resourceCache';
import type { ContextSummary } from '@/types/api';

const NOTHING: ContextSummary[] = [];

/**
 * When this account last played from its playlists, albums and artists, `null` until it is known.
 * Asked once for every visit and not again while the page is open: whatever one plays would
 * otherwise move to the front, away from under the pointer.
 */
export function usePlayedAt(): PlayedAt | null {
  const { selfUri } = useLibraryNav();
  const url = selfUri === null ? null : contextsUrl(selfUri, null);
  const [answer, setAnswer] = useState<{ url: string; contexts: ContextSummary[] } | null>(null);

  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    loadResource(url, isContextList, controller.signal)
      .catch(() => cachedResource(url, isContextList) ?? NOTHING)
      .then((contexts) => {
        if (!controller.signal.aborted) setAnswer({ url, contexts });
      });
    return () => controller.abort();
  }, [url]);

  const contexts =
    url === null
      ? NOTHING
      : answer?.url === url
        ? answer.contexts
        : cachedResource(url, isContextList);
  return useMemo(() => contexts && playedAtOf(contexts, selfUri), [contexts, selfUri]);
}
