import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { FriendConnections } from '@/components/friend/FriendConnections';
import { FriendListening, RecentPlays, TopTracks } from '@/components/friend/FriendListening';
import { FriendPlaylists, PublicPlaylists } from '@/components/friend/FriendPlaylists';
import { FriendTop } from '@/components/friend/FriendTop';
import { resolveHeroTrack, sameUser, type FriendPerson } from '@/components/friend/people';
import { useScopedResource } from '@/components/friend/useScopedResource';
import type { SocialSubTab } from '@/components/SocialConnectionsSection';
import { ProfileTaste } from './ProfileTaste';
import { ProfileArtists } from './ProfileArtists';
import { PublicConnections } from './PublicConnections';
import { EmptyNote, LoadError, SkeletonCovers, SkeletonRows } from './parts';
import { PROFILE_TABS } from '@/components/shell/sections';
import type { ProfileTab } from '@/hooks/useAppRouter';
import type { AccentPalette } from '@/lib/extractColor';
import {
  buildApiUrl,
  contextsUrl,
  isArrayOf,
  isContextList,
  isOverview,
  overviewUrl,
} from '@/lib/pageRequests';
import type { AvatarMap, ProfileEvent } from '@/types/api';

const ListeningStats = lazy(() =>
  import('@/components/tabs/OverviewTab').then((m) => ({ default: m.ListeningStats })),
);
const isEventList = isArrayOf<ProfileEvent>;

export interface FriendPageProps {
  person: FriendPerson;
  /** You, when we know who that is. */
  self: FriendPerson | null;
  tab: ProfileTab;
  onTabChange: (tab: ProfileTab) => void;
  /** Colors of what is playing, or of the avatar. */
  personPalette: AccentPalette;
  heroPalette: AccentPalette;
  days: number | null;
  timeControl?: ReactNode;
  refreshTick: number;
  avatarMap: AvatarMap;
  onAllMatches?: () => void;
  onOpenTaste?: (uri: string) => void;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenHistory?: (userUri: string) => void;
}

export const FriendPage = memo(function FriendPage({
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
  onAllMatches,
  onOpenTaste,
  onSelectPlaylist,
  onOpenHistory,
}: FriendPageProps) {
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const [requestedSubTab, setRequestedSubTab] = useState<{
    tab: SocialSubTab;
    seq: number;
  } | null>(null);

  const { uri } = person;
  const onlyThem = useMemo(() => [uri], [uri]);
  const scope = { owner: uri, days, refreshTick };
  const overview = useScopedResource({
    ...scope,
    url: overviewUrl(uri, days),
    enabled: tab === 'overview' || tab === 'listening' || !person.live,
    isValid: isOverview,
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
  const tabs = PROFILE_TABS.filter(({ value }) => {
    if (person.isSelf) return true;
    if (value === 'taste') return hasListening || (!person.publicOnly && !!self) || tab === value;
    return value !== 'listening' || hasListening || tab === value;
  });

  const hasOverview = !!(
    stats?.top_artists.length ||
    person.profile?.public_playlists.length ||
    person.profile?.recently_played_artists.length ||
    overview.data?.recent_listens.some((listen) => sameUser(listen.user_uri, uri))
  );

  const handleTabChange = (next: ProfileTab) => {
    // Otherwise coming back to Connections would reopen the list the hero once asked for.
    setRequestedSubTab(null);
    onTabChange(next);
  };

  const scrollRafRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    },
    [],
  );

  const handleOpenConnections = useCallback(
    (subTab: SocialSubTab) => {
      setRequestedSubTab((prev) => ({ tab: subTab, seq: (prev?.seq ?? 0) + 1 }));
      onTabChange('connections');
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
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
        className="mt-5 flex flex-wrap items-center justify-between gap-x-5 border-b border-white/10"
      >
        <nav aria-label={`What to show about ${person.name}`} className="flex min-w-0 items-center gap-[clamp(10px,2.7cqw,26px)] overflow-x-auto [scrollbar-width:none] @max-[540px]/page:w-full @max-[540px]/page:justify-between">
          {tabs.map(
            ({ value, label }) => (
              <button
                type="button"
                key={value}
                onClick={() => handleTabChange(value)}
                aria-current={tab === value ? 'page' : undefined}
                style={{ borderColor: tab === value ? personPalette.accent : 'transparent' }}
                className="shrink-0 cursor-pointer border-b-2 py-3.5 text-[clamp(12px,3.35cqw,14px)] font-medium text-[var(--ink-secondary)] hover:text-white aria-[current=page]:text-white"
              >
                {label}
              </button>
            ),
          )}
        </nav>
        {timeControl && (tab === 'listening' || tab === 'taste' || (tab === 'connections' && !person.publicOnly)) && (
          <div className="ml-auto">{timeControl}</div>
        )}
      </div>

      <div className="space-y-8 pt-6">
        {tab === 'overview' && (
          <>
            {!person.isSelf && <PublicPlaylists person={person} onSelectPlaylist={onSelectPlaylist} />}
            <ProfileArtists person={person} stats={stats} days={overview.dataDays} />
            <div className={person.isSelf && stats?.top_tracks_detailed?.length
              ? 'grid gap-x-12 gap-y-8 @min-[850px]/page:grid-cols-2'
              : undefined}
            >
              {person.isSelf && !!stats?.top_tracks_detailed?.length && (
                <TopTracks tracks={stats.top_tracks_detailed} accentColor={personPalette.accent} />
              )}
              <RecentPlays
                person={person}
                overview={overview}
                liveColor={heroPalette.accent}
                onOpenFriend={onOpenFriend}
                onSelectPlaylist={onSelectPlaylist}
                onOpenHistory={onOpenHistory}
                limit={5}
              />
            </div>
            {person.isSelf && <PublicPlaylists person={person} onSelectPlaylist={onSelectPlaylist} />}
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
        {tab === 'taste' && (
          <ProfileTaste
            person={person}
            self={self}
            days={days}
            refreshTick={refreshTick}
            avatarMap={avatarMap}
            accent={personPalette.accent}
            onOpenTaste={onOpenTaste ?? onOpenFriend}
            onAllMatches={onAllMatches}
          />
        )}
        {tab === 'listening' && person.isSelf && (
          <Suspense fallback={<SkeletonRows count={5} />}>
            <ListeningStats
              overview={overview}
              selectedUsers={onlyThem}
              days={days}
              refreshTick={refreshTick}
              avatarMap={avatarMap}
              onSelectPlaylist={onSelectPlaylist}
              onOpenFriend={onOpenFriend}
              personal
            />
          </Suspense>
        )}
        {tab === 'listening' && !person.isSelf && (
          <FriendListening
            person={person}
            overview={overview}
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
});
