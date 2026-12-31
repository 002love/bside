// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShowPage } from '@/components/library/Podcasts';
import { SearchPage } from '@/components/library/SearchPage';
import { AlbumPage } from '@/components/library/AlbumPage';
import { ArtistPage } from '@/components/library/ArtistPage';
import { clearGlimpses, noteGlimpse } from '@/components/library/glimpse';
import { playlistCount } from '@/components/library/LibraryItems';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { SaveButton } from '@/components/library/edit/SaveButton';
import { PlaylistPage } from '@/components/library/PlaylistPage';
import { hideNotice } from '@/components/library/edit/notice';
import { clearSongOrders, unsavedOrder } from '@/lib/songOrders';
import { play as startPlayback } from '@/lib/playerApi';
import { RadioPage } from '@/components/library/RadioPage';
import { SongList } from '@/components/library/SongList';
import { StageContext } from '@/components/library/stage';
import { testSong } from '@/components/library/testSongs';
import { useReleases } from '@/components/library/useReleases';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import type { TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { TooltipProvider } from '@/components/ui/tooltip';
import { clearResourceCache } from '@/lib/resourceCache';
import { clearSavedSongs } from '@/lib/savedSongs';
import type { AvatarMap } from '@/types/api';
import {
  LIKED_SONGS_URI,
  type AlbumCard,
  type AlbumDetails,
  type ArtistDetails,
  type PlaylistDetails,
  type Song,
} from '@/types/library';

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

const askRename = vi.hoisted(() => vi.fn());
vi.mock('@/components/library/edit/playlistActions', () => ({
  usePlaylistActions: () => () => [
    { type: 'item', id: 'rename', label: 'Rename', onSelect: askRename },
  ],
}));

/** What the menu of a song was opened with last. */
const menu = vi.hoisted(() => ({ target: null as TrackContextMenuTarget | null }));
vi.mock('@/components/ui/ContextMenu', async (load) => {
  const real = await load<typeof import('@/components/ui/ContextMenu')>();
  return {
    ...real,
    useTrackContextMenu: () => {
      const own = real.useTrackContextMenu();
      const openTrackMenu: typeof own.openTrackMenu = (event, target) => {
        menu.target = target;
        own.openTrackMenu(event, target);
      };
      return { ...own, openTrackMenu };
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ALBUM = 'spotify:album:here';
const open = vi.fn();
const showRebuilt = vi.fn();
let refreshTick = 0;
let avatarMap: AvatarMap = {};
let root: Root;
let box: HTMLDivElement;

const show = (page: ReactNode) =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <LibraryProvider
          nav={{ selfUri: 'spotify:user:me', refreshTick, open, showRebuilt }}
          people={{ liveFriends: [], friends: [], avatarMap }}
        >
          {page}
        </LibraryProvider>
      </TooltipProvider>,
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
  clearSavedSongs();
  clearGlimpses();
  refreshTick = 0;
  avatarMap = {};
  Object.assign(player, { track: null, context: null, isPlaying: false, isPaused: false });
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

describe('ShowPage', () => {
  it('plays from the show, displays progress and rolls back a refused save', async () => {
    const uri = 'spotify:show:Talk';
    const episode = {
      uri: 'spotify:episode:Hello', name: 'Hello', playable: true, duration_ms: 120000,
      resume_ms: 60000, release_date: '2024-01-02', is_saved: false,
    };
    const changes: unknown[] = [];
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path === '/api/library/keep') {
        changes.push(JSON.parse(String(init?.body)));
        return Response.json({ code: 'not_allowed' }, { status: 403 });
      }
      if (path === '/api/library') return Response.json({ entries: [], pins: [] });
      return Response.json({
        shows: [{ uri, name: 'Talk', publisher: 'Sam', is_saved: true }],
        episodes: [episode, { ...episode, uri: 'spotify:episode:Bye', name: 'Bye', played: true, resume_ms: 0 }],
        next_offset: null,
      });
    });
    await show(<ShowPage uri={uri} />);
    expect(button('Unfollow')).toBeTruthy();
    expect(box.textContent).toContain('1 min left');
    expect(box.textContent).toContain('Played');
    await fire(button('Play Hello'), 'click');
    expect(player.play).toHaveBeenCalledWith({ context_uri: uri, track_uri: episode.uri, position_ms: 60000 });
    await fire(button('Save to Your episodes'), 'click');
    expect(changes).toEqual([{ uri: episode.uri, kept: true }]);
    expect(button('Save to Your episodes', box.querySelector('article')!)).toBeTruthy();
    hideNotice();
  });
});

describe('SearchPage', () => {
  it('renders podcasts from unified All search without firing a separate podcast request until the Podcasts tab is opened', async () => {
    const requested: string[] = [];
    const showItem = {
      uri: 'spotify:show:abc',
      name: 'Song Exploder',
      publisher: 'Hrishikesh',
      description: '',
      image_url: null,
      is_saved: false,
    };
    const episodeItem = {
      uri: 'spotify:episode:xyz',
      name: 'Episode One',
      show: { uri: 'spotify:show:abc', name: 'Song Exploder' },
      description: '',
      image_url: null,
      release_date: '2024-03-15',
      duration_ms: 120000,
      resume_ms: 0,
      played: false,
      playable: true,
      is_saved: false,
    };
    vi.stubGlobal('fetch', async (path: string) => {
      requested.push(path);
      if (path.startsWith('/api/library/podcasts')) {
        return Response.json({ shows: [showItem], episodes: [episodeItem], next_offset: null });
      }
      return Response.json({
        top: null,
        songs: { items: [], offset: 0, total: 0 },
        artists: { items: [], offset: 0, total: 0 },
        albums: { items: [], offset: 0, total: 0 },
        playlists: { items: [], offset: 0, total: 0 },
        podcasts: { shows: [showItem], episodes: [episodeItem], next_offset: null },
      });
    });

    await show(<SearchPage text="exploder" />);
    expect(box.textContent).toContain('Song Exploder');
    expect(box.textContent).toContain('Episode One');
    expect(requested.every((url) => url.startsWith('/api/search?'))).toBe(true);

    const podcastsTab = [...box.querySelectorAll<HTMLButtonElement>('button')].find(
      (el) => el.textContent === 'Podcasts',
    )!;
    await fire(podcastsTab, 'click');
    expect(requested.some((url) => url.startsWith('/api/library/podcasts?list=search'))).toBe(true);
  });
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

  it('pauses and resumes the current song from another list without replacing its queue', async () => {
    Object.assign(player, {
      track: { uri: 'spotify:track:1' },
      context: { uri: 'spotify:playlist:other' },
      isPlaying: true,
      isPaused: false,
    });
    await list([testSong('1'), testSong('2')]);
    await fire(button('Pause Song 1'), 'click');
    expect(player.togglePlay).toHaveBeenCalledTimes(1);
    expect(player.play).not.toHaveBeenCalled();

    Object.assign(player, { isPlaying: false, isPaused: true });
    await list([testSong('1'), testSong('2')]);
    await fire(button('Play Song 1'), 'click');
    expect(player.togglePlay).toHaveBeenCalledTimes(2);
    expect(player.play).not.toHaveBeenCalled();

    await fire(button('Play Song 2'), 'click');
    expect(player.play).toHaveBeenCalledExactlyOnceWith({
      context_uri: ALBUM,
      skip_to_uri: 'spotify:track:2',
    });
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
      'Go to radio',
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

  it('shows play counts only in ranked and album lists that have them', async () => {
    const withPlays = [testSong('1', { spotify_plays: 1_026_996_905 }), testSong('2')];

    await show(<SongList songs={withPlays} contextUri="spotify:artist:a" layout="short" />);
    expect(rows()[0].textContent).toContain('1,026,996,905');

    await show(<SongList songs={withPlays} contextUri={ALBUM} layout="album" />);
    expect(box.textContent).toContain('Plays');
    expect(rows()[0].textContent).toContain('1,026,996,905');

    await show(<SongList songs={[testSong('1')]} contextUri={ALBUM} layout="album" />);
    expect(box.textContent).not.toContain('Plays');

    await show(<SongList songs={withPlays} contextUri="spotify:playlist:p" layout="playlist" />);
    expect(box.textContent).not.toContain('1,026,996,905');

    await show(<SongList songs={withPlays} contextUri={null} layout="short" hasArtists />);
    expect(box.textContent).not.toContain('1,026,996,905');
  });
});

describe('a SongList that can be changed', () => {
  const onMove = vi.fn();
  const onRemove = vi.fn();
  const songs = ['a', 'b', 'c', 'd'].map((id) => testSong(id));
  const list = (shown: (Song | null)[] = songs) =>
    show(
      <SongList
        songs={shown}
        contextUri="spotify:playlist:p"
        layout="playlist"
        onMove={onMove}
        onRemove={onRemove}
      />,
    );
  /** Rows are 56 pixels high, and the list begins at the top of the window. */
  const pointer = (target: EventTarget, type: string, y: number, more: PointerEventInit = {}) =>
    act(async () => {
      const init = { bubbles: true, clientX: 50, clientY: y, buttons: 1, pointerId: 1, ...more };
      target.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', ...init }));
    });
  const isDragging = () => box.querySelector('.cursor-grabbing') !== null;

  beforeEach(() => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = () => false;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 800, 900),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    const { prototype } = HTMLElement as { prototype: Partial<HTMLElement> };
    delete prototype.setPointerCapture;
    delete prototype.hasPointerCapture;
    delete prototype.scrollIntoView;
  });

  it('puts a row where it is let go of', async () => {
    await list();
    await pointer(rows()[0], 'pointerdown', 20);
    await pointer(window, 'pointermove', 22);
    expect(isDragging()).toBe(false);
    await pointer(window, 'pointermove', 60);
    expect(isDragging()).toBe(true);
    await pointer(window, 'pointerup', 56 * 2 + 5, { buttons: 0 });
    expect(isDragging()).toBe(false);
    expect(onMove.mock.calls).toEqual([['a', 'c', false]]);
  });

  it('moves nothing on Escape, or where the next song is not loaded', async () => {
    await list([...songs, null, null]);
    await pointer(rows()[0], 'pointerdown', 20);
    await pointer(window, 'pointermove', 150);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(isDragging()).toBe(false);
    await pointer(window, 'pointerup', 150, { buttons: 0 });
    await pointer(rows()[0], 'pointerdown', 20);
    await pointer(window, 'pointermove', 150);
    await pointer(window, 'pointerup', 56 * 5, { buttons: 0 });
    expect(onMove).not.toHaveBeenCalled();
  });

  it('leaves links and fingers alone', async () => {
    await list();
    await pointer(rows()[0].querySelector('a')!, 'pointerdown', 20);
    await pointer(window, 'pointermove', 150);
    expect(isDragging()).toBe(false);
    await pointer(rows()[0], 'pointerdown', 20, { pointerType: 'touch' });
    await pointer(window, 'pointermove', 150);
    expect(isDragging()).toBe(false);
  });

  it('moves the row with the focus with Alt and an arrow, and says where it is', async () => {
    await list();
    const dots = button('More about Song b');
    dots.focus();
    const key = (name: string, altKey = true) =>
      act(async () => {
        const init = { key: name, altKey, bubbles: true, cancelable: true };
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', init));
      });
    await key('ArrowDown', false);
    expect(onMove).not.toHaveBeenCalled();
    await key('ArrowDown');
    expect(box.querySelector('[role="status"]')?.textContent).toBe('Song b, now 3 of 4');
    dots.focus();
    await key('ArrowUp');
    expect(onMove.mock.calls).toEqual([
      ['b', 'd', true],
      ['b', 'a', true],
    ]);
    button('More about Song a').focus();
    await key('ArrowUp');
    expect(onMove).toHaveBeenCalledTimes(2);
  });

  it('has a menu for a song that is gone, but nothing that plays it', async () => {
    const gone = testSong('a', { name: '', playable: false });
    await list([gone, songs[1]]);
    expect(rows()[0].querySelectorAll('button')).toHaveLength(1);
    await fire(button('More about This song is gone'), 'click', { detail: 1 });
    expect(menu.target?.trackUri).toBeNull();
    menu.target?.onRemoveFromPlaylist?.();
    expect(onRemove.mock.calls).toEqual([[gone]]);
    await fire(rows()[1], 'contextmenu');
    expect(menu.target).toMatchObject({ trackUri: 'spotify:track:b', isSaved: false });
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
      'Go to radio',
      'Go to a',
      'Go to b',
      'Go to c',
    ]);
  });

  it('works without a library around it', async () => {
    await act(async () => root.render(<Anywhere />));
    await fire(box.querySelector('button')!, 'contextmenu');
    expect(menuLabels()).toEqual(expect.arrayContaining(['Play', 'Add to queue']));
    expect(menuLabels().filter((label) => label?.startsWith('Go to'))).toEqual([]);
  });
});

