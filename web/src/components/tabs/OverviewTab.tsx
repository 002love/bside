import { ArtistCredit, TrackLink } from '@/components/library/MusicLinks';
import { memo, useEffect, useMemo, useState } from 'react';
import { ChartNoAxesColumn, Sparkles } from 'lucide-react';
import { TopArtists, TopTracks } from '@/components/friend/FriendListening';
import { LoadError, SectionHeading, SkeletonRows } from '@/components/friend/parts';
import { sameUser } from '@/components/friend/people';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { useCoverAccent } from '@/lib/extractColor';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { ActivityHeatmap } from '@/components/ActivityHeatmap';
import { EmptyState } from '@/components/EmptyState';
import { findUsualHours, formatPeriod, formatUsualHours } from '@/components/friend/friendStats';
import { InfoTooltip } from '@/components/InfoTooltip';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { PlayableCover } from '@/components/PlaybackActions';
import { PlaylistCover } from '@/components/PlaylistCover';
import { RollingNumber } from '@/components/RollingNumber';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { buildApiUrl, isOverview, overviewUrl } from '@/lib/pageRequests';
import { describeChange, playsChange } from '@/lib/periodChange';
import { placesOfRecord } from '@/lib/songPlaces';
import { spotifyHistoryShare } from '@/lib/spotifyHistory';
import {
  cn,
  formatContextLabel,
  formatMinutesTotal,
  formatRelativeTime,
  formatTotalTime,
  matchesSelectedUsers,
} from '@/lib/utils';
import {
  buildUsersParam,
  type AvatarMap,
  type OverviewResponse,
  type PreviousPeriodSummary,
  type StatsSummary,
  type TopTrackStat,
} from '@/types/api';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

type RhythmMode = 'charts' | 'heatmap';

export interface OverviewTabProps {
  selectedUsers: string[];
  days: number | null;
  refreshTick: number;
  avatarMap: AvatarMap;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenFriend?: (userUri: string) => void;
}

interface CustomTooltipPayloadItem {
  value?: number;
  name?: string;
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: CustomTooltipPayloadItem[];
  label?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const val = payload[0]?.value ?? 0;

  return (
    <div className="bside-popover px-3 py-2 text-xs">
      <div className="text-[12px] font-medium text-[var(--ink-secondary)]">{label}</div>
      <div className="mt-0.5 text-xs font-semibold text-white tabular-nums">
        {val.toLocaleString()} {val === 1 ? 'play' : 'plays'}
      </div>
    </div>
  );
}

const chartMargin = { top: 6, right: 8, left: -24, bottom: 0 };
const chartTick = { fill: 'var(--chart-axis)', fontSize: 11 };
const chartAxis = { stroke: 'var(--chart-grid)' };
const activeDot = { r: 4, fill: 'var(--chart-1)', stroke: '#09090b', strokeWidth: 2 };
const lineCursor = { stroke: 'rgba(255,255,255,0.16)', strokeWidth: 1 };
const barCursor = { fill: 'rgba(255,255,255,0.04)' };
const barRadius: [number, number, number, number] = [5, 5, 0, 0];
const chartTooltip = <ChartTooltip />;
const hourLabel = (value: string | number) => `${value}:00`;

