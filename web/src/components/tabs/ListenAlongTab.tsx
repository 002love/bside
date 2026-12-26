import { memo, useCallback, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Disc3,
  ExternalLink,
  Headphones,
  Loader2,
  Lock,
  Pause,
  RefreshCw,
  SlidersHorizontal,
  Square,
  UserPlus,
  Users,
} from 'lucide-react';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AmbientArtGlow } from '@/components/ui/motion';
import { CoverArt } from '@/components/CoverArt';
import { InfoTooltip } from '@/components/InfoTooltip';
import { ListenAlongSettingsFields } from '@/components/ListenAlongControls';
import {
  ListenAlongButton,
  PlayableCover,
  QueueButton,
} from '@/components/PlaybackActions';
import { PixelEq } from '@/components/PixelEq';
import { DeviceIcon } from '@/components/playerIcons';
import { PlaylistCover } from '@/components/PlaylistCover';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import {
  useListenAlongProgress,
  useListenAlongState,
  usePlayerProgress,
  usePlayerState,
} from '@/headless';
import { useLiveClock, type UseLiveFeedResult } from '@/hooks/useLiveFeed';
import { useSoloist } from '@/hooks/useSoloist';
import { useCoverAccent } from '@/lib/extractColor';
import {
  formatListenAlongError,
  formatListenAlongStatus,
  formatSessionElapsed,
  formatSignedDrift,
} from '@/lib/listenAlongUi';
import { builtInPlayerActionLabel, canOfferBuiltInPlayer } from '@/lib/soloistApi';
import {
  cn,
  formatContextLabel,
  formatDuration,
  formatRelativeTime,
  isInspectableContext,
  isPersonalPrivateContext,
  isSingleTrackContext,
  matchesSelectedUsers,
} from '@/lib/utils';
import type { AvatarMap, FriendSummary, LiveFriendItem } from '@/types/api';

export interface ListenAlongTabProps {
  live: UseLiveFeedResult;
  friends: FriendSummary[];
  selectedUsers: string[];
  avatarMap: AvatarMap;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenFriend?: (userUri: string) => void;
  onOpenPlayerSettings?: () => void;
}

const SessionElapsed = memo(function SessionElapsed({
  startedAtMs,
}: {
  startedAtMs: number | null;
}) {
  const now = useLiveClock(startedAtMs != null);
  const elapsed = formatSessionElapsed(startedAtMs, now);
  if (!elapsed) return null;
  return (
    <span className="text-white/60">
      &middot;{' '}
      <span className="font-mono text-[12px] tabular-nums">{elapsed}</span>
    </span>
  );
});

const LiveHostProgress = memo(function LiveHostProgress({
  timestampMs,
  durationMs,
  accent,
  soft,
}: {
  timestampMs: number;
  durationMs: number | null | undefined;
  accent: string;
  soft: string;
}) {
  const hasDuration = durationMs != null && durationMs > 0;
  const now = useLiveClock(hasDuration);
  const elapsed = hasDuration
    ? Math.min(Math.max(0, now - timestampMs), durationMs)
    : null;
  const ratio =
    elapsed != null && durationMs ? Math.min(1, Math.max(0, elapsed / durationMs)) : 1;

  return (
    <div className="hidden w-28 shrink-0 flex-col gap-1 md:flex">
      <div className="h-[2.5px] w-full overflow-hidden rounded-full bg-white/[0.08]">
        <div
          className="h-full w-full origin-left rounded-full transition-transform duration-1000 ease-linear"
          style={{
            transform: `scaleX(${hasDuration ? ratio : 1})`,
            backgroundColor: accent,
            boxShadow: `0 0 10px ${soft}`,
          }}
        />
      </div>
      <div className="flex items-center justify-between font-mono text-[12px] tabular-nums text-[var(--ink-muted)]">
        <span>{elapsed != null ? formatDuration(elapsed) : 'Live'}</span>
        <span>{hasDuration ? formatDuration(durationMs) : '--:--'}</span>
      </div>
    </div>
  );
});

