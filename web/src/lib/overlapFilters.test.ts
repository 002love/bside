import { describe, expect, it, vi } from 'vitest';
import type { FriendPairOverlap, OverlapReport } from '@/types/api';
import {
  DEFAULT_OVERLAP_FILTERS,
  createListenerMatcher,
  extractOverlapPeople,
  filterOverlapReport,
  needsUncappedSharedItems,
  pairListeners,
  type OverlapFilterState,
} from './overlapFilters';

function makePair(overrides: Partial<FriendPairOverlap> = {}): FriendPairOverlap {
  return {
    friend_a: 'Alice',
    friend_b: 'Bob',
    shared_artists: 4,
    total_union_artists: 20,
    artist_jaccard: 0.2,
    artist_similarity: 0.42,
    shared_tracks: 2,
    total_union_tracks: 40,
    track_jaccard: 0.05,
    track_similarity: 0.18,
    genre_similarity: 0.65,
    genre_weight: 0.2,
    genre_coverage: 0.9,
    compatibility_score: 0.41,
    top_shared_artists: ['Radiohead', 'Boards of Canada'],
    top_shared_genres: ['art rock', 'idm'],
    genre_overlap: [],
    ...overrides,
  };
}

function makeReport(): OverlapReport {
  return {
    friend_pairs: [
      makePair({
        friend_a: 'Alice',
        friend_b: 'Bob',
        compatibility_score: 0.62,
        artist_similarity: 0.7,
        track_similarity: 0.4,
        genre_similarity: 0.8,
        shared_artists: 8,
        shared_tracks: 5,
        top_shared_artists: ['Radiohead'],
        top_shared_genres: ['art rock'],
      }),
      makePair({
        friend_a: 'Alice',
        friend_b: 'Charlie',
        compatibility_score: 0.28,
        artist_similarity: 0.3,
        track_similarity: 0.0,
        genre_similarity: 0.5,
        shared_artists: 2,
        shared_tracks: 0,
        top_shared_artists: ['Aphex Twin'],
        top_shared_genres: ['ambient'],
      }),
      makePair({
        friend_a: 'Bob',
        friend_b: 'Charlie',
        compatibility_score: 0.15,
        artist_similarity: 0.12,
        track_similarity: 0.25,
        genre_similarity: 0.2,
        shared_artists: 1,
        shared_tracks: 3,
        top_shared_artists: ['Burial'],
        top_shared_genres: ['uk garage'],
      }),
      makePair({
        friend_a: 'Alice',
        friend_b: 'Dana',
        compatibility_score: 0,
        artist_similarity: 0,
        track_similarity: 0,
        genre_similarity: null,
        shared_artists: 0,
        shared_tracks: 0,
        top_shared_artists: [],
        top_shared_genres: [],
      }),
    ],
    shared_tracks: [
      {
        track_uri: 'spotify:track:1',
        track_name: 'Weird Fishes',
        artist_name: 'Radiohead',
        friends_who_played: ['Alice', 'Bob'],
        first_player_name: 'Alice',
        first_played_ms: 1_700_000_000_000,
        total_plays: 12,
      },
      {
        track_uri: 'spotify:track:2',
        track_name: 'Archangel',
        artist_name: 'Burial',
        friends_who_played: ['Bob', 'Charlie'],
        first_player_name: 'Charlie',
        first_played_ms: 1_700_000_100_000,
        total_plays: 9,
      },
    ],
    shared_artists: [
      ['Radiohead', ['Alice', 'Bob'], 40],
      ['Aphex Twin', ['Alice', 'Charlie'], 18],
      ['Burial', ['Bob', 'Charlie'], 15],
    ],
    trendsetter_leaderboard: [
      ['Alice', 5],
      ['Charlie', 3],
      ['Bob', 1],
    ],
    genre_map: {
      genres: ['art rock', 'ambient', 'uk garage'],
      friends: [
        { friend: 'Alice', coverage: 0.9, shares: [0.5, 0.5, 0], top_genres: [] },
        { friend: 'Bob', coverage: 0.9, shares: [0.6, 0, 0.4], top_genres: [] },
        { friend: 'Charlie', coverage: 0.9, shares: [0, 0.4, 0.6], top_genres: [] },
        { friend: 'Dana', coverage: 0.1, shares: [0, 0, 0], top_genres: [] },
      ],
      coverage: {
        artists_total: 20,
        artists_tagged: 18,
        artists_untagged: 2,
        artists_pending: 0,
      },
    },
  };
}