const RhythmCharts = memo(function RhythmCharts({ stats }: { stats: StatsSummary }) {
  const hourlyData = useMemo(() => {
    return stats.hourly.map((plays, hour) => ({
      shortHour: `${String(hour).padStart(2, '0')}`,
      plays,
    }));
  }, [stats]);

  const weekdayData = useMemo(() => {
    return stats.weekday.map((plays, idx) => ({
      day: WEEKDAYS[idx] ?? `Day ${idx + 1}`,
      plays,
    }));
  }, [stats]);

  return (
    <div className="grid grid-cols-1 gap-8 @min-[800px]/page:grid-cols-2 @min-[800px]/page:gap-0">
      {/* Hourly Area Chart */}
      <div className="@min-[800px]/page:pr-8">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[13px] font-medium text-white">
            Plays by hour
          </span>
          <span className="flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)]">
            <span className="h-2 w-2 rounded-full bg-[var(--chart-1)]" />
            24-hour distribution
          </span>
        </div>
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={hourlyData}
              margin={chartMargin}
            >
              <defs>
                <linearGradient id="bsideHourlyFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.36} />
                  <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid
                stroke="var(--chart-grid)"
                strokeDasharray="2 4"
                vertical={false}
              />
              <XAxis
                dataKey="shortHour"
                tick={chartTick}
                axisLine={chartAxis}
                tickLine={false}
                interval={2}
              />
              <YAxis
                tick={chartTick}
                axisLine={false}
                tickLine={false}
                allowDecimals={false}
              />
              <RechartsTooltip
                isAnimationActive={false}
                cursor={lineCursor}
                content={chartTooltip}
                labelFormatter={hourLabel}
              />
              <Area
                isAnimationActive={false}
                type="monotone"
                dataKey="plays"
                stroke="var(--chart-1)"
                strokeWidth={2}
                fill="url(#bsideHourlyFill)"
                activeDot={activeDot}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Weekday Bar Chart */}
      <div className="@min-[800px]/page:border-l @min-[800px]/page:border-white/[0.07] @min-[800px]/page:pl-8">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[13px] font-medium text-white">
            Plays by weekday
          </span>
          <span className="flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)]">
            <span className="h-2 w-2 rounded-full bg-[var(--chart-1)]" />
            Monday to Sunday
          </span>
        </div>
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={weekdayData}
              margin={chartMargin}
            >
              <CartesianGrid
                stroke="var(--chart-grid)"
                strokeDasharray="2 4"
                vertical={false}
              />
              <XAxis
                dataKey="day"
                tick={chartTick}
                axisLine={chartAxis}
                tickLine={false}
              />
              <YAxis
                tick={chartTick}
                axisLine={false}
                tickLine={false}
                allowDecimals={false}
              />
              <RechartsTooltip
                isAnimationActive={false}
                cursor={barCursor}
                content={chartTooltip}
              />
              <Bar
                isAnimationActive={false}
                dataKey="plays"
                fill="var(--chart-1)"
                radius={barRadius}
                maxBarSize={38}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
});

// Only the comparison depends on the clock. Do not refresh every row at mount or
// on each minute boundary.
function PeriodChange({
  stats, doubled, days,
}: {
  stats: StatsSummary;
  doubled: PreviousPeriodSummary;
  days: number;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let id: number | undefined;
    const stop = () => {
      if (id !== undefined) {
        window.clearInterval(id);
        id = undefined;
      }
    };
    const start = () => {
      if (id !== undefined || document.visibilityState === 'hidden') return;
      id = window.setInterval(() => setNow(Date.now()), 60_000);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        setNow(Date.now());
        start();
      }
    };
    start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
  const change = playsChange(stats, doubled, days, now);
  if (change == null) return null;
  return (
    <>
      {', '}
      <span className="font-semibold text-white">{describeChange(change, days)}</span>
    </>
  );
}

