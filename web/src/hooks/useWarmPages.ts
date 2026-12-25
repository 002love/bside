import { useEffect, useRef } from 'react';
import { buildPeople } from '@/components/friend/people';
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
  overlapUrl,
  overviewUrl,
  playlistTracksUrl,
  PROFILES_URL,
} from '@/lib/pageRequests';
import { DEFAULT_STALE_TIME_MS, prefetchResource } from '@/lib/resourceCache';
import type { AvatarMap, LiveSnapshot } from '@/types/api';

/** Lets the page that is open load first. */
const START_DELAY_MS = 500;

export interface WarmPagesInput {
  days: number | null;
  selfUri: string | null;
  avatarMap: AvatarMap;
  snapshot: LiveSnapshot | null;
}

/** Loads what each page opens with, one request at a time, until `isActive` says to stop. */
export async function warmPages(input: WarmPagesInput, isActive: () => boolean): Promise<void> {
  const { days, selfUri, avatarMap, snapshot } = input;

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
    async () => {
      const contexts = await prefetchResource(
        contextsUrl(null, days),
        isContextList,
        DEFAULT_STALE_TIME_MS,
      );
      if (isPhone || !contexts || contexts.length === 0) return;
      // Playlists prioritizes the live context with the most active listeners, then play count.
      const liveCounts = new Map<string, number>();
      for (const friend of snapshot?.friends ?? []) {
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
    },
    () => prefetchResource(historyUrl(null, days), isHistoryPage, DEFAULT_STALE_TIME_MS),
    async () => {
      const profiles = await prefetchResource(PROFILES_URL, isProfileList, DEFAULT_STALE_TIME_MS);
      const person = buildPeople({ profiles: profiles ?? [], avatarMap, snapshot, selfUri })[0];
      if (!person) return;
      await prefetchResource(overviewUrl(person.uri, days), isOverview, DEFAULT_STALE_TIME_MS);
      if (selfUri && !person.isSelf) {
        await prefetchResource(
          overlapUrl(`${selfUri},${person.uri}`, days),
          isOverlapReport,
          DEFAULT_STALE_TIME_MS,
        );
      }
    },
    () => prefetchResource(statsOverviewUrl, isOverview, DEFAULT_STALE_TIME_MS),
    () => prefetchResource(compactOverlapUrl, isOverlapReport, DEFAULT_STALE_TIME_MS),
  ];
  for (const step of steps) {
    if (!isActive()) return;
    await step();
  }
}

/**
 * Once the live feed is in, quietly loads the other pages, so the first visit to each is as quick
 * as coming back to it.
 */
export function useWarmPages(input: WarmPagesInput): void {
  const latestRef = useRef(input);
  useEffect(() => {
    latestRef.current = input;
  });

  const ready = input.snapshot !== null;
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const id = window.setTimeout(() => {
      void warmPages(latestRef.current, () => active);
    }, START_DELAY_MS);
    return () => {
      active = false;
      window.clearTimeout(id);
    };
  }, [ready]);
}