function state(overrides: Partial<OverlapFilterState> = {}): OverlapFilterState {
  return { ...DEFAULT_OVERLAP_FILTERS, ...overrides };
}

describe('compact overlap', () => {
  it('distinguishes listeners with the same name and falls back per missing URI', () => {
    const first = makePair({ friend_a_uri: 'spotify:user:one', friend_b_uri: 'spotify:user:b' });
    const second = makePair({ friend_a_uri: 'spotify:user:two', friend_b_uri: 'spotify:user:b' });
    expect(pairListeners(first)).toEqual({ a: 'spotify:user:one', b: 'spotify:user:b' });
    expect(pairListeners(second)).not.toEqual(pairListeners(first));
    expect(pairListeners(makePair({ friend_b_uri: 'spotify:user:b' })))
      .toEqual({ a: 'Alice', b: 'spotify:user:b' });
  });

  it.each(['total_shared_tracks', 'total_shared_artists'] as const)(
    'expands truncated %s only on search, people filters or pagination near the end',
    (total) => {
      const report = { ...makeReport(), [total]: 500 };
      expect(needsUncappedSharedItems(report, '  ', false, false)).toBe(false);
      expect(needsUncappedSharedItems(report, 'burial', false, false)).toBe(true);
      expect(needsUncappedSharedItems(report, '', true, false)).toBe(true);
      expect(needsUncappedSharedItems(report, '', false, true)).toBe(true);
    },
  );

  it('skips expansion for complete reports, including reports without totals', () => {
    const report = makeReport();
    expect(needsUncappedSharedItems(report, 'alice', true, true)).toBe(false);
    report.total_shared_tracks = report.shared_tracks.length;
    report.total_shared_artists = report.shared_artists.length;
    expect(needsUncappedSharedItems(report, 'alice', true, true)).toBe(false);
  });
});

describe('extractOverlapPeople', () => {
  it('ranks self first and computes active pair counts and best matches', () => {
    const people = extractOverlapPeople(makeReport(), 'Charlie');
    expect(people.map((p) => p.name)).toEqual(['Charlie', 'Alice', 'Bob', 'Dana']);
    expect(people[0]).toMatchObject({
      name: 'Charlie',
      isSelf: true,
      activePairCount: 2,
      bestMatchPct: 28,
      trendsetterCount: 3,
    });
    expect(people[1]).toMatchObject({
      name: 'Alice',
      activePairCount: 2,
      bestMatchPct: 62,
    });
    expect(people[3]).toMatchObject({
      name: 'Dana',
      activePairCount: 0,
      bestMatchPct: 0,
    });
  });
});

