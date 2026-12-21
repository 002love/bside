import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Award,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Compass,
  ExternalLink,
  GitCompare,
  Music2,
  RotateCcw,
  Search,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { GenreTasteMap } from '@/components/GenreTasteMap';
import { InfoTooltip } from '@/components/InfoTooltip';
import { TasteBridgeDialog } from '@/components/TasteBridgeDialog';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { Input } from '@/components/ui/input';
import { PopoverSurface } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DEFAULT_OVERLAP_FILTERS,
  extractOverlapPeople,
  filterOverlapReport,
  hasActiveOverlapFilters,
  type OverlapFilterState,
  type OverlapPeopleMode,
  type OverlapPersonOption,
  type OverlapSortKey,
} from '@/lib/overlapFilters';
import { cn, formatRelativeTime, matchesSelectedUsers, spotifyUriToUrl } from '@/lib/utils';
import {
  buildUsersParam,
  type AvatarMap,
  type FriendPairOverlap,
  type OverlapReport,
  type TasteBridge,
} from '@/types/api';

export interface OverlapTabProps {
  selectedUsers: string[];
  days: number | null;
  refreshTick: number;
  avatarMap: AvatarMap;
  onFilterByUser?: (userUri: string) => void;
}

const PAIRS_PAGE_SIZE = 12;
const SHARED_TRACKS_PAGE_SIZE = 20;
const SHARED_ARTISTS_PAGE_SIZE = 20;

const SORT_OPTIONS: { value: OverlapSortKey; label: string }[] = [
  { value: 'match', label: 'Overall match' },
  { value: 'artists', label: 'Artist similarity' },
  { value: 'tracks', label: 'Track similarity' },
  { value: 'genres', label: 'Genre similarity' },
  { value: 'shared_artists', label: 'Most shared artists' },
  { value: 'shared_tracks', label: 'Most shared tracks' },
];

const MIN_SCORE_OPTIONS: { value: string; label: string }[] = [
  { value: '0', label: 'Any match' },
  { value: '10', label: '10%+ match' },
  { value: '25', label: '25%+ match' },
  { value: '40', label: '40%+ match' },
  { value: '60', label: '60%+ match' },
];

function findUserUri(avatarMap: AvatarMap, name: string): string | null {
  if (!name) return null;
  if (avatarMap[name]?.user_uri) return avatarMap[name].user_uri;
  const lower = name.toLowerCase();
  if (avatarMap[lower]?.user_uri) return avatarMap[lower].user_uri;
  for (const entry of Object.values(avatarMap)) {
    if (entry.name.toLowerCase() === lower) {
      return entry.user_uri;
    }
  }
  return null;
}

function findSelfName(avatarMap: AvatarMap): string | null {
  for (const entry of Object.values(avatarMap)) {
    if (entry.isSelf && entry.name) return entry.name;
  }
  return null;
}

function resolveUserDisplayName(avatarMap: AvatarMap, userKey: string): string | null {
  const direct = avatarMap[userKey] ?? avatarMap[userKey.toLowerCase()];
  if (direct?.name) return direct.name;
  const lower = userKey.trim().toLowerCase();
  for (const entry of Object.values(avatarMap)) {
    if (entry.user_uri.toLowerCase() === lower || entry.name.toLowerCase() === lower) {
      return entry.name;
    }
  }
  return null;
}

function ListenerAvatarStack({
  names,
  avatarMap,
  onSelectPerson,
  maxVisible = 6,
}: {
  names: string[];
  avatarMap: AvatarMap;
  onSelectPerson?: (name: string) => void;
  maxVisible?: number;
}) {
  const visible = names.slice(0, maxVisible);
  const overflow = names.length - visible.length;

  return (
    <div className="flex items-center">
      <div className="flex items-center -space-x-1.5">
        {visible.map((name) => {
          const uri = findUserUri(avatarMap, name);
          const imageUrl = lookupAvatar(avatarMap, uri, name);

          if (onSelectPerson) {
            return (
              <button
                key={name}
                type="button"
                onClick={() => onSelectPerson(name)}
                title={`Focus overlap on ${name}`}
                className="tactile-press relative rounded-full ring-2 ring-[#09090b] transition-transform hover:z-10 hover:scale-110 cursor-pointer"
              >
                <UserAvatar name={name} imageUrl={imageUrl} size="sm" disableCrossfade />
              </button>
            );
          }

          return (
            <span
              key={name}
              title={name}
              className="relative rounded-full ring-2 ring-[#09090b]"
            >
              <UserAvatar name={name} imageUrl={imageUrl} size="sm" disableCrossfade />
            </span>
          );
        })}
      </div>
      {overflow > 0 && (
        <span className="ml-2 text-[11px] text-[var(--ink-muted)] tabular-nums">
          +{overflow}
        </span>
      )}
    </div>
  );
}

const MATCH_EXPLAINER =
  "Play-weighted cosine similarity (75% artists, 25% tracks) using log-scaled play counts, so favorite artists count more than one-off listens. Once enough of both friends' artists have Spotify genres, genre similarity is blended in for up to 30% of the score, so different artists from the same scene still count as common taste.";

function genreStatTooltip(pair: FriendPairOverlap): string {
  const coverage = Math.round((pair.genre_coverage ?? 0) * 100);
  const weight = Math.round((pair.genre_weight ?? 0) * 100);
  if (weight > 0) {
    return `Genre similarity weighted by log(1 + plays). ${coverage}% of the lighter-tagged friend's plays have genres (${weight}% of match).`;
  }
  return `Genre similarity. Only ${coverage}% of one friend's plays have genres so far, so it isn't counted in the match yet.`;
}

function hasBridgeItems(bridge?: TasteBridge): boolean {
  return Boolean(
    bridge && (bridge.shared_artist_tracks.length > 0 || bridge.core_artists.length > 0),
  );
}

interface OverlapPeoplePickerProps {
  people: OverlapPersonOption[];
  selectedPeople: string[];
  peopleMode: OverlapPeopleMode;
  avatarMap: AvatarMap;
  onChangePeople: (next: string[]) => void;
  onChangeMode: (next: OverlapPeopleMode) => void;
}

