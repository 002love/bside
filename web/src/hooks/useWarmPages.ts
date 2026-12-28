import { useEffect, useRef } from 'react';
import { isLibrary, LIBRARY_URL } from '@/lib/libraryApi';
import {
  buildApiUrl,
  canonicalLiveContextUri,
  contextsUrl,
  historyUrl,
  isContextList,
  isHistoryPage,
  isOverlapReport,
  isOverview,
  isProfileList,
  isTrackList,
  playlistTracksUrl,
  PROFILES_URL,
} from '@/lib/pageRequests';
import { DEFAULT_STALE_TIME_MS, prefetchResource } from '@/lib/resourceCache';
import type { FriendSummary, LiveSnapshot } from '@/types/api';

/** Lets HomePage's initial render and cover art finish before background warming begins. */
export const WARM_START_DELAY_MS = 2000;
/** Upper bound for requestIdleCallback once the initial delay has passed. */
export const WARM_IDLE_TIMEOUT_MS = 2500;

export interface WarmPagesInput {
  days: number | null;
  selfUri: string | null;
  snapshot: LiveSnapshot | null;
  /** Friend summaries from /api/friends once loaded; null/undefined while unknown. */
  summaries?: readonly FriendSummary[] | null;
}

/** Loads what each page opens with, one request at a time, until `isActive` says to stop. */
export async function warmPages(input: WarmPagesInput, isActive: () => boolean): Promise<void> {
  const { days, selfUri, snapshot, summaries } = input;

  if (snapshot?.status === 'unauthenticated' || snapshot?.status === 'connecting') {
    return;
  }

  const liveFriends = snapshot?.friends ?? [];
  const otherLiveFriends = liveFriends.filter((f) => !f.is_self && f.user_uri !== selfUri);
  const otherSummaries = (summaries ?? []).filter((f) => !f.is_self && f.user_uri !== selfUri);
  const hasOtherFriends = otherLiveFriends.length > 0 || otherSummaries.length > 0;

  let historyEmpty =
    summaries != null
      ? summaries.every((f) => f.total_plays <= 0)
      : liveFriends.length === 0;

  const compactOverlapUrl = buildApiUrl('/api/overlap', {
    users: null,
    days,
    compact: 1,
    shared_limit: 400,
  });
  const statsOverviewUrl = buildApiUrl('/api/overview', {
    users: selfUri,
    days,
    include_friends: selfUri ? 0 : null,
  });
  const isPhone =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 767px)').matches;

  const steps: (() => Promise<unknown>)[] = [
    () => prefetchResource(LIBRARY_URL, isLibrary, DEFAULT_STALE_TIME_MS),
  ];

  if (!historyEmpty) {
    steps.push(async () => {
      const contexts = await prefetchResource(
        contextsUrl(null, days),
        isContextList,
        DEFAULT_STALE_TIME_MS,
      );
      if (isPhone || !contexts || contexts.length === 0) return;
      // Playlists prioritizes the live context with the most active listeners, then play count.
      const liveCounts = new Map<string, number>();
      for (const friend of liveFriends) {
        if (!friend.playing) continue;
        const uri = canonicalLiveContextUri(friend);
        if (!uri) continue;
        liveCounts.set(uri, (liveCounts.get(uri) ?? 0) + 1);
      }
      let first = contexts[0];
      let bestLiveCount = liveCounts.get(first.context_uri) ?? 0;
      for (let i = 1; i < contexts.length; i += 1) {
        const count = liveCounts.get(contexts[i].context_uri) ?? 0;
        if (count > bestLiveCount) {
          bestLiveCount = count;
          first = contexts[i];
        }
      }
      const tracksUrl = playlistTracksUrl(first, null, null, days);
      if (tracksUrl) await prefetchResource(tracksUrl, isTrackList, DEFAULT_STALE_TIME_MS);
    });

    steps.push(async () => {
      const history = await prefetchResource(
        historyUrl(null, days),
        isHistoryPage,
        DEFAULT_STALE_TIME_MS,
      );
      if (history && history.total === 0 && history.items.length === 0) {
        historyEmpty = true;
      }
    });
  }

  if (hasOtherFriends) {
    steps.push(() => prefetchResource(PROFILES_URL, isProfileList, DEFAULT_STALE_TIME_MS));
  }

  steps.push(async () => {
    if (historyEmpty) return;
    await prefetchResource(statsOverviewUrl, isOverview, DEFAULT_STALE_TIME_MS);
  });

  // Heavy overlap computation is only useful when there are friends and non-empty listening history.
  if (hasOtherFriends) {
    steps.push(async () => {
      if (historyEmpty) return;
      await prefetchResource(compactOverlapUrl, isOverlapReport, DEFAULT_STALE_TIME_MS);
    });
  }

  for (const step of steps) {
    if (!isActive()) return;
    await step();
  }
}

/**
 * Once the live feed is in and the browser is idle, quietly loads the other pages so the first
 * visit to each is as quick as coming back to it, without competing with initial render or covers.
 */
export function useWarmPages(input: WarmPagesInput): void {
  const latestRef = useRef(input);
  useEffect(() => {
    latestRef.current = input;
  });

  const ready =
    input.snapshot !== null &&
    input.snapshot.status !== 'connecting' &&
    input.snapshot.status !== 'unauthenticated';

  useEffect(() => {
    if (!ready) return;
    let active = true;
    let idleId: number | undefined;
    const run = () => {
      if (!active) return;
      void warmPages(latestRef.current, () => active);
    };
    const timerId = window.setTimeout(() => {
      if (!active) return;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(run, { timeout: WARM_IDLE_TIMEOUT_MS });
      } else {
        run();
      }
    }, WARM_START_DELAY_MS);
    return () => {
      active = false;
      window.clearTimeout(timerId);
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
    };
  }, [ready]);
}
