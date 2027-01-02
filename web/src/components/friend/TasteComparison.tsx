import { memo, useMemo, useState, type MouseEvent } from 'react';
import { Pause, Play } from 'lucide-react';
import { AvatarPicture } from '@/components/UserAvatar';
import { InfoTooltip } from '@/components/InfoTooltip';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { TrackLink } from '@/components/library/MusicLinks';
import { PageLink } from '@/components/library/PageLink';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { usePlayActions, useSongStatus } from '@/components/library/usePlay';
import { StageRecord } from '@/components/settings/StageRecord';
import { useTrackContextMenu, type TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { useCoverAccent } from '@/lib/extractColor';
import { cn, spotifyUriToUrl } from '@/lib/utils';
import type {
  BridgeTrackRecommendation,
  FriendPairOverlap,
  PairGenreShare,
  TasteBridge,
  TasteBridgeResponse,
} from '@/types/api';
import { genrePercent } from './friendStats';
import { EmptyNote, LIST_ROW_CLASS, LoadError, TEXT_BUTTON_CLASS } from './parts';

type View = 'genres' | 'a' | 'b';

interface ComparisonProps {
  pair: FriendPairOverlap;
  avatarA: string | null;
  avatarB: string | null;
  bridgeData?: TasteBridgeResponse | null;
  loading?: boolean;
  onRetry?: () => void;
}

function scoreDetail(pair: FriendPairOverlap) {
  const artists = Math.round((pair.artist_similarity ?? pair.artist_jaccard) * 100);
  const tracks = Math.round((pair.track_similarity ?? pair.track_jaccard) * 100);
  const weight = Math.round((pair.genre_weight ?? 0) * 100);
  const genres =
    pair.genre_similarity == null
      ? ''
      : ` Genres match by ${Math.round(pair.genre_similarity * 100)}%` +
        (weight
          ? ` and count for ${weight}% of this score.`
          : ' but too few plays have tags to count toward the score.');
  return `Artist similarity is ${artists}% and track similarity is ${tracks}%, weighted by plays.${genres}`;
}

/** One comparison lives on the page, both in Taste match and inside a friend's listening history. */
export const TasteComparison = memo(function TasteComparison({
  pair,
  avatarA,
  avatarB,
  bridgeData,
  loading,
  onRetry,
}: ComparisonProps) {
  const { open } = useLibraryNav();
  const [view, setView] = useState<View>('genres');
  const a = useCoverAccent(avatarA, pair.friend_a);
  const b = useCoverAccent(avatarB, pair.friend_b);
  const genres = bridgeData?.genre_overlap ?? pair.genre_overlap ?? [];
  const views = [
    ['genres', 'Genres'],
    ['a', `For ${pair.friend_a}`],
    ['b', `For ${pair.friend_b}`],
  ] as const;

  return (
    <section
      aria-label={`${pair.friend_a} and ${pair.friend_b}`}
      className="@container/match min-w-0"
    >
      <div className="flex items-center gap-[clamp(12px,4cqw,32px)]">
        <div className="flex shrink-0 -space-x-[clamp(14px,4cqw,28px)]">
          <StageRecord
            className="w-[clamp(60px,18cqw,120px)]"
            labelSize={56}
            label={<AvatarPicture name={pair.friend_a} imageUrl={avatarA} onRecord />}
          />
          <StageRecord
            className="w-[clamp(60px,18cqw,120px)]"
            labelSize={56}
            label={<AvatarPicture name={pair.friend_b} imageUrl={avatarB} onRecord />}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[clamp(13px,3cqw,18px)] font-medium text-white">
            <span className="truncate">
              <PageLink uri={pair.friend_a_uri ?? ''} onOpen={open}>
                {pair.friend_a}
              </PageLink>
            </span>
            <span className="text-[var(--ink-muted)]">&amp;</span>
            <span className="truncate">
              <PageLink uri={pair.friend_b_uri ?? ''} onOpen={open}>
                {pair.friend_b}
              </PageLink>
            </span>
          </div>
          <div className="my-1 flex items-baseline gap-2 text-white">
            <strong className="text-[clamp(34px,9cqw,64px)] leading-none tracking-[-0.06em]">
              {Math.round(pair.compatibility_score * 100)}%
            </strong>
            <span className="text-[clamp(14px,3.8cqw,24px)] font-medium tracking-[-0.03em]">
              match
            </span>
            <InfoTooltip iconOnly content={scoreDetail(pair)} />
          </div>
          <p className="text-[13px] text-[var(--ink-secondary)] tabular-nums">
            {pair.shared_artists} {pair.shared_artists === 1 ? 'artist' : 'artists'} ·{' '}
            {pair.shared_tracks} {pair.shared_tracks === 1 ? 'track' : 'tracks'}
            <span className="hidden @min-[430px]/match:inline"> in common</span>
          </p>
          {pair.top_shared_artists.length > 0 && (
            <p className="mt-0.5 hidden truncate text-[13px] text-[var(--ink-secondary)] @min-[500px]/match:block">
              {pair.top_shared_artists.slice(0, 3).join(' · ')}
            </p>
          )}
        </div>
      </div>
      <div className="mt-4 flex gap-[clamp(14px,4cqw,28px)] border-b border-white/10">
        {views.map(([key, title]) => (
          <button
            key={key}
            type="button"
            aria-pressed={view === key}
            onClick={() => setView(key)}
            className="min-h-11 cursor-pointer truncate border-b-2 border-transparent text-[14px] font-medium text-[var(--ink-secondary)] hover:text-white aria-pressed:border-white aria-pressed:text-white"
          >
            {title}
          </button>
        ))}
      </div>
      <div className="pt-4">
        {loading ? (
          <div role="status" className="py-6 text-sm text-[var(--ink-secondary)]">
            Loading comparison…
          </div>
        ) : onRetry ? (
          <LoadError what="this comparison" onRetry={onRetry} />
        ) : view === 'genres' ? (
          <GenreMirror
            rows={genres}
            left={pair.friend_a}
            right={pair.friend_b}
            colorA={a.accent}
            colorB={b.accent}
          />
        ) : (
          <Recommendations
            source={view === 'a' ? pair.friend_b : pair.friend_a}
            bridge={
              view === 'a'
                ? (bridgeData?.bridge_for_a ?? pair.bridge_for_a)
                : (bridgeData?.bridge_for_b ?? pair.bridge_for_b)
            }
          />
        )}
      </div>
    </section>
  );
});

function GenreMirror({
  rows,
  left,
  right,
  colorA,
  colorB,
}: {
  rows: PairGenreShare[];
  left: string;
  right: string;
  colorA: string;
  colorB: string;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!rows.length) return <EmptyNote>No genres tagged for these plays yet.</EmptyNote>;
  const max = rows.reduce((m, row) => Math.max(m, row.share_a, row.share_b), 0) || 1;
  return (
    <div>
      <div className="mb-3 flex justify-between gap-5 text-[13px] font-medium">
        <span className="truncate" style={{ color: colorA }}>
          {left}
        </span>
        <span className="truncate" style={{ color: colorB }}>
          {right}
        </span>
      </div>
      <ol className="space-y-3">
        {(expanded ? rows : rows.slice(0, 6)).map(({ genre, share_a, share_b }) => (
          <li
            key={genre}
            className="grid grid-cols-[1fr_34%_1fr] items-center text-[13px] text-[var(--ink-secondary)] tabular-nums @min-[540px]/match:grid-cols-[1fr_26%_1fr]"
          >
            <ShareBar value={share_a} max={max} color={colorA} />
            <span className="px-2 text-center leading-tight text-white [overflow-wrap:anywhere]">
              {genre}
            </span>
            <ShareBar value={share_b} max={max} color={colorB} right />
          </li>
        ))}
      </ol>
      {rows.length > 6 && (
        <div className="mt-3 text-center">
          <button
            type="button"
            className={TEXT_BUTTON_CLASS}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Show less' : `Show all ${rows.length} genres`}
          </button>
        </div>
      )}
    </div>
  );
}

function ShareBar({
  value,
  max,
  color,
  right,
}: {
  value: number;
  max: number;
  color: string;
  right?: boolean;
}) {
  return (
    <div className={cn('flex items-center gap-2', right && 'flex-row-reverse')}>
      <span className={cn('w-8 shrink-0', right && 'text-right')}>
        {value ? genrePercent(value) : '—'}
      </span>
      <div className="h-1.5 flex-1 rounded-full bg-white/[0.065]">
        {value > 0 && (
          <div
            className={cn('h-full min-w-px rounded-full', !right && 'ml-auto')}
            style={{ width: `${(100 * value) / max}%`, background: color }}
          />
        )}
      </div>
    </div>
  );
}

function Recommendations({ source, bridge }: { source: string; bridge?: TasteBridge | null }) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const tracks = bridge?.shared_artist_tracks ?? [];
  const artists = bridge?.core_artists;
  const discoveries = useMemo(
    () =>
      (artists ?? []).map((artist) => ({
        track_name: artist.sample_track_name,
        track_uri: artist.sample_track_uri,
        artist_name: artist.artist_name,
        target_plays: artist.sample_track_plays,
      })),
    [artists],
  );
  if (!tracks.length && !discoveries.length)
    return <EmptyNote>No new picks from {source} in this period.</EmptyNote>;
  return (
    <div className="space-y-5">
      {[
        { title: 'From shared artists', songs: tracks },
        { title: `Discover artists from ${source}`, songs: discoveries },
      ].map(
        ({ title, songs }) =>
          songs.length > 0 && (
            <div key={title}>
              <h3 className="mb-1 text-[13px] text-[var(--ink-secondary)]">{title}</h3>
              {songs.map((song) => (
                <PickRow key={song.track_uri} song={song} onMenu={openTrackMenu} />
              ))}
            </div>
          ),
      )}
      {contextMenu}
    </div>
  );
}