function OverlapPeoplePicker({
  people,
  selectedPeople,
  peopleMode,
  avatarMap,
  onChangePeople,
  onChangeMode,
}: OverlapPeoplePickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const showSearch = people.length > 5;

  useEffect(() => {
    if (!open) {
      setSearch('');
      return;
    }
    if (!showSearch) return;
    const raf = window.requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open, showSearch]);

  const selectedLower = useMemo(
    () => new Set(selectedPeople.map((n) => n.toLowerCase())),
    [selectedPeople],
  );

  const selfPerson = useMemo(() => people.find((p) => p.isSelf) ?? null, [people]);

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return people;
    return people.filter((p) => p.name.toLowerCase().includes(q));
  }, [people, search]);

  const togglePerson = (name: string) => {
    const lower = name.toLowerCase();
    if (selectedLower.has(lower)) {
      onChangePeople(selectedPeople.filter((n) => n.toLowerCase() !== lower));
    } else {
      onChangePeople([...selectedPeople, name]);
    }
  };

  const focusPerson = (name: string) => {
    onChangePeople([name]);
    setOpen(false);
  };

  const isOnlySelf =
    selfPerson != null &&
    selectedPeople.length === 1 &&
    selectedPeople[0].toLowerCase() === selfPerson.name.toLowerCase();

  const selectedOptions = useMemo(
    () => people.filter((p) => selectedLower.has(p.name.toLowerCase())),
    [people, selectedLower],
  );

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          'tactile-press inline-flex h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25',
          selectedPeople.length > 0
            ? 'border-[var(--accent-ember)]/45 bg-[var(--accent-ember)]/12 text-white hover:bg-[var(--accent-ember)]/18'
            : 'border-white/[0.1] bg-[var(--bg-inset)] text-[var(--ink-secondary)] hover:border-white/[0.18] hover:text-white',
        )}
      >
        {selectedOptions.length === 0 ? (
          <>
            <Users className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
            <span>People</span>
            <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
              All {people.length}
            </span>
          </>
        ) : selectedOptions.length === 1 ? (
          <>
            <UserAvatar
              name={selectedOptions[0].name}
              imageUrl={lookupAvatar(
                avatarMap,
                findUserUri(avatarMap, selectedOptions[0].name),
                selectedOptions[0].name,
              )}
              size="xs"
              disableCrossfade
            />
            <span className="max-w-[130px] truncate">{selectedOptions[0].name}</span>
          </>
        ) : (
          <>
            <span className="flex items-center -space-x-1.5">
              {selectedOptions.slice(0, 3).map((p) => (
                <UserAvatar
                  key={p.name}
                  name={p.name}
                  imageUrl={lookupAvatar(avatarMap, findUserUri(avatarMap, p.name), p.name)}
                  size="xs"
                  disableCrossfade
                  className="ring-1 ring-[#09090b]"
                />
              ))}
            </span>
            <span>{selectedOptions.length} people</span>
          </>
        )}
        <ChevronDown
          className={cn(
            'h-3.5 w-3.5 text-[var(--ink-muted)] transition-transform duration-150',
            open && 'rotate-180',
          )}
        />
      </button>

      <PopoverSurface
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align="start"
        preferredWidth={336}
        role="dialog"
        aria-label="Filter overlap by people"
        className="flex flex-col overflow-hidden"
      >
        {/* Top bar */}
        <div className="flex shrink-0 items-center justify-between gap-2 px-3.5 pt-3 pb-2">
          <div>
            <div className="text-[12.5px] font-semibold text-white">Select people</div>
            <div className="text-[11px] text-[var(--ink-muted)]">
              Pick 1 to focus, or 2+ to compare
            </div>
          </div>
          {selectedPeople.length > 0 && (
            <button
              type="button"
              onClick={() => onChangePeople([])}
              className="h-6 cursor-pointer rounded-[6px] px-2 text-[11.5px] font-medium text-[var(--ink-body)] transition-colors hover:bg-[var(--surface-raised)] hover:text-white"
            >
              Clear
            </button>
          )}
        </div>

        {/* Presets */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3.5 pb-2.5">
          <button
            type="button"
            onClick={() => onChangePeople([])}
            className={cn(
              'tactile-press inline-flex h-6.5 cursor-pointer items-center rounded-full px-2.5 text-[11.5px] font-medium transition-colors',
              selectedPeople.length === 0
                ? 'bg-white text-[#09090b]'
                : 'text-[var(--ink-body)] shadow-[inset_0_0_0_1px_var(--hairline-strong)] hover:bg-[var(--surface-raised)] hover:text-white',
            )}
          >
            Everyone ({people.length})
          </button>
          {selfPerson && (
            <button
              type="button"
              onClick={() => onChangePeople([selfPerson.name])}
              className={cn(
                'tactile-press inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition-colors',
                isOnlySelf
                  ? 'bg-white text-[#09090b]'
                  : 'text-[var(--ink-body)] shadow-[inset_0_0_0_1px_var(--hairline-strong)] hover:bg-[var(--surface-raised)] hover:text-white',
              )}
            >
              My matches
            </button>
          )}
        </div>

        {/* Mode toggle when 2+ people selected */}
        {selectedPeople.length >= 2 && (
          <div className="mx-3.5 mb-2.5 shrink-0 rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-group)] p-1">
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => onChangeMode('between')}
                className={cn(
                  'cursor-pointer rounded-[6px] px-2 py-1 text-[11.5px] font-medium transition-colors',
                  peopleMode === 'between'
                    ? 'bg-[var(--surface-raised-hover)] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)]'
                    : 'text-[var(--ink-muted)] hover:text-white',
                )}
              >
                Between selected
              </button>
              <button
                type="button"
                onClick={() => onChangeMode('involving')}
                className={cn(
                  'cursor-pointer rounded-[6px] px-2 py-1 text-[11.5px] font-medium transition-colors',
                  peopleMode === 'involving'
                    ? 'bg-[var(--surface-raised-hover)] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)]'
                    : 'text-[var(--ink-muted)] hover:text-white',
                )}
              >
                Involving any
              </button>
            </div>
          </div>
        )}

        {/* Search */}
        {showSearch && (
          <div className="relative mx-3.5 mb-2 shrink-0">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search people..."
              aria-label="Search people"
              className="h-8 w-full rounded-[8px] bg-[var(--surface-group)] pr-7 pl-8 text-xs text-white shadow-[inset_0_0_0_1px_var(--hairline)] placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_var(--hairline-strong)] focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--ink-muted)] hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {/* People checklist */}
        <div className="min-h-0 max-h-[280px] flex-1 overflow-y-auto px-2 pb-2">
          {filteredPeople.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
              No people match “{search.trim()}”
            </div>
          ) : (
            filteredPeople.map((person) => {
              const checked = selectedLower.has(person.name.toLowerCase());
              const uri = findUserUri(avatarMap, person.name);
              const img = lookupAvatar(avatarMap, uri, person.name);

              return (
                <div
                  key={person.name}
                  className={cn(
                    'group relative flex items-center rounded-[8px] transition-colors',
                    checked ? 'bg-[var(--surface-raised)]' : 'hover:bg-[var(--surface-group)]',
                  )}
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() => togglePerson(person.name)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[8px] py-1.5 pr-2 pl-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/25"
                  >
                    <span
                      className={cn(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] transition-[background-color,box-shadow] duration-150',
                        checked
                          ? 'bg-white text-[#09090b]'
                          : 'text-transparent shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.22)] group-hover:shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.4)]',
                      )}
                    >
                      <Check className="h-3 w-3 stroke-[3]" />
                    </span>
                    <UserAvatar
                      name={person.name}
                      imageUrl={img}
                      size="sm"
                      isSelf={person.isSelf}
                      disableCrossfade
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-white">
                          {person.name}
                        </span>
                        {person.isSelf && (
                          <span className="text-[11px] text-[var(--ink-muted)]">you</span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                        {person.activePairCount > 0
                          ? `Best ${person.bestMatchPct}% · ${person.activePairCount} ${person.activePairCount === 1 ? 'match' : 'matches'}`
                          : 'No overlap yet'}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => focusPerson(person.name)}
                    title={`Show all matches for ${person.name}`}
                    className="tactile-press pointer-events-none absolute right-1.5 h-6 cursor-pointer rounded-[6px] bg-[var(--surface-raised-hover)] px-2 text-[11px] font-medium text-white opacity-0 shadow-[inset_0_0_0_1px_var(--hairline-strong)] transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
                  >
                    Focus
                  </button>
                </div>
              );
            })
          )}
        </div>
      </PopoverSurface>
    </div>
  );
}

