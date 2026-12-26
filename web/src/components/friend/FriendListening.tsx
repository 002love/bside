import { useState, type ReactNode } from 'react';
import { ArrowRight, Lock } from 'lucide-react';
import { FriendMatch, type FriendMatchProps } from '@/components/friend/FriendMatch';
import {
  findUsualHours,
  formatUsualHours,
  formatListeningTime,
  formatPeriod,
  playedFrom,
  showsPrivateLock,
} from '@/components/friend/friendStats';
import { HourChart } from '@/components/friend/HourChart';
import {
  EmptyNote,
  LIST_ROW_CLASS,
  LoadError,
  SectionHeading,
  SkeletonRows,
  TEXT_BUTTON_CLASS,
} from '@/components/friend/parts';
import { sameUser, type FriendPerson } from '@/components/friend/people';
import type { ResourceView } from '@/components/friend/useScopedResource';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { PixelEq } from '@/components/PixelEq';
import { PlayableCover } from '@/components/PlaybackActions';
import { PlaylistCover } from '@/components/PlaylistCover';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import {
  cn,
  formatRelativeTime,
  isInspectableContext,
  spotifyUriToUrl,
} from '@/lib/utils';
import { placesOfRecord } from '@/lib/songPlaces';
import type { ListenRecord, OverviewResponse, StatsSummary, TopTrackStat } from '@/types/api';

const COLLAPSED_ROWS = 5;
const TITLE_CLASS = 'block truncate text-[14px] font-medium text-white';
const SUBTITLE_CLASS = 'truncate text-[13px] text-[var(--ink-secondary)]';
const COVER_CLASS = 'h-10 w-10';

export interface FriendListeningProps {
  person: FriendPerson;
  overview: ResourceView<OverviewResponse> & { retry: () => void };
  /** Null for yourself, or when we don't know who you are. */
  match: Pick<FriendMatchProps, 'self' | 'overlap'> | null;
  /** The person's own color, for their chart. */
  accentColor: string;
  /** Color of the track playing now, for its "Now" marker. */
  liveColor: string;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenHistory?: (userUri: string) => void;
}

export function FriendListening({
  person,
  overview,
  match,
  accentColor,
  liveColor,
  onOpenFriend,
  onSelectPlaylist,
  onOpenHistory,
}: FriendListeningProps) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  if (overview.failed) {
    return <LoadError what="their listening" onRetry={overview.retry} />;
  }
  if (!overview.data) {
    return (
      <div className="space-y-8">
        <div aria-hidden="true" className="h-4 w-96 max-w-full rounded bg-white/[0.06]" />
        <div className="grid grid-cols-1 gap-x-12 gap-y-8 lg:grid-cols-2">
          <SkeletonRows count={COLLAPSED_ROWS} />
          <SkeletonRows count={COLLAPSED_ROWS} />
        </div>
      </div>
    );
  }

  const { stats, friends_summary: summaries } = overview.data;
  // The server matches people loosely, so make sure these numbers can be theirs at all.
  const isKnownListener = summaries.some((f) => sameUser(f.user_uri, person.uri));
  if (stats.total_plays === 0 || !isKnownListener) {
    return <NoPlays person={person} days={overview.dataDays} />;
  }

  const recent = overview.data.recent_listens.filter((l) => sameUser(l.user_uri, person.uri));

  return (
    <div
      className={cn('space-y-8 transition-opacity duration-200', overview.stale && 'opacity-60')}
      aria-busy={overview.stale}
    >
      <ListeningSummary stats={stats} days={overview.dataDays} />

      {match && <FriendMatch person={person} {...match} />}

      <div className="grid grid-cols-1 gap-x-12 gap-y-8 lg:grid-cols-2">
        <TopList
          title="Top tracks"
          items={stats.top_tracks_detailed ?? []}
          empty="No tracks yet."
          renderItem={(track, index) => (
            <TopTrackRow
              key={track.track_uri || `${track.artist_name}-${track.track_name}`}
              track={track}
              rank={index + 1}
              accentColor={accentColor}
              onContextMenu={(event) =>
                openTrackMenu(event, {
                  trackUri: track.track_uri,
                  trackName: track.track_name,
                  artistNames: track.artist_name,
                  coverUrl: track.cover_url,
                  spotifyUrl: track.spotify_url,
                })
              }
            />
          )}
        />
        <TopList
          title="Top artists"
          items={stats.top_artists}
          empty="No artists yet."
          renderItem={([artist, plays], index) => (
            <li key={artist} className={LIST_ROW_CLASS}>
              <Rank value={index + 1} />
              <div className="min-w-0 flex-1">
                <span className={TITLE_CLASS}>{artist}</span>
                <div className={cn(SUBTITLE_CLASS, 'tabular-nums')}>
                  {formatShare(plays, stats.total_plays)}
                </div>
              </div>
              <PlayCount plays={plays} />
            </li>
          )}
        />
      </div>

      <div className="grid grid-cols-1 gap-x-12 gap-y-8 border-t border-white/[0.07] pt-7 lg:grid-cols-2">
        <section className="min-w-0">
          <SectionHeading
            title="Recent plays"
            action={
              onOpenHistory && (
                <button
                  type="button"
                  onClick={() => onOpenHistory(person.uri)}
                  aria-label={`See everything ${person.isSelf ? 'you' : person.name} played`}
                  className={cn(TEXT_BUTTON_CLASS, '-mr-2.5')}
                >
                  See all
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )
            }
          />
          {recent.length === 0 ? (
            <EmptyNote>No recent plays to show.</EmptyNote>
          ) : (
            <ul className="mt-2">
              {recent.map((listen, index) => (
                <RecentPlayRow
                  key={listen.id}
                  listen={listen}
                  playing={
                    index === 0 &&
                    Boolean(person.live?.playing) &&
                    person.live?.track_uri === listen.track_uri
                  }
                  accentColor={liveColor}
                  onSelectPlaylist={onSelectPlaylist}
                  onContextMenu={(event) =>
                    openTrackMenu(event, {
                      trackUri: listen.track_uri,
                      trackName: listen.track_name,
                      artistNames: listen.artist_name,
                      coverUrl: listen.cover_url,
                      spotifyUrl: listen.spotify_url,
                      userUri: listen.user_uri,
                      userName: person.name,
                      isSelf: person.isSelf,
                      ...placesOfRecord(listen),
                      contextUri: listen.context_uri,
                      contextType: listen.context_type,
                      contextLabel: contextLabelOf(listen),
                      onOpenFriend,
                      onSelectPlaylist,
                    })
                  }
                />
              ))}
            </ul>
          )}
        </section>

        <HourChart
          title={person.isSelf ? 'When you listen' : 'When they listen'}
          hourly={stats.hourly}
          accentColor={accentColor}
        />
      </div>
      {contextMenu}
    </div>
  );
}

