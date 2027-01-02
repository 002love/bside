import { useLibraryNav } from '@/components/library/LibraryNav';
import { useAvatarMap } from '@/components/library/libraryContexts';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { LoadError, SectionHeading } from '@/components/friend/parts';
import { TrackLink } from '@/components/library/MusicLinks';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpDown,
  Award,
  Blend,
  Check,
  ChevronDown,
  Music2,
  RotateCcw,
  Search,
  SearchX,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { GenreTasteMap } from '@/components/GenreTasteMap';
import { InfoTooltip } from '@/components/InfoTooltip';
import { TasteComparison } from '@/components/friend/TasteComparison';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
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
  needsUncappedSharedItems,
  pairListeners,
  type FilteredOverlapResult,
  type OverlapFilterState,
  type OverlapPeopleMode,
  type OverlapPersonOption,
  type OverlapSortKey,
} from '@/lib/overlapFilters';
import { sameUser } from '@/components/friend/people';
import { buildApiUrl, isOverlapReport } from '@/lib/pageRequests';
import { cachedResource, DEFAULT_STALE_TIME_MS, loadResource } from '@/lib/resourceCache';
import { cn, formatRelativeTime } from '@/lib/utils';
import {
  type AvatarMap,
  type FriendPairOverlap,
  type OverlapReport,
  type TasteBridge,
  type TasteBridgeResponse,
} from '@/types/api';

export interface OverlapTabProps {
  personName: string;
  days: number | null;
  refreshTick: number;
  showFilters: boolean;
  onToggleFilters: () => void;
}

const PAIRS_PAGE_SIZE = 24;
const INITIAL_SHARED = 4;
const INITIAL_LEADERS = 10;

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

const avatarNameIndexCache = new WeakMap<AvatarMap, ReadonlyMap<string, string>>();

function getAvatarNameIndex(avatarMap: AvatarMap): ReadonlyMap<string, string> {
  let index = avatarNameIndexCache.get(avatarMap);
  if (!index) {
    const map = new Map<string, string>();
    for (const entry of Object.values(avatarMap)) {
      if (entry.name && entry.user_uri) {
        const lower = entry.name.toLowerCase();
        if (!map.has(lower)) map.set(lower, entry.user_uri);
      }
    }
    avatarNameIndexCache.set(avatarMap, map);
    index = map;
  }
  return index;
}

function findUserUri(avatarMap: AvatarMap, name: string): string | null {
  if (!name) return null;
  if (avatarMap[name]?.user_uri) return avatarMap[name].user_uri;
  const lower = name.toLowerCase();
  if (avatarMap[lower]?.user_uri) return avatarMap[lower].user_uri;
  return getAvatarNameIndex(avatarMap).get(lower) ?? null;
}

const ListenerAvatarStack = memo(function ListenerAvatarStack({
  names,
  avatarMap,
  onSelectPerson,
  maxVisible = 3,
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
                title={`Open ${name}`}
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
        <span className="ml-2 text-[12px] text-[var(--ink-muted)] tabular-nums">
          +{overflow}
        </span>
      )}
    </div>
  );
});

const MATCH_EXPLAINER =
  "Play-weighted cosine similarity (75% artists, 25% tracks) using log-scaled play counts, so favorite artists count more than one-off listens. Once enough of both friends' artists have Spotify genres, genre similarity is blended in for up to 30% of the score, so different artists from the same scene still count as common taste.";

interface OverlapPeoplePickerProps {
  people: OverlapPersonOption[];
  selectedPeople: string[];
  peopleMode: OverlapPeopleMode;
  avatarMap: AvatarMap;
  onChangePeople: (next: string[]) => void;
  onChangeMode: (next: OverlapPeopleMode) => void;
}

