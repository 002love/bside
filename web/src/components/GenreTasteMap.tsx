import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Map as MapIcon, Sparkles } from 'lucide-react';
import { InfoTooltip } from '@/components/InfoTooltip';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';
import type { AvatarMap, FriendGenreProfile, GenreMap, GenreShare } from '@/types/api';

const LISTENERS_PER_PAGE = 12;
const INITIAL_SIGNATURES = 4;
const HEAT_SWATCHES = [
  'var(--heat-0)',
  'var(--heat-1)',
  'var(--heat-2)',
  'var(--heat-3)',
  'var(--heat-4)',
] as const;

export interface GenreTasteMapProps {
  genreMap: GenreMap;
  avatarMap: AvatarMap;
  findUserUri: (name: string) => string | null;
  onSelectPerson?: (name: string) => void;
  onOpenFriend?: (userUri: string) => void;
}

interface HoveredCell {
  friend: string;
  genre: string;
  share: number;
  artists: string[];
}

function heatLevel(share: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (share <= 0 || max <= 0) return 0;
  const ratio = share / max;
  if (ratio < 0.25) return 1;
  if (ratio < 0.5) return 2;
  if (ratio < 0.75) return 3;
  return 4;
}

function formatShare(share: number): string {
  const pct = share * 100;
  if (pct <= 0) return '';
  if (pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

function CoverageNote({ genreMap }: { genreMap: GenreMap }) {
  const { artists_total, artists_tagged, artists_pending } = genreMap.coverage;
  if (artists_total === 0) return null;
  return (
    <span className="text-xs text-[var(--ink-muted)] tabular-nums">
      {artists_tagged} of {artists_total} artists tagged
      {artists_pending > 0 && <> · {artists_pending} still fetching</>}
    </span>
  );
}

function FriendHeader({
  name,
  avatarMap,
  findUserUri,
  onSelectPerson,
  onOpenFriend,
}: {
  name: string;
  avatarMap: AvatarMap;
  findUserUri: (name: string) => string | null;
  onSelectPerson?: (name: string) => void;
  onOpenFriend?: (userUri: string) => void;
}) {
  const uri = findUserUri(name);
  const img = lookupAvatar(avatarMap, uri, name);
  const clickable = Boolean(onSelectPerson || (uri && onOpenFriend));
  return (
    <button
      type="button"
      disabled={!clickable}
      onClick={() => {
        if (onSelectPerson) {
          onSelectPerson(name);
        } else if (uri) {
          onOpenFriend?.(uri);
        }
      }}
      title={clickable ? `Focus on ${name}` : name}
      className="tactile-press mx-auto flex w-full min-w-0 flex-col items-center gap-1.5 rounded-[8px] px-1 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors enabled:cursor-pointer enabled:hover:text-white"
    >
      <UserAvatar name={name} imageUrl={img} size="sm" disableCrossfade />
      <span className="w-full truncate text-center">{name}</span>
    </button>
  );
}

const SignatureList = memo(function SignatureList({
  profiles,
  avatarMap,
  findUserUri,
  onSelectPerson,
  onOpenFriend,
}: {
  profiles: FriendGenreProfile[];
  avatarMap: AvatarMap;
  findUserUri: (name: string) => string | null;
  onSelectPerson?: (name: string) => void;
  onOpenFriend?: (userUri: string) => void;
}) {
  return (
    <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
      {profiles.map((profile) => {
        const uri = findUserUri(profile.friend);
        const img = lookupAvatar(avatarMap, uri, profile.friend);
        const top = profile.top_genres.slice(0, 3);
        const maxShare = Math.max(0.0001, ...top.map((g) => g.share));
        const clickable = Boolean(onSelectPerson || (uri && onOpenFriend));

        return (
          <div
            key={profile.friend}
            className="-mx-2.5 rounded-[8px] px-2.5 py-3 transition-colors hover:bg-white/[0.055]"
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={!clickable}
                onClick={() => {
                  if (onSelectPerson) {
                    onSelectPerson(profile.friend);
                  } else if (uri) {
                    onOpenFriend?.(uri);
                  }
                }}
                className="tactile-press inline-flex min-w-0 items-center gap-2 text-[13px] font-medium text-white transition-colors enabled:cursor-pointer enabled:hover:text-[var(--accent-ember)]"
              >
                <UserAvatar
                  name={profile.friend}
                  imageUrl={img}
                  size="sm"
                  disableCrossfade
                />
                <span className="truncate">{profile.friend}</span>
              </button>
              <span
                className="shrink-0 text-[11px] text-[var(--ink-muted)] tabular-nums"
                title="Share of music plays whose artist has Spotify genres"
              >
                {Math.round(profile.coverage * 100)}% tagged
              </span>
            </div>

            <ul className="mt-2 space-y-1.5 pl-8">
              {top.map((genre, gIdx) => (
                <li key={genre.genre} className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span
                      className={cn(
                        'truncate',
                        gIdx === 0 ? 'font-medium text-white' : 'text-[var(--ink-secondary)]',
                      )}
                    >
                      {genre.genre}
                    </span>
                    <span className="shrink-0 text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {formatShare(genre.share)}
                    </span>
                  </div>
                  <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      style={{ width: `${Math.max(4, (genre.share / maxShare) * 100)}%` }}
                      className={cn(
                        'h-full rounded-full',
                        gIdx === 0 ? 'bg-[var(--accent-ember)]' : 'bg-[var(--accent-ember)]/55',
                      )}
                    />
                  </div>
                  {gIdx === 0 && genre.top_artists.length > 0 && (
                    <div className="mt-1 truncate text-[11px] text-[var(--ink-muted)]">
                      {genre.top_artists.join(' · ')}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
});

const GenreGrid = memo(function GenreGrid({
  friends, genres, maxShare, avatarMap, findUserUri, onSelectPerson, onOpenFriend, onHover,
}: Omit<GenreTasteMapProps, 'genreMap'> & {
  friends: FriendGenreProfile[];
  genres: string[];
  maxShare: number;
  onHover: (cell: HoveredCell | null) => void;
}) {
  const details = useMemo(() => friends.map((profile) => {
    const byGenre = new Map<string, GenreShare>();
    for (const detail of profile.top_genres) byGenre.set(detail.genre, detail);
    return byGenre;
  }), [friends]);
  const columns = `minmax(128px, 200px) repeat(${friends.length}, minmax(60px, 104px))`;

  const handleMouseOver = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-row][data-col]');
      if (!target) return;
      const rowIdx = Number(target.dataset.row);
      const colIdx = Number(target.dataset.col);
      const profile = friends[colIdx];
      const genre = genres[rowIdx];
      if (!profile || genre === undefined) return;
      const share = profile.shares[rowIdx] ?? 0;
      const artists = details[colIdx]?.get(genre)?.top_artists ?? [];
      onHover({ friend: profile.friend, genre, share, artists });
    },
    [friends, genres, details, onHover],
  );

  return (
    <div
      className="overflow-x-auto border-t border-white/[0.07] pt-3"
      onMouseOver={handleMouseOver}
      onMouseLeave={() => onHover(null)}
    >
      <div
        role="table"
        aria-label="Genre taste map"
        className="grid w-max gap-1"
        style={{ gridTemplateColumns: columns }}
      >
        <div role="row" className="contents">
          <div
            role="columnheader"
            className="self-end pb-1 text-[11px] text-[var(--ink-muted)]"
          >
            Genre
          </div>
          {friends.map((profile) => (
            <div role="columnheader" key={profile.friend} className="min-w-0 px-0.5">
              <FriendHeader
                name={profile.friend}
                avatarMap={avatarMap}
                findUserUri={findUserUri}
                onSelectPerson={onSelectPerson}
                onOpenFriend={onOpenFriend}
              />
            </div>
          ))}
        </div>

        {genres.map((genre, rowIdx) => (
          <div role="row" key={genre} className="group contents">
            <div
              role="rowheader"
              className="flex min-w-0 items-center pr-3 text-[12.5px] text-[var(--ink-secondary)] transition-colors group-hover:text-white"
            >
              <span className="truncate">{genre}</span>
            </div>
            {friends.map((profile, colIdx) => {
              const share = profile.shares[rowIdx] ?? 0;
              const level = heatLevel(share, maxShare);
              const artists =
                details[colIdx].get(genre)?.top_artists ?? [];
              const tooltipTitle =
                share > 0
                  ? `${profile.friend} · ${genre}: ${formatShare(share)} of genre-tagged plays${artists.length > 0 ? ` (${artists.join(', ')})` : ''}`
                  : `${profile.friend} · ${genre}: Not in tagged plays`;

              return (
                <div
                  role="cell"
                  key={profile.friend}
                  data-row={rowIdx}
                  data-col={colIdx}
                  title={tooltipTitle}
                  className={cn(
                    'flex h-8 cursor-default items-center justify-center rounded-[6px] text-[11px] font-medium tabular-nums ring-1 ring-inset ring-white/[0.05] transition-transform hover:scale-[1.04]',
                    level >= 4
                      ? 'text-[var(--ink-on-accent)]'
                      : level === 3
                        ? 'text-[var(--heat-ink-3)]'
                        : 'text-white/90',
                  )}
                  style={{ backgroundColor: HEAT_SWATCHES[level] }}
                >
                  {formatShare(share)}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
});

const GenreHoverReadout = memo(function GenreHoverReadout({
  bindSetter,
}: {
  bindSetter: (setter: ((cell: HoveredCell | null) => void) | null) => void;
}) {
  const [hovered, setHovered] = useState<HoveredCell | null>(null);

  useEffect(() => {
    bindSetter(setHovered);
    return () => bindSetter(null);
  }, [bindSetter]);

  return (
    <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
      {hovered ? (
        <span className="text-white">
          <span className="font-medium">{hovered.friend}</span>
          <span className="text-[var(--ink-muted)]"> · </span>
          <span>{hovered.genre}</span>
          <span className="text-[var(--ink-muted)]"> · </span>
          <span className="text-[var(--accent-ember)] tabular-nums">
            {hovered.share > 0
              ? `${formatShare(hovered.share)} of genre-tagged plays`
              : 'Not in tagged plays'}
          </span>
          {hovered.artists.length > 0 && (
            <span className="text-[var(--ink-muted)]">
              {' '}
              ({hovered.artists.join(', ')})
            </span>
          )}
        </span>
      ) : (
        'Genre mix per friend, from Spotify artist genres'
      )}
    </p>
  );
});

/**
 * Friends × genres matrix built from Spotify artist genres. Rows are the circle's most
 * common genres, columns are friends, and each cell is that genre's share of the friend's
 * genre-tagged plays.
 */
export const GenreTasteMap = memo(function GenreTasteMap({
  genreMap,
  avatarMap,
  findUserUri,
  onSelectPerson,
  onOpenFriend,
}: GenreTasteMapProps) {
  const { genres, friends } = genreMap;
  const maxShare = useMemo(() => {
    let max = 0;
    for (const profile of friends) {
      for (const value of profile.shares) if (value > max) max = value;
    }
    return max;
  }, [friends]);
  const [page, setPage] = useState(0);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(friends.length / LISTENERS_PER_PAGE) - 1));
  const start = currentPage * LISTENERS_PER_PAGE;
  const visibleFriends = useMemo(
    () => friends.slice(start, start + LISTENERS_PER_PAGE),
    [friends, start],
  );
  const setHoveredRef = useRef<((cell: HoveredCell | null) => void) | null>(null);
  const bindHoverSetter = useCallback(
    (setter: ((cell: HoveredCell | null) => void) | null) => {
      setHoveredRef.current = setter;
    },
    [],
  );
  const handleHover = useCallback((cell: HoveredCell | null) => {
    setHoveredRef.current?.(cell);
  }, []);
  const [showAllSignatures, setShowAllSignatures] = useState(false);
  const pending = genreMap.coverage.artists_pending;

  const visibleSignatures = useMemo(
    () => showAllSignatures ? visibleFriends : visibleFriends.slice(0, INITIAL_SIGNATURES),
    [showAllSignatures, visibleFriends],
  );
  function changePage(next: number) {
    setHoveredRef.current?.(null);
    setPage(next);
  }

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <div className="flex items-center gap-2">
          <MapIcon className="h-4 w-4 text-[var(--accent-ember)]" />
          <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">Taste map</h2>
          <InfoTooltip
            iconOnly
            content="Each artist's log-scaled plays are split evenly across its Spotify genres. Cells show a genre's share of the friend's genre-tagged plays. Genres are fetched in the background while bside is logging."
          />
        </div>
        <GenreHoverReadout bindSetter={bindHoverSetter} />
      </div>
      <CoverageNote genreMap={genreMap} />
    </div>
  );

  if (friends.length === 0 || genres.length === 0) {
    if (genreMap.coverage.artists_total === 0) return null;
    return (
      <section className="space-y-4 border-b border-white/[0.07] pb-10">
        {header}
        <p className="border-t border-white/[0.07] py-8 text-xs leading-relaxed text-[var(--ink-muted)]">
          {pending > 0 ? (
            <>
              Fetching artist genres from Spotify. The map fills in automatically while bside is
              logging, or run{' '}
              <span className="font-mono text-[var(--ink-secondary)]">bside genres --refresh</span>.
            </>
          ) : (
            <>Spotify lists no genres for the artists in this timeframe.</>
          )}
        </p>
      </section>
    );
  }

  return (
    <section className="grid grid-cols-1 gap-10 border-b border-white/[0.07] pb-10 lg:grid-cols-3">
      <div className="min-w-0 space-y-4 lg:col-span-2">
        {header}

        {friends.length > LISTENERS_PER_PAGE && (
          <div className="flex items-center gap-3 text-xs text-[var(--ink-secondary)]">
            <button
              type="button"
              disabled={start === 0}
              onClick={() => changePage(currentPage - 1)}
              className="enabled:cursor-pointer enabled:hover:text-white disabled:opacity-40"
            >
              Previous friends
            </button>
            <span className="tabular-nums">
              {start + 1}–{start + visibleFriends.length} of {friends.length}
            </span>
            <button
              type="button"
              disabled={start + visibleFriends.length >= friends.length}
              onClick={() => changePage(currentPage + 1)}
              className="enabled:cursor-pointer enabled:hover:text-white disabled:opacity-40"
            >
              Next friends
            </button>
          </div>
        )}
        <GenreGrid
          key={start}
          friends={visibleFriends}
          genres={genres}
          maxShare={maxShare}
          avatarMap={avatarMap}
          findUserUri={findUserUri}
          onSelectPerson={onSelectPerson}
          onOpenFriend={onOpenFriend}
          onHover={handleHover}
        />
      </div>

      <div className="flex min-w-0 flex-col lg:border-l lg:border-white/[0.07] lg:pl-8">
        <div className="pb-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent-ember)]" />
            <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
              Signature genres
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Each friend&apos;s strongest genres
          </p>
        </div>
        <SignatureList
          profiles={visibleSignatures}
          avatarMap={avatarMap}
          findUserUri={findUserUri}
          onSelectPerson={onSelectPerson}
          onOpenFriend={onOpenFriend}
        />
        {visibleFriends.length > INITIAL_SIGNATURES && (
          <div className="pt-3">
            <button
              type="button"
              onClick={() => setShowAllSignatures((v) => !v)}
              className="tactile-press inline-flex items-center rounded-[7px] border border-white/[0.09] bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-white/[0.18] hover:text-white cursor-pointer"
            >
              {showAllSignatures
                ? 'Show fewer'
                : `Show all ${visibleFriends.length} on this page`}
            </button>
          </div>
        )}
      </div>
    </section>
  );
});