describe('RadioPage', () => {
  it('opens the station without interrupting playback, shows album and artist details, and plays a song', async () => {
    const uri = 'spotify:station:track:1';
    await show(<SongList songs={[testSong('1')]} contextUri={null} layout="short" />);
    await fire(rows()[0], 'contextmenu');
    const radio = [...document.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent === 'Go to radio',
    )!;
    await fire(radio, 'click');
    expect(open).toHaveBeenCalledWith(uri);
    vi.stubGlobal('fetch', async () =>
      Response.json({
        name: 'Song 1 Radio',
        image_url: null,
        songs: [
          testSong('2', {
            artists: [{ uri: 'spotify:artist:a', name: 'Daft Punk' }],
            album: { uri: 'spotify:album:disc', name: 'Discovery' },
          }),
        ],
      }),
    );
    await show(<RadioPage uri={uri} />);
    expect(box.querySelector('h1')?.textContent).toBe('Song 1 Radio');
    expect(box.querySelector('header p')?.textContent).toBe(
      'Based on this song · 1 song, 4 min. With Daft Punk.',
    );
    expect(box.textContent).toContain('Album');
    expect(rows()[0].textContent).toContain('Discovery');
    expect(player.play).not.toHaveBeenCalled();
    await fire(rows()[0], 'dblclick');
    expect(player.play).toHaveBeenCalledExactlyOnceWith({
      context_uri: uri,
      skip_to_uri: 'spotify:track:2',
    });
  });

  it('saves the radio station to the library as a playlist and opens it on a second click', async () => {
    const uri = 'spotify:station:track:save1';
    const createdUri = 'spotify:playlist:savedradio1';
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = String(url).split('?')[0];
        if (init?.method === 'POST') {
          calls.push({ url: path, body: JSON.parse(String(init.body)) });
        }
        if (path === '/api/radio') {
          return Response.json({
            name: 'Night Drive Radio',
            image_url: null,
            songs: [testSong('2'), testSong('3')],
          });
        }
        if (path === '/api/playlist/create') {
          return Response.json({
            playlist: {
              uri: createdUri,
              name: 'Night Drive Radio',
              image_url: null,
              owner: null,
              total_songs: 0,
              is_own: true,
              can_edit: true,
              added_at_ms: null,
            },
            library: null,
          });
        }
        if (path === '/api/playlist/songs/add') {
          return Response.json({ added: 2, total_songs: 2 });
        }
        return Response.json({});
      }),
    );

    await show(<RadioPage uri={uri} />);
    const saveButton = box.querySelector<HTMLButtonElement>(
      'button[aria-label="Save to your library"]',
    )!;
    expect(saveButton).not.toBeNull();
    await fire(saveButton, 'click');
    await act(async () => {});

    expect(calls).toEqual([
      { url: '/api/playlist/create', body: { name: 'Night Drive Radio', folder: null } },
      {
        url: '/api/playlist/songs/add',
        body: { uri: createdUri, songs: ['spotify:track:2', 'spotify:track:3'] },
      },
    ]);
    const openSaved = box.querySelector<HTMLButtonElement>(
      'button[aria-label="Open saved playlist in library"]',
    )!;
    expect(openSaved).not.toBeNull();
    await fire(openSaved, 'click');
    expect(open).toHaveBeenCalledWith(createdUri);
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
    is_mixed: null,
    people: { friends: [], own: null },
  };

  const song = testSong('1', { is_saved: true });
  const playerButton = <SaveButton song={{ uri: song.uri, name: 'Playing' }} />;
  const likedPage = (
    <>
      {playerButton}
      <PlaylistPage uri={LIKED_SONGS_URI} />
    </>
  );
  function likedAnswers(
    lookup: (init?: RequestInit) => Response | Promise<Response>,
    songs = () => [song],
  ) {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/library/liked')) return lookup(init);
      if (url.startsWith('/api/playlist/songs')) {
        const items = songs();
        return Response.json({ items, offset: 0, total: items.length });
      }
      return Response.json({ ...details, uri: LIKED_SONGS_URI });
    });
  }

  it('uses Liked Songs for the row, player and menu even when the last lookup missed the song', async () => {
    vi.useFakeTimers();
    likedAnswers(() => Response.json({ saved: [] }));
    await show(playerButton);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(button('Save Playing to Liked Songs')).toBeDefined();

    await show(likedPage);
    expect(button('Choose playlists for Playing')).toBeDefined();
    expect(button('Choose playlists for Song 1')).toBeDefined();
    await act(async () => vi.advanceTimersByTimeAsync(61_000));
    await fire(rows()[0], 'contextmenu');
    expect(menuLabels()).toContain('Remove from Liked Songs');
    expect(menuLabels()).not.toContain('Save to Liked Songs');
    expect(button('Choose playlists for Playing')).toBeDefined();
  });

  it('ignores a late lookup while Liked Songs is open and resumes checking after leaving', async () => {
    vi.useFakeTimers();
    let reply!: (answer: Response) => void;
    likedAnswers(() => new Promise<Response>((done) => (reply = done)));
    await show(playerButton);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    await show(likedPage);
    await act(async () => reply(Response.json({ saved: [] })));
    expect(button('Choose playlists for Playing')).toBeDefined();

    await show(playerButton);
    await act(async () => vi.advanceTimersByTimeAsync(61_000));
    await act(async () => reply(Response.json({ saved: [] })));
    expect(button('Save Playing to Liked Songs')).toBeDefined();
  });

  it('lets the user remove a playing song while the old Liked Songs page is still visible', async () => {
    let items = [song];
    let finish!: () => void;
    const sent: unknown[] = [];
    likedAnswers(
      async (init) => {
        if (init?.method === 'POST') {
          sent.push(JSON.parse(String(init.body)));
          await new Promise<void>((done) => (finish = done));
          items = [];
        }
        return Response.json({ saved: [] });
      },
      () => items,
    );
    await show(likedPage);
    await fire(rows()[0], 'contextmenu');
    const remove = [...document.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent === 'Remove from Liked Songs',
    )!;
    await fire(remove, 'click');
    expect(sent).toEqual([{ uris: [song.uri], saved: false }]);
    refreshTick += 1;
    await show(likedPage);
    expect(button('Save Playing to Liked Songs')).toBeDefined();
    await act(async () => finish());
    expect(rows()).toHaveLength(0);
    expect(button('Save Playing to Liked Songs')).toBeDefined();

    // The song is saved again in Spotify.
    items = [song];
    refreshTick += 1;
    await show(likedPage);
    expect(button('Choose playlists for Playing')).toBeDefined();
  });

  it('can mix a playlist only where Spotify allows it', async () => {
    let is_mixed: boolean | null = null;
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/playlist/mix') {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        is_mixed = body.mixed;
        return Response.json({ ok: true });
      }
      if (url.startsWith('/api/playlist/songs')) {
        return Response.json({ items: [song], offset: 0, total: 1 });
      }
      return Response.json({ ...details, is_mixed });
    });
    const mix = () => [...box.querySelectorAll('button')].find((el) => el.textContent === 'Mix');
    await show(<PlaylistPage uri={uri} />);
    expect(rows()).toHaveLength(1);
    expect(mix()).toBeUndefined();

    is_mixed = false;
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(mix()?.getAttribute('aria-pressed')).toBe('false');
    await fire(mix()!, 'click');
    expect(mix()?.getAttribute('aria-pressed')).toBe('true');
    await fire(mix()!, 'click');
    expect(mix()?.getAttribute('aria-pressed')).toBe('false');
    expect(sent).toEqual([true, false].map((mixed) => ({ uri, mixed })));
  });

  describe('in a smart order', () => {
    const byPlace = { a: ['100', '8A'], far: ['135', '2B'], b: ['101', '9A'], near: ['134', '3B'] };
    const tuned = (id: string) => {
      const [bpm, camelot] = byPlace[id as keyof typeof byPlace] ?? ['', ''];
      return testSong(id, {
        artists: [{ uri: `spotify:artist:${id}`, name: id }],
        bpm: Number(bpm) || undefined,
        key: camelot ? { name: camelot, camelot, color: '#fff' } : undefined,
      });
    };
    let there: string[];
    let is_mixed: boolean | null;
    let can_edit: boolean;
    let isRefused: boolean;
    let sent: unknown[];

    beforeEach(() => {
      clearSongOrders();
      hideNotice();
      there = ['a', 'far', 'b', 'near'];
      is_mixed = true;
      can_edit = true;
      isRefused = false;
      sent = [];
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          sent.push([url, body.row_ids?.join(' ') ?? body.songs?.join(' ')]);
          if (isRefused) return Response.json({ code: 'busy' }, { status: 503 });
          if (body.row_ids) {
            if (body.expected?.join(' ') !== there.join(' ')) {
              return Response.json({ code: 'invalid_input' }, { status: 400 });
            }
            there = body.row_ids;
          }
          return Response.json({ ok: true });
        }
        if (url.startsWith('/api/playlist/songs')) {
          return Response.json({ items: there.map(tuned), offset: 0, total: there.length });
        }
        return Response.json({ ...details, is_mixed, can_edit, is_own: can_edit });
      });
    });
    const shown = () => {
      const names = rows().map((row) => row.innerHTML.match(/(?:Play|Pause) Song (\w+)/)?.[1]);
      return names.join(' ');
    };
    const words = (label: string) =>
      [...box.querySelectorAll('button')].find((el) => el.textContent === label);
    const press = async (label: string) => {
      await fire(words(label)!, 'click');
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    };
    const visit = async () => {
      refreshTick += 1;
      await show(<PlaylistPage uri={uri} />);
    };
    const uris = (ids: string) => ids.split(' ').map((id) => `spotify:track:${id}`);

    it('shows and plays it without a change of the playlist', async () => {
      await visit();
      expect(shown()).toBe('a far b near');
      await press('Smart reorder');
      expect(shown()).toBe('a b near far');
      expect(words('Smart reorder')).toBeUndefined();
      expect(unsavedOrder(uri)).toEqual(uris('a b near far'));
      // It is still there on the next visit, and without Mix.
      await show(null);
      is_mixed = false;
      await visit();
      expect(shown()).toBe('a b near far');

      await press('Undo');
      expect(shown()).toBe('a far b near');
      expect(words('Smart reorder')).toBeUndefined();
      expect(sent).toEqual([]);
      expect(unsavedOrder(uri)).toBeNull();
    });

    it('saves it, and gives the old order back', async () => {
      await visit();
      await press('Smart reorder');
      await press('Save order');
      expect(there.join(' ')).toBe('a b near far');
      expect(shown()).toBe('a b near far');
      expect(words('Save order')).toBeUndefined();
      await press('Undo reorder');
      expect(there.join(' ')).toBe('a far b near');
      expect(shown()).toBe('a far b near');
      expect(words('Smart reorder')).toBeDefined();
      const url = '/api/playlist/songs/arrange';
      expect(sent).toEqual([[url, 'a b near far'], [url, 'a far b near']]);
    });

    it('has nothing to undo after the playlist was changed elsewhere', async () => {
      await visit();
      await press('Smart reorder');
      await press('Save order');
      there = ['near', 'a', 'b', 'far'];
      await visit();
      expect(shown()).toBe('near a b far');
      expect(words('Undo reorder')).toBeUndefined();
      expect(words('Smart reorder')).toBeDefined();
    });

    it('does not save over a remote edit or restore an order older than the edit', async () => {
      await visit();
      await press('Smart reorder');
      there = ['near', 'a', 'b', 'far', 'new'];
      await press('Save order');
      expect(there.join(' ')).toBe('near a b far new');
      await visit();
      await press('Save order');
      expect(there.join(' ')).toBe('a b near far new');
      await press('Undo reorder');
      expect(there.join(' ')).toBe('near a b far new');
    });

    it('keeps a remote reorder made after saving even before the next refresh', async () => {
      await visit();
      await press('Smart reorder');
      await press('Save order');
      there = ['near', 'a', 'b', 'far'];
      await press('Undo reorder');
      expect(there.join(' ')).toBe('near a b far');
    });

    it('stays unsaved if Spotify refuses it', async () => {
      await visit();
      await press('Smart reorder');
      isRefused = true;
      await press('Save order');
      expect(shown()).toBe('a b near far');
      expect(words('Save order')).toBeDefined();
      isRefused = false;
      await press('Save order');
      isRefused = true;
      await press('Undo reorder');
      expect(shown()).toBe('a b near far');
      expect(words('Undo reorder')).toBeDefined();
    });

    it('can undo a save even when only the reply was lost', async () => {
      await visit();
      await press('Smart reorder');
      isRefused = true;
      await press('Save order');
      expect(words('Save order')).toBeDefined();
      // The next read confirms the change was made despite the error.
      isRefused = false;
      there = ['a', 'b', 'near', 'far'];
      await visit();
      expect(words('Undo reorder')).toBeDefined();
      expect(unsavedOrder(uri)).toBeNull();
      await press('Undo reorder');
      expect(there.join(' ')).toBe('a far b near');
      expect(shown()).toBe('a far b near');
    });

    it('remembers a lost save reply when the preview is dismissed before the next read', async () => {
      await visit();
      await press('Smart reorder');
      isRefused = true;
      await press('Save order');
      await press('Undo');
      expect(shown()).toBe('a far b near');
      expect(unsavedOrder(uri)).toBeNull();
      isRefused = false;
      there = ['a', 'b', 'near', 'far'];
      await visit();
      expect(words('Undo reorder')).toBeDefined();
      await press('Undo reorder');
      expect(there.join(' ')).toBe('a far b near');
    });

    it('lets the player follow while the playlist is on', async () => {
      Object.assign(player, { context: { uri }, track: { uri: 'spotify:track:far' } });
      const { fetch } = globalThis;
      const keepShuffle: boolean[] = [];
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        if (url === '/api/player/order') keepShuffle.push(JSON.parse(String(init?.body)).keeps_shuffle);
        return fetch(url, init);
      });
      await visit();
      await press('Smart reorder');
      // Somebody took a song out and put another one in.
      there = ['a', 'far', 'near', 'new'];
      await visit();
      expect(shown()).toBe('a near far new');
      expect(keepShuffle).toEqual([false, true]);
      await press('Undo');
      const url = '/api/player/order';
      expect(sent).toEqual([
        [url, uris('a b near far').join(' ')],
        [url, uris('a near far new').join(' ')],
        // As the playlist is, whether or not all of it is here.
        [url, undefined],
      ]);
    });

    it('sends Undo after a pending play even while another playlist is still shown', async () => {
      await visit();
      await press('Smart reorder');
      let finish = () => {};
      const { fetch } = globalThis;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url === '/api/player/play') {
          expect(JSON.parse(String(init?.body)).order).toEqual(uris('a b near far'));
          await new Promise<void>((resolve) => (finish = resolve));
        }
        return fetch(url, init);
      });
      const starting = startPlayback({ context_uri: uri });
      await press('Undo');
      expect(sent).toEqual([]);
      finish();
      await starting;
      await act(async () => {});
      expect(sent).toEqual([['/api/player/play', undefined], ['/api/player/order', undefined]]);
    });

    it('takes no second click of a double click for another button', async () => {
      await visit();
      await press('Smart reorder');
      await fire(words('Save order')!, 'click', { detail: 2 });
      expect(sent).toEqual([]);
      expect(words('Save order')).toBeDefined();
    });

    it('keeps the focus next to the buttons, but on none that does something else', async () => {
      await visit();
      words('Smart reorder')!.focus();
      await press('Smart reorder');
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Smart order');
    });

    it('plays in it while it is being saved, and saves it once', async () => {
      await visit();
      await press('Smart reorder');
      let answer = () => {};
      const { fetch } = globalThis;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') await new Promise<void>((resolve) => (answer = resolve));
        return fetch(url, init);
      });
      await press('Save order');
      expect(words('Save order')?.getAttribute('aria-disabled')).toBe('true');
      expect(unsavedOrder(uri)).toEqual(uris('a b near far'));
      await press('Save order');
      await press('Undo');
      await act(async () => answer());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
      expect(unsavedOrder(uri)).toBeNull();
      expect(sent).toHaveLength(1);
      expect(words('Undo reorder')).toBeDefined();
    });

    it('can cope with a song that has no place of its own yet', async () => {
      Object.assign(player, { context: { uri }, track: { uri: 'spotify:track:far' } });
      await visit();
      await press('Smart reorder');
      const { fetch } = globalThis;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const answer = await fetch(url, init);
        if (!url.startsWith('/api/playlist/songs?')) return answer;
        const list = await answer.json();
        return Response.json({
          ...list,
          items: [...list.items, { ...tuned('new'), row_id: null }],
          total: list.total + 1,
        });
      });
      there = ['a', 'b'];
      await visit();
      expect(shown()).toBe('a b new');
      expect(sent).toHaveLength(2);
    });

    it('is not offered where the playlist is not mixed', async () => {
      is_mixed = false;
      await visit();
      expect(rows()).toHaveLength(4);
      expect(words('Smart reorder')).toBeUndefined();

      can_edit = false;
      is_mixed = null;
      await visit();
      expect(words('Smart reorder')).toBeUndefined();
    });

    it('lets you listen in smart order on a mixed playlist you cannot edit, without Save order', async () => {
      can_edit = false;
      Object.assign(player, { context: { uri }, track: { uri: 'spotify:track:far' } });
      await visit();
      expect(words('Smart reorder')).toBeDefined();

      await press('Smart reorder');
      expect(shown()).toBe('a b near far');
      expect(words('Save order')).toBeUndefined();
      expect(words('Undo')).toBeDefined();
      expect(unsavedOrder(uri)).toEqual(uris('a b near far'));

      await press('Undo');
      expect(shown()).toBe('a far b near');
      expect(words('Smart reorder')).toBeDefined();
      expect(unsavedOrder(uri)).toBeNull();
      expect(sent).toEqual([
        ['/api/player/order', uris('a b near far').join(' ')],
        ['/api/player/order', undefined],
      ]);
    });

    it('keeps a smart order preview even when songs have no row_id', async () => {
      can_edit = false;
      const { fetch } = globalThis;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const answer = await fetch(url, init);
        if (!url.startsWith('/api/playlist/songs?')) return answer;
        const list = await answer.json();
        return Response.json({
          ...list,
          items: list.items.map((item: Song) => ({ ...item, row_id: null })),
        });
      });
      await visit();
      await press('Smart reorder');
      expect(shown()).toBe('a b near far');
      expect(words('Save order')).toBeUndefined();
      // Stays in the smart order across a refresh.
      await visit();
      expect(shown()).toBe('a b near far');
      await press('Undo');
      expect(shown()).toBe('a far b near');
    });

    it('hides Undo reorder if edit access is lost after saving', async () => {
      await visit();
      await press('Smart reorder');
      await press('Save order');
      expect(words('Undo reorder')).toBeDefined();
      can_edit = false;
      await visit();
      expect(words('Undo reorder')).toBeUndefined();
    });

    it('says so if there is nothing to make better', async () => {
      there = ['a', 'b', 'near', 'far'];
      await visit();
      await press('Smart reorder');
      expect(words('Smart reorder')).toBeDefined();
      expect(words('Save order')).toBeUndefined();
    });
  });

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

  it('does not go on showing a playlist that was deleted elsewhere', async () => {
    let isThere = true;
    const orGone = (body: unknown) =>
      isThere ? { body } : { status: 404, body: { code: 'not_found' } };
    answers({
      '/api/playlist': () => orGone(details),
      '/api/playlist/songs': () => orGone({ items: [testSong('1')], offset: 0, total: 1 }),
      '/api/contexts': () => ({ body: [] }),
    });
    await show(<PlaylistPage uri={uri} />);
    expect(rows()).toHaveLength(1);
    isThere = false;
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(rows()).toHaveLength(0);
    expect(box.textContent).toContain('Spotify has no such playlist.');
  });

  it('waits for a slow answer instead of asking again and again', async () => {
    const asked = vi.fn();
    let reply: (answer: Response) => void = () => {};
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (!path.startsWith('/api/playlist?')) return Promise.resolve(Response.json({}));
      asked(init?.signal);
      return new Promise<Response>((resolve) => (reply = resolve));
    });
    await show(<PlaylistPage uri={uri} />);
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0][0].aborted).toBe(false);
    await act(async () => reply(Response.json(details)));
    expect(box.querySelector('h1')?.textContent).toBe('3am drive');
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(asked).toHaveBeenCalledTimes(2);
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
    expect(box.textContent).toContain('Nothing here yet. Press the plus next to a song');
  });

  it('has its songs next to the record on a stage, and below it who plays them', async () => {
    const items = [{ ...testSong('1'), listeners: ['spotify:user:kiki'] }];
    answers({
      '/api/playlist': () => ({ body: details }),
      '/api/playlist/songs': () => ({ body: { items, offset: 0, total: 1 } }),
    });
    avatarMap = {
      'spotify:user:kiki': { user_uri: 'spotify:user:kiki', name: 'kiki', imageUrl: null },
    };
    await show(<PlaylistPage uri={uri} />);
    expect(box.textContent).not.toContain('songs from here');
    await show(
      <StageContext value={true}>
        <PlaylistPage uri={uri} />
      </StageContext>,
    );
    const beside = box.querySelector('h1')!.parentElement!;
    expect(beside.contains(rows()[0])).toBe(true);
    expect(beside.previousElementSibling?.textContent).toContain('kiki plays songs from here');
  });

  it('can be changed only by those who may, and not in another order', async () => {
    let shown = details;
    const items = [testSong('1'), testSong('2')];
    answers({
      '/api/playlist': () => ({ body: shown }),
      '/api/playlist/songs': () => ({ body: { items, offset: 0, total: items.length } }),
    });
    await show(<PlaylistPage uri={uri} />);
    expect(rows()[0].getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown');
    await fire(button('More about 3am drive'), 'click');
    const rename = [...document.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent === 'Rename',
    )!;
    await fire(rename, 'click');
    expect(askRename).toHaveBeenCalledOnce();

    shown = { ...details, can_edit: false, is_own: false };
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(rows()[0].getAttribute('aria-keyshortcuts')).toBeNull();
    await fire(rows()[0], 'contextmenu');
    expect(menu.target?.onRemoveFromPlaylist).toBeUndefined();
  });

  it('finds songs in the whole playlist, and has them all again afterwards', async () => {
    const all = Array.from({ length: 250 }, (_, index) => testSong(`${index + 1}`));
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.startsWith('/api/playlist/songs')) return Response.json({ ...details, total_songs: 250 });
      const offset = Number(new URL(url, 'http://bside').searchParams.get('offset') ?? 0);
      return Response.json({ items: all.slice(offset, offset + 200), offset, total: all.length });
    });
    await show(<PlaylistPage uri={uri} />);
    await act(() => vi.waitFor(() =>
      expect(box.querySelector('header p')?.textContent).toContain('250 songs, 15 h 4 min'),
    ));
    expect(playlistCount(uri, 250)).toBe('250 songs · 15 h 4 min');
    expect(playlistCount(uri, 249)).toBe('249 songs');
    const find = async (text: string) => {
      const input = box.querySelector<HTMLInputElement>('input[aria-label="Find in 3am drive"]')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setter.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    const names = () => rows().map((row) => row.textContent!.match(/Song \d+/)![0]);

    await fire(button('Find in 3am drive'), 'click');
    expect(document.activeElement?.tagName).toBe('INPUT');
    await find('song 242');
    await act(() => vi.waitFor(() => expect(names()).toEqual(['Song 242'])));
    expect(rows()[0].getAttribute('aria-keyshortcuts')).toBeNull();
    const said = () => box.querySelector('[role="status"]')?.textContent;
    expect(said()).toBe('1 song');
    await fire(button('Play Song 242'), 'click');
    expect(player.play).toHaveBeenCalledWith(
      expect.objectContaining({ context_uri: uri, skip_to_uri: 'spotify:track:242' }),
    );
    await find('nowhere');
    expect(rows()).toHaveLength(0);
    expect(said()).toBe('No song here is called like that.');

    await fire(button('Show all songs'), 'click');
    expect(said()).toBe('');
    expect(names()[0]).toBe('Song 1');
    expect(document.activeElement).toBe(button('Find in 3am drive'));
  });

  it('shows tempo and key only when Mix is on and they are known', async () => {
    let items = [testSong('1')];
    let is_mixed: boolean | null = false;
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(
        url.startsWith('/api/playlist/songs')
          ? { items, offset: 0, total: items.length }
          : { ...details, is_mixed },
      ),
    );
    await show(<PlaylistPage uri={uri} />);
    expect(box.textContent).not.toContain('BPM');

    items = [
      testSong('1', { bpm: 124, key: { name: 'C♯m', camelot: '12A', color: '#56eff2' } }),
      testSong('2'),
    ];
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(box.textContent).not.toContain('BPM');
    expect(rows()[0].textContent).not.toContain('12412A');

    is_mixed = true;
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(box.textContent).toContain('BPM');
    expect(rows()[0].textContent).toContain('12412A');
    const key = rows()[0].querySelector<HTMLElement>('[title="C♯m"]');
    expect(key).not.toBeNull();
    expect(key?.style.color).toBe('rgb(86, 239, 242)');
    expect(rows()[0].textContent).toContain('124 beats per minute, key C sharp minor');

    is_mixed = false;
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    expect(box.textContent).not.toContain('BPM');
    expect(rows()[0].textContent).not.toContain('12412A');
  });

  it('has a plus that keeps a playlist of somebody else, and none for own ones', async () => {
    let shown = details;
    let isRefused = false;
    const kept: unknown[] = [];
    answers({
      '/api/playlist': () => ({ body: shown }),
      '/api/playlist/songs': () => ({ body: { items: [testSong('1')], offset: 0, total: 1 } }),
      '/api/library': () => ({ body: { entries: [], pins: [], liked_total: 0, is_current: true } }),
      '/api/library/keep': () => {
        kept.push(shown.uri);
        if (isRefused) return { status: 403, body: { code: 'not_allowed' } };
        shown = { ...shown, is_saved: !shown.is_saved };
        return { body: { library: null } };
      },
    });
    await show(<PlaylistPage uri={uri} />);
    expect(button('Save to your library')).toBeUndefined();
    expect(button('Remove from your library')).toBeUndefined();

    shown = { ...details, can_edit: false, is_own: false, is_saved: false };
    refreshTick += 1;
    await show(<PlaylistPage uri={uri} />);
    await fire(button('Save to your library'), 'click');
    expect(button('Remove from your library')).toBeDefined();

    isRefused = true;
    await fire(button('Remove from your library'), 'click');
    expect(button('Remove from your library')).toBeDefined();
    expect(kept).toEqual([uri, uri]);
  });

  it('just says that a playlist of somebody else is empty', async () => {
    answers({
      '/api/playlist': () => ({ body: { ...details, can_edit: false, is_own: false } }),
      '/api/playlist/songs': () => ({ body: { items: [], offset: 0, total: 0 } }),
    });
    await show(<PlaylistPage uri={uri} />);
    expect(box.textContent).toContain('This playlist is empty.');
  });
});

