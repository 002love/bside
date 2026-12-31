// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountBadge } from '@/components/AccountBadge';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { TooltipProvider } from '@/components/ui/tooltip';
import { clearResourceCache } from '@/lib/resourceCache';
import { PersonTab } from './PersonTab';

vi.mock('@/headless', () => ({
  usePlayerState: () => ({}),
  useListenAlongState: () => ({ isFollowing: () => false }),
}));
vi.mock('@/components/library/edit/playlistActions', () => ({
  usePlaylistActions: () => () => [],
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLDivElement;
const uri = 'spotify:user:123456';
const open = vi.fn();
const profile = {
  user_uri: uri,
  user_name: 'Mira',
  image_url: null,
  color: null,
  followers_count: 7,
  following_count: 4,
  public_playlists: [{ name: 'Blue hour', uri: 'spotify:playlist:blue', image_url: null }],
  recently_played_artists: [{ name: 'Clairo', uri: 'spotify:artist:clairo' }],
};

beforeEach(() => {
  open.mockClear();
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  clearResourceCache();
});

it.each(['sidebar', 'strip', 'row'] as const)(
  'opens your page directly and keeps account actions separate in %s',
  async (layout) => {
    const settings = vi.fn();
    await act(async () =>
      root.render(
        <AccountBadge
          profile={{ user_uri: uri, display_name: 'Mira', username: '123456', image_url: null }}
          layout={layout}
          active
          onOpenProfile={open}
          onOpenSettings={settings}
        />,
      ),
    );
    const profileButton = box.querySelector<HTMLButtonElement>(
      '[aria-label="Your profile, Mira"]',
    )!;
    expect(profileButton.getAttribute('aria-current')).toBe('page');
    await act(async () => profileButton.click());
    expect(open).toHaveBeenCalledWith(uri);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const trigger = box.querySelector<HTMLButtonElement>('[aria-label="Account menu"]')!;
    await act(async () => trigger.click());
    const dialog = document.querySelector('[aria-label="Connected Spotify account"]')!;
    const buttons = [...dialog.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Account settings', 'Sign out']);
    await act(async () => buttons[0].click());
    expect(settings).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  },
);

it('has all personal pages even before the first play and routes each selection', async () => {
  const change = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      Response.json(
        url === '/api/profiles'
          ? [profile]
          : {
              stats: { total_plays: 0, top_artists: [] },
              recent_listens: [],
              friends_summary: [],
            },
      ),
    ),
  );
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: uri, open, refreshTick: 0, showRebuilt: vi.fn() }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <TooltipProvider>
          <PersonTab
            uri={uri}
            days={30}
            refreshTick={0}
            avatarMap={{}}
            liveSnapshot={null}
            selfUri={uri}
            profileTab="overview"
            onProfileTabChange={change}
            onOpenFriend={open}
          />
        </TooltipProvider>
      </LibraryProvider>,
    ),
  );
  const tabs = [...box.querySelectorAll<HTMLButtonElement>('nav button')];
  expect(tabs.map((b) => b.textContent)).toEqual(['Overview', 'Listening', 'Taste', 'Connections']);
  for (const tab of tabs) await act(async () => tab.click());
  expect(change.mock.calls.flat()).toEqual(['overview', 'listening', 'taste', 'connections']);
});

