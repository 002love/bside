// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider, type LibraryPeople } from '@/components/library/LibraryNav';
import { LibraryPage } from '@/components/library/LibraryPage';
import { SongList } from '@/components/library/SongList';
import { testSong } from '@/components/library/testSongs';
import { Tile } from '@/components/library/Tile';
import { useAnswer } from '@/components/library/useAnswer';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { LibraryTree } from '@/components/shell/LibraryTree';
import { Sidebar, type SidebarProps } from '@/components/shell/Sidebar';
import { TopRow, type TopRowProps } from '@/components/shell/TopRow';
import { TooltipProvider } from '@/components/ui/tooltip';
import { PlaybackProvider } from '@/headless';
import { stubPlayerStream } from '@/hooks/testPlayerStream';
import { clearResourceCache } from '@/lib/resourceCache';
import type { LiveFriendItem } from '@/types/api';
import type { Library, LibraryPlaylist } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** How often the parts of a row or a frame were drawn. None of these keeps itself from being drawn. */
const drawn = vi.hoisted(() => new Map<string, number>());
const count = vi.hoisted(() => (key: string) => drawn.set(key, (drawn.get(key) ?? 0) + 1));
vi.mock('@/components/library/ThingArt', () => ({
  ThingArt: ({ imageUrl, kind }: { imageUrl?: string | null; kind: string }) => {
    count(imageUrl ?? kind);
    return null;
  },
}));
vi.mock('@/components/library/edit/FolderNew', () => ({
  NewButton: () => {
    count('sidebar');
    return null;
  },
}));
vi.mock('@/components/shell/SearchField', () => ({
  SearchField: () => {
    count('top row');
    return null;
  },
}));

const LIST = 'spotify:playlist:one';
const songs = ['a', 'b', 'c'].map((id) => testSong(id, { cover_url: `song ${id}` }));
const playlist = (id: string): LibraryPlaylist => ({
  type: 'playlist',
  uri: `spotify:playlist:${id}`,
  name: id,
  image_url: `list ${id}`,
  owner: null,
  total_songs: 3,
  is_own: true,
  can_edit: true,
  added_at_ms: null,
});
const library: Library = {
  entries: [playlist('one'), playlist('two')],
  liked_total: 5,
  pins: [],
  is_current: true,
};

const nav = { selfUri: 'spotify:user:me', open: () => {}, showRebuilt: () => {} };
const noPeople: LibraryPeople = { liveFriends: [], friends: [], avatarMap: {} };
const nothing = () => {};
const NO_FOLDERS: ReadonlySet<string> = new Set();
const sidebar: SidebarProps = {
  layout: 'sidebar',
  activeTab: 'home',
  activeSection: 'home',
  thingUri: null,
  liveCount: 0,
  party: null,
  jamListeners: null,
  settingsOpen: false,
  settingsShortcut: '',
  openFolders: NO_FOLDERS,
  foot: () => null,
  onSelectSection: nothing,
  onNavigate: nothing,
  onOpenSettings: nothing,
  onShrink: nothing,
  onExpand: nothing,
  onToggleFolder: nothing,
};
const topRow: TopRowProps = {
  activeTab: 'home',
  activeSection: 'home',
  party: null,
  jamListeners: null,
  arrows: { canGoBack: false, canGoForward: false, onBack: nothing, onForward: nothing },
  search: { text: '', onSearch: nothing, isWanted: false, onFocused: nothing, onOpenPalette: nothing },
  settingsOpen: false,
  settingsShortcut: '',
  updateNotice: null,
  account: null,
  onSelectSection: nothing,
  onNavigate: nothing,
  onOpenSettings: nothing,
};

const friend = (name: string, song: string) =>
  ({
    user_uri: `spotify:user:${name}`,
    user_name: name,
    user_image_url: null,
    track_uri: song,
    track_name: song,
    all_artists: '',
    playing: true,
    cover_url: null,
  }) as unknown as LiveFriendItem;

let root: Root;
let box: HTMLDivElement;
let push: ReturnType<typeof stubPlayerStream>;
let asked: string[];

const show = (page: ReactNode, refreshTick = 0, people = noPeople) =>
  act(async () =>
    root.render(
      <PlaybackProvider>
        <TooltipProvider>
          <LibraryProvider nav={nav} refreshTick={refreshTick} people={people}>
            {page}
          </LibraryProvider>
        </TooltipProvider>
      </PlaybackProvider>,
    ),
  );
const since = async (change: () => Promise<unknown>) => {
  drawn.clear();
  await change();
  return [...drawn.keys()].sort();
};

