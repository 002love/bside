import type {
  FriendPairOverlap,
  GenreMap,
  OverlapReport,
  TrendsetterTrack,
} from '@/types/api';

export type OverlapPeopleMode = 'between' | 'involving';

export type OverlapSortKey =
  | 'match'
  | 'artists'
  | 'tracks'
  | 'genres'
  | 'shared_artists'
  | 'shared_tracks';

export interface OverlapFilterState {
  selectedPeople: string[];
  peopleMode: OverlapPeopleMode;
  minScorePct: number;
  onlyWithSharedTracks: boolean;
  includeZeroOverlap: boolean;
  sortBy: OverlapSortKey;
  query: string;
}

export const DEFAULT_OVERLAP_FILTERS: OverlapFilterState = {
  selectedPeople: [],
  peopleMode: 'between',
  minScorePct: 0,
  onlyWithSharedTracks: false,
  includeZeroOverlap: false,
  sortBy: 'match',
  query: '',
};

export interface OverlapPersonOption {
  name: string;
  activePairCount: number;
  bestMatchPct: number;
  trendsetterCount: number;
  isSelf: boolean;
}

export interface FilteredOverlapResult {
  effectiveMode: 'all' | 'focus' | 'between' | 'involving';
  activePairs: FriendPairOverlap[];
  zeroPairs: FriendPairOverlap[];
  sharedTracks: TrendsetterTrack[];
  sharedArtists: [string, string[], number][];
  trendsetterLeaderboard: [string, number][];
  genreMap?: GenreMap;
  totalPairsBeforeFilters: number;
}

export function isZeroOverlapPair(pair: FriendPairOverlap): boolean {
  return (
    pair.shared_artists === 0 &&
    pair.shared_tracks === 0 &&
    pair.compatibility_score <= 0
  );
}

export function hasActiveOverlapFilters(state: OverlapFilterState): boolean {
  return (
    state.selectedPeople.length > 0 ||
    state.minScorePct > 0 ||
    state.onlyWithSharedTracks ||
    state.includeZeroOverlap ||
    state.sortBy !== DEFAULT_OVERLAP_FILTERS.sortBy ||
    state.query.trim().length > 0
  );
}

/**
 * Extracts every unique listener present in an OverlapReport with summary stats
 * so the Taste Overlap people picker can list and rank them cleanly.
 */
export function extractOverlapPeople(
  report: OverlapReport | null,
  selfName?: string | null,
): OverlapPersonOption[] {
  if (!report) return [];

  const selfLower = selfName?.trim().toLowerCase() ?? null;
  const map = new Map<string, OverlapPersonOption>();

  const ensure = (rawName: string): OverlapPersonOption => {
    const key = rawName.toLowerCase();
    let entry = map.get(key);
    if (!entry) {
      entry = {
        name: rawName,
        activePairCount: 0,
        bestMatchPct: 0,
        trendsetterCount: 0,
        isSelf: selfLower !== null && key === selfLower,
      };
      map.set(key, entry);
    }
    return entry;
  };

  for (const pair of report.friend_pairs) {
    const a = ensure(pair.friend_a);
    const b = ensure(pair.friend_b);
    const pct = Math.round(pair.compatibility_score * 100);
    if (!isZeroOverlapPair(pair)) {
      a.activePairCount += 1;
      b.activePairCount += 1;
      if (pct > a.bestMatchPct) a.bestMatchPct = pct;
      if (pct > b.bestMatchPct) b.bestMatchPct = pct;
    }
  }

  for (const [name, count] of report.trendsetter_leaderboard) {
    const entry = ensure(name);
    entry.trendsetterCount = count;
  }

  if (report.genre_map) {
    for (const f of report.genre_map.friends) {
      ensure(f.friend);
    }
  }

  for (const track of report.shared_tracks) {
    for (const name of track.friends_who_played) {
      ensure(name);
    }
  }

  for (const [, friends] of report.shared_artists) {
    for (const name of friends) {
      ensure(name);
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    if (b.activePairCount !== a.activePairCount) {
      return b.activePairCount - a.activePairCount;
    }
    if (b.bestMatchPct !== a.bestMatchPct) {
      return b.bestMatchPct - a.bestMatchPct;
    }
    return a.name.localeCompare(b.name);
  });
}

