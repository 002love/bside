import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeftRight,
  ArrowRight,
  ExternalLink,
  Filter,
  Headphones,
  History,
  ListMusic,
  Network,
  Sparkles,
} from 'lucide-react';
import {
  AmbientArtGlow,
  EASE_SMOOTH_OUT,
  MOTION_DURATION,
  SPRING_SNAPPY,
  StaggerItem,
} from '@/components/ui/motion';
import { EmptyState } from '@/components/EmptyState';
import { InfoTooltip } from '@/components/InfoTooltip';
import { ListenAlongButton } from '@/components/PlaybackActions';
import { PlaylistCover } from '@/components/PlaylistCover';
import { RollingNumber } from '@/components/RollingNumber';
import {
  SocialConnectionsSection,
  type SocialSubTab,
} from '@/components/SocialConnectionsSection';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { useListenAlongContext } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import { cn, formatRelativeTime, matchesSelectedUsers, spotifyUriToUrl } from '@/lib/utils';
import {
  buildUsersParam,
  type AvatarMap,
  type CircleConnection,
  type ProfileEvent,
  type SocialNetworkSummary,
  type StoredProfile,
} from '@/types/api';

export interface ProfilesTabProps {
  selectedUsers: string[];
  days: number | null;
  refreshTick: number;
  avatarMap: AvatarMap;
  focusedFriendUri?: string | null;
  onSelectFriend?: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
  onFilterByUser?: (userUri: string) => void;
}

function eventNodeColor(eventType: string): string {
  switch (eventType) {
    case 'playlist_added':
      return 'bg-[var(--accent-ember)]';
    case 'playlist_removed':
      return 'bg-[var(--danger)]';
    case 'rename':
      return 'bg-[var(--warning)]';
    case 'followers':
      return 'bg-[var(--accent-blue)]';
    case 'follower_added':
      return 'bg-[var(--accent-sage)]';
    case 'follower_removed':
      return 'bg-[var(--danger)]';
    case 'following_added':
      return 'bg-[var(--accent-blue)]';
    case 'following_removed':
      return 'bg-[var(--warning)]';
    default:
      return 'bg-[var(--ink-muted)]';
  }
}

function formatEventLabel(eventType: string): string {
  switch (eventType) {
    case 'follower_added':
      return 'New follower';
    case 'follower_removed':
      return 'Lost follower';
    case 'following_added':
      return 'Started following';
    case 'following_removed':
      return 'Unfollowed';
    default: {
      const cleaned = eventType.replace(/_/g, ' ').trim();
      if (!cleaned) return 'Update';
      return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
  }
}

interface FriendPortraitButtonProps {
  profile: StoredProfile;
  avatarUrl: string | null;
  active: boolean;
  onSelect: () => void;
}

function FriendPortraitButton({
  profile,
  avatarUrl,
  active,
  onSelect,
}: FriendPortraitButtonProps) {
  const palette = useCoverAccent(avatarUrl, profile.user_uri, profile.color);
  const listenAlong = useListenAlongContext();
  const following = !profile.is_self && listenAlong.isFollowing(profile.user_uri);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'tactile-press group relative flex w-[76px] shrink-0 flex-col items-center gap-2 rounded-[10px] px-1.5 pt-1.5 pb-2.5 text-center transition-colors cursor-pointer',
        !active && 'hover:bg-white/[0.04]',
      )}
      aria-pressed={active}
      title={following ? `${profile.user_name} · Listening along` : profile.user_name}
    >
      <div className="relative flex">
        <UserAvatar
          name={profile.user_name}
          imageUrl={avatarUrl}
          size="lg"
          isSelf={profile.is_self}
          ringColor={
            active || following ? palette.accent : `rgba(${palette.rgb}, 0.55)`
          }
          className={cn(
            'transition-transform duration-200',
            active || following
              ? 'scale-[1.03]'
              : 'opacity-85 group-hover:opacity-100 group-hover:scale-[1.03]',
          )}
        />
        {following && (
          <span
            className="absolute -right-0.5 -bottom-0.5 inline-flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[#09090b] ring-1 ring-white/15"
            style={{ color: palette.accent }}
          >
            <Headphones className="h-2.5 w-2.5" />
          </span>
        )}
      </div>

      <span
        className={cn(
          'w-full truncate text-[12px] font-medium leading-tight transition-colors',
          active ? 'text-white' : 'text-[var(--ink-secondary)] group-hover:text-white',
        )}
      >
        {profile.user_name}
      </span>

      {active && (
        <motion.span
          layoutId="active-friend-tab"
          transition={SPRING_SNAPPY}
          style={{ backgroundColor: palette.accent }}
          className="absolute inset-x-3 bottom-0 h-[2.5px] rounded-full"
        />
      )}
    </button>
  );
}