describe('ArtistPage and AlbumPage', () => {
  const emptyPart = { items: [], offset: 0, total: 0 };
  const artist: ArtistDetails = {
    uri: 'spotify:artist:dp',
    name: 'Daft Punk',
    image_url: null,
    monthly_listeners: 28_544_257,
    is_saved: false,
    popular: [testSong('1', { name: 'One More Time', spotify_plays: 1_026_996_905 })],
    albums: emptyPart,
    singles: emptyPart,
    compilations: emptyPart,
    related: [],
    people: { friends: [], own: null },
  };
  const album: AlbumDetails = {
    uri: 'spotify:album:disc',
    name: 'Discovery',
    kind: 'album',
    artists: [{ uri: 'spotify:artist:dp', name: 'Daft Punk' }],
    cover_url: null,
    year: 2001,
    release_date: '2001-03-12',
    label: null,
    copyright: null,
    artist_image_url: null,
    songs: [testSong('1', { name: 'One More Time', spotify_plays: 1_026_996_905 })],
    total_songs: 1,
    is_saved: false,
    more_by_artist: [],
    people: { friends: [], own: null },
  };

  it('shows monthly listeners and track plays on an artist page, and skips zero or missing listeners', async () => {
    let shown = artist;
    vi.stubGlobal('fetch', async () => Response.json(shown));

    await show(<ArtistPage uri={artist.uri} />);
    expect(box.querySelector('header p')?.textContent).toBe('28,544,257 monthly listeners.');
    expect(rows()[0].textContent).toContain('1,026,996,905');

    shown = { ...artist, monthly_listeners: 0 };
    refreshTick += 1;
    await show(<ArtistPage uri={artist.uri} />);
    expect(box.querySelector('header p')?.textContent).toBe('');
  });

  it('shows the plays column on an album page', async () => {
    vi.stubGlobal('fetch', async () => Response.json(album));

    await show(<AlbumPage uri={album.uri} />);
    expect(box.textContent).toContain('Plays');
    expect(rows()[0].textContent).toContain('1,026,996,905');
  });

  it('tells the release kind and the day an album came out at its year', async () => {
    vi.stubGlobal('fetch', async () => Response.json(album));
    await show(<AlbumPage uri={album.uri} />);
    const year = box.querySelector<HTMLElement>('header p time');
    expect(year?.textContent).toBe('2001');
    expect(box.querySelector('header p')?.textContent).toBe(
      'Album · Daft Punk, 2001, 1 song, 4 min. ',
    );

    await act(async () => year!.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('March 12, 2001');
  });

  it('has nothing to add at the year of an album with no known day or month', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ ...album, release_date: '2001' }));
    await show(<AlbumPage uri={album.uri} />);
    expect(box.querySelector('header p')?.textContent).toBe(
      'Album · Daft Punk, 2001, 1 song, 4 min. ',
    );
    expect(box.querySelector('header p time')).toBeNull();
  });
});

