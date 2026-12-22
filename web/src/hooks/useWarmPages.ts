import { useEffect, useRef } from 'react';
import { buildPeople } from '@/components/friend/people';
import {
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
import { prefetchResource } from '@/lib/resourceCache';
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

  const steps: (() => Promise<unknown>)[] = [
    async () => {
      const contexts = await prefetchResource(contextsUrl(null, days), isContextList);
      // Playlists opens on the first one someone is playing from, or else on the most played.
      const live = new Set(
        snapshot?.friends.filter((f) => f.playing).map(canonicalLiveContextUri),
      );
      const first = contexts?.find((c) => live.has(c.context_uri)) ?? contexts?.[0] ?? null;
      const tracksUrl = playlistTracksUrl(first, null, null, days);
      if (tracksUrl) await prefetchResource(tracksUrl, isTrackList);
    },
    () => prefetchResource(historyUrl(null, days), isHistoryPage),
    async () => {
      const profiles = await prefetchResource(PROFILES_URL, isProfileList);
      const person = buildPeople({ profiles: profiles ?? [], avatarMap, snapshot, selfUri })[0];
      if (!person) return;
      await prefetchResource(overviewUrl(person.uri, days), isOverview);
      if (selfUri && !person.isSelf) {
        await prefetchResource(overlapUrl(`${selfUri},${person.uri}`, days), isOverlapReport);
      }
    },
    () => prefetchResource(overviewUrl(selfUri, days), isOverview),
    // Stats compares the period with the one before it.
    async () => days != null && prefetchResource(overviewUrl(selfUri, days * 2), isOverview),
    () => prefetchResource(overlapUrl(null, days), isOverlapReport),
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