const HostSyncTimeline = memo(function HostSyncTimeline({
  userName,
  playing,
  durationMs,
  accent,
  soft,
}: {
  userName: string;
  playing: boolean;
  durationMs: number | null;
  accent: string;
  soft: string;
}) {
  const { estimatedHostPositionMs, hostProgress } = useListenAlongProgress();
  const scale = playing && durationMs && hostProgress != null ? hostProgress : 0;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[12px]">
        <span className="font-medium text-white/80">
          {userName}
          {!playing && <span className="ml-1.5 text-white/50">· Paused</span>}
        </span>
        <span className="font-mono tabular-nums text-white/70">
          {estimatedHostPositionMs != null ? formatDuration(estimatedHostPositionMs) : '--:--'} /{' '}
          {durationMs ? formatDuration(durationMs) : '--:--'}
        </span>
      </div>
      <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.12]">
        <div
          className="h-full w-full origin-left rounded-full transition-transform duration-500 ease-linear"
          style={{
            transform: `scaleX(${scale})`,
            backgroundColor: accent,
            boxShadow: `0 0 12px ${soft}`,
          }}
        />
      </div>
    </div>
  );
});

const OwnSyncTimeline = memo(function OwnSyncTimeline({
  hasPlayerTrack,
  playerTrackName,
  sameTrackAsHost,
  driftMs,
}: {
  hasPlayerTrack: boolean;
  playerTrackName: string | null;
  sameTrackAsHost: boolean;
  driftMs: number | null;
}) {
  const { positionMs, durationMs } = usePlayerProgress();
  const ownScale =
    hasPlayerTrack && durationMs > 0
      ? Math.min(1, Math.max(0, positionMs / durationMs))
      : 0;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[12px]">
        <span className="text-white/65">
          Your player
          {sameTrackAsHost && driftMs != null ? (
            <span className="ml-1.5 font-mono tabular-nums text-white/80">
              &middot;{' '}
              {Math.abs(driftMs) < 600
                ? 'In sync'
                : `Drift ${formatSignedDrift(driftMs)}`}
            </span>
          ) : playerTrackName && !sameTrackAsHost ? (
            <span className="ml-1.5 text-[var(--warning)]">
              &middot; Playing {playerTrackName}
            </span>
          ) : null}
        </span>
        <span className="font-mono tabular-nums text-white/60">
          {hasPlayerTrack ? formatDuration(positionMs) : '--:--'} /{' '}
          {durationMs > 0 ? formatDuration(durationMs) : '--:--'}
        </span>
      </div>
      <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.1]">
        <div
          className="h-full w-full origin-left rounded-full transition-transform duration-500 ease-linear"
          style={{
            transform: `scaleX(${ownScale})`,
            backgroundColor: sameTrackAsHost
              ? 'rgba(255,255,255,0.85)'
              : 'var(--warning)',
          }}
        />
      </div>
    </div>
  );
});

