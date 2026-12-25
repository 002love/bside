// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { PlaylistPage } from '@/components/library/PlaylistPage';
import { SongList } from '@/components/library/SongList';
import { testSong } from '@/components/library/testSongs';
import { useReleases } from '@/components/library/useReleases';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { clearResourceCache } from '@/lib/resourceCache';
import type { AlbumCard, PlaylistDetails, Song } from '@/types/library';

const player = vi.hoisted(() => ({
  track: null as { uri: string } | null,
  context: null as { uri: string } | null,
  isPlaying: false,
  isPaused: false,
  play: vi.fn(),
  togglePlay: vi.fn(),
  addToQueue: vi.fn(),
}));
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  useListenAlongState: () => ({ isFollowing: () => false, toggle: vi.fn() }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ALBUM = 'spotify:album:here';
const open = vi.fn();
const showRebuilt = vi.fn();
let refreshTick = 0;
let root: Root;
let box: HTMLDivElement;

const show = (page: ReactNode) =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: 'spotify:user:me', refreshTick, open, showRebuilt }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        {page}
      </LibraryProvider>,
    ),
  );
const rows = () => [...box.querySelectorAll<HTMLElement>('[role="listitem"]')];
const button = (label: string, inside: ParentNode = document) =>
  [...inside.querySelectorAll<HTMLElement>('button')].find(
    (el) => el.getAttribute('aria-label') === label,
  )!;
const menuLabels = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
const fire = (el: Element, type: string, init: MouseEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
  });