describe('a page that was opened from a link', () => {
  const ID = '4uLU6hMCjMI75M1A2tKUQC';
  /** Answers only when it is told to. */
  const slowly = () => {
    const waiting = new Map<string, (answer: Response) => void>();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string) =>
          new Promise<Response>((resolve) => waiting.set(url.split('?')[0], resolve)),
      ),
    );
    return (path: string, body: unknown, status = 200) =>
      act(async () => waiting.get(path)!(new Response(JSON.stringify(body), { status })));
  };
  const title = () => box.querySelector('h1');
  const line = () => box.querySelector('header p')?.textContent;
  const nobody = { friends: [], own: null };

  it('has the songs of a playlist before the rest of it, and loses nothing when that comes', async () => {
    const uri = `spotify:playlist:${ID}`;
    const answer = slowly();
    noteGlimpse(uri, { name: '3am drive', imageUrl: 'https://pictures/cover' });
    await show(<PlaylistPage uri={uri} />);
    const name = title()!;
    expect(name.textContent).toBe('3am drive');
    expect(box.querySelector('header img')?.getAttribute('src')).toBe('https://pictures/cover');
    expect(line()).toBe('');

    await answer('/api/playlist/songs', { items: [testSong('1')], offset: 0, total: 1 });
    expect(rows()).toHaveLength(1);
    expect(line()).toBe('1 song, 4 min. ');
    const row = rows()[0];

    await answer('/api/playlist', {
      uri,
      name: '3am drive',
      image_url: 'https://pictures/cover',
      owner: { uri: 'spotify:user:kiki', name: 'kiki' },
      total_songs: 1,
      is_own: false,
      can_edit: false,
      is_public: true,
      is_shared: false,
      is_saved: false,
      people: nobody,
    });
    expect(line()).toBe('by kiki, 1 song, 4 min. ');
    expect(title()).toBe(name);
    expect(rows()[0]).toBe(row);
  });

  it('asks for the songs of a playlist nobody has named without waiting either', async () => {
    slowly();
    await show(<PlaylistPage uri={`spotify:playlist:${ID}`} />);
    expect(title()).toBeNull();
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url).split('?')[0]);
    expect(asked.sort()).toEqual(['/api/playlist', '/api/playlist/songs']);
  });

  it('names an album and who made it, can play it, and says nothing it does not know', async () => {
    const uri = `spotify:album:${ID}`;
    const answer = slowly();
    noteGlimpse(uri, { name: 'Discovery', artists: [{ uri: 'spotify:artist:dp', name: 'Daft Punk' }] });
    await show(<AlbumPage uri={uri} />);
    expect(title()?.textContent).toBe('Discovery');
    expect(line()).toBe('Daft Punk');
    // The plus could be a check, and what is kept is not asked for because of that.
    const labels = [...box.querySelectorAll('header button')].map((el) => el.textContent);
    expect(labels).toEqual(['Play']);
    expect(fetch).toHaveBeenCalledTimes(1);

    await answer('/api/album', {
      uri,
      name: 'Discovery',
      kind: 'album',
      artists: [{ uri: 'spotify:artist:dp', name: 'Daft Punk' }],
      cover_url: null,
      year: 2001,
      songs: [testSong('1')],
      total_songs: 1,
      is_saved: true,
      more_by_artist: [],
      people: nobody,
    });
    expect(line()).toBe('Album · Daft Punk, 2001, 1 song, 4 min. ');
    expect(rows()).toHaveLength(1);
    expect(button('Remove from your library', box)).toBeDefined();
  });

  it('goes away when there is no such artist', async () => {
    const uri = `spotify:artist:${ID}`;
    const answer = slowly();
    noteGlimpse(uri, { name: 'Nobody' });
    await show(<ArtistPage uri={uri} />);
    expect(title()?.textContent).toBe('Nobody');
    await answer('/api/artist', { error: 'gone', code: 'not_found' }, 404);
    expect(title()).toBeNull();
    expect(box.textContent).not.toContain('Nobody');
  });
});