const LiveHostRow = memo(function LiveHostRow({
  friend,
  avatarUrl,
  onOpenFriend,
  onSelectPlaylist,
}: {
  friend: LiveFriendItem;
  avatarUrl: string | null;
  onOpenFriend?: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
}) {
  const listenAlong = useListenAlongState();
  const palette = useCoverAccent(friend.cover_url, friend.track_uri || friend.track_name);
  const following = listenAlong.isFollowing(friend.user_uri);

  const contextLabel = isSingleTrackContext(friend.context_type, friend.context_uri)
    ? 'Single track'
    : friend.context_name ||
      (friend.context_type ? formatContextLabel(friend.context_type) : null);
  const canOpenContext = Boolean(
    onSelectPlaylist && isInspectableContext(friend.context_type, friend.context_uri),
  );

  return (
    <div
      className={cn(
        'group -mx-2.5 flex items-center gap-3.5 rounded-[8px] px-2.5 py-2.5 transition-colors duration-150',
        following ? 'bg-white/[0.06]' : 'hover:bg-white/[0.055]',
      )}
    >
      <PlayableCover
        src={friend.cover_url}
        trackUri={friend.track_uri}
        trackName={friend.track_name}
        accentColor={palette.accent}
        size="sm"
        hoverZoom
        disableCrossfade
      />

      {/* Host + Track */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenFriend?.(friend.user_uri)}
            className="tactile-press inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
            title={`Open ${friend.user_name}`}
          >
            <UserAvatar
              name={friend.user_name}
              imageUrl={avatarUrl}
              size="xs"
              isLive
              ringColor={palette.accent}
              disableCrossfade
            />
            <span
              className="truncate text-[13px] font-semibold text-white transition-colors hover:underline"
              style={following ? { color: palette.accent } : undefined}
            >
              {friend.user_name}
            </span>
          </button>
          <PixelEq active color={palette.accent} className="h-2.5 shrink-0" />
        </div>

        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--ink-secondary)]">
          <span className="truncate font-medium text-white/90">{friend.track_name}</span>
          <span className="text-white/25">&middot;</span>
          <span className="truncate text-[var(--ink-secondary)]">{friend.all_artists}</span>
        </div>
      </div>

      {/* Context */}
      <div className="hidden w-44 shrink-0 xl:block">
        {contextLabel ? (
          canOpenContext && friend.context_uri ? (
            <button
              type="button"
              onClick={() => onSelectPlaylist?.(friend.context_uri!)}
              className="tactile-press inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-xs text-[var(--ink-muted)] transition-colors hover:bg-white/[0.07] hover:text-white"
            >
              <PlaylistCover
                name={contextLabel}
                imageUrl={friend.context_image_url}
                contextType={friend.context_type}
                contextUri={friend.context_uri}
                isPrivate={friend.context_is_private}
                size="xs"
                disableCrossfade
              />
              {friend.context_is_private &&
                !isPersonalPrivateContext(friend.context_type, friend.context_uri, contextLabel) && (
                  <Lock className="h-3 w-3 shrink-0 text-[var(--warning)]/85" />
                )}
              <span className="truncate">{contextLabel}</span>
            </button>
          ) : (
            <span className="inline-flex max-w-full items-center gap-1.5 text-xs text-[var(--ink-muted)]">
              <PlaylistCover
                name={contextLabel}
                imageUrl={friend.context_image_url}
                contextType={friend.context_type}
                contextUri={friend.context_uri}
                isPrivate={friend.context_is_private}
                size="xs"
                disableCrossfade
              />
              {friend.context_is_private &&
                !isPersonalPrivateContext(friend.context_type, friend.context_uri, contextLabel) && (
                  <Lock className="h-3 w-3 shrink-0 text-[var(--warning)]/85" />
                )}
              <span className="truncate">{contextLabel}</span>
            </span>
          )
        ) : (
          <span className="text-xs text-[var(--ink-muted)]/45">&mdash;</span>
        )}
      </div>

      {/* Progress */}
      <LiveHostProgress
        timestampMs={friend.timestamp_ms}
        durationMs={friend.duration_ms}
        accent={palette.accent}
        soft={palette.soft}
      />

      {/* Actions */}
      <div className="flex shrink-0 items-center gap-1.5">
        <RowSaveButton
          song={{
            uri: friend.track_uri,
            name: friend.track_name,
            artistNames: friend.all_artists,
            coverUrl: friend.cover_url,
          }}
        />
        <QueueButton trackUri={friend.track_uri} trackName={friend.track_name} />
        <ListenAlongButton
          userUri={friend.user_uri}
          userName={friend.user_name}
          accentColor={palette.accent}
          variant="compact"
        />
      </div>
    </div>
  );
});

interface IdleCandidate {
  user_uri: string;
  user_name: string;
  image_url: string | null;
  last_track?: string;
  last_artist?: string;
  last_active_ms?: number;
}