const ListeningRhythmSection = memo(function ListeningRhythmSection({
  stats,
  days,
}: {
  stats: StatsSummary;
  days: number | null;
}) {
  const [rhythmMode, setRhythmMode] = useState<RhythmMode>('heatmap');

  return (
    <section className="border-y border-white/[0.07] py-7">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-5">
        <SectionHeading title="Listening rhythm" />

        <div
          role="tablist"
          aria-label="Listening rhythm view"
          className="isolate inline-flex items-center rounded-full border border-white/[0.08] bg-white/[0.03] p-1"
        >
          {(
            [
              { id: 'charts', label: 'Activity' },
              { id: 'heatmap', label: 'Heatmap' },
            ] as const
          ).map((tab) => {
            const active = rhythmMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setRhythmMode(tab.id)}
                className={cn(
                  'tactile-press relative rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                  active
                    ? 'bg-white/[0.11] text-white ring-1 ring-inset ring-white/[0.1]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {rhythmMode === 'charts' ? (
        <RhythmCharts stats={stats} />
      ) : (
        <ActivityHeatmap stats={stats} days={days} />
      )}
    </section>
  );
});

/** The group page owns its query. The personal page already has it for the portrait and Overview. */
export const OverviewTab = memo(function OverviewTab(props: OverviewTabProps) {
  const { selectedUsers, days, refreshTick } = props;
  const users = buildUsersParam(selectedUsers);
  const overview = useScopedResource({
    owner: users ?? 'everyone',
    url: overviewUrl(users, days),
    days,
    refreshTick,
    isValid: isOverview,
  });

  return (
    <div className="px-5 pb-12 @min-[600px]/page:px-8">
      <ListeningStats {...props} overview={overview} />
    </div>
  );
});

interface ListeningStatsProps extends OverviewTabProps {
  overview: ReturnType<typeof useScopedResource<OverviewResponse>>;
  personal?: boolean;
}

export const ListeningStats = memo(function ListeningStats({
  overview,
  personal,
  ...props
}: ListeningStatsProps) {
  if (overview.failed) return <LoadError what="listening stats" onRetry={overview.retry} />;
  if (!overview.data) return <SkeletonRows count={5} />;
  const { stats, friends_summary } = overview.data;
  if (!stats.total_plays || (personal && !friends_summary.some((f) => sameUser(f.user_uri, props.selectedUsers[0])))) {
    return (
      <EmptyState
        icon={ChartNoAxesColumn}
        title="No plays in this period"
        description="Try a longer period or listen to music with bside open."
      />
    );
  }
  return (
    <div aria-busy={overview.stale} className={cn('transition-opacity', overview.stale && 'opacity-60')}>
      <OverviewContent
        {...props}
        days={overview.dataDays}
        data={overview.data}
        personal={personal}
      />
    </div>
  );
});

const MostPlayed = memo(function MostPlayed({ track }: { track: TopTrackStat }) {
  const palette = useCoverAccent(track.cover_url, track.track_uri || track.track_name);
  return (
    <div className="flex min-w-0 items-center gap-[clamp(14px,2.4cqw,26px)]">
      <PlayableCover
        src={track.cover_url}
        trackUri={track.track_uri}
        trackName={track.track_name}
        accentColor={palette.accent}
        size="xl"
        disableCrossfade
        className="size-[clamp(84px,14cqw,152px)] shrink-0 shadow-xl"
      />
      <div className="min-w-0">
        <p className="text-[13px] font-medium" style={{ color: palette.accent }}>
          Most played · {track.play_count.toLocaleString()} {track.play_count === 1 ? 'play' : 'plays'}
        </p>
        <TrackLink
          track={track}
          className="mt-1 line-clamp-2 max-w-full text-left font-display [overflow-wrap:anywhere] text-[clamp(20px,3.2cqw,36px)] leading-tight font-bold tracking-[-0.035em] text-white hover:underline"
        />
        <p className="mt-1 truncate text-[15px] text-[var(--ink-secondary)]">
          <ArtistCredit name={track.artist_name} uri={track.artist_uri} />
        </p>
      </div>
    </div>
  );
});

/** What was played from, and when the songs came out. */
const SourcesAndDecades = memo(function SourcesAndDecades({ stats }: { stats: StatsSummary }) {
  const maxContext = stats.context_breakdown[0]?.[1] ?? 1;
  const playsWithSource = stats.context_breakdown.reduce((sum, [, plays]) => sum + plays, 0);
  const maxDecade = stats.release_decades[0]?.[1] ?? 1;

  const deepCut =
    stats.most_obscure_track ??
    (stats as unknown as { deep_cut_track?: [string, string, number] | null }).deep_cut_track ??
    null;

  return (
    <section
      className="grid grid-cols-1 gap-10 border-b border-white/[0.07] py-8 @min-[800px]/page:grid-cols-2"
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 340px' }}
    >
      <div>
        <div className="pb-4">
          <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
            Listening sources
          </h2>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Playlists, albums, and Liked Songs
          </p>
        </div>

        <div className="space-y-4 border-t border-white/[0.07] pt-5">
          {stats.context_breakdown.length === 0 && (
            <p className="text-[13px] text-[var(--ink-secondary)]">
              Spotify’s history leaves this out. It fills up with the songs you play from now on.
            </p>
          )}
          {stats.context_breakdown.map(([ctx, plays]) => {
            const share = Math.round((plays / playsWithSource) * 100);
            const pct = Math.max(3, (plays / maxContext) * 100);
            return (
              <div key={ctx} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-white">
                    {formatContextLabel(ctx)}
                  </span>
                  <span className="text-[var(--ink-secondary)] tabular-nums">
                    {plays.toLocaleString()} · {share}%
                  </span>
                </div>
                <div className="h-[4px] overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    style={{ width: `${pct}%` }}
                    className="h-full rounded-full bg-[var(--accent-blue)]/85"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <div className="pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                Release decades
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Era distribution of played tracks
              </p>
            </div>
            {deepCut && (
              <InfoTooltip
                content="Least popular track listened to in this period (lowest Spotify 0–100 score)"
                side="top"
              >
                <span className="inline-flex items-center gap-1.5 text-xs text-[var(--accent-ember)]">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Deep cut · Pop {deepCut[2]}</span>
                </span>
              </InfoTooltip>
            )}
          </div>

          {deepCut && (
            <div className="mt-3 flex items-center gap-2 border-l-2 border-[var(--accent-ember)]/70 pl-3 text-xs">
              <span className="truncate font-medium text-white">{deepCut[1]}</span>
              <span className="text-[var(--ink-muted)]">·</span>
              <span className="truncate text-[var(--ink-secondary)]">{deepCut[0]}</span>
            </div>
          )}
        </div>

        <div className="space-y-4 border-t border-white/[0.07] pt-5">
          {stats.release_decades.length === 0 ? (
            <p className="text-xs text-[var(--ink-muted)]">
              No release metadata available yet.
            </p>
          ) : (
            stats.release_decades.map(([decade, plays]) => {
              const pct = Math.max(3, (plays / maxDecade) * 100);
              return (
                <div key={decade} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-white tabular-nums">{decade}</span>
                    <span className="text-[var(--ink-secondary)] tabular-nums">
                      {plays.toLocaleString()}
                    </span>
                  </div>
                  <div className="h-[4px] overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      style={{ width: `${pct}%` }}
                      className="h-full rounded-full bg-[var(--accent-ember)]/85"
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
});

/** Drawn with every look for news as well, because it says how long ago things were. */
function OverviewContent({
  selectedUsers, days, refreshTick, avatarMap, onSelectPlaylist, onOpenFriend, personal, data,
}: Omit<ListeningStatsProps, 'overview'> & { data: OverviewResponse }) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const stats = data.stats;
  const users = buildUsersParam(selectedUsers);
  // Only older servers need a separate request for the previous period.
  const previous = useScopedResource({
    owner: users ?? 'everyone',
    url: buildApiUrl('/api/overview', { users, days: days == null ? null : days * 2, include_friends: 0 }),
    enabled: days != null && data.previous_period === undefined,
    isValid: isOverview,
    refreshTick,
  });

  const trackCoverLookup = useMemo(() => {
    const map = new Map<
      string,
      { coverUrl: string | null; spotifyUrl: string; trackUri: string }
    >();
    for (const listen of data.recent_listens) {
      const key = `${listen.artist_name.toLowerCase()}||${listen.track_name.toLowerCase()}`;
      if (!map.has(key)) {
        map.set(key, {
          coverUrl: listen.cover_url,
          spotifyUrl: listen.spotify_url,
          trackUri: listen.track_uri,
        });
      }
    }
    return map;
  }, [data.recent_listens]);

  const topTracks = useMemo<TopTrackStat[]>(() => {
    if (stats.top_tracks_detailed && stats.top_tracks_detailed.length > 0) {
      return stats.top_tracks_detailed;
    }
    return stats.top_tracks.map(([artist, track, plays]) => {
      const match = trackCoverLookup.get(`${artist.toLowerCase()}||${track.toLowerCase()}`);
      return {
        track_uri: match?.trackUri ?? '',
        track_name: track,
        artist_name: artist,
        cover_url: match?.coverUrl ?? null,
        spotify_url: match?.spotifyUrl ?? '',
        play_count: plays,
      };
    });
  }, [stats, trackCoverLookup]);

  const onePerson = selectedUsers.length === 1;
  const friendsSummary = useMemo(
    () =>
      onePerson
        ? []
        : data.friends_summary.filter((f) =>
            matchesSelectedUsers(selectedUsers, f.user_uri, f.user_name),
          ),
    [onePerson, data.friends_summary, selectedUsers],
  );
  const recentListens = useMemo(
    () =>
      data.recent_listens.filter((l) =>
        matchesSelectedUsers(selectedUsers, l.user_uri, l.user_name),
      ),
    [data.recent_listens, selectedUsers],
  );
  const doubled = data.previous_period === undefined
    ? previous.stale ? null : previous.data?.stats
    : data.previous_period;
  const usualHours = useMemo(() => findUsualHours(stats.hourly), [stats.hourly]);
  const historyShare = spotifyHistoryShare(stats);

  const judgedPlays = stats.skipped_plays + stats.completed_plays;
  const completionRate = judgedPlays > 0 ? (stats.completed_plays / judgedPlays) * 100 : null;
  const details = [
    ['Active days', stats.active_days.toLocaleString()],
    ['Sessions', stats.session_count.toLocaleString()],
    ['Average session', stats.avg_session_ms ? formatTotalTime(stats.avg_session_ms) : null],
    ['Current streak', `${stats.current_streak_days}d`],
    ['Best streak', `${stats.longest_streak_days}d`],
    ['Completed', completionRate != null ? `${completionRate.toFixed(0)}%` : null],
    ['Skipped', stats.skipped_plays.toLocaleString()],
  ];
  return (
    <div className="w-full">
      <section className="grid items-center gap-x-10 gap-y-5 pt-1 pb-8 @min-[700px]/page:grid-cols-2">
        <div>
          <p className="text-[14px] text-[var(--ink-secondary)]">
            Listening time {formatPeriod(days, stats.first_played_ms)}
          </p>
          <p
            className="mt-1 font-display text-[clamp(38px,6.3cqw,74px)] leading-[1.1] font-bold tracking-[-0.055em] text-white"
            title={formatMinutesTotal(stats.total_listened_ms)}
          >
            <RollingNumber value={formatTotalTime(stats.total_listened_ms)} />
          </p>
          <p className="mt-3 text-[15px] leading-relaxed text-[var(--ink-secondary)]">
            <span className="font-semibold text-white">{stats.total_plays.toLocaleString()} {stats.total_plays === 1 ? 'play' : 'plays'}</span>
            {historyShare && `, ${historyShare}`}
            {days != null && doubled && <PeriodChange stats={stats} doubled={doubled} days={days} />}
          </p>
          <p className="text-[14px] leading-relaxed text-[var(--ink-secondary)]">
            {stats.unique_tracks.toLocaleString()} {stats.unique_tracks === 1 ? 'track' : 'tracks'} by{' '}
            {stats.unique_artists.toLocaleString()} {stats.unique_artists === 1 ? 'artist' : 'artists'}
          </p>
        </div>
        {topTracks[0] && <MostPlayed track={topTracks[0]} />}
      </section>

      <div className="grid min-w-0 grid-cols-1 gap-x-12 gap-y-7 pb-8 @min-[850px]/page:grid-cols-2">
        <TopTracks tracks={topTracks} accentColor="var(--accent-ember)" />
        <TopArtists stats={stats} />
      </div>
      <ListeningRhythmSection stats={stats} days={days} />
      <div className="border-b border-white/[0.07] py-7">
        {usualHours && (
          <p className="mb-5 text-[16px] font-medium text-white">
            {personal ? 'You listen mostly' : 'Most plays are'} {formatUsualHours(usualHours)}.
          </p>
        )}
        <dl className="flex flex-wrap gap-x-[clamp(24px,4cqw,64px)] gap-y-5">
          {details.map(([label, value]) => value && (
            <div key={label}>
              <dt className="text-[13px] text-[var(--ink-secondary)]">{label}</dt>
              <dd className="mt-1 text-[20px] font-semibold tracking-tight text-white tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <SourcesAndDecades stats={stats} />

      {/* Listeners & Recent Listens */}
      {!personal && (friendsSummary.length > 0 || recentListens.length > 0) && (
        <section
          className={cn('grid gap-10 py-8', friendsSummary.length > 0 && '@min-[850px]/page:grid-cols-2')}
          style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 560px' }}
        >
          {friendsSummary.length > 0 && (
            <div className="flex flex-col">
              <div className="pb-4">
                <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                  Listeners
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                  {selectedUsers.length > 0 ? 'The people you picked' : 'Everyone in your circle'}
                </p>
              </div>

              <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
                {friendsSummary.slice(0, 8).map((friend) => {
                  const avatarUrl =
                    friend.image_url ??
                    lookupAvatar(avatarMap, friend.user_uri, friend.user_name);

                  return (
                    <button
                      key={friend.user_uri}
                      type="button"
                      onClick={() => onOpenFriend?.(friend.user_uri)}
                      className="tactile-press -mx-2.5 flex w-[calc(100%+20px)] cursor-pointer items-center justify-between gap-3 rounded-[8px] px-2.5 py-2.5 text-left transition-colors hover:bg-white/[0.055]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <UserAvatar
                          disableCrossfade
                          name={friend.user_name}
                          imageUrl={avatarUrl}
                          size="sm"
                          isLive={friend.is_live}
                          isSelf={friend.is_self}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-white">
                              {friend.user_name}
                            </span>
                            {friend.is_self && (
                              <span className="text-[12px] text-[var(--ink-muted)]">· You</span>
                            )}
                          </div>
                          <div className="truncate text-xs text-[var(--ink-secondary)]">
                            {friend.latest_track_name} · {friend.latest_artist_name}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 text-right">
                        <div className="text-xs font-medium text-white tabular-nums">
                          {friend.total_plays.toLocaleString()}
                        </div>
                        <div className="text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {formatRelativeTime(friend.last_active_ms)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {recentListens.length > 0 && (
            <div className="flex flex-col">
              <div className="pb-4">
                <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                  Recent listens
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                  Latest recorded plays in this scope
                </p>
              </div>

              <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
                {recentListens.slice(0, 8).map((listen) => {
                  const avatarUrl =
                    listen.user_image_url ??
                    lookupAvatar(avatarMap, listen.user_uri, listen.user_name);
                  const contextLabel =
                    listen.context_name || formatContextLabel(listen.context_type);
                  const canOpenPlaylist = Boolean(listen.context_uri && onSelectPlaylist);

                  return (
                    <div
                      key={listen.id}
                      onContextMenu={(e) =>
                        openTrackMenu(e, {
                          trackUri: listen.track_uri,
                          trackName: listen.track_name,
                          artistNames: listen.artist_name,
                          coverUrl: listen.cover_url,
                          spotifyUrl: listen.spotify_url,
                          userUri: listen.user_uri,
                          userName: listen.user_name,
                          ...placesOfRecord(listen),
                          contextUri: listen.context_uri,
                          contextType: listen.context_type,
                          contextLabel,
                          onOpenFriend,
                          onSelectPlaylist,
                        })
                      }
                      className="group -mx-2.5 flex items-center justify-between gap-3 rounded-[8px] px-2.5 py-2.5 transition-colors hover:bg-white/[0.055]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <PlayableCover
                          disableCrossfade
                          src={listen.cover_url}
                          trackUri={listen.track_uri}
                          trackName={listen.track_name}
                          size="sm"
                          hoverZoom
                        />
                        <div className="min-w-0">
                          <TrackLink track={listen} className="block max-w-full cursor-pointer truncate text-[13px] font-medium text-white hover:underline" />
                          <div className="truncate text-xs text-[var(--ink-secondary)]">
                            <ArtistCredit name={listen.artist_name} uri={listen.artist_uri} all={listen.all_artists} />
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-muted)]">
                            <button
                              type="button"
                              onClick={() => onOpenFriend?.(listen.user_uri)}
                              className="tactile-press inline-flex items-center gap-1.5 text-[var(--ink-secondary)] transition-colors hover:text-white cursor-pointer"
                            >
                              <UserAvatar
                                disableCrossfade
                                name={listen.user_name}
                                imageUrl={avatarUrl}
                                size="xs"
                              />
                              <span className="max-w-[110px] truncate">{listen.user_name}</span>
                            </button>
                            {canOpenPlaylist && listen.context_uri && (
                              <>
                                <span aria-hidden="true">·</span>
                                <button
                                  type="button"
                                  onClick={() => onSelectPlaylist?.(listen.context_uri!)}
                                  className="tactile-press inline-flex max-w-[150px] items-center gap-1.5 text-[var(--ink-muted)] transition-colors hover:text-[var(--accent-ember)] cursor-pointer"
                                  title="Open playlist in Playlists tab"
                                >
                                  <PlaylistCover
                                    disableCrossfade
                                    name={contextLabel}
                                    imageUrl={listen.context_image_url}
                                    contextType={listen.context_type}
                                    contextUri={listen.context_uri}
                                    isPrivate={listen.context_is_private}
                                    size="xs"
                                  />
                                  <span className="truncate">{contextLabel}</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        <RowSaveButton
                          song={{
                            uri: listen.track_uri,
                            name: listen.track_name,
                            artistNames: listen.artist_name,
                            coverUrl: listen.cover_url,
                          }}
                        />
                        <span className="min-w-[60px] text-right text-[12px] tabular-nums text-[var(--ink-muted)]">
                          {formatRelativeTime(listen.played_at_ms)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {contextMenu}
    </div>
  );
}
