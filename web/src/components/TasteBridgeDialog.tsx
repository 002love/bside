import { useEffect, useRef, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Compass, X } from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { cn, spotifyUriToUrl } from '@/lib/utils';
import type {
  BridgeArtistRecommendation,
  BridgeTrackRecommendation,
  FriendPairOverlap,
  TasteBridge,
} from '@/types/api';

export interface TasteBridgeDialogProps {
  pair: FriendPairOverlap;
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
 * The entrance is a single opacity + transform keyframe, which stays on the compositor.
 */
export function TasteBridgeDialog({ pair, avatarA, avatarB, onClose }: TasteBridgeDialogProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { openTrackMenu, contextMenu } = useTrackContextMenu();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    panelRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const scorePct = pct(pair.compatibility_score);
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
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/72 p-4 sm:p-8"
      style={{ animation: 'bsideFadeIn 140ms ease-out' }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Taste bridge: ${pair.friend_a} and ${pair.friend_b}`}
        tabIndex={-1}
        className="flex max-h-[min(88vh,820px)] w-full max-w-[920px] flex-col overflow-hidden rounded-[16px] border border-white/[0.09] bg-[#111114] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] outline-none"
        style={{ animation: 'bsidePopoverIn 180ms cubic-bezier(0.16, 1, 0.3, 1)' }}
      >
        {/* Header */}
        <header className="relative shrink-0 border-b border-white/[0.07] px-6 pt-6 pb-5">
          <button
            type="button"
            onClick={onClose}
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
              <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent-ember)]">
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
              <div className="mt-1 text-[11px] text-[var(--ink-muted)]">Match</div>
            </div>
          </div>

          {/* Stat strip */}
          <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            {stats.map((stat) => (
              <div key={stat.label} className="min-w-0">
                <div className="text-[11px] text-[var(--ink-muted)]">{stat.label}</div>
                <div className="mt-0.5 flex items-baseline gap-1.5">
                  <span className="text-[17px] font-semibold tracking-[-0.02em] text-white tabular-nums">
                    {stat.value}
                  </span>
                  <span className="truncate text-[11px] text-[var(--ink-muted)] tabular-nums">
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
              <span className="mr-1 text-[11px] text-[var(--ink-muted)]">Common ground</span>
              {pair.top_shared_artists.map((artist) => (
                <span
                  key={artist}
                  className="rounded-full border border-white/[0.09] bg-white/[0.03] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)]"
                >
                  {artist}
                </span>
              ))}
            </div>
          )}
        </header>

        {/* Both directions side by side */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-2 md:divide-x md:divide-white/[0.07]">
          <BridgeColumn
            listenerName={pair.friend_a}
            listenerAvatar={avatarA}
            targetName={pair.friend_b}
            bridge={pair.bridge_for_a}
            onTrackMenu={openMenu}
          />
          <BridgeColumn
            listenerName={pair.friend_b}
            listenerAvatar={avatarB}
            targetName={pair.friend_a}
            bridge={pair.bridge_for_b}
            onTrackMenu={openMenu}
            className="border-t border-white/[0.07] md:border-t-0"
          />
        </div>
      </div>
      {contextMenu}
    </div>,
    document.body,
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
  bridge?: TasteBridge;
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
      <span className="truncate text-[11px] text-[var(--ink-muted)]">{caption}</span>
    </div>
  );
}

function PlaysMeter({ plays, maxPlays }: { plays: number; maxPlays: number }) {
  return (
    <div className="flex w-[74px] shrink-0 flex-col items-end gap-1">
      <span className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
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
      <span className="w-4 shrink-0 text-right text-[11px] text-[var(--ink-muted)] tabular-nums">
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
        <div className="truncate text-[11.5px] text-[var(--ink-muted)]">{rec.artist_name}</div>
      </div>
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
      <span className="w-4 shrink-0 text-right text-[11px] text-[var(--ink-muted)] tabular-nums">
        {index + 1}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-white">{rec.artist_name}</div>
        <div className="flex items-center gap-1 truncate text-[11.5px] text-[var(--ink-muted)]">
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