export function ListenAlongTab({
  live,
  friends,
  selectedUsers,
  avatarMap,
  onSelectPlaylist,
  onOpenFriend,
  onOpenPlayerSettings,
}: ListenAlongTabProps) {
  const listenAlong = useListenAlongState();
  const player = usePlayerState();
  const soloist = useSoloist();
  const offerBuiltInPlayer = canOfferBuiltInPlayer(soloist.status) && Boolean(onOpenPlayerSettings);

  const [customTarget, setCustomTarget] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const [customBusy, setCustomBusy] = useState(false);

  const allLiveFriends = live.snapshot?.friends ?? [];
  const hasFilter = selectedUsers.length > 0;
  const liveHosts = useMemo(
    () =>
      allLiveFriends.filter(
        (f) => f.playing && !f.is_self && matchesSelectedUsers(selectedUsers, f.user_uri, f.user_name),
      ),
    [allLiveFriends, selectedUsers],
  );

  const idleCandidates = useMemo<IdleCandidate[]>(() => {
    const activeUris = new Set(liveHosts.map((f) => f.user_uri.toLowerCase()));
    const byUri = new Map<string, IdleCandidate>();

    for (const f of allLiveFriends) {
      if (f.is_self || f.playing) continue;
      if (!matchesSelectedUsers(selectedUsers, f.user_uri, f.user_name)) continue;
      const key = f.user_uri.toLowerCase();
      if (activeUris.has(key)) continue;
      byUri.set(key, {
        user_uri: f.user_uri,
        user_name: f.user_name,
        image_url:
          f.user_image_url ?? lookupAvatar(avatarMap, f.user_uri, f.user_name),
        last_track: f.track_name,
        last_artist: f.all_artists,
        last_active_ms: f.timestamp_ms,
      });
    }

    for (const f of friends) {
      if (f.is_self) continue;
      if (!matchesSelectedUsers(selectedUsers, f.user_uri, f.user_name)) continue;
      const key = f.user_uri.toLowerCase();
      if (activeUris.has(key) || byUri.has(key)) continue;
      byUri.set(key, {
        user_uri: f.user_uri,
        user_name: f.user_name,
        image_url: f.image_url ?? lookupAvatar(avatarMap, f.user_uri, f.user_name),
        last_track: f.latest_track_name,
        last_artist: f.latest_artist_name,
        last_active_ms: f.last_active_ms,
      });
    }

    return Array.from(byUri.values()).sort(
      (a, b) => (b.last_active_ms ?? 0) - (a.last_active_ms ?? 0),
    );
  }, [allLiveFriends, friends, liveHosts, selectedUsers, avatarMap]);

  const handleFollowCustom = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const trimmed = customTarget.trim();
      if (!trimmed || customBusy) return;
      setCustomError(null);
      setCustomBusy(true);
      try {
        const res = await listenAlong.start(trimmed);
        if (res) {
          setCustomTarget('');
        }
      } finally {
        setCustomBusy(false);
      }
    },
    [customTarget, customBusy, listenAlong],
  );

  const target = listenAlong.target;
  const hostAvatarUrl = target
    ? target.user_image_url ??
      lookupAvatar(avatarMap, target.user_uri, target.user_name)
    : null;

  const leadLiveFriend = liveHosts[0] ?? null;
  const heroPalette = useCoverAccent(
    listenAlong.active
      ? target?.cover_url ?? hostAvatarUrl
      : leadLiveFriend?.cover_url,
    listenAlong.active
      ? target?.track_uri || target?.user_uri
      : leadLiveFriend?.track_uri || 'listen-along',
  );

  const statusInfo = useMemo(
    () =>
      formatListenAlongStatus(
        listenAlong.status,
        listenAlong.driftMs,
        listenAlong.state?.last_error ?? null,
      ),
    [listenAlong.status, listenAlong.driftMs, listenAlong.state?.last_error],
  );

  const resolvedDevice = useMemo(() => {
    const id = listenAlong.resolvedDeviceId ?? listenAlong.settings.device_id;
    if (id) {
      return player.devices.find((d) => d.id === id) ?? null;
    }
    return player.activeDevice;
  }, [listenAlong.resolvedDeviceId, listenAlong.settings.device_id, player.devices, player.activeDevice]);

  const hostContextLabel = target
    ? isSingleTrackContext(target.context_type, target.context_uri)
      ? 'Single track'
      : target.context_name ||
        (target.context_type ? formatContextLabel(target.context_type) : null)
    : null;
  const canOpenHostContext = Boolean(
    target?.context_uri &&
      !target.context_is_private &&
      onSelectPlaylist &&
      isInspectableContext(target.context_type, target.context_uri),
  );

  const hostDurationMs = target?.duration_ms ?? null;
  const sameTrackAsHost = Boolean(
    target?.track_uri && player.track?.uri === target.track_uri,
  );

  const isNoActiveDeviceError =
    listenAlong.state?.last_error_code === 'no_active_device' ||
    listenAlong.error?.code === 'no_active_device';

  return (
    <div className="w-full bg-[#09090b]">
      {/* Full-Bleed Top Hero */}
      <section className="relative w-full overflow-hidden border-b border-white/[0.07] px-6 pt-6 pb-8 lg:px-8">
        {(listenAlong.active || leadLiveFriend) && (
          <AmbientArtGlow
            palette={heroPalette}
            intensity={listenAlong.active ? 'vivid' : 'subtle'}
          />
        )}

        <div className="relative z-10 space-y-6">
          {/* Header Row */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="font-display text-2xl font-bold tracking-[-0.03em] text-white sm:text-[26px]">
                Listen along
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-xs text-white/75">
                {listenAlong.active ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 font-medium text-white">
                      {listenAlong.status === 'synced' && target?.playing ? (
                        <PixelEq active color={heroPalette.accent} />
                      ) : (
                        <Headphones
                          className="h-3.5 w-3.5"
                          style={{ color: heroPalette.accent }}
                        />
                      )}
                      <span
                        className={cn(
                          statusInfo.tone === 'warning' && 'text-[var(--warning)]',
                          statusInfo.tone === 'danger' && 'text-[var(--danger)]',
                        )}
                      >
                        {statusInfo.label}
                      </span>
                    </span>
                    <SessionElapsed startedAtMs={listenAlong.state?.started_at_ms ?? null} />
                    {listenAlong.syncCount > 0 && (
                      <span className="text-white/60 tabular-nums">
                        &middot; {listenAlong.syncCount}{' '}
                        {listenAlong.syncCount === 1 ? 'sync' : 'syncs'}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-[var(--ink-secondary)]">
                    Sync your Spotify playback in real time with anyone in your circle
                  </span>
                )}
              </div>
            </div>

            {resolvedDevice && (
              <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.12] bg-black/35 px-3 py-1 text-xs text-white/85 backdrop-blur-md">
                <DeviceIcon
                  deviceType={resolvedDevice.device_type}
                  className="h-3.5 w-3.5 text-white/70"
                />
                <span className="max-w-[180px] truncate">{resolvedDevice.name}</span>
              </div>
            )}
          </div>

          {/* Active Session Stage */}
          {listenAlong.active && target ? (
            <div key={`active-${target.user_uri}`} className="space-y-5">
                <div className="flex flex-col gap-6 sm:flex-row sm:items-stretch">
                  {/* Host artwork or portrait */}
                  {target.cover_url ? (
                    <PlayableCover
                      src={target.cover_url}
                      trackUri={target.track_uri}
                      trackName={target.track_name || target.user_name}
                      accentColor={heroPalette.accent}
                      size="xl"
                      className="h-44 w-44 shrink-0 self-start shadow-[var(--shadow-art)]"
                      hoverZoom
                    />
                  ) : (
                    <div className="flex h-44 w-44 shrink-0 flex-col items-center justify-center gap-3 self-start rounded-[12px] border border-white/[0.1] bg-black/40 shadow-[var(--shadow-art)]">
                      <UserAvatar
                        name={target.user_name}
                        imageUrl={hostAvatarUrl}
                        size="xl"
                        isLive={target.playing}
                        ringColor={heroPalette.accent}
                      />
                      <span className="text-xs font-medium text-white/70">
                        {listenAlong.status === 'waiting' ? 'Standing by' : 'No cover'}
                      </span>
                    </div>
                  )}

                  <div className="flex min-w-0 flex-1 flex-col justify-between gap-3 py-0.5">
                    {/* Host identity row */}
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => onOpenFriend?.(target.user_uri)}
                        className="tactile-press inline-flex cursor-pointer items-center gap-2 text-left"
                        title={`Open ${target.user_name}`}
                      >
                        <UserAvatar
                          name={target.user_name}
                          imageUrl={hostAvatarUrl}
                          size="sm"
                          isLive={target.playing}
                          ringColor={heroPalette.accent}
                        />
                        <span className="text-[13.5px] font-semibold text-white hover:underline">
                          {target.user_name}
                        </span>
                      </button>
                      <span className="text-xs text-white/55">Host</span>
                      {target.playing && listenAlong.status === 'synced' && (
                        <PixelEq active color={heroPalette.accent} />
                      )}
                    </div>

                    {/* Track title / Waiting message */}
                    <div className="space-y-1">
                      {target.track_name ? (
                        <>
                          <div className="flex items-center gap-2">
                            {target.spotify_url ? (
                              <a
                                href={target.spotify_url}
                                target="_blank"
                                rel="noreferrer"
                                className="group/title inline-flex max-w-full items-center gap-2 text-2xl font-bold leading-tight tracking-[-0.03em] text-white transition-opacity hover:opacity-90 sm:text-3xl"
                              >
                                <span className="truncate">{target.track_name}</span>
                                <ExternalLink className="h-4 w-4 shrink-0 opacity-0 transition-opacity duration-150 group-hover/title:opacity-85" />
                              </a>
                            ) : (
                              <h2 className="truncate text-2xl font-bold leading-tight tracking-[-0.03em] text-white sm:text-3xl">
                                {target.track_name}
                              </h2>
                            )}
                          </div>
                          <div className="truncate text-sm text-[var(--ink-secondary)]">
                            <span className="font-medium text-white/90">
                              {target.all_artists || 'Unknown artist'}
                            </span>
                            {target.album_name && (
                              <span className="text-white/60">
                                {' '}
                                &middot; {target.album_name}
                              </span>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          <h2 className="text-2xl font-bold leading-tight tracking-[-0.03em] text-white sm:text-3xl">
                            Waiting for {target.user_name} to play
                          </h2>
                          <p className="text-sm text-white/70">
                            Playback will start and sync automatically as soon as they start listening.
                          </p>
                        </>
                      )}
                    </div>

                    {/* Primary controls + context */}
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void listenAlong.resync()}
                          disabled={listenAlong.pendingAction === 'resync'}
                          className={cn(
                            'tactile-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-4 text-xs font-semibold tracking-[-0.01em] shadow-[0_4px_16px_rgba(0,0,0,0.35)] transition-colors disabled:opacity-50',
                            listenAlong.diverged || listenAlong.status === 'error'
                              ? 'bg-[var(--warning)] text-[#09090b] hover:bg-[#f5c470]'
                              : 'bg-white text-[#09090b] hover:bg-white/90',
                          )}
                        >
                          <RefreshCw
                            className={cn(
                              'h-3.5 w-3.5',
                              listenAlong.pendingAction === 'resync' && 'animate-spin',
                            )}
                          />
                          <span>
                            {listenAlong.diverged ? 'Rejoin host' : 'Resync now'}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void listenAlong.stop()}
                          disabled={listenAlong.pendingAction === 'stop'}
                          className="tactile-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-black/35 px-3.5 text-xs font-medium text-white backdrop-blur-md transition-colors hover:border-white/30 hover:bg-black/55 disabled:opacity-50"
                        >
                          <Square className="h-3 w-3 fill-current" />
                          <span>Stop</span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            void listenAlong.stop({ pause_playback: true })
                          }
                          disabled={listenAlong.pendingAction === 'stop'}
                          className="tactile-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-white/12 bg-black/25 px-3.5 text-xs font-medium text-white/80 backdrop-blur-md transition-colors hover:border-white/25 hover:bg-black/45 hover:text-white disabled:opacity-50"
                        >
                          <Pause className="h-3 w-3" />
                          <span>Stop &amp; pause</span>
                        </button>

                        {hostContextLabel && (
                          <>
                            <span className="hidden h-4 w-px bg-white/15 sm:inline-block" />
                            {canOpenHostContext && target.context_uri ? (
                              <button
                                type="button"
                                onClick={() => onSelectPlaylist?.(target.context_uri!)}
                                className="tactile-press inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-xs text-white/80 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
                              >
                                <span className="max-w-[200px] truncate">
                                  {hostContextLabel}
                                </span>
                              </button>
                            ) : (
                              <InfoTooltip
                                content={
                                  target.context_is_private
                                    ? 'Private or personal context cannot be queued directly; syncing track-by-track.'
                                    : hostContextLabel
                                }
                                side="top"
                              >
                                <span className="inline-flex items-center gap-1.5 text-xs text-white/65">
                                  {target.context_is_private && (
                                    <Lock className="h-3 w-3 text-[var(--warning)]/90" />
                                  )}
                                  <span className="max-w-[220px] truncate">
                                    {hostContextLabel}
                                    {target.context_is_private ? ' · Track-only sync' : ''}
                                  </span>
                                </span>
                              </InfoTooltip>
                            )}
                          </>
                        )}
                      </div>

                      {/* Dual Sync Timeline: Host vs Your Player */}
                      {target.track_uri && (
                        <div className="max-w-2xl space-y-2 pt-1">
                          <HostSyncTimeline
                            userName={target.user_name}
                            playing={target.playing}
                            durationMs={hostDurationMs}
                            accent={heroPalette.accent}
                            soft={heroPalette.soft}
                          />
                          <OwnSyncTimeline
                            hasPlayerTrack={Boolean(player.track)}
                            playerTrackName={player.track?.name ?? null}
                            sameTrackAsHost={sameTrackAsHost}
                            driftMs={listenAlong.driftMs}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Contextual status callout when diverged / error / waiting */}
                {(listenAlong.diverged ||
                  listenAlong.status === 'error' ||
                  listenAlong.status === 'host_paused' ||
                  listenAlong.status === 'paused' ||
                  listenAlong.status === 'waiting') && (
                  <div
                    className={cn(
                      'flex flex-wrap items-center justify-between gap-3 rounded-[9px] border px-4 py-3 text-xs backdrop-blur-md',
                      listenAlong.status === 'error'
                        ? 'border-[var(--danger)]/35 bg-[var(--danger-soft)] text-white'
                        : listenAlong.diverged
                          ? 'border-[var(--warning)]/35 bg-[var(--warning-soft)] text-white'
                          : 'border-white/[0.1] bg-black/30 text-white/85',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {listenAlong.status === 'error' ? (
                        <AlertCircle className="h-4 w-4 shrink-0 text-[var(--danger)]" />
                      ) : listenAlong.diverged ? (
                        <AlertCircle className="h-4 w-4 shrink-0 text-[var(--warning)]" />
                      ) : (
                        <Clock className="h-4 w-4 shrink-0 text-white/65" />
                      )}
                      <span className="leading-relaxed">
                        {listenAlong.status === 'error'
                          ? formatListenAlongError(
                              listenAlong.state?.last_error_code,
                              listenAlong.state?.last_error,
                              offerBuiltInPlayer && player.devices.length === 0,
                            )
                          : statusInfo.description}
                      </span>
                    </div>

                    {isNoActiveDeviceError &&
                      (player.devices.length > 0 || offerBuiltInPlayer) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {player.devices.slice(0, 3).map((dev) => (
                            <button
                              key={dev.id}
                              type="button"
                              onClick={() => {
                                void listenAlong
                                  .updateSettings({ device_id: dev.id })
                                  .then(() => listenAlong.resync({ device_id: dev.id }));
                              }}
                              className="tactile-press inline-flex cursor-pointer items-center gap-1.5 rounded-[6px] bg-white/15 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-white/25"
                            >
                              <DeviceIcon deviceType={dev.device_type} className="h-3 w-3" />
                              <span>Use {dev.name}</span>
                            </button>
                          ))}
                          {offerBuiltInPlayer && onOpenPlayerSettings && soloist.status && (
                            <button
                              type="button"
                              onClick={onOpenPlayerSettings}
                              className="tactile-press inline-flex cursor-pointer items-center gap-1.5 rounded-[6px] bg-white/15 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-white/25"
                            >
                              <Disc3 className="h-3 w-3" />
                              <span>{builtInPlayerActionLabel(soloist.status)}</span>
                            </button>
                          )}
                        </div>
                      )}
                  </div>
                )}
              </div>
            ) : (
              /* Idle Hero */
              <div
                key="idle-hero"
                className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center"
              >
                <div className="max-w-xl space-y-2">
                  <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
                    Tune into a friend&apos;s live Spotify session. Your player follows every track change,
                    matches timestamps with drift correction, and can automatically pause when they pause.
                  </p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-[var(--ink-muted)]">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="h-3.5 w-3.5 text-[var(--accent-sage)]" />
                      <span>Instant track &amp; timestamp sync</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="h-3.5 w-3.5 text-[var(--accent-sage)]" />
                      <span>Works even while waiting for a friend to press play</span>
                    </span>
                  </div>
                </div>

                {leadLiveFriend && (
                  <div className="flex items-center gap-3.5 rounded-[10px] border border-white/[0.1] bg-black/35 p-3 backdrop-blur-md">
                    <CoverArt
                      src={leadLiveFriend.cover_url}
                      alt={leadLiveFriend.track_name}
                      size="md"
                      className="h-12 w-12 shrink-0 rounded-[7px]"
                    />
                    <div className="min-w-0 max-w-[200px]">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                        <span className="truncate">{leadLiveFriend.user_name}</span>
                        <PixelEq active color={heroPalette.accent} className="h-2.5 shrink-0" />
                      </div>
                      <div className="truncate text-xs text-[var(--ink-secondary)]">
                        {leadLiveFriend.track_name}
                      </div>
                    </div>
                    <ListenAlongButton
                      userUri={leadLiveFriend.user_uri}
                      userName={leadLiveFriend.user_name}
                      accentColor={heroPalette.accent}
                      variant="pill"
                    />
                  </div>
                )}
              </div>
            )}
        </div>
      </section>

      {/* Main Content Sections (Cardless Hairline Layout) */}
      <div className="w-full space-y-10 px-6 py-8 lg:px-8">
        {/* Live Right Now Hosts */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/[0.07] pb-2.5">
            <div className="flex items-center gap-2">
              <PixelEq
                active={liveHosts.length > 0}
                color={liveHosts.length > 0 ? heroPalette.accent : undefined}
              />
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-white">
                Live right now
              </h2>
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                {liveHosts.length}
              </span>
            </div>
            <span className="text-xs text-[var(--ink-muted)]">
              One click to sync playback immediately
            </span>
          </div>

          {liveHosts.length === 0 ? (
            <p className="py-5 text-xs text-[var(--ink-muted)]">
              {hasFilter
                ? 'None of the selected listeners are actively playing right now.'
                : 'No friends are actively playing right now. You can pick someone below to wait for their next track, or enter any Spotify username.'}
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {liveHosts.map((friend) => (
                <LiveHostRow
                  key={friend.user_uri}
                  friend={friend}
                  avatarUrl={
                    friend.user_image_url ??
                    lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
                  }
                  onOpenFriend={onOpenFriend}
                  onSelectPlaylist={onSelectPlaylist}
                />
              ))}
            </div>
          )}
        </section>

        {/* Follow Any Spotify User + Wait for Circle Friends */}
        <section className="grid grid-cols-1 gap-10 border-t border-white/[0.07] pt-8 lg:grid-cols-12">
          {/* Wait for a friend from your circle */}
          <div className="space-y-3 lg:col-span-7">
            <div className="flex items-baseline justify-between gap-2 border-b border-white/[0.07] pb-2.5">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-[var(--ink-muted)]" />
                <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-white">
                  Wait for a friend
                </h2>
                <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                  {idleCandidates.length}
                </span>
              </div>
              <span className="text-xs text-[var(--ink-muted)]">
                Auto-starts when they play
              </span>
            </div>

            {idleCandidates.length === 0 ? (
              <p className="py-4 text-xs text-[var(--ink-muted)]">
                {hasFilter
                  ? 'No idle listeners match your active filter.'
                  : 'Everyone in your circle is either live above or not yet tracked.'}
              </p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {idleCandidates.slice(0, 12).map((friend) => {
                  const following = listenAlong.isFollowing(friend.user_uri);
                  return (
                    <div
                      key={friend.user_uri}
                      className={cn(
                        'group -mx-2.5 flex items-center justify-between gap-3 rounded-[8px] px-2.5 py-2.5 transition-colors',
                        following ? 'bg-white/[0.06]' : 'hover:bg-white/[0.055]',
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <UserAvatar
                          name={friend.user_name}
                          imageUrl={friend.image_url}
                          size="sm"
                          disableCrossfade
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium text-white">
                            {friend.user_name}
                          </div>
                          <div className="truncate text-xs text-[var(--ink-muted)]">
                            {friend.last_track ? (
                              <>
                                Last played {friend.last_track}
                                {friend.last_active_ms ? (
                                  <span className="font-mono text-[12px]">
                                    {' '}
                                    &middot; {formatRelativeTime(friend.last_active_ms)}
                                  </span>
                                ) : null}
                              </>
                            ) : (
                              'Idle'
                            )}
                          </div>
                        </div>
                      </div>

                      <ListenAlongButton
                        userUri={friend.user_uri}
                        userName={friend.user_name}
                        variant="compact"
                        isIdleTarget
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Follow by Spotify Username / URI / Profile Link */}
          <div className="space-y-3 lg:col-span-5">
            <div className="flex items-center gap-2 border-b border-white/[0.07] pb-2.5">
              <UserPlus className="h-4 w-4 text-[var(--ink-muted)]" />
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-white">
                Follow any Spotify user
              </h2>
            </div>

            <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
              Paste a Spotify profile link, <span className="font-mono text-white/80">spotify:user:…</span> URI,
              or username to subscribe directly to their listening activity.
            </p>

            <form onSubmit={(e) => void handleFollowCustom(e)} className="space-y-2.5 pt-1">
              <div className="flex items-center gap-2">
                <Input
                  value={customTarget}
                  onChange={(e) => {
                    setCustomTarget(e.target.value);
                    if (customError) setCustomError(null);
                    if (listenAlong.error) listenAlong.clearError();
                  }}
                  placeholder="open.spotify.com/user/... or username"
                  aria-label="Spotify username, user URI, or profile URL"
                  className="h-9 flex-1"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={!customTarget.trim() || customBusy}
                >
                  {customBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Headphones className="h-3.5 w-3.5" />
                  )}
                  <span>Follow</span>
                </Button>
              </div>

              {(customError || listenAlong.error) && (
                <div className="flex items-start gap-2 text-xs text-[var(--danger)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    {customError ||
                      formatListenAlongError(
                        listenAlong.error?.code,
                        listenAlong.error?.message,
                      )}
                  </span>
                </div>
              )}

              <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                Note: The user must have &ldquo;Share my listening activity&rdquo; enabled on Spotify for their playback to appear.
              </p>
            </form>
          </div>
        </section>

        {/* Sync Preferences (Always accessible before or during a session) */}
        <section className="space-y-4 border-t border-white/[0.07] pt-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/[0.07] pb-2.5">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-[var(--ink-muted)]" />
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-white">
                Sync preferences
              </h2>
            </div>
            <span className="text-xs text-[var(--ink-muted)]">
              Changes apply immediately and persist across sessions
            </span>
          </div>

          <ListenAlongSettingsFields
            accentColor={listenAlong.active ? heroPalette.accent : undefined}
          />
        </section>
      </div>
    </div>
  );
}