const OverlapPeoplePicker = memo(function OverlapPeoplePicker({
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

  const closePicker = useCallback(() => {
    setOpen(false);
    setSearch('');
  }, []);

  useEffect(() => {
    if (!open || !showSearch) return;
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
    closePicker();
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
        onClick={() => open ? closePicker() : setOpen(true)}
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
            <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">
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
        onClose={closePicker}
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
            <div className="text-[12px] text-[var(--ink-muted)]">
              Pick 1 to focus, or 2+ to compare
            </div>
          </div>
          {selectedPeople.length > 0 && (
            <button
              type="button"
              onClick={() => onChangePeople([])}
              className="h-6 cursor-pointer rounded-[6px] px-2 text-[12px] font-medium text-[var(--ink-body)] transition-colors hover:bg-[var(--surface-raised)] hover:text-white"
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
              'tactile-press inline-flex h-6.5 cursor-pointer items-center rounded-full px-2.5 text-[12px] font-medium transition-colors',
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
                'tactile-press inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-colors',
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
                  'cursor-pointer rounded-[6px] px-2 py-1 text-[12px] font-medium transition-colors',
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
                  'cursor-pointer rounded-[6px] px-2 py-1 text-[12px] font-medium transition-colors',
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
            open && filteredPeople.map((person) => {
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
                          <span className="text-[12px] text-[var(--ink-muted)]">you</span>
                        )}
                      </div>
                      <div className="text-[12px] text-[var(--ink-muted)] tabular-nums">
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
                    className="tactile-press pointer-events-none absolute right-1.5 h-6 cursor-pointer rounded-[6px] bg-[var(--surface-raised-hover)] px-2 text-[12px] font-medium text-white opacity-0 shadow-[inset_0_0_0_1px_var(--hairline-strong)] transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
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
});

function isBridgeResponse(value: unknown): value is TasteBridgeResponse {
  const response = value as TasteBridgeResponse | null;
  const valid = (bridge?: TasteBridge) =>
    Array.isArray(bridge?.shared_artist_tracks) && Array.isArray(bridge?.core_artists);
  return valid(response?.bridge_for_a) && valid(response?.bridge_for_b);
}

const PairBrowser = memo(function PairBrowser({ pairs, focusedName, avatarMap, days, controls, refreshTick, selected, onSelect }: {
  selected: string | null;
  onSelect: (key: string) => void;
  pairs: FriendPairOverlap[];
  focusedName: string | null;
  avatarMap: AvatarMap;
  days: number | null;
  controls: ReactNode;
  refreshTick: number;
}) {
  const { selfUri } = useLibraryNav();
  const pair = pairs.find((item) => pairKey(item) === selected) ?? pairs[0];
  const url = buildApiUrl('/api/overlap/bridge', { ...pairListeners(pair), days });
  const bridge = useScopedResource({ owner: url, url, isValid: isBridgeResponse, refreshTick });
  const uriA = pair.friend_a_uri ?? findUserUri(avatarMap, pair.friend_a);
  const uriB = pair.friend_b_uri ?? findUserUri(avatarMap, pair.friend_b);
  const compared = useMemo(
    () => ({ ...pair, friend_a_uri: uriA ?? undefined, friend_b_uri: uriB ?? undefined }),
    [pair, uriA, uriB],
  );

  return (
    <div className="grid items-start gap-5 @min-[760px]/page:grid-cols-[minmax(190px,26%)_1fr] @min-[760px]/page:gap-10">
      <div className="min-w-0">
        <div role="group" aria-label="Choose a match"
          className="flex max-h-[504px] snap-x gap-1 overflow-auto overscroll-x-contain @min-[760px]/page:flex-col @min-[760px]/page:snap-y">
          {pairs.map((item) => {
            const people = [
              { name: item.friend_a, uri: item.friend_a_uri },
              { name: item.friend_b, uri: item.friend_b_uri },
            ].filter(({ name, uri }) => !focusedName || !(uri && selfUri ? sameUser(uri, selfUri) : sameUser(name, focusedName)));
            const name = people.map((p) => p.name).join(' & ') || item.friend_b;
            return (
              <button
                key={pairKey(item)}
                type="button"
                aria-pressed={pair === item}
                aria-label={`Compare with ${name}, ${Math.round(item.compatibility_score * 100)}%`}
                onClick={() => onSelect(pairKey(item))}
                className="flex max-w-[85%] shrink-0 snap-start cursor-pointer items-center gap-2.5 rounded-[9px] p-2.5 text-left text-[14px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-offset-[-2px] aria-pressed:bg-white/[0.09] aria-pressed:text-white @min-[760px]/page:w-full @min-[760px]/page:max-w-none"
              >
                <span className="flex -space-x-2">
                  {people.map((p, index) => (
                    <UserAvatar key={index} name={p.name} imageUrl={lookupAvatar(avatarMap, p.uri, p.name)}
                      size={people.length > 1 ? 'sm' : 'md'} disableCrossfade className="rounded-full ring-2 ring-[var(--bg-canvas)]" />
                  ))}
                </span>
                <span className="flex-1 truncate">{name}</span>
                <span className="text-[13px] tabular-nums">{Math.round(item.compatibility_score * 100)}%</span>
              </button>
            );
          })}
        </div>
        {controls}
      </div>
      <TasteComparison
        key={url}
        pair={compared}
        avatarA={lookupAvatar(avatarMap, uriA, pair.friend_a)}
        avatarB={lookupAvatar(avatarMap, uriB, pair.friend_b)}
        bridgeData={bridge.data}
        loading={bridge.loading}
        onRetry={bridge.failed ? bridge.retry : undefined}
      />
    </div>
  );
});

function NearViewport({ children }: { children: () => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible || !ref.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    }, { rootMargin: '400px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [visible]);

  return visible ? (
    <div style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 600px' }}>
      {children()}
    </div>
  ) : (
    <div ref={ref} className="h-96" aria-hidden="true" />
  );
}

function pairKey(pair: FriendPairOverlap): string {
  return `${pair.friend_a_uri ?? pair.friend_a}\0${pair.friend_b_uri ?? pair.friend_b}`;
}

// The first page is deliberately short. Subsequent pages replace it, bounding the DOM
// even when a large circle has tens of thousands of pairs.
function usePage<T>(
  items: T[],
  initial: number,
  label: string,
  resetKey: string,
  size = 20,
  onNearEnd?: () => void,
) {
  const [state, setState] = useState({ page: 0, key: resetKey });
  let page = state.page;
  if (state.key !== resetKey) {
    page = 0;
    setState({ page: 0, key: resetKey });
  }
  const count = items.length;
  const goTo = useCallback(
    (button: HTMLButtonElement, next: number) => {
      setState({ page: next, key: resetKey });
      if (next > page && count - (initial + next * size) <= size) onNearEnd?.();
      const top = button.closest('[data-page]');
      if (top && top.getBoundingClientRect().top < 0) top.scrollIntoView({ block: 'start' });
    },
    [resetKey, page, count, initial, size, onNearEnd],
  );
  const last = Math.max(0, Math.ceil((count - initial) / size));
  const current = Math.min(page, last);
  const start = current ? initial + (current - 1) * size : 0;
  const end = Math.min(count, initial + current * size);
  const remaining = count - end;
  const rows = useMemo(() => items.slice(start, end), [items, start, end]);
  const controls = useMemo(() => last > 0 && (
    <div className="flex flex-wrap items-center gap-3 pt-2 text-xs text-[var(--ink-secondary)]">
      {current > 0 && (
        <button type="button" className="cursor-pointer hover:text-white" onClick={(event) => goTo(event.currentTarget, current - 1)}>
          Previous {label}
        </button>
      )}
      <span className="tabular-nums">{start + 1}–{end} of {count}</span>
      {remaining > 0 && (
        <button
          type="button"
          className="tactile-press cursor-pointer rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 font-medium text-white hover:bg-white/[0.08]"
          onClick={(event) => goTo(event.currentTarget, current + 1)}
        >
          Next {label}
        </button>
      )}
    </div>
  ), [last, current, start, end, count, remaining, label, goTo]);
  return { rows, start, controls };
}

export const OverlapTab = memo(function OverlapTab({
  personName,
  days,
  refreshTick,
  showFilters,
  onToggleFilters,
}: OverlapTabProps) {
  const avatarMap = useAvatarMap();
  const { selfUri } = useLibraryNav();
  const [filters, setFilters] = useState<OverlapFilterState>(() => ({
    ...DEFAULT_OVERLAP_FILTERS, selectedPeople: personName ? [personName] : [],
  }));
  const [selectedPair, setSelectedPair] = useState<string | null>(null);
  const ownMatches = filters.selectedPeople.length === 1 && filters.selectedPeople[0] === personName;
  const [searchQuery, setSearchQuery] = useState('');
  const query = useDeferredValue(searchQuery);
  const [showZeroPairs, setShowZeroPairs] = useState(false);

  // A match takes two people. Fetch the circle and focus on your pairs by default.
  const scope = { days, compact: 1 };
  const url = buildApiUrl('/api/overlap', { ...scope, shared_limit: 400 });
  const uncappedUrl = buildApiUrl('/api/overlap', { ...scope, shared_limit: 0 });
  const [{ report, reportUrl, failed }, setReport] = useState(() => ({
    report: cachedResource(url, isOverlapReport), reportUrl: url, failed: false,
  }));
  const [nearEndUrl, setNearEndUrl] = useState<string | null>(null);
  const handleNearEnd = useCallback(() => setNearEndUrl(url), [url]);
  const [retry, setRetry] = useState(0);

  // Keep the compact report visible during expansion, and keep the expanded
  // report for this scope when the search clears or the user pages back.
  const sameScope = reportUrl === url || reportUrl === uncappedUrl;
  const baseReport = sameScope ? report : cachedResource(url, isOverlapReport);
  const loading = !baseReport && (!sameScope || !failed);
  const expand = baseReport && needsUncappedSharedItems(
    baseReport, query, filters.selectedPeople.length > 0, nearEndUrl === url,
  );
  const requestUrl = reportUrl === uncappedUrl || expand ? uncappedUrl : url;
  const lastRefresh = useRef(refreshTick);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const staleTimeMs = refreshTick > lastRefresh.current ? 0 : DEFAULT_STALE_TIME_MS;

    loadResource(requestUrl, isOverlapReport, signal, { staleTimeMs })
      .then((data) => {
        if (signal.aborted) return;
        lastRefresh.current = refreshTick;
        setReport((prev) => prev.report === data && prev.reportUrl === requestUrl && !prev.failed
          ? prev
          : { report: data, reportUrl: requestUrl, failed: false });
      })
      .catch(() => {
        if (signal.aborted) return;
        setReport((prev) => ({
          report: prev.reportUrl === url || prev.reportUrl === requestUrl
            ? prev.report : cachedResource(url, isOverlapReport),
          reportUrl: requestUrl,
          failed: true,
        }));
      });
    return () => controller.abort();
  }, [requestUrl, url, refreshTick, retry]);

  const availablePeople = useMemo(
    () => extractOverlapPeople(baseReport, personName),
    [baseReport, personName],
  );

  const availableNames = useMemo(
    () => new Set(availablePeople.map((person) => person.name.toLowerCase())),
    [availablePeople],
  );

  const sanitizedSelectedPeople = useMemo(() => {
    if (!baseReport || ownMatches || filters.selectedPeople.length === 0) return filters.selectedPeople;
    const valid = filters.selectedPeople.filter((name) => availableNames.has(name.toLowerCase()));
    return valid.length === filters.selectedPeople.length ? filters.selectedPeople : valid;
  }, [baseReport, ownMatches, filters.selectedPeople, availableNames]);

  const effectiveFilters = useMemo<OverlapFilterState>(() => ({
    ...filters,
    query,
    includeZeroOverlap: showZeroPairs,
    selectedPeople: sanitizedSelectedPeople,
  }), [filters, query, showZeroPairs, sanitizedSelectedPeople]);

  const filtered = useMemo(
    () => (baseReport ? filterOverlapReport(baseReport, effectiveFilters, avatarMap, ownMatches ? selfUri : null) : null),
    [baseReport, effectiveFilters, avatarMap, ownMatches, selfUri],
  );
  const paginationResetKey = useMemo(
    () =>
      [
        url,
        query,
        filters.peopleMode,
        filters.minScorePct,
        filters.onlyWithSharedTracks ? '1' : '0',
        filters.sortBy,
        sanitizedSelectedPeople.join('\x1f'),
      ].join('\0'),
    [url, filters, query, sanitizedSelectedPeople],
  );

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
    setFilters({ ...DEFAULT_OVERLAP_FILTERS, selectedPeople: personName ? [personName] : [] });
    setSearchQuery('');
    setShowZeroPairs(false);
  }, [personName]);

  const handleRetry = useCallback(() => {
    setReport((prev) => ({ ...prev, failed: false }));
    setRetry((value) => value + 1);
  }, []);
  const hasFailedToExpand = failed && reportUrl === uncappedUrl;
  const sharedStatus = useMemo(
    () =>
      expand && (
        hasFailedToExpand ? (
          <button type="button" className="text-xs text-white underline" onClick={handleRetry}>
            Retry loading all shared music
          </button>
        ) : <span role="status" className="text-xs text-[var(--ink-secondary)]">Loading all shared music…</span>
      ),
    [expand, hasFailedToExpand, handleRetry],
  );

  const filtersActive = (personName ? !ownMatches : !!filters.selectedPeople.length)
    || hasActiveOverlapFilters({ ...filters, selectedPeople: [] }) || !!searchQuery.trim();

  if (failed && !baseReport) {
    return <LoadError what="matches" onRetry={handleRetry} />;
  }

  if (loading && !baseReport) {
    return (
      <div className="w-full space-y-10">
        <div>
          <div className="h-7 w-40 rounded bg-white/[0.07]" />
          <div className="mt-2 h-3.5 w-60 rounded bg-white/[0.04]" />
        </div>
        <div className="grid grid-cols-1 gap-x-10 gap-y-4 border-t border-white/[0.07] pt-4 @min-[760px]/page:grid-cols-2">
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
      <div className="w-full space-y-6">
        <EmptyState
          icon={Blend}
          title="Your taste match is on its way"
          description="bside compares what you and your friends play. Keep it running for a few days and the first matches show up."
        />
      </div>
    );
  }

  const { effectiveMode, activePairs, sharedTracks, sharedArtists } = filtered;
  const matchCount = activePairs.length + (showZeroPairs || !activePairs.length ? filtered.zeroPairs.length : 0);
  const showTotals = effectiveMode === 'all' && !query.trim();
  const trackCount = showTotals ? baseReport.total_shared_tracks ?? sharedTracks.length : sharedTracks.length;
  const artistCount = showTotals ? baseReport.total_shared_artists ?? sharedArtists.length : sharedArtists.length;

  const scopeSummary =
    effectiveMode === 'focus'
      ? `All matches involving ${effectiveFilters.selectedPeople[0]}`
      : effectiveMode === 'between'
        ? `Comparing ${effectiveFilters.selectedPeople.length} selected listeners`
        : effectiveMode === 'involving'
          ? `Any match involving ${effectiveFilters.selectedPeople.length} selected listeners`
          : null;

  return (
    <div className="w-full space-y-5 @min-[540px]/page:space-y-8">
      <header className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <div className="mr-auto">
            <SectionHeading
              title={ownMatches ? 'Your matches' : 'Taste matches'}
              detail={<InfoTooltip iconOnly content={MATCH_EXPLAINER} />}
            />
            <p className="mt-1 text-[13px] text-[var(--ink-secondary)] tabular-nums @max-[540px]/page:hidden">
              {matchCount} {matchCount === 1 ? 'match' : 'matches'} ·{' '}
              {trackCount} shared {trackCount === 1 ? 'track' : 'tracks'} ·{' '}
              {artistCount} shared {artistCount === 1 ? 'artist' : 'artists'}
            </p>
          </div>
          <button
            type="button"
            aria-expanded={showFilters}
            onClick={onToggleFilters}
            title="Filters (F)"
            className="inline-flex min-h-10 min-w-8 shrink-0 cursor-pointer items-center justify-center gap-2 text-[14px] text-[var(--ink-secondary)] hover:text-white aria-expanded:text-white"
          >
            <SlidersHorizontal className="size-4" />
            <span>{filtersActive ? 'Edit filters' : 'Filters'}</span>
          </button>
        </div>

        <div className={cn('flex-wrap items-center gap-2', showFilters ? 'flex' : 'hidden')}>
          {/* People Multi-Select Picker */}
          <OverlapPeoplePicker
            people={availablePeople}
            selectedPeople={sanitizedSelectedPeople}
            peopleMode={filters.peopleMode}
            avatarMap={avatarMap}
            onChangePeople={handleSetPeople}
            onChangeMode={handleSetMode}
          />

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
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter person, artist, track, genre..."
              className="h-8 pl-8 pr-7 text-xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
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
        {!ownMatches && filters.selectedPeople.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {filters.selectedPeople.map((name) => {
              const uri = findUserUri(avatarMap, name);
              const img = lookupAvatar(avatarMap, uri, name);

              return (
                <span
                  key={name}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-white/[0.11] bg-white/[0.04] pr-1.5 pl-1 text-xs text-white"
                >
                  <UserAvatar name={name} imageUrl={img} size="xs" disableCrossfade />
                  <span className="max-w-[140px] truncate font-medium">{name}</span>
                  <button
                    type="button"
                    onClick={() => handleTogglePerson(name)}
                    aria-label={`Remove ${name}`}
                    className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-[var(--ink-muted)] transition-colors hover:bg-white/[0.12] hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              );
            })}
            {scopeSummary && (
              <span className="ml-1 text-[12px] text-[var(--ink-muted)]">
                {scopeSummary}
              </span>
            )}
          </div>
        )}
      </header>

      <OverlapResults
        resetKey={paginationResetKey}
        selectedPair={selectedPair}
        onSelectPair={setSelectedPair}
        onNearEnd={handleNearEnd}
        sharedStatus={sharedStatus}
        filtered={filtered}
        report={baseReport}
        refreshTick={refreshTick}
        days={days}
        avatarMap={avatarMap}
        focusedSingleName={ownMatches ? personName : null}
        filtersActive={filtersActive}
        showZeroPairs={showZeroPairs}
        setShowZeroPairs={setShowZeroPairs}
      />
    </div>
  );
});

// Resetting via `resetKey` keeps every section mounted while starting each list on page one.
const OverlapResults = memo(function OverlapResults({
  resetKey, filtered, report, refreshTick, days, avatarMap, focusedSingleName, filtersActive,
  showZeroPairs, setShowZeroPairs, onNearEnd, sharedStatus, selectedPair, onSelectPair,
}: {
  selectedPair: string | null;
  onSelectPair: (key: string) => void;
  resetKey: string;
  filtered: FilteredOverlapResult;
  report: OverlapReport;
  refreshTick: number;
  days: number | null;
  onNearEnd: () => void;
  sharedStatus: ReactNode;
  avatarMap: AvatarMap;
  focusedSingleName: string | null;
  filtersActive: boolean;
  showZeroPairs: boolean;
  setShowZeroPairs: (value: boolean) => void;
}) {
  const { activePairs, zeroPairs, sharedTracks, sharedArtists, trendsetterLeaderboard, genreMap } = filtered;
  const includeZero = showZeroPairs || !activePairs.length;
  const matches = useMemo(
    () => (includeZero ? [...activePairs, ...zeroPairs] : activePairs),
    [includeZero, activePairs, zeroPairs],
  );
  const pairs = usePage(matches, PAIRS_PAGE_SIZE, 'pairs', resetKey, PAIRS_PAGE_SIZE);
  const leaders = usePage(trendsetterLeaderboard, INITIAL_LEADERS, 'listeners', resetKey);
  const tracks = usePage(sharedTracks, INITIAL_SHARED, 'tracks', resetKey, 20, onNearEnd);
  const artists = usePage(sharedArtists, INITIAL_SHARED, 'artists', resetKey, 20, onNearEnd);
  const maxTrendsetter = trendsetterLeaderboard[0]?.[1] ?? 1;
  const { open } = useLibraryNav();
  const zeroCount = activePairs.length > 0 ? zeroPairs.length : 0;
  const pairControls = useMemo(
    () => (
      <>
        {pairs.controls}
        {zeroCount > 0 && (
          <button type="button" aria-pressed={showZeroPairs}
            onClick={() => setShowZeroPairs(!showZeroPairs)}
            className="mt-3 cursor-pointer text-[13px] text-[var(--ink-secondary)] hover:text-white">
            {showZeroPairs ? 'Hide' : 'Include'} {zeroCount} {zeroCount === 1 ? 'pair' : 'pairs'} with no overlap
          </button>
        )}
      </>
    ),
    [pairs.controls, zeroCount, showZeroPairs, setShowZeroPairs],
  );
  const resolveUri = useCallback((name: string) => findUserUri(avatarMap, name), [avatarMap]);

  const openPerson = useCallback((name: string) => {
    const uri = resolveUri(name);
    if (uri) open(uri);
  }, [open, resolveUri]);

  return (
    <>
      <section data-page className="scroll-mt-4 border-b border-white/[0.07] pb-7">
        {matches.length ? (
          <PairBrowser
            key={pairs.start}
            pairs={pairs.rows}
            selected={selectedPair}
            onSelect={onSelectPair}
            focusedName={focusedSingleName}
            avatarMap={avatarMap}
            days={days}
            refreshTick={refreshTick}
            controls={pairControls}
          />
        ) : (
          <EmptyState
            icon={SearchX}
            title="No matching friend pairs"
            description={filtersActive ? 'Try widening or resetting your filters.' : 'Try a longer time range or choose more friends.'}
          />
        )}
      </section>

      {/* Shared Tracks */}
      <NearViewport>
        {() => (
          <section data-page className="scroll-mt-4 space-y-4 border-b border-white/[0.07] pb-10">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white">
                  Shared tracks
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                  Tracks played by multiple friends, highlighting who discovered them first
                </p>
              </div>
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                {sharedTracks.length} tracks
                {(report.total_shared_tracks ?? 0) > report.shared_tracks.length &&
                  ` · top ${report.shared_tracks.length} of ${report.total_shared_tracks} loaded`}
              </span>
            </div>

            {sharedStatus}
            {sharedTracks.length === 0 ? (
              !sharedStatus && <p className="border-t border-white/[0.07] py-8 text-xs text-[var(--ink-muted)]">
                No shared tracks match the current filters.
              </p>
            ) : (
              <>
                <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
                  {tracks.rows.map((t) => {
                    const first = t.first_player_name;

                    return (
                      <div
                        key={t.track_uri}
                        className="group -mx-2.5 flex flex-col gap-2.5 rounded-[8px] px-2.5 py-3 transition-colors hover:bg-white/[0.055] sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                      >
                        {/* Track & artist */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <TrackLink track={t} className="cursor-pointer truncate text-[13px] font-medium text-white hover:underline" />
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--ink-secondary)]">
                            <span className="truncate">{t.artist_name}</span>
                            {first != null && (
                              <>
                                <span className="text-white/20" aria-hidden="true">
                                  ·
                                </span>
                                <span className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
                                  <span>First by</span>
                                  <button
                                    type="button"
                                    onClick={() => openPerson(first)}
                                    className="tactile-press inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--accent-ember)] transition-opacity hover:opacity-85"
                                  >
                                    <UserAvatar
                                      name={first}
                                      imageUrl={lookupAvatar(avatarMap, findUserUri(avatarMap, first), first)}
                                      size="xs"
                                      disableCrossfade
                                    />
                                    <span>{first}</span>
                                  </button>
                                  <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">
                                    {formatRelativeTime(t.first_played_ms)}
                                  </span>
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Listener avatar stack + plays + external link */}
                        <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
                          <ListenerAvatarStack
                            names={t.friends_who_played}
                            avatarMap={avatarMap}
                            onSelectPerson={openPerson}
                          />

                          <div className="flex items-center gap-2">
                            <span className="min-w-[54px] text-right text-xs font-medium text-white tabular-nums">
                              {t.total_plays.toLocaleString()}{' '}
                              <span className="font-normal text-[var(--ink-muted)]">
                                {t.total_plays === 1 ? 'play' : 'plays'}
                              </span>
                            </span>

                            <RowSaveButton
                              song={{
                                uri: t.track_uri,
                                name: t.track_name,
                                artistNames: t.artist_name,
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {tracks.controls}
              </>
            )}
          </section>
        )}
      </NearViewport>

      {/* Shared Artists */}
      <NearViewport>
        {() => (
          <section data-page className="scroll-mt-4 space-y-4">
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
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                {sharedArtists.length} artists
                {(report.total_shared_artists ?? 0) > report.shared_artists.length &&
                  ` · top ${report.shared_artists.length} of ${report.total_shared_artists} loaded`}
              </span>
            </div>

            {sharedStatus}
            {sharedArtists.length === 0 ? (
              !sharedStatus && <p className="border-t border-white/[0.07] py-8 text-xs text-[var(--ink-muted)]">
                No shared artists match the current filters.
              </p>
            ) : (
              <>
                <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
                  {artists.rows.map(([artist, friends, plays], idx) => (
                    <div
                      key={artist}
                      className="-mx-2.5 flex flex-wrap items-center justify-between gap-3 rounded-[8px] px-2.5 py-2.5 transition-colors hover:bg-white/[0.055]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="w-5 shrink-0 text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {String(artists.start + idx + 1).padStart(2, '0')}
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
                          onSelectPerson={openPerson}
                        />
                        <span className="min-w-[60px] text-right text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
                          {plays.toLocaleString()} {plays === 1 ? 'play' : 'plays'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {artists.controls}
              </>
            )}
          </section>
        )}
      </NearViewport>
      {genreMap && (
        <NearViewport>
          {() => (
            <GenreTasteMap
              genreMap={genreMap}
              avatarMap={avatarMap}
              findUserUri={resolveUri}
              onOpenFriend={open}
            />
          )}
        </NearViewport>
      )}

      <section>
        <div data-page className="flex scroll-mt-4 flex-col">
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
              leaders.rows.map(([name, count], idx) => {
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
                        <span className="w-5 shrink-0 text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {String(leaders.start + idx + 1).padStart(2, '0')}
                        </span>
                        <button
                          type="button"
                          onClick={() => openPerson(name)}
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
                        className="h-full rounded-full bg-[var(--accent-ember)]/85"
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
          {leaders.controls}
        </div>
      </section>

    </>
  );
});