/** A song to try. Asks on its own whether it plays, so that the rest of the page is left alone. */
const PickRow = memo(function PickRow({
  song,
  onMenu,
}: {
  song: Pick<BridgeTrackRecommendation, 'track_name' | 'track_uri' | 'artist_name' | 'target_plays'>;
  onMenu: (event: MouseEvent, target: TrackContextMenuTarget) => void;
}) {
  const { track_name: name, track_uri: uri, artist_name: artistNames } = song;
  const { canControl, playSong } = usePlayActions();
  const playing = useSongStatus(uri) === 'playing';
  const Icon = playing ? Pause : Play;
  return (
    <div
      className={LIST_ROW_CLASS}
      onContextMenu={(event) =>
        onMenu(event, {
          trackUri: uri,
          trackName: name,
          artistNames,
          spotifyUrl: spotifyUriToUrl(uri),
        })
      }
    >
      <button
        type="button"
        disabled={!canControl}
        onClick={() => playSong(uri, null)}
        aria-label={`${playing ? 'Pause' : 'Play'} ${name}`}
        className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-full bg-white/[0.07] text-white hover:bg-white/15 disabled:opacity-40"
      >
        <Icon className="size-4" fill="currentColor" />
      </button>
      <div className="min-w-0 flex-1">
        <TrackLink
          track={song}
          className="block max-w-full truncate text-sm font-medium text-white hover:underline"
        />
        <p className="truncate text-[13px] text-[var(--ink-secondary)]">{artistNames}</p>
      </div>
      <span className="hidden text-[13px] text-[var(--ink-secondary)] tabular-nums @min-[420px]/match:inline">
        {song.target_plays} {song.target_plays === 1 ? 'play' : 'plays'}
      </span>
      <RowSaveButton song={{ uri, name, artistNames }} />
    </div>
  );
});