function ActivityPortraitButton({
  active,
  count,
  onSelect,
}: {
  active: boolean;
  count: number;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      title="Profile activity across your circle"
      className={cn(
        'tactile-press group relative flex w-[76px] shrink-0 flex-col items-center gap-2 rounded-[10px] px-1.5 pt-1.5 pb-2.5 text-center transition-colors cursor-pointer',
        !active && 'hover:bg-white/[0.04]',
      )}
    >
      <div className="relative flex">
        <span
          className={cn(
            'inline-flex h-11 w-11 items-center justify-center rounded-full ring-1 transition-colors duration-200',
            active
              ? 'bg-white text-[#050507] ring-white'
              : 'bg-white/[0.06] text-[var(--ink-secondary)] ring-white/[0.12] group-hover:bg-white/[0.1] group-hover:text-white',
          )}
        >
          <History className="h-[18px] w-[18px]" />
        </span>
        {count > 0 && (
          <span className="absolute -top-1 -right-1.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--accent-ember)] px-1 text-[10px] font-semibold leading-none text-[#050507] tabular-nums ring-2 ring-[#09090b]">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </div>

      <span
        className={cn(
          'w-full truncate text-[12px] font-medium leading-tight transition-colors',
          active ? 'text-white' : 'text-[var(--ink-secondary)] group-hover:text-white',
        )}
      >
        Activity
      </span>

      {active && (
        <motion.span
          layoutId="active-friend-tab"
          transition={SPRING_SNAPPY}
          className="absolute inset-x-3 bottom-0 h-[2.5px] rounded-full bg-white"
        />
      )}
    </button>
  );
}

const HERO_ACTION_CLASS =
  'h-8 rounded-full border-transparent bg-white/[0.08] px-3.5 text-xs font-medium text-white backdrop-blur-none transition-colors hover:border-transparent hover:bg-white/[0.15]';

interface EventsTimelineListProps {
  events: ProfileEvent[];
  avatarMap: AvatarMap;
  onFilterByUser?: (userUri: string) => void;
  emptyMessage: string;
}

function EventsTimelineList({
  events,
  avatarMap,
  onFilterByUser,
  emptyMessage,
}: EventsTimelineListProps) {
  if (events.length === 0) {
    return (
      <p className="py-8 text-sm text-[var(--ink-muted)]">
        {emptyMessage}
      </p>
    );
  }

  return (
    <ol className="relative ml-2 border-l border-white/[0.08] space-y-5">
      {events.map((ev, idx) => {
        const avatarUrl = lookupAvatar(avatarMap, ev.user_uri, ev.user_name);
        return (
          <li key={ev.id} className="relative pl-6">
            <span
              aria-hidden="true"
              className={cn(
                'absolute -left-[4.5px] top-[7px] h-2 w-2 rounded-full ring-[3px] ring-[#09090b]',
                eventNodeColor(ev.event_type),
              )}
            />

            <StaggerItem index={idx}>
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                  <button
                    type="button"
                    onClick={() => onFilterByUser?.(ev.user_uri)}
                    className="tactile-press inline-flex shrink-0 items-center gap-1.5 font-medium text-white transition-colors hover:text-[var(--accent-ember)] cursor-pointer"
                    title={`Filter stats by ${ev.user_name}`}
                  >
                    <UserAvatar
                      name={ev.user_name}
                      imageUrl={avatarUrl}
                      size="xs"
                    />
                    <span>{ev.user_name}</span>
                  </button>

                  <span className="text-xs font-medium text-[var(--ink-muted)]">
                    {formatEventLabel(ev.event_type)}
                  </span>

                  <span className="text-white/20" aria-hidden="true">
                    ·
                  </span>

                  <span className="truncate text-xs text-[var(--ink-secondary)]">
                    {ev.summary}
                  </span>
                </div>

                <time
                  dateTime={ev.detected_at_local}
                  title={ev.detected_at_local}
                  className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums"
                >
                  {formatRelativeTime(ev.detected_at_ms)}
                </time>
              </div>
            </StaggerItem>
          </li>
        );
      })}
    </ol>
  );
}

interface FriendSpotlightStageProps {
  profile: StoredProfile;
  avatarMap: AvatarMap;
  events: ProfileEvent[];
  days: number | null;
  refreshTick: number;
  onSelectPlaylist?: (contextUri: string) => void;
  onFilterByUser?: (userUri: string) => void;
  onSelectFriend?: (userUri: string) => void;
}

function FriendSpotlightStage({
  profile,
  avatarMap,
  events,
  days,
  refreshTick,
  onSelectPlaylist,
  onFilterByUser,
  onSelectFriend,
}: FriendSpotlightStageProps) {
  const avatarUrl =
    profile.image_url ?? lookupAvatar(avatarMap, profile.user_uri, profile.user_name);
  const palette = useCoverAccent(avatarUrl, profile.user_uri, profile.color);
  const profileUrl = spotifyUriToUrl(profile.user_uri);

  const socialSectionRef = useRef<HTMLDivElement | null>(null);
  const [requestedSubTab, setRequestedSubTab] = useState<{
    tab: SocialSubTab;
    seq: number;
  } | null>(null);

  const handleJumpToSocial = useCallback((tab: SocialSubTab) => {
    setRequestedSubTab((prev) => ({ tab, seq: (prev?.seq ?? 0) + 1 }));
    window.requestAnimationFrame(() => {
      socialSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);

  const artistPillVars = {
    '--friend-soft': palette.soft,
    '--friend-border': `rgba(${palette.rgb}, 0.38)`,
  } as CSSProperties;

  return (
    <motion.div
      key={profile.user_uri}
      initial={{ opacity: 0, y: 8 }}
      animate={{
        opacity: 1,
        y: 0,
        transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
      }}
      exit={{
        opacity: 0,
        y: 0,
        transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
      }}
      className="w-full"
    >
      {/* Profile hero — shares the header glow painted by ProfilesTab */}
      <section className="relative w-full border-b border-white/[0.07] px-6 pt-4 pb-7 lg:px-9">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:gap-6">
          <div className="shrink-0 rounded-full shadow-[var(--shadow-art)]">
            <UserAvatar
              name={profile.user_name}
              imageUrl={avatarUrl}
              size="2xl"
              isSelf={profile.is_self}
              ringColor={palette.accent}
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-white/70">
              <span className="font-medium text-white/80">
                {profile.is_self ? 'Your profile' : 'Friend profile'}
              </span>
              {profile.public_playlists.length > 0 && (
                <>
                  <span className="text-white/30" aria-hidden="true">
                    ·
                  </span>
                  <span className="tabular-nums">
                    {profile.public_playlists.length}{' '}
                    {profile.public_playlists.length === 1 ? 'public playlist' : 'public playlists'}
                  </span>
                </>
              )}
              <span className="text-white/30" aria-hidden="true">
                ·
              </span>
              <span className="text-white/60">Synced {formatRelativeTime(profile.updated_at_ms)}</span>
            </div>

            <h1 className="mt-1 truncate text-3xl font-bold tracking-[-0.03em] text-white sm:text-[40px] sm:leading-[1.1]">
              {profile.user_name}
            </h1>

            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-white/75 tabular-nums">
                {profile.followers_count != null ? (
                  <button
                    type="button"
                    onClick={() => handleJumpToSocial('followers')}
                    className="inline-flex items-center gap-1 transition-colors hover:text-white cursor-pointer"
                  >
                    <span className="font-semibold text-white">
                      <RollingNumber value={profile.followers_count} />
                    </span>
                    <span>{profile.followers_count === 1 ? 'follower' : 'followers'}</span>
                  </button>
                ) : (
                  <span>Followers hidden</span>
                )}

                {profile.following_count != null && (
                  <>
                    <span className="text-white/35" aria-hidden="true">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={() => handleJumpToSocial('following')}
                      className="inline-flex items-center gap-1 transition-colors hover:text-white cursor-pointer"
                    >
                      <span className="font-semibold text-white">
                        <RollingNumber value={profile.following_count} />
                      </span>
                      <span>following</span>
                    </button>
                  </>
                )}
              </div>

              <span className="hidden h-4 w-px bg-white/15 sm:block" aria-hidden="true" />

              <div className="flex items-center gap-1.5">
                {!profile.is_self && (
                  <ListenAlongButton
                    userUri={profile.user_uri}
                    userName={profile.user_name}
                    accentColor={palette.accent}
                    variant="pill"
                    className={HERO_ACTION_CLASS}
                  />
                )}

                {onFilterByUser && (
                  <button
                    type="button"
                    onClick={() => onFilterByUser(profile.user_uri)}
                    className={cn(HERO_ACTION_CLASS, 'tactile-press inline-flex items-center gap-1.5 cursor-pointer')}
                  >
                    <Filter className="h-3.5 w-3.5" />
                    <span>Filter stats</span>
                  </button>
                )}

                {profileUrl && (
                  <InfoTooltip content="Open in Spotify" side="top">
                    <a
                      href={profileUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${profile.user_name} in Spotify`}
                      className="tactile-press-icon inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-white/80 transition-colors hover:bg-white/[0.15] hover:text-white"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </InfoTooltip>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Below Hero on Deep #09090b (Cardless) */}
      <div className="w-full space-y-10 px-6 py-7 lg:px-9">
        {/* Public Playlists Shelf */}
        <section className="space-y-4">
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex items-center gap-2">
              <ListMusic className="h-4 w-4 text-[var(--ink-muted)]" />
              <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                Public playlists
              </h2>
            </div>
            <span className="text-xs text-[var(--ink-muted)] tabular-nums">
              {profile.public_playlists.length}{' '}
              {profile.public_playlists.length === 1 ? 'playlist' : 'playlists'}
            </span>
          </div>

          {profile.public_playlists.length === 0 ? (
            <p className="border-t border-white/[0.07] pt-5 text-sm text-[var(--ink-muted)]">
              No public playlists listed for {profile.user_name}.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {profile.public_playlists.map((pl, idx) => {
                const plUrl = spotifyUriToUrl(pl.uri);
                return (
                  <StaggerItem key={pl.uri} index={idx}>
                    <div
                      onClick={() => onSelectPlaylist?.(pl.uri)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectPlaylist?.(pl.uri);
                        }
                      }}
                      title="Open playlist in Playlists tab"
                      className="tactile-press group flex flex-col gap-2.5 rounded-[10px] p-1.5 -m-1.5 transition-colors hover:bg-white/[0.055] cursor-pointer"
                    >
                      <div className="relative">
                        <PlaylistCover
                          imageUrl={pl.image_url}
                          name={pl.name}
                          contextType="playlist"
                          contextUri={pl.uri}
                          size="fluid"
                          hoverZoom
                          className="shadow-[var(--shadow-art)]"
                        />
                        {plUrl && (
                          <a
                            href={plUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="tactile-press-icon absolute top-2 right-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white/85 opacity-0 backdrop-blur-sm transition-[opacity,background-color,color] duration-150 hover:bg-black/90 hover:text-white group-hover:opacity-100"
                            title="Open in Spotify"
                            aria-label={`Open ${pl.name} in Spotify`}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>

                      <div className="min-w-0 px-0.5">
                        <div className="truncate text-[13px] font-medium text-white transition-colors group-hover:text-[var(--accent-ember)]">
                          {pl.name}
                        </div>
                        {pl.followers_count != null && (
                          <div className="mt-0.5 text-xs text-[var(--ink-muted)] tabular-nums">
                            {pl.followers_count.toLocaleString()}{' '}
                            {pl.followers_count === 1 ? 'follower' : 'followers'}
                          </div>
                        )}
                      </div>
                    </div>
                  </StaggerItem>
                );
              })}
            </div>
          )}
        </section>

        {/* Heavy Rotation / Recently Played Artists */}
        {profile.recently_played_artists.length > 0 && (
          <section className="space-y-4 border-t border-white/[0.07] pt-8">
            <div className="flex items-baseline justify-between gap-3">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--ink-muted)]" />
                <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                  Recently played artists
                </h2>
              </div>
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                {profile.recently_played_artists.length}{' '}
                {profile.recently_played_artists.length === 1 ? 'artist' : 'artists'}
              </span>
            </div>

            <div className="flex flex-wrap gap-2" style={artistPillVars}>
              {profile.recently_played_artists.map((artist) => {
                const artistUrl = spotifyUriToUrl(artist.uri);
                const pillClass =
                  'inline-flex items-center gap-1.5 rounded-full border border-white/[0.09] bg-white/[0.03] px-3.5 py-1.5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors';
                return artistUrl ? (
                  <a
                    key={artist.uri || artist.name}
                    href={artistUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={cn(
                      pillClass,
                      'tactile-press hover:border-[var(--friend-border)] hover:bg-[var(--friend-soft)] hover:text-white',
                    )}
                  >
                    <span>{artist.name}</span>
                  </a>
                ) : (
                  <span key={artist.name} className={pillClass}>
                    {artist.name}
                  </span>
                );
              })}
            </div>
          </section>
        )}

        {/* Followers & Following Explorer */}
        <div ref={socialSectionRef} className="scroll-mt-6">
          <SocialConnectionsSection
            userUri={profile.user_uri}
            userName={profile.user_name}
            days={days}
            refreshTick={refreshTick}
            avatarMap={avatarMap}
            requestedSubTab={requestedSubTab}
            onSelectFriend={onSelectFriend}
          />
        </div>

        {/* Profile Changes Timeline */}
        <section className="space-y-4 border-t border-white/[0.07] pt-8">
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-[var(--ink-muted)]" />
              <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                Profile changes
              </h2>
            </div>
            {events.length > 0 && (
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                {events.length} {events.length === 1 ? 'event' : 'events'}
              </span>
            )}
          </div>

          <EventsTimelineList
            events={events}
            avatarMap={avatarMap}
            onFilterByUser={onFilterByUser}
            emptyMessage={`No profile changes detected for ${profile.user_name} in this timeframe.`}
          />
        </section>
      </div>
    </motion.div>
  );
}

interface CircleConnectionsSectionProps {
  network: SocialNetworkSummary | null;
  selectedUsers: string[];
  avatarMap: AvatarMap;
  onSelectFriend: (userUri: string) => void;
}

function CircleConnectionsSection({
  network,
  selectedUsers,
  avatarMap,
  onSelectFriend,
}: CircleConnectionsSectionProps) {
  const dedupedConnections = useMemo<CircleConnection[]>(() => {
    const raw = network?.connections ?? [];
    const seenMutualPairs = new Set<string>();
    const out: CircleConnection[] = [];

    for (const conn of raw) {
      if (
        selectedUsers.length > 0 &&
        (!matchesSelectedUsers(selectedUsers, conn.from_uri, conn.from_name) ||
          !matchesSelectedUsers(selectedUsers, conn.to_uri, conn.to_name))
      ) {
        continue;
      }
      if (conn.is_mutual) {
        const pairKey = [conn.from_uri, conn.to_uri].sort().join('::');
        if (seenMutualPairs.has(pairKey)) continue;
        seenMutualPairs.add(pairKey);
      }
      out.push(conn);
    }

    // Mutuals first, then alphabetical
    return out.sort((a, b) => {
      if (a.is_mutual !== b.is_mutual) return a.is_mutual ? -1 : 1;
      return a.from_name.localeCompare(b.from_name);
    });
  }, [network, selectedUsers]);

  if (!network || dedupedConnections.length === 0) {
    return null;
  }

  return (
    <section className="space-y-4 border-b border-white/[0.07] pb-8">
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-[var(--ink-muted)]" />
          <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
            Circle connections
          </h2>
        </div>
        <span className="text-xs text-[var(--ink-muted)] tabular-nums">
          {dedupedConnections.length}{' '}
          {dedupedConnections.length === 1 ? 'connection' : 'connections'}
        </span>
      </div>

      <div className="divide-y divide-white/[0.055]">
        {dedupedConnections.map((conn, idx) => {
          const fromAvatar =
            conn.from_image_url ?? lookupAvatar(avatarMap, conn.from_uri, conn.from_name);
          const toAvatar =
            conn.to_image_url ?? lookupAvatar(avatarMap, conn.to_uri, conn.to_name);

          return (
            <StaggerItem key={`${conn.from_uri}-${conn.to_uri}`} index={idx}>
              <div className="-mx-2.5 flex items-center justify-between gap-3 rounded-[8px] px-2.5 py-2.5 transition-colors hover:bg-white/[0.055]">
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => onSelectFriend(conn.from_uri)}
                    className="tactile-press inline-flex items-center gap-2 text-[13px] font-medium text-white transition-colors hover:text-[var(--accent-ember)] cursor-pointer"
                  >
                    <UserAvatar name={conn.from_name} imageUrl={fromAvatar} size="xs" />
                    <span className="truncate max-w-[160px]">{conn.from_name}</span>
                  </button>

                  <span
                    className={cn(
                      'inline-flex items-center gap-1 text-xs',
                      conn.is_mutual ? 'text-[var(--accent-blue)]' : 'text-[var(--ink-muted)]',
                    )}
                    title={conn.is_mutual ? 'Mutual follow' : 'Follows'}
                  >
                    {conn.is_mutual ? (
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowRight className="h-3.5 w-3.5" />
                    )}
                  </span>

                  <button
                    type="button"
                    onClick={() => onSelectFriend(conn.to_uri)}
                    className="tactile-press inline-flex items-center gap-2 text-[13px] font-medium text-white transition-colors hover:text-[var(--accent-ember)] cursor-pointer"
                  >
                    <UserAvatar name={conn.to_name} imageUrl={toAvatar} size="xs" />
                    <span className="truncate max-w-[160px]">{conn.to_name}</span>
                  </button>
                </div>

                <span
                  className={cn(
                    'shrink-0 text-[11.5px] font-medium',
                    conn.is_mutual ? 'text-[var(--accent-blue)]' : 'text-[var(--ink-muted)]',
                  )}
                >
                  {conn.is_mutual ? 'Mutual' : 'Follows'}
                </span>
              </div>
            </StaggerItem>
          );
        })}
      </div>
    </section>
  );
}

export function ProfilesTab({
  selectedUsers,
  days,
  refreshTick,
  avatarMap,
  focusedFriendUri,
  onSelectFriend,
  onSelectPlaylist,
  onFilterByUser,
}: ProfilesTabProps) {
  const [profiles, setProfiles] = useState<StoredProfile[]>([]);
  const [events, setEvents] = useState<ProfileEvent[]>([]);
  const [network, setNetwork] = useState<SocialNetworkSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeUri, setActiveUri] = useState<string | null>(null);
  const [showAllActivity, setShowAllActivity] = useState(false);

  const hasLoadedRef = useRef(false);
  const usersParam = buildUsersParam(selectedUsers);

  useEffect(() => {
    let active = true;
    const isInitial = !hasLoadedRef.current;
    if (isInitial) {
      setLoading(true);
    }

    const profileParams = new URLSearchParams();
    if (usersParam) profileParams.set('users', usersParam);

    const changeParams = new URLSearchParams();
    if (usersParam) changeParams.set('users', usersParam);
    if (days != null) changeParams.set('days', String(days));
    changeParams.set('limit', '100');

    Promise.all([
      fetch(`/api/profiles?${profileParams.toString()}`).then((r) => r.json()),
      fetch(`/api/changes?${changeParams.toString()}`).then((r) => r.json()),
    ])
      .then(([pData, cData]) => {
        if (!active) return;
        hasLoadedRef.current = true;
        const rawProfiles = Array.isArray(pData) ? (pData as StoredProfile[]) : [];
        const rawEvents = Array.isArray(cData) ? (cData as ProfileEvent[]) : [];
        setProfiles(
          rawProfiles.filter((p) => matchesSelectedUsers(selectedUsers, p.user_uri, p.user_name)),
        );
        setEvents(
          rawEvents.filter((e) => matchesSelectedUsers(selectedUsers, e.user_uri, e.user_name)),
        );
      })
      .catch(() => {
        if (!active) return;
        if (isInitial) {
          setProfiles([]);
          setEvents([]);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [usersParam, days, refreshTick]);

  // Silently fetch circle-wide social network when viewing All activity (or on refreshTick)
  useEffect(() => {
    if (!showAllActivity && profiles.length > 0) return;
    let active = true;

    const params = new URLSearchParams();
    if (days != null) params.set('days', String(days));

    fetch(`/api/social/network${params.toString() ? `?${params.toString()}` : ''}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: SocialNetworkSummary | null) => {
        if (!active) return;
        if (data && typeof data === 'object') {
          setNetwork(data);
        }
      })
      .catch(() => {
        // Keep previous network snapshot on failure
      });

    return () => {
      active = false;
    };
  }, [showAllActivity, profiles.length, days, refreshTick]);

  const handleSelectFriend = useCallback(
    (uri: string) => {
      setActiveUri(uri);
      setShowAllActivity(false);
      onSelectFriend?.(uri);
    },
    [onSelectFriend],
  );

  const prevFocusedFriendRef = useRef<string | null | undefined>(focusedFriendUri);

  // Keep active friend synchronized with route param, loaded profiles, and single-user filter
  useEffect(() => {
    const prevFocused = prevFocusedFriendRef.current;
    prevFocusedFriendRef.current = focusedFriendUri;

    if (profiles.length === 0) {
      setActiveUri(null);
      return;
    }

    if (focusedFriendUri) {
      const target = focusedFriendUri.toLowerCase();
      const matched = profiles.find(
        (p) =>
          p.user_uri.toLowerCase() === target ||
          p.user_name.toLowerCase() === target,
      );
      if (matched) {
        setActiveUri(matched.user_uri);
        setShowAllActivity(false);
        return;
      }
    }

    if (selectedUsers.length === 1) {
      const target = selectedUsers[0].toLowerCase();
      const matched = profiles.find(
        (p) =>
          p.user_uri.toLowerCase() === target ||
          p.user_name.toLowerCase() === target,
      );
      if (matched) {
        setActiveUri(matched.user_uri);
        setShowAllActivity(false);
        return;
      }
    }

    if (prevFocused && !focusedFriendUri) {
      setActiveUri(profiles[0].user_uri);
      setShowAllActivity(false);
      return;
    }

    setActiveUri((prev) => {
      if (prev && profiles.some((p) => p.user_uri === prev)) {
        return prev;
      }
      return profiles[0].user_uri;
    });
  }, [profiles, selectedUsers, focusedFriendUri]);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.user_uri === activeUri) ?? profiles[0] ?? null,
    [profiles, activeUri],
  );

  const activeAvatarUrl = activeProfile
    ? (activeProfile.image_url ??
      lookupAvatar(avatarMap, activeProfile.user_uri, activeProfile.user_name))
    : null;
  const headerPalette = useCoverAccent(
    activeAvatarUrl,
    activeProfile?.user_uri,
    activeProfile?.color,
  );
  const showProfileGlow = !showAllActivity && Boolean(activeProfile);

  const activeProfileEvents = useMemo(() => {
    if (!activeProfile) return [];
    const targetUri = activeProfile.user_uri.toLowerCase();
    return events.filter((ev) => ev.user_uri.toLowerCase() === targetUri);
  }, [events, activeProfile]);

  if (loading && profiles.length === 0 && events.length === 0) {
    return (
      <div className="w-full">
        <div className="flex items-center gap-4 px-6 pt-5 pb-3 lg:px-8">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex w-[76px] flex-col items-center gap-2">
              <div className="h-11 w-11 rounded-full bg-white/[0.06]" />
              <div className="h-2.5 w-12 rounded bg-white/[0.05]" />
            </div>
          ))}
        </div>
        <div className="border-b border-white/[0.07] px-6 pt-4 pb-7 lg:px-9">
          <div className="flex items-center gap-6">
            <div className="h-28 w-28 rounded-full bg-white/[0.06]" />
            <div className="space-y-3">
              <div className="h-3 w-24 rounded bg-white/[0.05]" />
              <div className="h-8 w-52 rounded bg-white/[0.07]" />
              <div className="h-3 w-44 rounded bg-white/[0.05]" />
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-5 px-6 py-8 sm:grid-cols-4 lg:grid-cols-6 lg:px-9">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="space-y-2.5">
              <div className="aspect-square w-full rounded-[10px] bg-white/[0.05]" />
              <div className="h-3 w-3/4 rounded bg-white/[0.05]" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!loading && profiles.length === 0 && events.length === 0) {
    return (
      <div className="w-full px-6 py-10 lg:px-8">
        <EmptyState
          title="No friend profiles synced yet"
          description="Sync friend profiles to track public playlists, recently played artists, follower counts, and profile changelogs."
          command="bside profiles --refresh"
        />
      </div>
    );
  }

  return (
    <div className="relative w-full">
      {/* One continuous header glow behind the friend switcher and the profile hero */}
      {showProfileGlow && (
        <AmbientArtGlow
          palette={headerPalette}
          intensity="vivid"
          className="bottom-auto h-[360px]"
        />
      )}

      {/* Friend switcher */}
      {profiles.length > 0 && (
        <div className="relative z-10 w-full px-6 pt-4 pb-1 lg:px-8">
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5">
            <ActivityPortraitButton
              active={showAllActivity}
              count={events.length}
              onSelect={() => setShowAllActivity((prev) => !prev)}
            />

            <span className="mx-1.5 h-10 w-px shrink-0 bg-white/[0.1]" aria-hidden="true" />

            {profiles.map((profile) => {
              const avatarUrl =
                profile.image_url ??
                lookupAvatar(avatarMap, profile.user_uri, profile.user_name);
              const isSelected = !showAllActivity && activeProfile?.user_uri === profile.user_uri;

              return (
                <FriendPortraitButton
                  key={profile.user_uri}
                  profile={profile}
                  avatarUrl={avatarUrl}
                  active={isSelected}
                  onSelect={() => handleSelectFriend(profile.user_uri)}
                />
              );
            })}
          </div>
        </div>
      )}

      {/* Full-Bleed Friend Spotlight Stage or All-Circle Activity Changelog */}
      <div className="relative z-10">
        <AnimatePresence mode="wait">
          {showAllActivity || !activeProfile ? (
            <motion.div
              key="all-activity"
              initial={{ opacity: 0, y: 8 }}
              animate={{
                opacity: 1,
                y: 0,
                transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
              }}
              exit={{
                opacity: 0,
                y: 0,
                transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
              }}
              className="w-full"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-white/[0.07] px-6 pt-7 pb-6 lg:px-9">
                <div>
                  <h1 className="text-2xl font-bold tracking-[-0.03em] text-white">
                    Profile activity
                  </h1>
                  <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                    Renames, follower changes, public playlist updates, and new artists across your circle
                  </p>
                </div>
                <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                  {events.length} {events.length === 1 ? 'event' : 'events'}
                </span>
              </div>

              <div className="space-y-8 px-6 py-7 lg:px-9">
                <CircleConnectionsSection
                  network={network}
                  selectedUsers={selectedUsers}
                  avatarMap={avatarMap}
                  onSelectFriend={handleSelectFriend}
                />

                <EventsTimelineList
                  events={events}
                  avatarMap={avatarMap}
                  onFilterByUser={onFilterByUser}
                  emptyMessage="No profile changes detected in this timeframe."
                />
              </div>
            </motion.div>
          ) : (
            <FriendSpotlightStage
              key={activeProfile.user_uri}
              profile={activeProfile}
              avatarMap={avatarMap}
              events={activeProfileEvents}
              days={days}
              refreshTick={refreshTick}
              onSelectPlaylist={onSelectPlaylist}
              onFilterByUser={onFilterByUser}
              onSelectFriend={handleSelectFriend}
            />
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