describe('filterOverlapReport', () => {
  it('limits personal matches to your account when listeners share a display name', () => {
    const ours = makePair({ friend_a_uri: 'spotify:user:me', friend_b_uri: 'spotify:user:b' });
    const theirs = { ...ours, friend_a_uri: 'spotify:user:other' };
    const report = { ...makeReport(), friend_pairs: [theirs, ours] };
    const result = filterOverlapReport(report, state({ selectedPeople: ['Alice'] }), {}, 'spotify:user:me');
    expect(result.activePairs).toEqual([ours]);
  });

  it('focuses on 1 person and shows all pairs involving them', () => {
    const res = filterOverlapReport(makeReport(), state({ selectedPeople: ['Alice'] }));
    expect(res.effectiveMode).toBe('focus');
    expect(res.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual([
      'Alice-Bob',
      'Alice-Charlie',
    ]);
    expect(res.zeroPairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual(['Alice-Dana']);
    expect(res.sharedTracks.map((t) => t.track_name)).toEqual(['Weird Fishes']);
    expect(res.sharedArtists.map(([a]) => a)).toEqual(['Radiohead', 'Aphex Twin']);
    // Focused person appears first in genre map columns
    expect(res.genreMap?.friends[0]?.friend).toBe('Alice');
  });

  it('defaults to "between" mode when 2+ people are selected (exact subset comparison)', () => {
    const res = filterOverlapReport(
      makeReport(),
      state({ selectedPeople: ['Alice', 'Bob'], peopleMode: 'between' }),
    );
    expect(res.effectiveMode).toBe('between');
    expect(res.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual(['Alice-Bob']);
    expect(res.zeroPairs).toEqual([]);
    expect(res.sharedTracks.map((t) => t.track_name)).toEqual(['Weird Fishes']);
    expect(res.sharedArtists.map(([a]) => a)).toEqual(['Radiohead']);
    expect(res.trendsetterLeaderboard.map(([n]) => n)).toEqual(['Alice', 'Bob']);
    expect(res.genreMap?.friends.map((f) => f.friend)).toEqual(['Alice', 'Bob']);
  });

  it('supports "involving" mode when 2+ people are selected', () => {
    const res = filterOverlapReport(
      makeReport(),
      state({ selectedPeople: ['Alice', 'Charlie'], peopleMode: 'involving' }),
    );
    expect(res.effectiveMode).toBe('involving');
    expect(res.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual([
      'Alice-Bob',
      'Alice-Charlie',
      'Bob-Charlie',
    ]);
    expect(res.sharedTracks).toHaveLength(2);
  });

  it('filters by minimum match score and shared tracks toggle', () => {
    const min30 = filterOverlapReport(makeReport(), state({ minScorePct: 30 }));
    expect(min30.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual(['Alice-Bob']);
    expect(min30.zeroPairs).toEqual([]);

    const tracksOnly = filterOverlapReport(
      makeReport(),
      state({ onlyWithSharedTracks: true }),
    );
    expect(tracksOnly.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual([
      'Alice-Bob',
      'Bob-Charlie',
    ]);
  });

  it('sorts pairs by tracks, shared_tracks, and genres', () => {
    const byTrackSim = filterOverlapReport(makeReport(), state({ sortBy: 'tracks' }));
    expect(byTrackSim.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual([
      'Alice-Bob',
      'Bob-Charlie',
      'Alice-Charlie',
    ]);

    const bySharedTracks = filterOverlapReport(
      makeReport(),
      state({ sortBy: 'shared_tracks' }),
    );
    expect(bySharedTracks.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual([
      'Alice-Bob',
      'Bob-Charlie',
      'Alice-Charlie',
    ]);

    const byGenres = filterOverlapReport(makeReport(), state({ sortBy: 'genres' }));
    expect(byGenres.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual([
      'Alice-Bob',
      'Alice-Charlie',
      'Bob-Charlie',
    ]);
  });

  it('filters pairs, tracks, artists, and genre map by search query', () => {
    const byArtist = filterOverlapReport(makeReport(), state({ query: 'burial' }));
    expect(byArtist.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual([
      'Bob-Charlie',
    ]);
    expect(byArtist.sharedTracks.map((t) => t.track_name)).toEqual(['Archangel']);
    expect(byArtist.sharedArtists.map(([a]) => a)).toEqual(['Burial']);

    const byGenre = filterOverlapReport(makeReport(), state({ query: 'ambient' }));
    expect(byGenre.activePairs.map((p) => `${p.friend_a}-${p.friend_b}`)).toEqual([
      'Alice-Charlie',
    ]);
    expect(byGenre.genreMap?.genres).toEqual(['ambient']);
  });
});

describe('large overlap reports', () => {
  it('resolves mixed URIs and display names once for a 200-person circle', () => {
    const listeners = Array.from({ length: 200 }, (_, i) => ({
      user_uri: `spotify:user:${i}`, name: `Listener ${i}`, imageUrl: null,
    }));
    const avatars = Object.fromEntries(listeners.map((entry) => [entry.user_uri, entry]));
    const selected = listeners.map((entry, i) =>
      i % 2 ? entry.name.toLowerCase() : ` ${entry.user_uri.toUpperCase()} `,
    );
    // Count reads instead of timing a shared CI runner. A per-pair scan would make
    // millions of reads here. Both positive and negative decisions should be cached.
    let reads = 0;
    const selection = new Proxy(selected, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const matches = createListenerMatcher(selection, avatars);
    let pairs = 0;
    for (let a = 0; a < listeners.length; a++) {
      for (let b = a + 1; b < listeners.length; b++) {
        if (matches(listeners[a].name) && matches(listeners[b].name)) pairs++;
      }
    }
    expect(pairs).toBe(19_900);
    expect(matches(' spotify:user:0 ')).toBe(true);
    expect(matches(' Listener 0 ')).toBe(true);
    expect(matches('Listener 200')).toBe(false);
    expect(reads).toBe(selected.length);
  });

  it('applies resolved selections consistently to every section', () => {
    const results = filterOverlapReport(
      makeReport(),
      state({ selectedPeople: [' SPOTIFY:USER:ONE ', 'bOB'] }),
      { one: { user_uri: 'spotify:user:one', name: 'Alice', imageUrl: null } },
    );
    expect(results.activePairs).toHaveLength(1);
    expect(results.sharedTracks.map((track) => track.track_name)).toEqual(['Weird Fishes']);
    expect(results.sharedArtists.map(([artist]) => artist)).toEqual(['Radiohead']);
    expect(results.trendsetterLeaderboard.map(([name]) => name)).toEqual(['Alice', 'Bob']);
    expect(results.genreMap?.friends.map(({ friend }) => friend)).toEqual(['Alice', 'Bob']);
  });

  it('scans the leaderboard only once to distinguish person and music queries', () => {
    const report = makeReport();
    report.trendsetter_leaderboard = Array.from({ length: 200 }, (_, i) => [`Listener ${i}`, i]);
    const scan = vi.spyOn(report.trendsetter_leaderboard, 'some');
    const music = filterOverlapReport(report, state({ query: 'radiohead' }));
    expect(music.trendsetterLeaderboard).toHaveLength(200);
    expect(scan).toHaveBeenCalledTimes(1);
    const person = filterOverlapReport(report, state({ query: 'LISTENER 199' }));
    expect(person.trendsetterLeaderboard).toEqual([['Listener 199', 199]]);
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it('reuses normalized pair fields across successive searches', () => {
    const report = makeReport();
    let reads = 0;
    const pair = makePair();
    report.friend_pairs = [{
      ...pair,
      get top_shared_artists() {
        reads++;
        return pair.top_shared_artists;
      },
    }];
    for (const query of ['boa', 'BOARDS', 'of canada']) {
      expect(filterOverlapReport(report, state({ query })).activePairs).toHaveLength(1);
    }
    expect(reads).toBe(1);
  });

  it('counts collapsed zero pairs without sorting until expanded', () => {
    const report = makeReport();
    const zero = report.friend_pairs[3];
    report.friend_pairs = [{ ...zero, friend_a: 'Zoe' }, zero];
    const collapsed = filterOverlapReport(report, state());
    expect(collapsed.zeroPairs.map((pair) => pair.friend_a)).toEqual(['Zoe', 'Alice']);
    const expanded = filterOverlapReport(report, state({ includeZeroOverlap: true }));
    expect(expanded.zeroPairs.map((pair) => pair.friend_a)).toEqual(['Alice', 'Zoe']);
  });
});