it.each([true, false])(
  'opens Overview with a public playlist and no empty listening tab (synced=%s)',
  async (synced) => {
    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/profiles') return Response.json(synced ? [profile] : []);
      if (url.startsWith('/api/profiles/public?')) {
        if (url.includes('list=followers'))
          return Response.json([{ name: 'Eva', uri: 'spotify:user:eva' }]);
        return Response.json(profile);
      }
      if (url.startsWith('/api/overview'))
        return Response.json({
          stats: { total_plays: 0, top_artists: [] },
          recent_listens: [],
          friends_summary: [],
        });
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetch);
    await act(async () =>
      root.render(
        <LibraryProvider
          nav={{ selfUri: null, open, refreshTick: 0, showRebuilt: vi.fn() }}
          people={{ liveFriends: [], friends: [], avatarMap: {} }}
        >
          <TooltipProvider>
            <PersonTab
              uri={uri}
              days={30}
              refreshTick={0}
              avatarMap={{}}
              liveSnapshot={null}
              selfUri={null}
              onOpenFriend={open}
              onSelectPlaylist={open}
            />
          </TooltipProvider>
        </LibraryProvider>,
      ),
    );
    expect(fetch.mock.calls.some(([url]) => url.startsWith('/api/profiles/public?'))).toBe(!synced);
    expect(box.querySelector('h1')?.textContent).toBe('Mira');
    expect(box.querySelector('[aria-current="page"]')?.textContent).toBe('Overview');
    expect(box.querySelector('nav')?.textContent).not.toMatch(/Listening|Taste/);
    expect(box.querySelector('h2')?.textContent).toBe('Public playlists');
    await act(async () => box.querySelector<HTMLButtonElement>('[title="Blue hour"]')!.click());
    await act(async () =>
      box.querySelector<HTMLAnchorElement>('a[href="/artist/clairo"]')!.click(),
    );
    expect(open.mock.calls).toEqual([['spotify:playlist:blue'], ['spotify:artist:clairo']]);
    if (!synced) {
      await act(async () =>
        [...box.querySelectorAll<HTMLButtonElement>('nav button')]
          .find((b) => b.textContent === 'Connections')!
          .click(),
      );
      expect(box.textContent).toContain('Eva');
      expect(box.textContent).not.toContain('Profile changes');
    }
  },
);

it('opens a friend’s Taste inline and includes genres that only they play', async () => {
  const friendUri = 'spotify:user:other';
  const tagged = Array.from({ length: 9 }, (_, i) => ({
    genre: `genre ${i}`,
    share: 0.1,
    top_artists: [`artist ${i}`],
  }));
  const self = { ...profile, user_uri: uri, user_name: 'Robin' };
  const friend = { ...profile, user_uri: friendUri };
  const report = {
    friend_pairs: [
      {
        friend_a: 'Mira',
        friend_a_uri: friendUri,
        friend_b: 'Robin',
        friend_b_uri: uri,
        compatibility_score: 0.52,
        shared_artists: 2,
        shared_tracks: 1,
        artist_similarity: 0.5,
        track_similarity: 0.3,
        top_shared_artists: ['Clairo'],
        genre_overlap: [{ genre: 'only on one side', share_a: 0.1, share_b: 0 }],
      },
    ],
    genre_map: {
      coverage: { artists_total: 9, artists_tagged: 9 },
      friends: [
        { friend: 'Mira', friend_uri: uri, coverage: 1, top_genres: [{ genre: 'wrong person' }] },
        { friend: 'Mira', friend_uri: friendUri, coverage: 1, top_genres: tagged },
      ],
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/profiles') return Response.json([self, friend]);
      if (url.startsWith('/api/overlap?')) return Response.json(report);
      return Response.json({
        stats: { total_plays: 0, top_artists: [] },
        recent_listens: [],
        friends_summary: [],
      });
    }),
  );
  const allMatches = vi.fn();
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: uri, open, refreshTick: 0, showRebuilt: vi.fn() }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <TooltipProvider>
          <PersonTab
            uri={friendUri}
            days={30}
            refreshTick={0}
            avatarMap={{}}
            liveSnapshot={null}
            selfUri={uri}
            onOpenFriend={open}
            onAllMatches={allMatches}
          />
        </TooltipProvider>
      </LibraryProvider>,
    ),
  );
  const click = async (label: string) => {
    const button = [...box.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === label,
    );
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  await click('Taste');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(box.textContent).toContain('52%');
  expect(box.textContent).toContain('only on one side');
  expect(box.textContent).not.toContain('wrong person');
  expect(box.textContent).not.toContain('genre 8');
  await click('Show all 9');
  expect(box.textContent).toContain('genre 8');
  expect(box.textContent).toContain('artist 8');
  await click('All matches');
  expect(allMatches).toHaveBeenCalledOnce();
});