function ListeningSummary({ stats, days }: { stats: StatsSummary; days: number | null }) {
  const usual = findUsualHours(stats.hourly);
  return (
    <p className="max-w-4xl text-[15px] leading-relaxed text-[var(--ink-secondary)] tabular-nums">
      <strong className="font-semibold text-white">
        {stats.total_plays.toLocaleString()} {stats.total_plays === 1 ? 'play' : 'plays'}
      </strong>{' '}
      {formatPeriod(days, stats.first_played_ms)}
      {stats.total_listened_ms > 0 && (
        <>
          , about{' '}
          <strong className="font-semibold text-white">
            {formatListeningTime(stats.total_listened_ms)}
          </strong>{' '}
          of listening
        </>
      )}
      {usual && (
        <>
          , mostly{' '}
          <strong className="font-semibold whitespace-nowrap text-white">
            {formatUsualHours(usual)}
          </strong>
        </>
      )}
      .
    </p>
  );
}

function NoPlays({ person, days }: { person: FriendPerson; days: number | null }) {
  const artists = person.profile?.recently_played_artists ?? [];
  const who = person.isSelf ? 'you' : person.name;
  return (
    <div className="space-y-6">
      <EmptyNote>
        {days != null
          ? `Nothing from ${who} was recorded ${formatPeriod(days)}. Try a longer time range.`
          : `Nothing from ${who} has been recorded yet.`}
      </EmptyNote>
      {artists.length > 0 && (
        <section>
          <SectionHeading
            title="Recently played artists"
            detail={`From ${person.isSelf ? 'your' : 'their'} Spotify profile`}
          />
          <ul className="mt-1 flex flex-wrap gap-x-5">
            {artists.map((artist) => {
              const url = spotifyUriToUrl(artist.uri);
              return (
                <li key={artist.uri || artist.name} className="flex min-h-10 items-center text-[14px]">
                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="py-2 text-white hover:underline"
                    >
                      {artist.name}
                    </a>
                  ) : (
                    <span className="text-white">{artist.name}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function TopList<T>({
  title,
  items,
  empty,
  renderItem,
}: {
  title: string;
  items: readonly T[];
  empty: string;
  renderItem: (item: T, index: number) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? items : items.slice(0, COLLAPSED_ROWS);

  return (
    <section className="min-w-0">
      <SectionHeading
        title={title}
        action={
          items.length > COLLAPSED_ROWS && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              aria-label={expanded ? `Show fewer ${title.toLowerCase()}` : `Show more ${title.toLowerCase()}`}
              className={cn(TEXT_BUTTON_CLASS, '-mr-2.5')}
            >
              {expanded ? 'Show less' : `Show ${items.length}`}
            </button>
          )
        }
      />
      {items.length === 0 ? (
        <EmptyNote>{empty}</EmptyNote>
      ) : (
        <ol className="mt-2">{visible.map(renderItem)}</ol>
      )}
    </section>
  );
}

function Rank({ value }: { value: number }) {
  return (
    <span className="w-5 shrink-0 text-[13px] text-[var(--ink-secondary)] tabular-nums">
      {value}
    </span>
  );
}

function PlayCount({ plays }: { plays: number }) {
  return (
    <span className="min-w-[56px] shrink-0 text-right text-[13px] text-[var(--ink-secondary)] tabular-nums">
      {plays.toLocaleString()} {plays === 1 ? 'play' : 'plays'}
    </span>
  );
}

function formatShare(plays: number, total: number): string {
  const share = total > 0 ? (plays / total) * 100 : 0;
  return share < 1 ? 'Less than 1% of plays' : `${Math.round(share)}% of plays`;
}

/** Track name and artist as one link, so the target is as tall as the row's text. */
function TrackText({
  name,
  url,
  children,
}: {
  name: string;
  url: string | null;
  children: ReactNode;
}) {
  const subtitle = <span className={cn(SUBTITLE_CLASS, 'block')}>{children}</span>;
  if (!url) {
    return (
      <div className="min-w-0 flex-1">
        <span className={TITLE_CLASS}>{name}</span>
        {subtitle}
      </div>
    );
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={`Open ${name} in Spotify`}
      className="group/link min-w-0 flex-1 rounded-[4px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
    >
      <span className={cn(TITLE_CLASS, 'group-hover/link:underline')}>{name}</span>
      {subtitle}
    </a>
  );
}

type RowMenuHandler = (event: React.MouseEvent) => void;

function TopTrackRow({
  track,
  rank,
  accentColor,
  onContextMenu,
}: {
  track: TopTrackStat;
  rank: number;
  accentColor: string;
  onContextMenu: RowMenuHandler;
}) {
  return (
    <li onContextMenu={onContextMenu} className={LIST_ROW_CLASS}>
      <Rank value={rank} />
      <PlayableCover
        src={track.cover_url}
        trackUri={track.track_uri}
        trackName={track.track_name}
        accentColor={accentColor}
        size="sm"
        disableCrossfade
        className={COVER_CLASS}
      />
      <TrackText name={track.track_name} url={track.spotify_url || null}>
        {track.artist_name}
      </TrackText>
      <RowSaveButton
        song={{
          uri: track.track_uri,
          name: track.track_name,
          artistNames: track.artist_name,
          coverUrl: track.cover_url,
        }}
      />
      <PlayCount plays={track.play_count} />
    </li>
  );
}

function contextLabelOf(listen: ListenRecord): string | null {
  return playedFrom({
    type: listen.context_type,
    uri: listen.context_uri,
    name: listen.context_name,
    isPrivate: listen.context_is_private,
  });
}

function RecentPlayRow({
  listen,
  playing,
  accentColor,
  onSelectPlaylist,
  onContextMenu,
}: {
  listen: ListenRecord;
  playing: boolean;
  accentColor: string;
  onSelectPlaylist?: (contextUri: string) => void;
  onContextMenu: RowMenuHandler;
}) {
  const label = contextLabelOf(listen);
  const locked = showsPrivateLock(listen.context_is_private, listen.context_type);
  const contextUri = listen.context_uri;
  const canOpen = Boolean(
    contextUri && onSelectPlaylist && isInspectableContext(listen.context_type, contextUri),
  );
  const contextContent = label && (
    <>
      <PlaylistCover
        name={label}
        imageUrl={listen.context_image_url}
        contextType={listen.context_type}
        contextUri={contextUri}
        size="xs"
        disableCrossfade
      />
      {locked && <Lock aria-label="Private" className="h-3 w-3 shrink-0 text-[var(--warning)]" />}
      <span className="truncate">{label}</span>
    </>
  );
  const contextClass =
    'hidden min-h-8 w-44 shrink-0 items-center gap-2 rounded-[6px] px-1.5 text-left text-[13px] text-[var(--ink-secondary)] xl:flex';

  return (
    <li onContextMenu={onContextMenu} className={LIST_ROW_CLASS}>
      <PlayableCover
        src={listen.cover_url}
        trackUri={listen.track_uri}
        trackName={listen.track_name}
        accentColor={accentColor}
        size="sm"
        disableCrossfade
        className={COVER_CLASS}
      />
      <TrackText name={listen.track_name} url={listen.spotify_url || null}>
        {listen.all_artists || listen.artist_name}
        {label && <span className="xl:hidden"> · {label}</span>}
      </TrackText>

      {contextContent && canOpen && contextUri ? (
        <button
          type="button"
          onClick={() => onSelectPlaylist?.(contextUri)}
          title={`Open ${label}`}
          className={cn(
            contextClass,
            'tactile-press cursor-pointer hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
          )}
        >
          {contextContent}
        </button>
      ) : (
        <span className={contextClass}>{contextContent}</span>
      )}

      <RowSaveButton
        song={{
          uri: listen.track_uri,
          name: listen.track_name,
          artistNames: listen.artist_name,
          coverUrl: listen.cover_url,
        }}
      />

      <span className="flex w-[62px] shrink-0 justify-end text-right text-[13px] text-[var(--ink-secondary)] tabular-nums">
        {playing ? (
          <span className="inline-flex items-center gap-1.5 text-white">
            <PixelEq active color={accentColor} className="h-2.5" />
            Now
          </span>
        ) : (
          <time dateTime={new Date(listen.played_at_ms).toISOString()} title={listen.played_at_local}>
            {formatRelativeTime(listen.played_at_ms)}
          </time>
        )}
      </span>
    </li>
  );
}