const PairRow = memo(function PairRow({
  pair,
  avatarMap,
  focusedName,
  onSelectPerson,
  muted = false,
}: {
  pair: FriendPairOverlap;
  avatarMap: AvatarMap;
  focusedName?: string | null;
  onSelectPerson?: (name: string) => void;
  muted?: boolean;
}) {
  const scorePct = Math.round(pair.compatibility_score * 100);
  const artistPct = Math.round((pair.artist_similarity ?? pair.artist_jaccard) * 100);
  const trackPct = Math.round((pair.track_similarity ?? pair.track_jaccard) * 100);
  const genrePct =
    pair.genre_similarity != null ? Math.round(pair.genre_similarity * 100) : null;
  const genreScored = (pair.genre_weight ?? 0) > 0;
  const topSharedArtists = pair.top_shared_artists ?? [];
  const topSharedGenres = pair.top_shared_genres ?? [];
  const hasBridge =
    hasBridgeItems(pair.bridge_for_a) ||
    hasBridgeItems(pair.bridge_for_b) ||
    (pair.genre_overlap?.length ?? 0) > 0;
  const [bridgeOpen, setBridgeOpen] = useState(false);
  const closeBridge = useCallback(() => setBridgeOpen(false), []);

  const uriA = findUserUri(avatarMap, pair.friend_a);
  const uriB = findUserUri(avatarMap, pair.friend_b);
  const avatarA = lookupAvatar(avatarMap, uriA, pair.friend_a);
  const avatarB = lookupAvatar(avatarMap, uriB, pair.friend_b);

  const focusedLower = focusedName?.toLowerCase() ?? null;
  const isAFocused = focusedLower !== null && pair.friend_a.toLowerCase() === focusedLower;
  const isBFocused = focusedLower !== null && pair.friend_b.toLowerCase() === focusedLower;

  return (
    <div
      className={cn(
        'border-b border-white/[0.07] py-4 transition-colors',
        muted ? 'opacity-65' : 'hover:bg-white/[0.03] -mx-3 px-3 rounded-[8px]',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {/* Overlapping pair avatars */}
          <div className="flex shrink-0 items-center -space-x-2">
            <button
              type="button"
              disabled={!onSelectPerson}
              onClick={() => onSelectPerson?.(pair.friend_a)}
              title={`Toggle ${pair.friend_a} in filter`}
              className="tactile-press relative rounded-full ring-2 ring-[#09090b] transition-transform enabled:cursor-pointer enabled:hover:z-10 enabled:hover:scale-105"
            >
              <UserAvatar
                name={pair.friend_a}
                imageUrl={avatarA}
                size="md"
                disableCrossfade
              />
            </button>
            <button
              type="button"
              disabled={!onSelectPerson}
              onClick={() => onSelectPerson?.(pair.friend_b)}
              title={`Toggle ${pair.friend_b} in filter`}
              className="tactile-press relative rounded-full ring-2 ring-[#09090b] transition-transform enabled:cursor-pointer enabled:hover:z-10 enabled:hover:scale-105"
            >
              <UserAvatar
                name={pair.friend_b}
                imageUrl={avatarB}
                size="md"
                disableCrossfade
              />
            </button>
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[14px] font-medium text-white">
              <button
                type="button"
                disabled={!onSelectPerson}
                onClick={() => onSelectPerson?.(pair.friend_a)}
                className={cn(
                  'truncate transition-colors enabled:cursor-pointer enabled:hover:text-[var(--accent-ember)]',
                  isAFocused && 'text-[var(--accent-ember)]',
                )}
              >
                {pair.friend_a}
              </button>
              <span className="text-[var(--ink-muted)]">&amp;</span>
              <button
                type="button"
                disabled={!onSelectPerson}
                onClick={() => onSelectPerson?.(pair.friend_b)}
                className={cn(
                  'truncate transition-colors enabled:cursor-pointer enabled:hover:text-[var(--accent-ember)]',
                  isBFocused && 'text-[var(--accent-ember)]',
                )}
              >
                {pair.friend_b}
              </button>
            </div>
            <div className="mt-0.5 text-xs text-[var(--ink-secondary)] tabular-nums">
              {pair.shared_artists} shared {pair.shared_artists === 1 ? 'artist' : 'artists'} ·{' '}
              {pair.shared_tracks} shared {pair.shared_tracks === 1 ? 'track' : 'tracks'}
            </div>
          </div>
        </div>

        <div className="shrink-0 text-right">
          <div
            className={cn(
              'text-2xl font-semibold leading-none tracking-[-0.025em] tabular-nums',
              muted ? 'text-[var(--ink-muted)]' : 'text-white',
            )}
          >
            {scorePct}%
          </div>
          <div
            title={MATCH_EXPLAINER}
            className="mt-1 text-[11px] text-[var(--ink-muted)]"
          >
            Match
          </div>
        </div>
      </div>

      <div className="mt-3.5 h-[4px] w-full overflow-hidden rounded-full bg-white/[0.06]">
        <div
          style={{ width: `${muted ? 0 : Math.max(3, scorePct)}%` }}
          className={cn(
            'h-full rounded-full transition-[width] duration-300',
            muted ? 'bg-[var(--ink-muted)]/40' : 'bg-[var(--accent-ember)]',
          )}
        />
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-xs text-[var(--ink-secondary)] tabular-nums">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span
            title="Play-weighted cosine similarity across artists in the selected timeframe, weighted by log(1 + plays)."
            className="inline-flex cursor-default items-center gap-1"
          >
            <span>Artists</span>
            <span className="font-medium text-white">{artistPct}%</span>
          </span>
          <span className="text-white/20" aria-hidden="true">
            ·
          </span>
          <span
            title="Play-weighted cosine similarity across tracks in the selected timeframe, weighted by log(1 + plays)."
            className="inline-flex cursor-default items-center gap-1"
          >
            <span>Tracks</span>
            <span className="font-medium text-white">{trackPct}%</span>
          </span>
          {genrePct != null && (
            <>
              <span className="text-white/20" aria-hidden="true">
                ·
              </span>
              <span
                title={genreStatTooltip(pair)}
                className="inline-flex cursor-default items-center gap-1"
              >
                <span>Genres</span>
                <span
                  className={cn(
                    'font-medium',
                    genreScored ? 'text-white' : 'text-[var(--ink-muted)]',
                  )}
                >
                  {genrePct}%
                </span>
              </span>
            </>
          )}
        </div>

        {hasBridge && (
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => setBridgeOpen(true)}
            className="tactile-press inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white cursor-pointer"
          >
            <Compass className="h-3.5 w-3.5 text-[var(--accent-ember)]" />
            <span>Bridge taste</span>
            <ChevronRight className="h-3 w-3 text-[var(--ink-muted)]" />
          </button>
        )}
      </div>

      {topSharedArtists.length > 0 && (
        <div className="mt-1.5 truncate text-[11px] text-[var(--ink-muted)]">
          <span>Top shared: </span>
          <span className="text-[var(--ink-secondary)]">{topSharedArtists.join(' · ')}</span>
        </div>
      )}
      {topSharedGenres.length > 0 && (
        <div className="mt-1 truncate text-[11px] text-[var(--ink-muted)]">
          <span>Shared genres: </span>
          <span className="text-[var(--ink-secondary)]">{topSharedGenres.join(' · ')}</span>
        </div>
      )}

      {bridgeOpen && hasBridge && (
        <TasteBridgeDialog
          pair={pair}
          avatarA={avatarA}
          avatarB={avatarB}
          onClose={closeBridge}
        />
      )}
    </div>
  );
});

/** Drops excluded friends and any genre column left empty by global 2+ user filter. */
function filterGenreMapGlobal(
  map: NonNullable<OverlapReport['genre_map']>,
  isIncluded: (name: string) => boolean,
): NonNullable<OverlapReport['genre_map']> {
  const friends = map.friends.filter((f) => isIncluded(f.friend));
  const keep = map.genres
    .map((_, idx) => idx)
    .filter((idx) => friends.some((f) => (f.shares[idx] ?? 0) > 0));
  return {
    ...map,
    genres: keep.map((idx) => map.genres[idx]),
    friends: friends.map((f) => ({ ...f, shares: keep.map((idx) => f.shares[idx] ?? 0) })),
  };
}

export const OverlapTab = memo(function OverlapTab({
  selectedUsers,
  days,
  refreshTick,
  avatarMap,
}: OverlapTabProps) {
  const [rawReport, setRawReport] = useState<OverlapReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState<OverlapFilterState>(DEFAULT_OVERLAP_FILTERS);
  const [pairsLimit, setPairsLimit] = useState(PAIRS_PAGE_SIZE);
  const [tracksLimit, setTracksLimit] = useState(SHARED_TRACKS_PAGE_SIZE);
  const [artistsLimit, setArtistsLimit] = useState(SHARED_ARTISTS_PAGE_SIZE);
  const [showZeroPairs, setShowZeroPairs] = useState(false);

  // If the global filter has exactly 1 user, querying `/api/overlap?users=X` would return 0 pairs.
  // Fetch the full circle instead and use that 1 user as a focus filter so Overlap still works!
  const isSingleGlobalFocus = selectedUsers.length === 1;
  const globalFocusName = useMemo(() => {
    if (!isSingleGlobalFocus) return null;
    return resolveUserDisplayName(avatarMap, selectedUsers[0]) ?? selectedUsers[0];
  }, [isSingleGlobalFocus, avatarMap, selectedUsers]);

  const backendUsersParam = useMemo(
    () => (selectedUsers.length >= 2 ? buildUsersParam(selectedUsers) : null),
    [selectedUsers],
  );
  const lastFilterKeyRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    const filterKey = `${backendUsersParam ?? ''}|${days ?? 'all'}`;
    const isFilterChange = lastFilterKeyRef.current !== filterKey;
    lastFilterKeyRef.current = filterKey;

    if (isFilterChange) {
      setLoading(true);
    }

    const params = new URLSearchParams();
    if (backendUsersParam) {
      params.set('users', backendUsersParam);
      params.set('friends', backendUsersParam);
    }
    if (days != null) params.set('days', String(days));

    fetch(`/api/overlap?${params.toString()}`)
      .then((res) => res.json())
      .then((data: OverlapReport) => {
        if (active) setRawReport(data);
      })
      .catch(() => {
        if (active && isFilterChange) setRawReport(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [backendUsersParam, days, refreshTick]);

  // Apply global 2+ user filter cleanly to rawReport before local Taste Overlap filters
  const baseReport = useMemo<OverlapReport | null>(() => {
    if (!rawReport) return null;
    if (selectedUsers.length < 2) return rawReport;
    const isIncluded = (name: string) =>
      matchesSelectedUsers(selectedUsers, findUserUri(avatarMap, name), name);
    return {
      ...rawReport,
      genre_map: rawReport.genre_map
        ? filterGenreMapGlobal(rawReport.genre_map, isIncluded)
        : undefined,
      friend_pairs: rawReport.friend_pairs.filter(
        (pair) => isIncluded(pair.friend_a) && isIncluded(pair.friend_b),
      ),
      trendsetter_leaderboard: rawReport.trendsetter_leaderboard.filter(([name]) =>
        isIncluded(name),
      ),
      shared_tracks: rawReport.shared_tracks
        .map((t) => ({
          ...t,
          friends_who_played: t.friends_who_played.filter(isIncluded),
        }))
        .filter((t) => t.friends_who_played.length >= 2),
      shared_artists: rawReport.shared_artists
        .map(([artist, friendNames, plays]): [string, string[], number] => [
          artist,
          friendNames.filter(isIncluded),
          plays,
        ])
        .filter(([, friendNames]) => friendNames.length >= 2),
    };
  }, [rawReport, selectedUsers, avatarMap]);

  const selfName = useMemo(() => findSelfName(avatarMap), [avatarMap]);

  const availablePeople = useMemo(
    () => extractOverlapPeople(baseReport, selfName),
    [baseReport, selfName],
  );

  // Drop stale local selections when global filters / timeframe change
  useEffect(() => {
    if (availablePeople.length === 0) return;
    const validLower = new Set(availablePeople.map((p) => p.name.toLowerCase()));
    setFilters((prev) => {
      const cleaned = prev.selectedPeople.filter((n) => validLower.has(n.toLowerCase()));
      return cleaned.length === prev.selectedPeople.length
        ? prev
        : { ...prev, selectedPeople: cleaned };
    });
  }, [availablePeople]);

  // Effective filter state: if global filter is focused on 1 user and user hasn't picked local people,
  // automatically focus on that global user.
  const effectiveFilters = useMemo<OverlapFilterState>(() => {
    if (filters.selectedPeople.length === 0 && globalFocusName) {
      return { ...filters, selectedPeople: [globalFocusName] };
    }
    return filters;
  }, [filters, globalFocusName]);

  const filtered = useMemo(
    () => (baseReport ? filterOverlapReport(baseReport, effectiveFilters) : null),
    [baseReport, effectiveFilters],
  );

  // Reset display limits when filter criteria change
  useEffect(() => {
    setPairsLimit(PAIRS_PAGE_SIZE);
    setTracksLimit(SHARED_TRACKS_PAGE_SIZE);
    setArtistsLimit(SHARED_ARTISTS_PAGE_SIZE);
  }, [
    effectiveFilters.selectedPeople,
    effectiveFilters.peopleMode,
    effectiveFilters.minScorePct,
    effectiveFilters.onlyWithSharedTracks,
    effectiveFilters.sortBy,
    effectiveFilters.query,
  ]);

  const handleTogglePerson = useCallback((name: string) => {
    setFilters((prev) => {
      const lower = name.toLowerCase();
      const exists = prev.selectedPeople.some((n) => n.toLowerCase() === lower);
      return {
        ...prev,
        selectedPeople: exists
          ? prev.selectedPeople.filter((n) => n.toLowerCase() !== lower)
          : [...prev.selectedPeople, name],
      };
    });
  }, []);

  const handleSetPeople = useCallback((next: string[]) => {
    setFilters((prev) => ({ ...prev, selectedPeople: next }));
  }, []);

  const handleSetMode = useCallback((next: OverlapPeopleMode) => {
    setFilters((prev) => ({ ...prev, peopleMode: next }));
  }, []);

  const handleResetFilters = useCallback(() => {
    setFilters(DEFAULT_OVERLAP_FILTERS);
    setShowZeroPairs(false);
  }, []);

  const selfOption = useMemo(
    () => availablePeople.find((p) => p.isSelf) ?? null,
    [availablePeople],
  );

  const isFocusedOnSelf = Boolean(
    selfOption &&
      effectiveFilters.selectedPeople.length === 1 &&
      effectiveFilters.selectedPeople[0].toLowerCase() === selfOption.name.toLowerCase(),
  );

  const filtersActive = hasActiveOverlapFilters(filters);

  if (loading && !baseReport) {
    return (
      <div className="w-full space-y-10 px-6 py-6 lg:px-8">
        <div>
          <div className="h-7 w-40 rounded bg-white/[0.07]" />
          <div className="mt-2 h-3.5 w-60 rounded bg-white/[0.04]" />
        </div>
        <div className="grid grid-cols-1 gap-x-10 gap-y-4 border-t border-white/[0.07] pt-4 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="border-b border-white/[0.07] py-4 space-y-3">
              <div className="h-5 w-44 rounded bg-white/[0.06]" />
              <div className="h-1.5 w-full rounded bg-white/[0.05]" />
              <div className="h-3 w-36 rounded bg-white/[0.04]" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (
    !baseReport ||
    !filtered ||
    (baseReport.friend_pairs.length === 0 &&
      baseReport.shared_tracks.length === 0 &&
      baseReport.shared_artists.length === 0)
  ) {
    return (
      <div className="w-full space-y-6 px-6 py-6 lg:px-8">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.03em] text-white">Taste overlap</h1>
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">
            Shared artists, shared tracks, and trendsetter leaderboards
          </p>
        </div>
        <EmptyState
          title="Not enough friend overlap data yet"
          description="Taste compatibility and trendsetter leaderboards appear once listens from at least two friends have been logged."
          command="bside watch"
        />
      </div>
    );
  }

  const {
    effectiveMode,
    activePairs,
    zeroPairs,
    sharedTracks,
    sharedArtists,
    trendsetterLeaderboard,
    genreMap,
    totalPairsBeforeFilters,
  } = filtered;

  const visiblePairs = activePairs.slice(0, pairsLimit);
  const remainingPairs = Math.max(0, activePairs.length - visiblePairs.length);
  const visibleTracks = sharedTracks.slice(0, tracksLimit);
  const remainingTracks = Math.max(0, sharedTracks.length - visibleTracks.length);
  const visibleArtists = sharedArtists.slice(0, artistsLimit);
  const remainingArtists = Math.max(0, sharedArtists.length - visibleArtists.length);

  const focusedSingleName =
    effectiveMode === 'focus' ? effectiveFilters.selectedPeople[0] : null;
  const maxTrendsetter = trendsetterLeaderboard[0]?.[1] ?? 1;

  const scopeSummary =
    effectiveMode === 'focus'
      ? `All matches involving ${effectiveFilters.selectedPeople[0]}`
      : effectiveMode === 'between'
        ? `Comparing ${effectiveFilters.selectedPeople.length} selected listeners`
        : effectiveMode === 'involving'
          ? `Any match involving ${effectiveFilters.selectedPeople.length} selected listeners`
          : null;

  return (
    <div className="w-full space-y-8 px-6 py-6 lg:px-8">
      {/* Top Heading + Quiet Summary */}
      <header className="space-y-4 border-b border-white/[0.07] pb-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-[-0.03em] text-white">Taste overlap</h1>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              Ranked listener compatibility, shared tracks, and who discovered them first
            </p>
          </div>
          <span className="text-xs text-[var(--ink-muted)] tabular-nums">
            {activePairs.length} {activePairs.length === 1 ? 'match' : 'matches'}
            {totalPairsBeforeFilters > activePairs.length &&
              ` of ${totalPairsBeforeFilters}`}{' '}
            · {sharedTracks.length} shared {sharedTracks.length === 1 ? 'track' : 'tracks'} ·{' '}
            {sharedArtists.length} shared {sharedArtists.length === 1 ? 'artist' : 'artists'}
          </span>
        </div>

        {/* Inline Taste Overlap Filter Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {/* People Multi-Select Picker */}
          <OverlapPeoplePicker
            people={availablePeople}
            selectedPeople={effectiveFilters.selectedPeople}
            peopleMode={filters.peopleMode}
            avatarMap={avatarMap}
            onChangePeople={handleSetPeople}
            onChangeMode={handleSetMode}
          />

          {/* 1-Click Focus on Me */}
          {selfOption && (
            <button
              type="button"
              onClick={() =>
                handleSetPeople(isFocusedOnSelf ? [] : [selfOption.name])
              }
              aria-pressed={isFocusedOnSelf}
              className={cn(
                'tactile-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition-colors',
                isFocusedOnSelf
                  ? 'border-white/25 bg-white text-[#09090b]'
                  : 'border-white/[0.1] bg-[var(--bg-inset)] text-[var(--ink-secondary)] hover:border-white/[0.18] hover:text-white',
              )}
            >
              <UserCheck className="h-3.5 w-3.5" />
              <span>My matches</span>
            </button>
          )}

          {/* Between vs Involving mode switch when 2+ people are picked */}
          {effectiveFilters.selectedPeople.length >= 2 && (
            <div
              role="radiogroup"
              aria-label="Selection match mode"
              className="inline-flex h-8 items-center rounded-[var(--radius-control)] border border-white/[0.1] bg-[var(--bg-inset)] p-0.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={filters.peopleMode === 'between'}
                onClick={() => handleSetMode('between')}
                className={cn(
                  'h-full cursor-pointer rounded-[6px] px-2.5 text-xs font-medium transition-colors',
                  filters.peopleMode === 'between'
                    ? 'bg-white/[0.14] text-white'
                    : 'text-[var(--ink-muted)] hover:text-white',
                )}
              >
                Between selected
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={filters.peopleMode === 'involving'}
                onClick={() => handleSetMode('involving')}
                className={cn(
                  'h-full cursor-pointer rounded-[6px] px-2.5 text-xs font-medium transition-colors',
                  filters.peopleMode === 'involving'
                    ? 'bg-white/[0.14] text-white'
                    : 'text-[var(--ink-muted)] hover:text-white',
                )}
              >
                Involving any
              </button>
            </div>
          )}

          {/* Search input */}
          <div className="relative min-w-[200px] flex-1 sm:max-w-[260px]">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <Input
              value={filters.query}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, query: e.target.value }))
              }
              placeholder="Filter person, artist, track, genre..."
              className="h-8 pl-8 pr-7 text-xs"
            />
            {filters.query && (
              <button
                type="button"
                onClick={() => setFilters((prev) => ({ ...prev, query: '' }))}
                aria-label="Clear search"
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--ink-muted)] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Sort By */}
          <Select
            value={filters.sortBy}
            onValueChange={(value) =>
              setFilters((prev) => ({ ...prev, sortBy: value as OverlapSortKey }))
            }
          >
            <SelectTrigger
              aria-label="Sort pairs by"
              className="h-8 w-auto min-w-[152px] gap-1.5 text-xs"
            >
              <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* Min Match Threshold */}
          <Select
            value={String(filters.minScorePct)}
            onValueChange={(value) =>
              setFilters((prev) => ({ ...prev, minScorePct: Number(value) }))
            }
          >
            <SelectTrigger
              aria-label="Minimum match score"
              className="h-8 w-auto min-w-[116px] text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MIN_SCORE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* Shared tracks only toggle */}
          <button
            type="button"
            aria-pressed={filters.onlyWithSharedTracks}
            onClick={() =>
              setFilters((prev) => ({
                ...prev,
                onlyWithSharedTracks: !prev.onlyWithSharedTracks,
              }))
            }
            className={cn(
              'tactile-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition-colors',
              filters.onlyWithSharedTracks
                ? 'border-[var(--accent-ember)]/45 bg-[var(--accent-ember)]/14 text-white'
                : 'border-white/[0.1] bg-[var(--bg-inset)] text-[var(--ink-secondary)] hover:border-white/[0.18] hover:text-white',
            )}
          >
            <Music2 className="h-3.5 w-3.5" />
            <span>Has shared tracks</span>
          </button>

          {/* Reset */}
          {filtersActive && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="tactile-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-white/[0.06] hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          )}
        </div>

        {/* Active selected people chips */}
        {effectiveFilters.selectedPeople.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {effectiveFilters.selectedPeople.map((name) => {
              const uri = findUserUri(avatarMap, name);
              const img = lookupAvatar(avatarMap, uri, name);
              const isFromGlobalOnly =
                filters.selectedPeople.length === 0 && globalFocusName === name;

              return (
                <span
                  key={name}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-white/[0.11] bg-white/[0.04] pr-1.5 pl-1 text-xs text-white"
                >
                  <UserAvatar name={name} imageUrl={img} size="xs" disableCrossfade />
                  <span className="max-w-[140px] truncate font-medium">{name}</span>
                  {!isFromGlobalOnly && (
                    <button
                      type="button"
                      onClick={() => handleTogglePerson(name)}
                      aria-label={`Remove ${name}`}
                      className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-[var(--ink-muted)] transition-colors hover:bg-white/[0.12] hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              );
            })}
            {scopeSummary && (
              <span className="ml-1 text-[11.5px] text-[var(--ink-muted)]">
                {scopeSummary}
              </span>
            )}
          </div>
        )}
      </header>

      {/* Pair Compatibility & Trendsetter Leaderboard */}
      <section className="grid grid-cols-1 gap-10 border-b border-white/[0.07] pb-10 lg:grid-cols-3">
        {/* Friend Compatibility */}
        <div className="space-y-4 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <GitCompare className="h-4 w-4 text-[var(--accent-ember)]" />
                <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                  Friend compatibility
                </h2>
                <InfoTooltip iconOnly content={MATCH_EXPLAINER} />
              </div>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Ranked taste overlap across shared artists, tracks, and genres
              </p>
            </div>
            {activePairs.length > 0 && (
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                {visiblePairs.length < activePairs.length
                  ? `Showing ${visiblePairs.length} of ${activePairs.length} pairs`
                  : `${activePairs.length} ${activePairs.length === 1 ? 'pair' : 'pairs'}`}
              </span>
            )}
          </div>

          {activePairs.length === 0 ? (
            <EmptyState
              title="No matching friend pairs"
              description={
                filtersActive
                  ? 'No pairs match the current people, threshold, or search filters. Try widening or resetting your filters.'
                  : 'Try widening the timeframe or selecting more friends to discover shared music.'
              }
            />
          ) : (
            <>
              <div
                className={cn(
                  'grid grid-cols-1 items-start gap-x-10 border-t border-white/[0.07]',
                  visiblePairs.length > 1 && 'md:grid-cols-2',
                )}
              >
                {visiblePairs.map((pair) => (
                  <PairRow
                    key={`${pair.friend_a}-${pair.friend_b}`}
                    pair={pair}
                    avatarMap={avatarMap}
                    focusedName={focusedSingleName}
                    onSelectPerson={handleTogglePerson}
                  />
                ))}
              </div>

              {(remainingPairs > 0 || pairsLimit > PAIRS_PAGE_SIZE) && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {remainingPairs > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setPairsLimit((n) => n + PAIRS_PAGE_SIZE)}
                        className="tactile-press inline-flex items-center gap-1.5 rounded-[8px] border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:border-white/[0.2] hover:bg-white/[0.08] cursor-pointer"
                      >
                        Show {Math.min(PAIRS_PAGE_SIZE, remainingPairs)} more
                        <span className="text-[var(--ink-muted)] tabular-nums">
                          ({remainingPairs} left)
                        </span>
                      </button>
                      {remainingPairs > PAIRS_PAGE_SIZE && (
                        <button
                          type="button"
                          onClick={() => setPairsLimit(activePairs.length)}
                          className="tactile-press inline-flex items-center rounded-[8px] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-white/[0.05] hover:text-white cursor-pointer"
                        >
                          Show all {activePairs.length}
                        </button>
                      )}
                    </>
                  )}
                  {pairsLimit > PAIRS_PAGE_SIZE && (
                    <button
                      type="button"
                      onClick={() => setPairsLimit(PAIRS_PAGE_SIZE)}
                      className="tactile-press inline-flex items-center rounded-[8px] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-white/[0.05] hover:text-white cursor-pointer"
                    >
                      Collapse to top {PAIRS_PAGE_SIZE}
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {zeroPairs.length > 0 && (
            <div className="pt-2">
              <button
                type="button"
                onClick={() => setShowZeroPairs((v) => !v)}
                className="tactile-press inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.03] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-white/[0.18] hover:text-white cursor-pointer"
              >
                {showZeroPairs ? (
                  <>
                    <ChevronUp className="h-3.5 w-3.5" />
                    Hide {zeroPairs.length} zero-overlap{' '}
                    {zeroPairs.length === 1 ? 'pair' : 'pairs'}
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3.5 w-3.5" />
                    Show {zeroPairs.length} zero-overlap{' '}
                    {zeroPairs.length === 1 ? 'pair' : 'pairs'}
                  </>
                )}
              </button>

              {showZeroPairs && (
                <div className="mt-4 grid grid-cols-1 items-start gap-x-10 border-t border-white/[0.07] md:grid-cols-2">
                  {zeroPairs.slice(0, 24).map((pair) => (
                    <PairRow
                      key={`${pair.friend_a}-${pair.friend_b}`}
                      pair={pair}
                      avatarMap={avatarMap}
                      focusedName={focusedSingleName}
                      onSelectPerson={handleTogglePerson}
                      muted
                    />
                  ))}
                  {zeroPairs.length > 24 && (
                    <p className="col-span-full py-3 text-xs text-[var(--ink-muted)]">
                      Showing first 24 of {zeroPairs.length} zero-overlap pairs. Pick specific
                      people above to inspect others.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Trendsetter Leaderboard */}
        <div className="flex flex-col lg:border-l lg:border-white/[0.07] lg:pl-8">
          <div className="pb-4">
            <div className="flex items-center gap-2">
              <Award className="h-4 w-4 text-[var(--accent-ember)]" />
              <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                Trendsetters
              </h2>
              <InfoTooltip
                iconOnly
                content="Who listened to shared tracks first before other friends played them."
              />
            </div>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              First to spin shared tracks
            </p>
          </div>

          <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
            {trendsetterLeaderboard.length === 0 ? (
              <p className="py-8 text-xs text-[var(--ink-muted)]">
                No trendsetter entries match the current filters.
              </p>
            ) : (
              trendsetterLeaderboard.map(([name, count], idx) => {
                const uri = findUserUri(avatarMap, name);
                const img = lookupAvatar(avatarMap, uri, name);
                const pct = Math.max(5, (count / maxTrendsetter) * 100);

                return (
                  <div
                    key={name}
                    className="-mx-2.5 rounded-[8px] px-2.5 py-2.5 transition-colors hover:bg-white/[0.055]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="w-5 shrink-0 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleTogglePerson(name)}
                          className="tactile-press inline-flex min-w-0 cursor-pointer items-center gap-2 text-[13px] font-medium text-white transition-colors hover:text-[var(--accent-ember)]"
                        >
                          <UserAvatar
                            name={name}
                            imageUrl={img}
                            size="sm"
                            disableCrossfade
                          />
                          <span className="truncate">{name}</span>
                        </button>
                      </div>
                      <span className="shrink-0 text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
                        {count} {count === 1 ? 'first' : 'firsts'}
                      </span>
                    </div>

                    <div className="mt-2 ml-7 h-[3px] overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        style={{ width: `${pct}%` }}
                        className="h-full rounded-full bg-[var(--accent-ember)]/85 transition-[width] duration-300"
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </section>

      {genreMap && (
        <GenreTasteMap
          genreMap={genreMap}
          avatarMap={avatarMap}
          findUserUri={(name) => findUserUri(avatarMap, name)}
          onSelectPerson={handleTogglePerson}
        />
      )}

      {/* Shared Tracks */}
      <section className="space-y-4 border-b border-white/[0.07] pb-10">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
              Shared tracks
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Tracks played by multiple friends, highlighting who discovered them first
            </p>
          </div>
          {sharedTracks.length > 0 && (
            <span className="text-xs text-[var(--ink-muted)] tabular-nums">
              {visibleTracks.length < sharedTracks.length
                ? `Showing ${visibleTracks.length} of ${sharedTracks.length} tracks`
                : `${sharedTracks.length} ${sharedTracks.length === 1 ? 'track' : 'tracks'}`}
            </span>
          )}
        </div>

        {sharedTracks.length === 0 ? (
          <p className="border-t border-white/[0.07] py-8 text-xs text-[var(--ink-muted)]">
            No shared tracks match the current filters.
          </p>
        ) : (
          <>
            <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
              {visibleTracks.map((t) => {
                const url = spotifyUriToUrl(t.track_uri);
                const firstUri = findUserUri(avatarMap, t.first_player_name);
                const firstAvatar = lookupAvatar(avatarMap, firstUri, t.first_player_name);

                return (
                  <div
                    key={t.track_uri}
                    className="group -mx-2.5 flex flex-col gap-2.5 rounded-[8px] px-2.5 py-3 transition-colors hover:bg-white/[0.055] sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    {/* Track & artist */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {url ? (
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="truncate text-[13px] font-medium text-white transition-colors hover:text-[var(--accent-ember)]"
                          >
                            {t.track_name}
                          </a>
                        ) : (
                          <span className="truncate text-[13px] font-medium text-white">
                            {t.track_name}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--ink-secondary)]">
                        <span className="truncate">{t.artist_name}</span>
                        <span className="text-white/20" aria-hidden="true">
                          ·
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
                          <span>First by</span>
                          <button
                            type="button"
                            onClick={() => handleTogglePerson(t.first_player_name)}
                            className="tactile-press inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--accent-ember)] transition-opacity hover:opacity-85"
                          >
                            <UserAvatar
                              name={t.first_player_name}
                              imageUrl={firstAvatar}
                              size="xs"
                              disableCrossfade
                            />
                            <span>{t.first_player_name}</span>
                          </button>
                          <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                            {formatRelativeTime(t.first_played_ms)}
                          </span>
                        </span>
                      </div>
                    </div>

                    {/* Listener avatar stack + plays + external link */}
                    <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
                      <ListenerAvatarStack
                        names={t.friends_who_played}
                        avatarMap={avatarMap}
                        onSelectPerson={handleTogglePerson}
                      />

                      <div className="flex items-center gap-2">
                        <span className="min-w-[54px] text-right text-xs font-medium text-white tabular-nums">
                          {t.total_plays.toLocaleString()}{' '}
                          <span className="font-normal text-[var(--ink-muted)]">
                            {t.total_plays === 1 ? 'play' : 'plays'}
                          </span>
                        </span>

                        {url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            title="Open in Spotify"
                            aria-label={`Open ${t.track_name} in Spotify`}
                            className="tactile-press inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--ink-muted)] transition-colors hover:bg-white/[0.08] hover:text-white"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {remainingTracks > 0 && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setTracksLimit((n) => n + SHARED_TRACKS_PAGE_SIZE)}
                  className="tactile-press inline-flex items-center gap-1.5 rounded-[8px] border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:border-white/[0.2] hover:bg-white/[0.08] cursor-pointer"
                >
                  Show {Math.min(SHARED_TRACKS_PAGE_SIZE, remainingTracks)} more tracks
                  <span className="text-[var(--ink-muted)] tabular-nums">
                    ({remainingTracks} left)
                  </span>
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Shared Artists */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-[var(--ink-muted)]" />
              <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                Shared artists
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Artists listened to by two or more friends
            </p>
          </div>
          {sharedArtists.length > 0 && (
            <span className="text-xs text-[var(--ink-muted)] tabular-nums">
              {visibleArtists.length < sharedArtists.length
                ? `Showing ${visibleArtists.length} of ${sharedArtists.length} artists`
                : `${sharedArtists.length} ${sharedArtists.length === 1 ? 'artist' : 'artists'}`}
            </span>
          )}
        </div>

        {sharedArtists.length === 0 ? (
          <p className="border-t border-white/[0.07] py-8 text-xs text-[var(--ink-muted)]">
            No shared artists match the current filters.
          </p>
        ) : (
          <>
            <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
              {visibleArtists.map(([artist, friends, plays], idx) => (
                <div
                  key={artist}
                  className="-mx-2.5 flex flex-wrap items-center justify-between gap-3 rounded-[8px] px-2.5 py-2.5 transition-colors hover:bg-white/[0.055]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="w-5 shrink-0 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-white">
                        {artist}
                      </div>
                      <div className="truncate text-xs text-[var(--ink-muted)]">
                        {friends.join(' · ')}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-4">
                    <ListenerAvatarStack
                      names={friends}
                      avatarMap={avatarMap}
                      onSelectPerson={handleTogglePerson}
                    />
                    <span className="min-w-[60px] text-right text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
                      {plays.toLocaleString()} {plays === 1 ? 'play' : 'plays'}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {remainingArtists > 0 && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setArtistsLimit((n) => n + SHARED_ARTISTS_PAGE_SIZE)}
                  className="tactile-press inline-flex items-center gap-1.5 rounded-[8px] border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:border-white/[0.2] hover:bg-white/[0.08] cursor-pointer"
                >
                  Show {Math.min(SHARED_ARTISTS_PAGE_SIZE, remainingArtists)} more artists
                  <span className="text-[var(--ink-muted)] tabular-nums">
                    ({remainingArtists} left)
                  </span>
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
});
