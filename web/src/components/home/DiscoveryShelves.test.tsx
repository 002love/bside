// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { clearResourceCache } from '@/lib/resourceCache';
import { DiscoveryShelves } from './DiscoveryShelves';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const play = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/usePlayerSelector', () => ({
  useContextPlaybackStatus: () => 'none',
  useDjSpeakingStatus: () => false,
  usePlayerCommands: () => ({ play }),
}));

const nav = { selfUri: 'spotify:user:me', refreshTick: 0, open: vi.fn(), showRebuilt: vi.fn() };
const mix = { uri: 'spotify:playlist:weekly', name: 'Discover Weekly', image_url: null };
const album = {
  uri: 'spotify:album:first',
  name: 'First',
  artists: [{ name: 'Pat', uri: 'spotify:artist:pat' }],
  cover_url: null,
};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  clearResourceCache();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function show(answer: unknown) {
  vi.stubGlobal('fetch', async (path: string) => {
    expect(path).toBe('/api/discovery');
    return Response.json(answer);
  });
  await act(async () =>
    root.render(
      <LibraryProvider nav={nav} people={{ friends: [], liveFriends: [], avatarMap: {} }}>
        <DiscoveryShelves />
      </LibraryProvider>,
    ),
  );
}

it('opens each cover in bside and plays its context separately', async () => {
  await show({ made_for_you: [mix], new_releases: [album] });
  expect([...host.querySelectorAll('h2')].map((h) => h.textContent)).toEqual([
    'Made for you',
    'New releases',
  ]);
  expect(host.textContent).toContain('Pat');
  for (const [index, item] of [mix, album].entries()) {
    const tile = host.querySelectorAll('li')[index];
    await act(async () => tile.querySelector('button')!.click());
    expect(nav.open).toHaveBeenLastCalledWith(item.uri);
    await act(async () => tile.querySelector<HTMLButtonElement>(`[aria-label="Play ${item.name}"]`)!.click());
    expect(play).toHaveBeenLastCalledWith({ context_uri: item.uri });
  }
  expect(nav.open).toHaveBeenCalledTimes(2);
  expect(play).toHaveBeenCalledTimes(2);
});

it('leaves no heading or empty space for an unavailable shelf', async () => {
  await show({ made_for_you: [], new_releases: [album] });
  expect(host.querySelectorAll('section')).toHaveLength(1);
  expect(host.querySelector('h2')?.textContent).toBe('New releases');
});

it('leaves the rest of Home alone when both shelves are empty', async () => {
  await show({ made_for_you: [], new_releases: [] });
  expect(host.childElementCount).toBe(0);
});