beforeEach(() => {
  clearResourceCache();
  refreshTick = 0;
  Object.assign(player, { track: null, context: null, isPlaying: false });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('SongList', () => {
  const list = (songs: (Song | null)[], onNeed?: (start: number, end: number) => void) =>
    show(<SongList songs={songs} contextUri={ALBUM} layout="playlist" onNeed={onNeed} />);

  it('plays a song and what follows it', async () => {
    await list([testSong('1'), testSong('2')]);
    await fire(rows()[1], 'dblclick');
    await fire(button('Play Song 1'), 'click');
    expect(player.play.mock.calls).toEqual([
      [{ context_uri: ALBUM, skip_to_uri: 'spotify:track:2' }],
      [{ context_uri: ALBUM, skip_to_uri: 'spotify:track:1' }],
    ]);
  });

  it('pauses the song that plays, also when it does not come from this album', async () => {
    Object.assign(player, { track: { uri: 'spotify:track:1' }, context: null, isPlaying: true });
    await list([testSong('1')]);
    await fire(button('Pause Song 1'), 'click');
    expect(player.togglePlay).toHaveBeenCalledTimes(1);
    expect(player.play).not.toHaveBeenCalled();
  });

  it('opens an artist instead of playing when their name is pressed', async () => {
    await list([testSong('1')]);
    const artist = [...box.querySelectorAll('a')].find((el) => el.textContent === 'Artist A')!;
    expect(artist.getAttribute('href')).toBe('/artist/a');
    await fire(artist, 'click');
    await fire(artist, 'dblclick');
    expect(open.mock.calls).toEqual([['spotify:artist:a']]);
    expect(player.play).not.toHaveBeenCalled();
  });

  it('has nothing to press on a song that Spotify does not play', async () => {
    await list([testSong('1', { playable: false })]);
    await fire(rows()[0], 'dblclick');
    await fire(rows()[0], 'contextmenu');
    expect(rows()[0].querySelectorAll('button')).toHaveLength(0);
    expect(player.play).not.toHaveBeenCalled();
    expect(menuLabels()).toEqual([]);
  });

  it('keeps the place of songs that are missing and asks for them together', async () => {
    vi.useFakeTimers();
    const onNeed = vi.fn();
    await list([testSong('1'), null, null, null], onNeed);
    expect(rows()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTime(200));
    expect(onNeed.mock.calls).toEqual([[1, 4]]);
  });

  it('leads to other pages from the menu, but not to the one it is on', async () => {
    const here = { uri: ALBUM, name: 'Here' };
    await list([testSong('1', { album: here }), testSong('2')]);
    await fire(rows()[0], 'contextmenu');
    expect(menuLabels()).toEqual([
      'Play',
      'Add to queue',
      'Add to playlist',
      'Save to Liked Songs',
      'Go to Artist A',
      'Open in Spotify',
      'Copy Spotify link',
    ]);
    // Enter on the three dots: a click without a place.
    await fire(button('More about Song 2'), 'click', { detail: 0 });
    expect(document.activeElement?.textContent).toBe('Play');
    const go = [...document.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent === 'Go to Album A',
    )!;
    await fire(go, 'click');
    expect(open.mock.calls).toEqual([['spotify:album:a']]);
  });
});

describe('the menu of a song', () => {
  function Anywhere() {
    const { openTrackMenu, contextMenu } = useTrackContextMenu();
    const artists = ['a', 'b', 'c', 'd'].map((id) => ({ uri: `spotify:artist:${id}`, name: id }));
    const target = { trackUri: 'spotify:track:1', artists, album: { uri: '', name: 'My file' } };
    return (
      <>
        <button type="button" onContextMenu={(event) => openTrackMenu(event, target)} />
        {contextMenu}
      </>
    );
  }

  it('names three artists at most, and nothing without a page', async () => {
    await show(<Anywhere />);
    await fire(box.querySelector('button')!, 'contextmenu');
    expect(menuLabels().filter((label) => label?.startsWith('Go to'))).toEqual([
      'Go to a',
      'Go to b',
      'Go to c',
    ]);
  });

  it('works without a library around it', async () => {
    await act(async () => root.render(<Anywhere />));
    await fire(box.querySelector('button')!, 'contextmenu');
    expect(menuLabels()).toEqual(['Play', 'Add to queue', 'Open in Spotify', 'Copy Spotify link']);
  });
});

describe('PlaylistPage', () => {
  const uri = 'spotify:playlist:p';
  const answers = (table: Record<string, () => { status?: number; body: unknown }>) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const { status = 200, body } = table[url.split('?')[0]]();
        return new Response(JSON.stringify(body), { status });
      }),
    );
  const details: PlaylistDetails = {
    uri,
    name: '3am drive',
    image_url: null,
    owner: { uri: 'spotify:user:me', name: 'robin' },
    total_songs: 2,
    is_own: true,
    can_edit: true,
    added_at_ms: null,
    description: null,
    owner_image_url: null,
    is_public: false,
    is_shared: false,
    is_saved: true,
    followers: null,
    people: { friends: [], own: null },
  };

  it('leads once to what friends played from a playlist that Spotify does not show', async () => {
    answers({
      '/api/playlist': () => ({ status: 404, body: { code: 'not_found' } }),
      '/api/contexts': () => ({ body: [{ context_uri: uri }] }),
    });
    await show(<PlaylistPage uri={uri} />);
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(showRebuilt.mock.calls).toEqual([[uri, { instead: true }]]);
  });

  it('says so when neither Spotify nor friends know a playlist', async () => {
    answers({
      '/api/playlist': () => ({ status: 404, body: { code: 'not_found' } }),
      '/api/contexts': () => ({ body: [{ context_uri: 'spotify:playlist:another' }] }),
    });
    await show(<PlaylistPage uri={uri} />);
    expect(showRebuilt).not.toHaveBeenCalled();
    expect(box.textContent).toContain('Spotify has no such playlist.');
  });

  it('says what it is in one line, and that there is nothing in it', async () => {
    let items = [testSong('1'), testSong('2')];
    answers({
      '/api/playlist': () => ({ body: details }),
      '/api/playlist/songs': () => ({ body: { items, offset: 0, total: items.length } }),
    });
    await show(<PlaylistPage uri={uri} />);
    expect(box.querySelector('h1')?.textContent).toBe('3am drive');
    expect(box.querySelector('header p')?.textContent).toBe('2 songs, 7 min. Only you can see it.');
    items = [];
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(rows()).toHaveLength(0);
    expect(box.textContent).toContain('There are no songs in it yet.');
  });
});

describe('useReleases', () => {
  it('loads the rest part by part, and shows none twice when a new one moves the others on', async () => {
    const album = (n: number): AlbumCard => ({
      uri: `spotify:album:${n}`,
      name: String(n),
      kind: 'album',
      artists: [],
      cover_url: null,
      year: null,
    });
    let all = Array.from({ length: 7 }, (_, n) => album(n));
    const fetched: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
        fetched.push(String(offset));
        const body = { items: all.slice(offset, offset + 3), offset, total: all.length };
        if (offset === 0) all = [album(9), ...all];
        return new Response(JSON.stringify(body));
      }),
    );
    const first = { items: all.slice(0, 2), offset: 0, total: 7 };
    function Probe({ isWanted }: { isWanted: boolean }) {
      const { albums, error } = useReleases('spotify:artist:a', 'albums', first, isWanted);
      return error ?? albums.map((one) => one.name).join('');
    }
    await show(<Probe isWanted={false} />);
    expect(fetched).toEqual([]);
    await show(<Probe isWanted />);
    await vi.waitFor(() => expect(box.textContent).toBe('0123456'));
    expect(fetched).toEqual(['0', '3', '6']);
  });
});
