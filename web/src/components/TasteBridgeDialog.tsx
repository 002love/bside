import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Compass, X } from 'lucide-react';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { UserAvatar } from '@/components/UserAvatar';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { cn, spotifyUriToUrl } from '@/lib/utils';
import type {
  BridgeArtistRecommendation,
  BridgeTrackRecommendation,
  FriendPairOverlap,
  PairGenreShare,
  TasteBridge,
  TasteBridgeResponse,
} from '@/types/api';

export interface TasteBridgeDialogProps {
  pair: FriendPairOverlap;
  bridgeData?: TasteBridgeResponse | null;
  loading?: boolean;
  failed?: boolean;
  avatarA: string | null;
  avatarB: string | null;
  onClose: () => void;
}

function pct(value: number | undefined | null): number {
  return Math.round((value ?? 0) * 100);
}

/**
 * Detailed taste-bridge breakdown for one friend pair, rendered as a centered modal.
 *
 * Deliberately avoids layout animations (height: auto) and backdrop blur: both forced full-page
 * reflow / repaint every frame in WebKitGTK and tanked FPS when the bridge was expanded inline.
 * The entrance/exit is a single opacity + scale animation on the compositor.
 */
export function TasteBridgeDialog({
  pair, bridgeData, avatarA, avatarB, onClose, loading = false, failed = false,
}: TasteBridgeDialogProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [closing, setClosing] = useState(false);
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  const requestClose = useCallback(() => {
    setClosing(true);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    panelRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [requestClose]);

  const scorePct = pct(pair.compatibility_score);
  const genres = pair.genre_overlap?.length ? pair.genre_overlap : bridgeData?.genre_overlap ?? [];
  const stats: { label: string; value: string; hint: string; fill: number }[] = [
    {
      label: 'Artists',
      value: `${pct(pair.artist_similarity ?? pair.artist_jaccard)}%`,
      hint: 'play-weighted',
      fill: pct(pair.artist_similarity ?? pair.artist_jaccard),
    },
    {
      label: 'Tracks',
      value: `${pct(pair.track_similarity ?? pair.track_jaccard)}%`,
      hint: 'play-weighted',
      fill: pct(pair.track_similarity ?? pair.track_jaccard),
    },
    ...(pair.genre_similarity != null
      ? [
          {
            label: 'Genres',
            value: `${pct(pair.genre_similarity)}%`,
            hint:
              (pair.genre_weight ?? 0) > 0
                ? `${pct(pair.genre_weight)}% of match`
                : 'not scored yet',
            fill: pct(pair.genre_similarity),
          },
        ]
      : []),
    {
      label: 'Shared artists',
      value: `${pair.shared_artists}`,
      hint: `of ${pair.total_union_artists} combined`,
      fill: pair.total_union_artists ? (pair.shared_artists / pair.total_union_artists) * 100 : 0,
    },
    {
      label: 'Shared tracks',
      value: `${pair.shared_tracks}`,
      hint: `of ${pair.total_union_tracks} combined`,
      fill: pair.total_union_tracks ? (pair.shared_tracks / pair.total_union_tracks) * 100 : 0,
    },
  ];

  const openMenu = (event: MouseEvent, trackUri: string, trackName: string) => {
    openTrackMenu(event, {
      trackUri,
      trackName,
      spotifyUrl: spotifyUriToUrl(trackUri),
    });
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <>
      <AnimatePresence onExitComplete={onClose}>
        {!closing && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{
              opacity: 1,
              transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
            }}
            exit={{
              opacity: 0,
              transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
            }}
            className="fixed inset-0 z-[90] flex items-center justify-center bg-black/72 p-4 sm:p-8"
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) requestClose();
            }}
          >
            <motion.div
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-label={`Taste bridge: ${pair.friend_a} and ${pair.friend_b}`}
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{
                opacity: 1,
                scale: 1,
                transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
              }}
              exit={{
                opacity: 0,
                scale: 0.96,
                transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
              }}
              className="flex max-h-[min(88vh,820px)] w-full max-w-[920px] flex-col overflow-hidden rounded-[16px] border border-white/[0.09] bg-[#111114] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] outline-none"
            >
              {/* Header */}
              <header className="relative shrink-0 border-b border-white/[0.07] px-6 pt-6 pb-5">
                <button
                  type="button"
                  onClick={requestClose}
                  aria-label="Close"
                  className="tactile-press absolute top-4 right-4 inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-muted)] transition-colors hover:bg-white/[0.08] hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>

          <div className="flex flex-wrap items-center gap-5 pr-10">
            <div className="flex shrink-0 items-center -space-x-3">
              <span className="relative rounded-full ring-[3px] ring-[#111114]">
                <UserAvatar name={pair.friend_a} imageUrl={avatarA} size="xl" />
              </span>
              <span className="relative rounded-full ring-[3px] ring-[#111114]">
                <UserAvatar name={pair.friend_b} imageUrl={avatarB} size="xl" />
              </span>
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--accent-ember)]">
                <Compass className="h-3.5 w-3.5" />
                <span>Taste bridge</span>
              </div>
              <h2 className="mt-1 truncate text-[22px] font-bold tracking-[-0.025em] text-white">
                {pair.friend_a} <span className="text-[var(--ink-muted)]">&amp;</span>{' '}
                {pair.friend_b}
              </h2>
            </div>

            <div className="shrink-0 text-right">
              <div className="text-[40px] font-semibold leading-none tracking-[-0.04em] text-white tabular-nums">
                {scorePct}
                <span className="text-[22px] text-[var(--ink-muted)]">%</span>
              </div>
              <div className="mt-1 text-[12px] text-[var(--ink-muted)]">Match</div>
            </div>
          </div>

          {/* Stat strip */}
          <div
            className={cn(
              'mt-5 grid grid-cols-2 gap-x-6 gap-y-4',
              stats.length > 4 ? 'sm:grid-cols-5' : 'sm:grid-cols-4',
            )}
          >
            {stats.map((stat) => (
              <div key={stat.label} className="min-w-0">
                <div className="text-[12px] text-[var(--ink-muted)]">{stat.label}</div>
                <div className="mt-0.5 flex items-baseline gap-1.5">
                  <span className="text-[17px] font-semibold tracking-[-0.02em] text-white tabular-nums">
                    {stat.value}
                  </span>
                  <span className="truncate text-[12px] text-[var(--ink-muted)] tabular-nums">
                    {stat.hint}
                  </span>
                </div>
                <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.07]">
                  <div
                    className="h-full rounded-full bg-[var(--accent-ember)]"
                    style={{ width: `${Math.min(100, Math.max(stat.fill > 0 ? 2 : 0, stat.fill))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          {pair.top_shared_artists.length > 0 && (
            <div className="mt-5 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[12px] text-[var(--ink-muted)]">Common ground</span>
              {pair.top_shared_artists.map((artist) => (
                <span
                  key={artist}
                  className="rounded-full border border-white/[0.09] bg-white/[0.03] px-2.5 py-0.5 text-[12px] text-[var(--ink-secondary)]"
                >
                  {artist}
                </span>
              ))}
            </div>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {genres.length > 0 && (
            <GenreMirror
              rows={genres}
              nameA={pair.friend_a}
              nameB={pair.friend_b}
              avatarA={avatarA}
              avatarB={avatarB}
            />
          )}

          {loading ? (
            <div role="status" className="space-y-4 px-6 py-6">
              <span className="text-xs text-[var(--ink-secondary)]">Finding recommendations…</span>
              <div aria-hidden="true" className="grid gap-6 motion-safe:animate-pulse md:grid-cols-2">
                {[0, 1].map((column) => (
                  <div key={column} className="space-y-3">
                    <div className="h-4 w-2/3 rounded bg-white/10" />
                    <div className="h-8 rounded bg-white/5" />
                    <div className="h-8 rounded bg-white/5" />
                  </div>
                ))}
              </div>
            </div>
          ) : failed ? (
            <p role="alert" className="px-6 py-8 text-sm text-[var(--ink-secondary)]">
              Couldn’t load recommendations. Reopen this bridge to try again.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 md:divide-x md:divide-white/[0.07]">
              <BridgeColumn
                listenerName={pair.friend_a}
                listenerAvatar={avatarA}
                targetName={pair.friend_b}
                bridge={bridgeData?.bridge_for_a ?? pair.bridge_for_a}
                onTrackMenu={openMenu}
              />
              <BridgeColumn
                listenerName={pair.friend_b}
                listenerAvatar={avatarB}
                targetName={pair.friend_a}
                bridge={bridgeData?.bridge_for_b ?? pair.bridge_for_b}
                onTrackMenu={openMenu}
                className="border-t border-white/[0.07] md:border-t-0"
              />
            </div>
          )}
        </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      {contextMenu}
    </>,
    document.body,
  );
}

function formatGenreShare(share: number): string {
  const value = share * 100;
  if (value <= 0) return '';
  if (value < 1) return '<1%';
  return `${Math.round(value)}%`;
}

function barWidth(share: number, maxShare: number): number {
  return share > 0 ? Math.max(3, (share / maxShare) * 100) : 0;
}

/**
 * Mirrored bars: each genre's share of friend A's tagged plays grows left, friend B's grows
 * right, so common ground reads as a balanced row and one-sided taste as a lopsided one.
 */
function GenreMirror({
  rows,
  nameA,
  nameB,
  avatarA,
  avatarB,
}: {
  rows: PairGenreShare[];
  nameA: string;
  nameB: string;
  avatarA: string | null;
  avatarB: string | null;
}) {
  const maxShare = Math.max(0.0001, ...rows.flatMap((r) => [r.share_a, r.share_b]));
  return (
    <section className="border-b border-white/[0.07] px-6 py-5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[12px] font-semibold text-white">Genre map</span>
        <span className="truncate text-[12px] text-[var(--ink-muted)]">
          Share of each friend&apos;s genre-tagged plays
        </span>
      </div>

      <div className="mt-3 grid grid-cols-[1fr_minmax(96px,168px)_1fr] items-center gap-x-3 text-[12px]">
        <div className="flex min-w-0 items-center justify-end gap-1.5 pb-1.5 text-[var(--ink-secondary)]">
          <span className="truncate">{nameA}</span>
          <UserAvatar name={nameA} imageUrl={avatarA} size="xs" />
        </div>
        <div />
        <div className="flex min-w-0 items-center gap-1.5 pb-1.5 text-[var(--ink-secondary)]">
          <UserAvatar name={nameB} imageUrl={avatarB} size="xs" />
          <span className="truncate">{nameB}</span>
        </div>

        {rows.map((row) => {
          const shared = row.share_a > 0 && row.share_b > 0;
          return (
            <div key={row.genre} className="contents">
              <div className="flex h-6 items-center justify-end gap-1.5">
                <span className="shrink-0 text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {formatGenreShare(row.share_a)}
                </span>
                <div className="flex h-[6px] w-full max-w-[220px] justify-end overflow-hidden rounded-full bg-white/[0.05]">
                  <div
                    className="h-full rounded-full bg-[var(--accent-ember)]"
                    style={{ width: `${barWidth(row.share_a, maxShare)}%` }}
                  />
                </div>
              </div>
              <div
                className={cn(
                  'truncate text-center',
                  shared ? 'font-medium text-white' : 'text-[var(--ink-muted)]',
                )}
                title={row.genre}
              >
                {row.genre}
              </div>
              <div className="flex h-6 items-center gap-1.5">
                <div className="flex h-[6px] w-full max-w-[220px] overflow-hidden rounded-full bg-white/[0.05]">
                  <div
                    className="h-full rounded-full bg-white/75"
                    style={{ width: `${barWidth(row.share_b, maxShare)}%` }}
                  />
                </div>
                <span className="shrink-0 text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {formatGenreShare(row.share_b)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function BridgeColumn({
  listenerName,
  listenerAvatar,
  targetName,
  bridge,
  onTrackMenu,
  className,
}: {
  listenerName: string;
  listenerAvatar: string | null;
  targetName: string;
  bridge?: TasteBridge | null;
  onTrackMenu: (event: MouseEvent, trackUri: string, trackName: string) => void;
  className?: string;
}) {
  const sharedTracks = bridge?.shared_artist_tracks ?? [];
  const coreArtists = bridge?.core_artists ?? [];
  const empty = sharedTracks.length === 0 && coreArtists.length === 0;
  const maxPlays = Math.max(
    1,
    ...sharedTracks.map((r) => r.target_plays),
    ...coreArtists.map((r) => r.target_plays),
  );

  return (
    <section className={cn('min-w-0 px-6 py-5', className)}>
      <div className="flex items-center gap-2 text-[13px]">
        <UserAvatar name={listenerName} imageUrl={listenerAvatar} size="sm" />
        <span className="truncate font-semibold text-white">For {listenerName}</span>
        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
        <span className="truncate text-[var(--ink-secondary)]">closer to {targetName}</span>
      </div>

      {empty ? (
        <p className="mt-4 text-xs leading-relaxed text-[var(--ink-muted)]">
          {listenerName} already listens to everything in {targetName}&apos;s rotation for this
          timeframe.
        </p>
      ) : (
        <div className="mt-4 space-y-5">
          {sharedTracks.length > 0 && (
            <div>
              <SectionLabel
                title="From shared artists"
                caption={`${targetName}'s favorites by artists you both play`}
              />
              <ol className="mt-1.5">
                {sharedTracks.map((rec, i) => (
                  <TrackRecRow
                    key={rec.track_uri}
                    index={i}
                    rec={rec}
                    maxPlays={maxPlays}
                    onTrackMenu={onTrackMenu}
                  />
                ))}
              </ol>
            </div>
          )}

          {coreArtists.length > 0 && (
            <div>
              <SectionLabel
                title="Core artists to try"
                caption={`${targetName}'s most-played artists new to ${listenerName}`}
              />
              <ol className="mt-1.5">
                {coreArtists.map((rec, i) => (
                  <ArtistRecRow
                    key={`${rec.artist_name}-${rec.sample_track_uri}`}
                    index={i}
                    rec={rec}
                    maxPlays={maxPlays}
                    onTrackMenu={onTrackMenu}
                  />
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function SectionLabel({ title, caption }: { title: string; caption: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[12px] font-semibold text-white">{title}</span>
      <span className="truncate text-[12px] text-[var(--ink-muted)]">{caption}</span>
    </div>
  );
}

function PlaysMeter({ plays, maxPlays }: { plays: number; maxPlays: number }) {
  return (
    <div className="flex w-[74px] shrink-0 flex-col items-end gap-1">
      <span className="text-[12px] text-[var(--ink-secondary)] tabular-nums">
        {plays} {plays === 1 ? 'play' : 'plays'}
      </span>
      <div className="h-[2px] w-full overflow-hidden rounded-full bg-white/[0.07]">
        <div
          className="ml-auto h-full rounded-full bg-[var(--accent-ember)]/80"
          style={{ width: `${Math.max(6, (plays / maxPlays) * 100)}%` }}
        />
      </div>
    </div>
  );
}

const ROW_CLASS =
  'group -mx-2 flex items-center gap-3 rounded-[8px] px-2 py-2 transition-colors hover:bg-white/[0.05]';

function TrackRecRow({
  rec,
  index,
  maxPlays,
  onTrackMenu,
}: {
  rec: BridgeTrackRecommendation;
  index: number;
  maxPlays: number;
  onTrackMenu: (event: MouseEvent, trackUri: string, trackName: string) => void;
}) {
  const url = spotifyUriToUrl(rec.track_uri);
  return (
    <li className={ROW_CLASS} onContextMenu={(e) => onTrackMenu(e, rec.track_uri, rec.track_name)}>
      <span className="w-4 shrink-0 text-right text-[12px] text-[var(--ink-muted)] tabular-nums">
        {index + 1}
      </span>
      <div className="min-w-0 flex-1">
        {url ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="block truncate text-[13px] font-medium text-white transition-colors hover:text-[var(--accent-ember)]"
          >
            {rec.track_name}
          </a>
        ) : (
          <div className="truncate text-[13px] font-medium text-white">{rec.track_name}</div>
        )}
        <div className="truncate text-[12px] text-[var(--ink-muted)]">{rec.artist_name}</div>
      </div>
      <RowSaveButton
        song={{
          uri: rec.track_uri,
          name: rec.track_name,
          artistNames: rec.artist_name,
        }}
      />
      <PlaysMeter plays={rec.target_plays} maxPlays={maxPlays} />
    </li>
  );
}

function ArtistRecRow({
  rec,
  index,
  maxPlays,
  onTrackMenu,
}: {
  rec: BridgeArtistRecommendation;
  index: number;
  maxPlays: number;
  onTrackMenu: (event: MouseEvent, trackUri: string, trackName: string) => void;
}) {
  const url = spotifyUriToUrl(rec.sample_track_uri);
  return (
    <li
      className={ROW_CLASS}
      onContextMenu={(e) => onTrackMenu(e, rec.sample_track_uri, rec.sample_track_name)}
    >
      <span className="w-4 shrink-0 text-right text-[12px] text-[var(--ink-muted)] tabular-nums">
        {index + 1}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-white">{rec.artist_name}</div>
        <div className="flex items-center gap-1 truncate text-[12px] text-[var(--ink-muted)]">
          <span className="shrink-0">Start with</span>
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="truncate text-[var(--ink-secondary)] transition-colors hover:text-[var(--accent-ember)]"
            >
              {rec.sample_track_name}
            </a>
          ) : (
            <span className="truncate text-[var(--ink-secondary)]">{rec.sample_track_name}</span>
          )}
        </div>
      </div>
      <PlaysMeter plays={rec.target_plays} maxPlays={maxPlays} />
    </li>
  );
}
