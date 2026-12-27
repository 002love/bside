import { useCallback, useRef, useState, type ReactNode } from 'react';
import { FriendConnections } from '@/components/friend/FriendConnections';
import { FriendListening, RecentPlays } from '@/components/friend/FriendListening';
import { FriendPlaylists, PublicPlaylists } from '@/components/friend/FriendPlaylists';
import { FriendTop } from '@/components/friend/FriendTop';
import { resolveHeroTrack, sameUser, type FriendPerson } from '@/components/friend/people';
import { useScopedResource } from '@/components/friend/useScopedResource';
import type { SocialSubTab } from '@/components/SocialConnectionsSection';
import { ProfileArtists } from './ProfileArtists';
import { PublicConnections } from './PublicConnections';
import { EmptyNote, LoadError, SkeletonCovers } from './parts';
import type { AccentPalette } from '@/lib/extractColor';
import {
  buildApiUrl,
  contextsUrl,
  isArrayOf,
  isContextList,
  isOverlapReport,
  isOverview,
  overlapUrl,
  overviewUrl,
} from '@/lib/pageRequests';
import type { AvatarMap, ProfileEvent } from '@/types/api';

export type FriendTab = 'overview' | 'listening' | 'connections';

const TABS: { value: FriendTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'listening', label: 'Listening' },
  { value: 'connections', label: 'Connections' },
];

const isEventList = isArrayOf<ProfileEvent>;

export interface FriendPageProps {
  person: FriendPerson;
  /** You, when we know who that is. */
  self: FriendPerson | null;
  tab: FriendTab;
  onTabChange: (tab: FriendTab) => void;
  /** Colors of what is playing, or of the avatar. */
  personPalette: AccentPalette;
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
  personPalette,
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

  const { uri } = person;
  const scope = { owner: uri, days, refreshTick };
  const overview = useScopedResource({
    ...scope,
    url: overviewUrl(uri, days),
    enabled: tab !== 'connections' || !person.live,
    isValid: isOverview,
  });
  const showMatch = self != null && !person.isSelf;
  const overlap = useScopedResource({
    ...scope,
    url: overlapUrl(`${self?.uri ?? ''},${uri}`, days),
    enabled: tab === 'listening' && showMatch,
    isValid: isOverlapReport,
  });
  const contexts = useScopedResource({
    ...scope,
    url: contextsUrl(uri, days),
    enabled: tab === 'listening',
    isValid: isContextList,
  });
  const changes = useScopedResource({
    ...scope,
    url: buildApiUrl('/api/changes', { users: uri, days, limit: 100 }),
    enabled: tab === 'connections' && !person.publicOnly,
    isValid: isEventList,
  });

  const summary = overview.data?.friends_summary.find((f) => sameUser(f.user_uri, uri));
  const stats = summary && overview.data?.stats;
  const hasListening = !!(summary?.total_plays || person.live || stats?.total_plays);
  const hasOverview = !!(
    stats?.top_artists.length ||
    person.profile?.public_playlists.length ||
    person.profile?.recently_played_artists.length ||
    overview.data?.recent_listens.some((listen) => sameUser(listen.user_uri, uri))
  );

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
    <>
      <FriendTop
        person={person}
        track={resolveHeroTrack(person, overview.data)}
        palette={heroPalette}
        onOpenConnections={handleOpenConnections}
        onOpenFriend={onOpenFriend}
        onSelectPlaylist={onSelectPlaylist}
      />

      <div
        ref={tabBarRef}
        className="mt-5 flex flex-wrap items-center justify-between gap-x-6 border-b border-white/10"
      >
        <nav aria-label={`What to show about ${person.name}`} className="flex gap-5">
          {TABS.filter(({ value }) => value !== 'listening' || hasListening || tab === value).map(
            ({ value, label }) => (
              <button
                type="button"
                key={value}
                onClick={() => handleTabChange(value)}
                aria-current={tab === value ? 'page' : undefined}
                style={{ borderColor: tab === value ? personPalette.accent : 'transparent' }}
                className="cursor-pointer border-b-2 py-3.5 text-[14px] font-medium text-[var(--ink-secondary)] hover:text-white aria-[current=page]:text-white"
              >
                {label}
              </button>
            ),
          )}
        </nav>
        {(tab === 'listening' || (tab === 'connections' && !person.publicOnly)) && timeControl}
      </div>

      <div className="space-y-8 pt-6">
        {tab === 'overview' && (
          <>
            <PublicPlaylists person={person} onSelectPlaylist={onSelectPlaylist} />
            <ProfileArtists person={person} stats={stats} days={overview.dataDays} />
            <RecentPlays
              person={person}
              overview={overview}
              liveColor={heroPalette.accent}
              onOpenFriend={onOpenFriend}
              onSelectPlaylist={onSelectPlaylist}
              onOpenHistory={onOpenHistory}
              limit={5}
            />
            {!hasOverview &&
              (overview.loading ? (
                <SkeletonCovers count={5} />
              ) : overview.failed ? (
                <LoadError what="listening history" onRetry={overview.retry} />
              ) : (
                person.profile && <EmptyNote>No public music to show.</EmptyNote>
              ))}
          </>
        )}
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
        {tab === 'listening' && (
          <FriendPlaylists
            person={person}
            contexts={contexts}
            onSelectPlaylist={onSelectPlaylist}
          />
        )}
        {tab === 'connections' && person.publicOnly && (
          <PublicConnections
            key={requestedSubTab?.seq}
            uri={uri}
            initial={requestedSubTab?.tab === 'following' ? 'following' : 'followers'}
          />
        )}
        {tab === 'connections' && !person.publicOnly && (
          <FriendConnections
            person={person}
            days={days}
            refreshTick={refreshTick}
            avatarMap={avatarMap}
            requestedSubTab={requestedSubTab}
            changes={changes}
          />
        )}
      </div>
    </>
  );
}
