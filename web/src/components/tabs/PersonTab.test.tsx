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

it('opens the connected account from the first menu item and closes the popover', async () => {
  await act(async () =>
    root.render(
      <AccountBadge
        profile={{ user_uri: uri, display_name: 'Mira', username: '123456', image_url: null }}
        onOpenProfile={open}
        onOpenStats={vi.fn()}
      />,
    ),
  );
  const trigger = box.querySelector('button')!;
  await act(async () => trigger.click());
  const dialog = document.querySelector('[aria-label="Connected Spotify account"]')!;
  expect(dialog.querySelector('a')).toBeNull();
  const buttons = [...dialog.querySelectorAll('button')];
  expect(buttons[1].textContent).toBe('Your profile');
  await act(async () => buttons[1].click());
  expect(open).toHaveBeenCalledWith(uri);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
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
    expect(box.querySelector('nav')?.textContent).not.toContain('Listening');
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
