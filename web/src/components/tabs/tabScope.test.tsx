// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { TooltipProvider } from '@/components/ui/tooltip';
import { clearResourceCache } from '@/lib/resourceCache';
import type { LiveFriendItem, LiveSnapshot } from '@/types/api';
import { OverlapTab } from './OverlapTab';
import { OverviewTab } from './OverviewTab';
import { PersonTab } from './PersonTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What was drawn. None of these keeps itself from being drawn. */
const drawn = vi.hoisted(() => new Set<string>());
const note = vi.hoisted(() => (part: string) => {
  drawn.add(part);
  return null;
});
vi.mock('@/headless', () => ({
  usePlayerState: () => ({}),
  useListenAlongState: () => ({ isFollowing: () => false }),
}));
vi.mock('@/components/library/edit/playlistActions', () => ({ usePlaylistActions: () => () => [] }));
vi.mock('@/components/RollingNumber', () => ({ RollingNumber: () => null }));
vi.mock('@/components/ActivityHeatmap', () => ({ ActivityHeatmap: () => null }));
vi.mock('@/components/InfoTooltip', () => ({
  InfoTooltip: ({ content }: { content: string }) => note(content.split(' ').slice(0, 2).join(' ')),
}));
vi.mock('@/components/PlaybackActions', () => ({
  PlayableCover: ({ trackName }: { trackName: string }) => note(trackName),
}));
vi.mock('@/components/friend/FriendTop', () => ({
  FriendTop: ({ track }: { track: { trackName: string } | null }) => {
    note('person');
    return <h1>{track?.trackName}</h1>;
  },
}));

const ME = 'spotify:user:me';
const MAYA = 'spotify:user:maya';
const live = (uri: string, song: string) =>
  ({
    user_uri: uri,
    user_name: uri.split(':').pop(),
    user_image_url: null,
    track_uri: `spotify:track:${song}`,
    track_name: song,
    artist_name: 'Somebody',
    all_artists: 'Somebody',
    timestamp_ms: 1,
    playing: true,
  }) as unknown as LiveFriendItem;
const snapshotOf = (friends: LiveFriendItem[]) =>
  ({ status: 'live', friends, updated_at_ms: 1 }) as unknown as LiveSnapshot;

const pair = (name: string, score: number) => ({
  friend_a: 'Robin',
  friend_a_uri: ME,
  friend_b: name,
  friend_b_uri: `spotify:user:${name}`,
  compatibility_score: score,
  shared_artists: 2,
  shared_tracks: 1,
  artist_similarity: 0.5,
  track_similarity: 0.3,
  top_shared_artists: ['Clairo'],
  genre_overlap: [],
});
const REPORT = {
  friend_pairs: [pair('maya', 0.5), pair('lou', 0.4)],
  shared_tracks: [],
  shared_artists: [],
  trendsetter_leaderboard: [],
};
const BRIDGE = { shared_artist_tracks: [], core_artists: [] };
const PLAYED_AT = Date.parse('2027-01-15T12:00:00Z');
const OVERVIEW = {
  stats: {
    total_plays: 12,
    imported_plays: 0,
    unique_tracks: 2,
    unique_artists: 1,
    first_played_ms: 1,
    last_played_ms: PLAYED_AT,
    top_tracks: [],
    top_tracks_detailed: [
      { track_uri: 'spotify:track:top', track_name: 'top song', artist_name: 'A', cover_url: null, spotify_url: '', play_count: 3 },
    ],
    top_artists: [],
    hourly: Array<number>(24).fill(0),
    weekday: Array<number>(7).fill(0),
    heatmap_grid: [],
    total_listened_ms: 1,
    skipped_plays: 0,
    completed_plays: 0,
    release_decades: [],
    context_breakdown: [],
    most_obscure_track: ['A', 'top song', 3],
    active_days: 1,
    longest_streak_days: 1,
    current_streak_days: 1,
    session_count: 1,
    avg_session_ms: 1,
  },
  friends_summary: [],
  recent_listens: [
    {
      id: 1,
      user_uri: MAYA,
      user_name: 'maya',
      track_uri: 'spotify:track:last',
      track_name: 'last song',
      artist_name: 'A',
      played_at_ms: PLAYED_AT,
      context_type: 'playlist',
      context_uri: null,
    },
  ],
  previous_period: null,
};

