import { useCallback, useRef, useState, type ReactNode } from 'react';
import { FriendConnections } from '@/components/friend/FriendConnections';
import { FriendHero } from '@/components/friend/FriendHero';
import { FriendListening } from '@/components/friend/FriendListening';
import { FriendPlaylists } from '@/components/friend/FriendPlaylists';
import { resolveHeroTrack, type FriendPerson } from '@/components/friend/people';
import {
  buildApiUrl,
  isArrayOf,
  useScopedResource,
} from '@/components/friend/useScopedResource';
import type { SocialSubTab } from '@/components/SocialConnectionsSection';
import { SegmentedControl } from '@/components/ui/segmented';
import { useCoverAccent, type AccentPalette } from '@/lib/extractColor';
import type {
  AvatarMap,
  ContextSummary,
  OverlapReport,
  OverviewResponse,
  ProfileEvent,
} from '@/types/api';

export type FriendTab = 'listening' | 'playlists' | 'connections';

const TABS: { value: FriendTab; label: string }[] = [
  { value: 'listening', label: 'Listening' },
  { value: 'playlists', label: 'Playlists' },
  { value: 'connections', label: 'Connections' },
];

const isContextList = isArrayOf<ContextSummary>;
const isEventList = isArrayOf<ProfileEvent>;

function isOverview(value: unknown): value is OverviewResponse {
  const data = value as OverviewResponse | null;
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof data.stats?.total_plays === 'number' &&
    Array.isArray(data.recent_listens) &&
    Array.isArray(data.friends_summary)
  );
}

function isOverlapReport(value: unknown): value is OverlapReport {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as OverlapReport).friend_pairs)
  );
}

export interface FriendPageProps {
  person: FriendPerson;
  /** You, when we know who that is. */
  self: FriendPerson | null;
  tab: FriendTab;
  onTabChange: (tab: FriendTab) => void;
  /** Colors of what is playing (or of the avatar), shared with the glow behind the page. */
  heroPalette: AccentPalette;
  days: number | null;
  timeControl?: ReactNode;
  refreshTick: number;
  avatarMap: AvatarMap;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenHistory?: (userUri: string) => void;
}

export function FriendPage({
  person,
  self,
  tab,
  onTabChange,
  heroPalette,
  days,
  timeControl,
  refreshTick,
  avatarMap,
  onOpenFriend,
  onSelectPlaylist,
  onOpenHistory,
}: FriendPageProps) {
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const [requestedSubTab, setRequestedSubTab] = useState<{
    tab: SocialSubTab;
    seq: number;
  } | null>(null);
  // The page keeps the person's own color; only the hero follows the current track.
  const personPalette = useCoverAccent(person.imageUrl, person.uri, person.color);

  const { uri } = person;
  const scope = { owner: uri, days, refreshTick };
  const overview = useScopedResource({
    ...scope,
    url: buildApiUrl('/api/overview', { users: uri, days }),
    // The hero falls back to it for "last played" when the live feed has nothing on them.
    enabled: tab === 'listening' || !person.live,
    isValid: isOverview,
  });
  const showMatch = self != null && !person.isSelf;
  const overlap = useScopedResource({
    ...scope,
    url: buildApiUrl('/api/overlap', { users: `${self?.uri ?? ''},${uri}`, days }),
    enabled: tab === 'listening' && showMatch,
    isValid: isOverlapReport,
  });
  const contexts = useScopedResource({
    ...scope,
    url: buildApiUrl('/api/contexts', { users: uri, days }),
    enabled: tab === 'playlists',
    isValid: isContextList,
  });
  const changes = useScopedResource({
    ...scope,
    url: buildApiUrl('/api/changes', { users: uri, days, limit: 100 }),
    enabled: tab === 'connections',
    isValid: isEventList,
  });

  const handleTabChange = (next: FriendTab) => {
    // Otherwise coming back to Connections would reopen the list the hero once asked for.
    setRequestedSubTab(null);
    onTabChange(next);
  };

  const handleOpenConnections = useCallback(
    (subTab: SocialSubTab) => {
      setRequestedSubTab((prev) => ({ tab: subTab, seq: (prev?.seq ?? 0) + 1 }));
      onTabChange('connections');
      window.requestAnimationFrame(() => {
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        tabBarRef.current?.scrollIntoView({
          behavior: reduceMotion ? 'auto' : 'smooth',
          block: 'start',
        });
      });
    },
    [onTabChange],
  );

  return (
    <div className="w-full">
      <FriendHero
        person={person}
        track={resolveHeroTrack(person, overview.data)}
        loadingTrack={overview.loading}
        palette={heroPalette}
        onOpenConnections={handleOpenConnections}
        onOpenFriend={onOpenFriend}
        onSelectPlaylist={onSelectPlaylist}
      />

      <div
        ref={tabBarRef}
        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-white/[0.07] px-6 py-4 lg:px-8"
      >
        <SegmentedControl
          aria-label={`What to show about ${person.name}`}
          value={tab}
          options={TABS}
          onChange={handleTabChange}
          className="max-sm:w-full [&_button]:px-2 sm:[&_button]:px-4 [&_button]:text-[13px] max-sm:[&_button]:h-10"
        />
        {timeControl}
      </div>

      <div className="px-6 pt-3 pb-12 lg:px-8">
        {tab === 'listening' && (
          <FriendListening
            person={person}
            overview={overview}
            match={showMatch ? { self, overlap } : null}
            accentColor={personPalette.accent}
            liveColor={heroPalette.accent}
            onOpenFriend={onOpenFriend}
            onSelectPlaylist={onSelectPlaylist}
            onOpenHistory={onOpenHistory}
          />
        )}
        {tab === 'playlists' && (
          <FriendPlaylists
            person={person}
            contexts={contexts}
            onSelectPlaylist={onSelectPlaylist}
          />
        )}
        {tab === 'connections' && (
          <FriendConnections
            person={person}
            days={days}
            refreshTick={refreshTick}
            avatarMap={avatarMap}
            requestedSubTab={requestedSubTab}
            changes={changes}
            onOpenFriend={onOpenFriend}
          />
        )}
      </div>
    </div>
  );
}