function comparePairs(
  a: FriendPairOverlap,
  b: FriendPairOverlap,
  sortBy: OverlapSortKey,
): number {
  const artistA = a.artist_similarity ?? a.artist_jaccard;
  const artistB = b.artist_similarity ?? b.artist_jaccard;
  const trackA = a.track_similarity ?? a.track_jaccard;
  const trackB = b.track_similarity ?? b.track_jaccard;
  const genreA = a.genre_similarity ?? -1;
  const genreB = b.genre_similarity ?? -1;

  let diff: number;
  switch (sortBy) {
    case 'artists':
      diff = artistB - artistA || b.shared_artists - a.shared_artists;
      break;
    case 'tracks':
      diff = trackB - trackA || b.shared_tracks - a.shared_tracks;
      break;
    case 'genres':
      diff = genreB - genreA;
      break;
    case 'shared_artists':
      diff = b.shared_artists - a.shared_artists || artistB - artistA;
      break;
    case 'shared_tracks':
      diff = b.shared_tracks - a.shared_tracks || trackB - trackA;
      break;
    case 'match':
    default:
      diff = b.compatibility_score - a.compatibility_score;
      break;
  }

  if (diff !== 0) return diff;
  return (
    b.compatibility_score - a.compatibility_score ||
    b.shared_tracks - a.shared_tracks ||
    b.shared_artists - a.shared_artists ||
    a.friend_a.localeCompare(b.friend_a) ||
    a.friend_b.localeCompare(b.friend_b)
  );
}

function pairMatchesQuery(pair: FriendPairOverlap, q: string): boolean {
  if (!q) return true;
  if (pair.friend_a.toLowerCase().includes(q)) return true;
  if (pair.friend_b.toLowerCase().includes(q)) return true;
  if (pair.top_shared_artists?.some((artist) => artist.toLowerCase().includes(q))) {
    return true;
  }
  if (pair.top_shared_genres?.some((genre) => genre.toLowerCase().includes(q))) {
    return true;
  }
  return false;
}

function filterGenreMapBySelection(
  map: GenreMap,
  includedNamesLower: Set<string> | null,
  prioritizeLower: Set<string>,
  queryLower: string,
): GenreMap {
  let friends = includedNamesLower
    ? map.friends.filter((f) => includedNamesLower.has(f.friend.toLowerCase()))
    : [...map.friends];

  // If searching by a person's name (and not a genre), narrow friends to those matching
  const queryMatchesGenre =
    queryLower.length > 0 && map.genres.some((g) => g.toLowerCase().includes(queryLower));
  if (queryLower && !queryMatchesGenre) {
    const matchedFriends = friends.filter((f) =>
      f.friend.toLowerCase().includes(queryLower),
    );
    if (matchedFriends.length > 0) {
      friends = matchedFriends;
    }
  }

  // Place selected/focused people first in the matrix columns
  if (prioritizeLower.size > 0) {
    friends.sort((a, b) => {
      const aSelected = prioritizeLower.has(a.friend.toLowerCase()) ? 0 : 1;
      const bSelected = prioritizeLower.has(b.friend.toLowerCase()) ? 0 : 1;
      return aSelected - bSelected;
    });
  }

  const keepIndices = map.genres
    .map((_, idx) => idx)
    .filter((idx) => {
      const hasAnyShare = friends.some((f) => (f.shares[idx] ?? 0) > 0);
      if (!hasAnyShare) return false;
      if (queryMatchesGenre) {
        return map.genres[idx].toLowerCase().includes(queryLower);
      }
      return true;
    });

  return {
    ...map,
    genres: keepIndices.map((idx) => map.genres[idx]),
    friends: friends.map((f) => ({
      ...f,
      shares: keepIndices.map((idx) => f.shares[idx] ?? 0),
    })),
  };
}

/**
 * Applies Taste Overlap's people selector, match mode, thresholds, search query,
 * and sort order consistently across all sections of the report.
 */