let root: Root;
let box: HTMLDivElement;
const open = vi.fn();
const nav = { selfUri: ME, open, showRebuilt: open };
const avatarMap = {};
/** As the app draws it: who plays is another list with every song, and the pictures stay. */
const show = (page: ReactNode, friends: LiveFriendItem[] = []) =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <LibraryProvider
          nav={nav}
          people={{ liveFriends: friends, friends, avatarMap }}
          avatarMap={avatarMap}
        >
          {page}
        </LibraryProvider>
      </TooltipProvider>,
    ),
  );
const since = async (change: () => Promise<unknown>) => {
  drawn.clear();
  await change();
  return [...drawn].sort();
};

beforeEach(() => {
  drawn.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.startsWith('/api/overlap/bridge')) {
      return Response.json({ bridge_for_a: BRIDGE, bridge_for_b: BRIDGE });
    }
    if (url.startsWith('/api/overlap')) return Response.json(REPORT);
    if (url.startsWith('/api/overview')) return Response.json(OVERVIEW);
    if (url === '/api/profiles') return Response.json([]);
    return new Response('{}', { status: 503 });
  });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  clearResourceCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the page of a person', () => {
  const page = (friends: LiveFriendItem[]) => (
    <PersonTab
      uri={MAYA}
      days={30}
      refreshTick={0}
      avatarMap={avatarMap}
      liveSnapshot={snapshotOf(friends)}
      selfUri={ME}
      profileTab="connections"
      onProfileTabChange={open}
      onOpenFriend={open}
    />
  );
  const maya = live(MAYA, 'hers');

  it('stays as it is with the next song of somebody else', async () => {
    await show(page([maya, live('spotify:user:lou', 'one')]));
    expect(box.querySelector('h1')?.textContent).toBe('hers');
    expect(await since(() => show(page([maya, live('spotify:user:lou', 'two')])))).toEqual([]);
  });

  it('shows their own next song', async () => {
    await show(page([maya]));
    expect(await since(() => show(page([live(MAYA, 'next')])))).toContain('person');
    expect(box.querySelector('h1')?.textContent).toBe('next');
  });
});

describe('the matches', () => {
  const page = (refreshTick = 0) => (
    <OverlapTab
      personName="Robin"
      days={30}
      refreshTick={refreshTick}
      showFilters={false}
      onToggleFilters={open}
    />
  );

  it('stay as they are with the next song of a friend', async () => {
    await show(page(), [live(MAYA, 'one')]);
    expect(box.textContent).toContain('50%');
    expect(await since(() => show(page(), [live(MAYA, 'two')]))).toEqual([]);
  });

  it('do not draw the comparison again when nothing is new', async () => {
    await show(page());
    expect(drawn).toContain('Artist similarity');
    expect(await since(() => show(page(1)))).not.toContain('Artist similarity');
  });
});

describe('the listening of a group', () => {
  const everybody: string[] = [];
  const page = (refreshTick: number) => (
    <OverviewTab selectedUsers={everybody} days={30} refreshTick={refreshTick} avatarMap={avatarMap} />
  );

  it('draws only what has a time in it when nothing is new', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PLAYED_AT + 120_000);
    await show(page(0));
    expect([...drawn].sort()).toEqual(['Least popular', 'last song', 'top song']);
    expect(box.textContent).toContain('2m ago');

    vi.setSystemTime(PLAYED_AT + 180_000);
    expect(await since(() => show(page(1)))).toEqual(['last song']);
    expect(box.textContent).toContain('3m ago');
  });
});