beforeEach(() => {
  drawn.clear();
  asked = [];
  push = stubPlayerStream();
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    if (url.startsWith('/api/library/liked')) return Response.json({ saved: [] });
    if (url.startsWith('/api/library/held')) return Response.json({ held: [] });
    if (url.startsWith('/api/dj')) return Response.json({ turns: [], moods: [], takes_pictures: true });
    if (url.startsWith('/api/library')) return Response.json(library);
    if (url.startsWith('/api/test')) return Response.json({ url });
    return new Response('{}', { status: 503 });
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  clearResourceCache();
  vi.unstubAllGlobals();
});

describe('what the player draws again', () => {
  it('is only the rows of the songs that stopped and started', async () => {
    await show(<SongList songs={songs} contextUri={LIST} layout="playlist" />);
    expect(await since(() => push({ song: songs[0].uri, from: LIST }))).toEqual(['song a']);
    expect(box.querySelectorAll('[aria-current]')).toHaveLength(1);
    expect(await since(() => push({ song: songs[1].uri, from: LIST }))).toEqual(['song a', 'song b']);
    expect(await since(() => push({ song: songs[1].uri, from: LIST, isPaused: true }))).toEqual(['song b']);
    expect(box.querySelector('[data-row="1"] [aria-label="Play Song b"]')).not.toBeNull();
    expect(await since(() => push({ song: 'spotify:track:else', from: null }))).toEqual(['song b']);
  });

  it('is only the playlists it left and went to in the panel', async () => {
    await show(
      <LibraryTree
        isStrip={false}
        openFolders={NO_FOLDERS}
        currentUri={null}
        onToggleFolder={nothing}
        onExpand={nothing}
      />,
    );
    expect(await since(() => push({ song: songs[0].uri, from: LIST }))).toEqual(['list one']);
    expect(await since(() => push({ song: songs[1].uri, from: LIST }))).toEqual([]);
    expect(await since(() => push({ song: songs[1].uri, from: 'spotify:playlist:two' }))).toEqual([
      'list one',
      'list two',
    ]);
  });
});

const isAnything = (value: unknown): value is { url: string } => value !== null;

describe('looking for news', () => {
  function Asks() {
    useAnswer('/api/test/answer', isAnything);
    useScopedResource({ owner: 'me', url: '/api/test/resource', isValid: isAnything });
    return null;
  }

  it('asks again, and draws no row and no frame for it', async () => {
    const page = (
      <>
        <Asks />
        <SongList songs={songs} contextUri={LIST} layout="playlist" />
        <Sidebar {...sidebar} />
        <TopRow {...topRow} />
      </>
    );
    await show(page);
    expect(drawn.get('song a')).toBeGreaterThan(0);
    expect(drawn.get('list one')).toBeGreaterThan(0);
    expect(drawn.get('sidebar')).toBeGreaterThan(0);
    expect(drawn.get('top row')).toBeGreaterThan(0);
    asked = [];
    expect(await since(() => show(page, 1))).toEqual([]);
    expect(asked).toContain('/api/test/answer');
    expect(asked).toContain('/api/test/resource');
  });
});

describe('what the next song of a friend draws again', () => {
  const playing = (song: string): LibraryPeople => {
    const liveFriends = [friend('maya', song)];
    return { ...noPeople, liveFriends, friends: liveFriends };
  };

  it('is the faces, and not the rows and the frame around them', async () => {
    const page = (
      <>
        <SongList songs={songs} contextUri={LIST} layout="playlist" />
        <TopRow {...topRow} />
      </>
    );
    await show(page, 0, playing(songs[0].uri));
    expect(box.querySelector('[data-row="0"] [aria-label="maya play it"]')).not.toBeNull();
    expect(await since(() => show(page, 0, playing(songs[1].uri)))).toEqual([]);
    expect(box.querySelector('[data-row="0"] [aria-label="maya play it"]')).toBeNull();
    expect(box.querySelector('[data-row="1"] [aria-label="maya play it"]')).not.toBeNull();
  });
});

describe('the menu of a tile', () => {
  const openMenu = (name: string) =>
    act(async () => {
      const tile = [...box.querySelectorAll('button')].find((el) => el.textContent?.includes(name))!;
      tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });

  it('opens in the library without drawing the tiles again', async () => {
    await show(<LibraryPage view="library" />);
    expect(drawn.get('list one')).toBeGreaterThan(0);
    drawn.clear();
    await openMenu('two');
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect([...drawn.keys()]).toEqual([]);
  });

  it('opens next to a tile of its own without drawing it again', async () => {
    await show(<Tile uri="spotify:album:x" kind="album" name="Kid A" imageUrl="own tile" />);
    drawn.clear();
    await openMenu('Kid A');
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect([...drawn.keys()]).toEqual([]);
  });
});