export function filterOverlapReport(
  report: OverlapReport,
  state: OverlapFilterState,
): FilteredOverlapResult {
  const selectedLower = new Set(
    state.selectedPeople.map((name) => name.trim().toLowerCase()).filter(Boolean),
  );
  const queryLower = state.query.trim().toLowerCase();

  const effectiveMode: FilteredOverlapResult['effectiveMode'] =
    selectedLower.size === 0
      ? 'all'
      : selectedLower.size === 1
        ? 'focus'
        : state.peopleMode;

  const pairPassesPeople = (pair: FriendPairOverlap): boolean => {
    if (effectiveMode === 'all') return true;
    const hasA = selectedLower.has(pair.friend_a.toLowerCase());
    const hasB = selectedLower.has(pair.friend_b.toLowerCase());
    return effectiveMode === 'between' ? hasA && hasB : hasA || hasB;
  };

  const activePairs: FriendPairOverlap[] = [];
  const zeroPairs: FriendPairOverlap[] = [];

  for (const pair of report.friend_pairs) {
    if (!pairPassesPeople(pair)) continue;
    if (!pairMatchesQuery(pair, queryLower)) continue;

    if (isZeroOverlapPair(pair)) {
      if (!state.onlyWithSharedTracks && state.minScorePct <= 0) {
        zeroPairs.push(pair);
      }
      continue;
    }

    if (state.onlyWithSharedTracks && pair.shared_tracks <= 0) {
      continue;
    }

    const scorePct = Math.round(pair.compatibility_score * 100);
    if (scorePct < state.minScorePct) {
      continue;
    }

    activePairs.push(pair);
  }

  activePairs.sort((a, b) => comparePairs(a, b, state.sortBy));
  zeroPairs.sort(
    (a, b) =>
      a.friend_a.localeCompare(b.friend_a) || a.friend_b.localeCompare(b.friend_b),
  );

  // Shared tracks
  const sharedTracks: TrendsetterTrack[] = [];
  for (const track of report.shared_tracks) {
    let listeners = track.friends_who_played;
    if (effectiveMode === 'between') {
      listeners = listeners.filter((name) => selectedLower.has(name.toLowerCase()));
      if (listeners.length < 2) continue;
    } else if (effectiveMode === 'focus' || effectiveMode === 'involving') {
      if (!listeners.some((name) => selectedLower.has(name.toLowerCase()))) continue;
    }

    if (queryLower) {
      const matches =
        track.track_name.toLowerCase().includes(queryLower) ||
        track.artist_name.toLowerCase().includes(queryLower) ||
        track.first_player_name?.toLowerCase().includes(queryLower) ||
        listeners.some((name) => name.toLowerCase().includes(queryLower));
      if (!matches) continue;
    }

    sharedTracks.push(
      listeners === track.friends_who_played
        ? track
        : { ...track, friends_who_played: listeners },
    );
  }

  // Shared artists
  const sharedArtists: [string, string[], number][] = [];
  for (const [artist, friendNames, plays] of report.shared_artists) {
    let listeners = friendNames;
    if (effectiveMode === 'between') {
      listeners = listeners.filter((name) => selectedLower.has(name.toLowerCase()));
      if (listeners.length < 2) continue;
    } else if (effectiveMode === 'focus' || effectiveMode === 'involving') {
      if (!listeners.some((name) => selectedLower.has(name.toLowerCase()))) continue;
    }

    if (queryLower) {
      const matches =
        artist.toLowerCase().includes(queryLower) ||
        listeners.some((name) => name.toLowerCase().includes(queryLower));
      if (!matches) continue;
    }

    sharedArtists.push([artist, listeners, plays]);
  }

  // Circle of relevant people for Trendsetters & Genre map
  let relevantNamesLower: Set<string> | null = null;
  if (effectiveMode === 'between') {
    relevantNamesLower = selectedLower;
  } else if (effectiveMode === 'focus' || effectiveMode === 'involving') {
    relevantNamesLower = new Set<string>(selectedLower);
    for (const pair of activePairs) {
      relevantNamesLower.add(pair.friend_a.toLowerCase());
      relevantNamesLower.add(pair.friend_b.toLowerCase());
    }
  }

  const trendsetterLeaderboard = report.trendsetter_leaderboard.filter(([name]) => {
    const lower = name.toLowerCase();
    if (relevantNamesLower && !relevantNamesLower.has(lower)) return false;
    if (queryLower && !lower.includes(queryLower)) {
      // Keep trendsetters if query matched tracks/artists rather than a person
      const anyNameMatchesQuery = report.trendsetter_leaderboard.some(([n]) =>
        n.toLowerCase().includes(queryLower),
      );
      if (anyNameMatchesQuery) return false;
    }
    return true;
  });

  const genreMap = report.genre_map
    ? filterGenreMapBySelection(
        report.genre_map,
        relevantNamesLower,
        selectedLower,
        queryLower,
      )
    : undefined;

  return {
    effectiveMode,
    activePairs,
    zeroPairs,
    sharedTracks,
    sharedArtists,
    trendsetterLeaderboard,
    genreMap,
    totalPairsBeforeFilters: report.friend_pairs.length,
  };
}