describe('shared playlists', () => {
  it('shows collaborator links and the total number of authors in the header', async () => {
    const shared: PlaylistDetails = {
      uri: 'spotify:playlist:shared',
      name: 'Road trip',
      image_url: null,
      owner: { uri: 'spotify:user:me', name: 'robin' },
      total_songs: 1,
      is_own: true,
      can_edit: true,
      added_at_ms: null,
      description: null,
      owner_image_url: null,
      is_public: false,
      is_shared: true,
      is_saved: true,
      followers: null,
      is_mixed: true,
      collaborators: [
        { uri: 'spotify:user:me', name: 'robin', image_url: null, is_owner: true },
        { uri: 'spotify:user:kiki', name: 'kiki', image_url: null, is_owner: false },
        { uri: 'spotify:user:sam', name: 'sam', image_url: null, is_owner: false },
      ],
      collaborator_count: 5,
      people: { friends: [], own: null },
    };
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.startsWith('/api/playlist/songs')) {
        return Response.json({ items: [testSong('1')], offset: 0, total: 1 });
      }
      return Response.json(shared);
    });

    await show(<PlaylistPage uri={shared.uri} />);
    expect(box.querySelector('header p')?.textContent).toBe(
      'by you, kiki and 3 others, 1 song, 4 min. 5 people add songs.',
    );
    const links = box.querySelectorAll('header p a');
    expect(links).toHaveLength(2);
    await fire(links[1], 'click');
    expect(open).toHaveBeenCalledWith('spotify:user:kiki');
    const mix = [...box.querySelectorAll('button')].find((el) => el.textContent === 'Mix');
    expect(mix?.getAttribute('aria-pressed')).toBe('true');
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
