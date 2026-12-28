// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { MotionGlobalConfig } from 'motion/react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from './LibraryNav';
import { setLibraryOrder } from './LibraryOrder';
import { ChangeNotice } from './edit/ChangeNotice';
import { question } from './edit/dialogs';
import { hideNotice } from './edit/notice';
import { LibraryPage, LibrarySort } from './LibraryPage';
import { startAnew } from './LibraryVisit';
import { StageContext } from './stage';
import type { LibraryKey } from '@/hooks/useAppRouter';
import { clearResourceCache } from '@/lib/resourceCache';
import type { LiveFriendItem } from '@/types/api';
import { DJ_URI } from '@/types/library';

const player = vi.hoisted(() => ({
  isPlaying: true,
  isPaused: false,
  track: null,
  context: { uri: 'spotify:playlist:golden' },
  play: vi.fn(),
  togglePlay: vi.fn(),
  addToQueue: vi.fn(),
  queueAll: vi.fn(),
}));
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  useListenAlongState: () => ({ isFollowing: () => false }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SELF = 'spotify:user:me';
const playlist = (id: string) => ({
  type: 'playlist',
  uri: `spotify:playlist:${id}`,
  name: id,
  image_url: null,
  owner: null,
  total_songs: 3,
  is_own: true,
  can_edit: true,
  added_at_ms: null,
});
const folder = (id: string, entries: unknown[]) => ({ type: 'folder', id, name: id, entries });
const album = {
  uri: 'spotify:album:rainbows',
  name: 'In Rainbows',
  kind: 'album',
  artists: [{ uri: 'spotify:artist:r', name: 'Radiohead' }],
  cover_url: null,
  year: 2007,
};

let root: Root;
let host: HTMLDivElement;
let answers: Record<string, unknown>;
const open = vi.fn();

/** What a dialog is asked for. The dialogs themselves are not on this page. */
function Asked() {
  return <output>{question.use()?.kind}</output>;
}

const show = (view: LibraryKey, liveFriends: LiveFriendItem[] = [], bar: ReactNode = null) =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: SELF, refreshTick: 0, open, showRebuilt: () => {} }}
        people={{ liveFriends, friends: liveFriends, avatarMap: {} }}
      >
        {bar}
        <LibraryPage view={view} />
        <Asked />
      </LibraryProvider>,
    ),
  );
const buttons = () => [...host.querySelectorAll('button')];
/** The names on the tiles, in the order they are on the page. */
const tiles = () =>
  buttons()
    .filter((button) => !button.getAttribute('aria-label'))
    .map((button) => button.querySelector('.truncate')?.textContent);
const press = (find: (button: HTMLButtonElement) => boolean) =>
  act(async () => buttons().find(find)!.click());
const tile = (name: string) => (button: HTMLButtonElement) =>
  button.querySelector('.truncate')?.textContent === name;
const labeled = (label: string) => (button: HTMLButtonElement) =>
  button.getAttribute('aria-label') === label;

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  window.history.replaceState(null, '');
  setLibraryOrder('played');
  answers = {
    '/api/library': {
      entries: [
        folder('night', [playlist('drive'), folder('deep', [playlist('sleep')])]),
        playlist('golden'),
      ],
      liked_total: 1204,
      pins: [],
      is_current: true,
    },
    '/api/library/saved': { albums: [album], artists: [] },
    '/api/contexts': [{ context_uri: album.uri, last_seen_ms: 5 }],
    '/api/playlist/songs': {
      items: [{ name: 'Nights', artists: [{ uri: 'spotify:artist:f', name: 'Frank Ocean' }] }],
      offset: 0,
      total: 1204,
    },
  };
  vi.stubGlobal('fetch', async (path: string) => {
    const answer = answers[path.split('?')[0]];
    return answer ? Response.json(answer) : Response.json({ code: 'busy' }, { status: 429 });
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => question.close());
  await act(async () => root.unmount());
  host.remove();
  clearResourceCache();
});

describe('LibraryPage', () => {
  it('shows Liked Songs and then everything else in the chosen order', async () => {
    await show('library');
    expect(host.textContent).toContain('Last added: Nights, Frank Ocean');
    expect(tiles()).toEqual(['Liked Songs', 'DJ', 'In Rainbows', 'night', 'golden']);
    await act(async () => setLibraryOrder('name'));
    expect(tiles()).toEqual(['Liked Songs', 'DJ', 'golden', 'In Rainbows', 'night']);
  });

  it('opens or plays the DJ, and shows it once if it was saved as a playlist', async () => {
    const saved = { ...playlist('dj'), uri: DJ_URI, name: 'DJ' };
    answers['/api/library'] = { entries: [saved], liked_total: 1, pins: [], is_current: true };
    await show('library');
    const all = [...host.querySelectorAll('.truncate')].map((node) => node.textContent);
    expect(all.filter((text) => text === 'DJ')).toHaveLength(1);
    await press(labeled('Play DJ'));
    expect(player.play).toHaveBeenCalledWith({ context_uri: DJ_URI });
    expect(open).not.toHaveBeenCalled();
    await press(tile('DJ'));
    expect(open).toHaveBeenCalledWith(DJ_URI);
  });

  it('opens folders in place, and finds the open one again when one comes back', async () => {
    await show('library');
    await press(tile('night'));
    await press(tile('deep'));
    expect(host.querySelector('h2')?.textContent).toBe('deep');
    expect(tiles()).toEqual(['sleep']);

    await act(async () => root.render(null));
    await show('library');
    expect(tiles()).toEqual(['sleep']);
    await press(labeled('Leave the folder'));
    expect(tiles()).toEqual(['drive', 'deep']);
    await press(labeled('Leave the folder'));
    expect(tiles()).toHaveLength(5);
  });

  it('leaves the folder when the page is chosen once more', async () => {
    await show('library');
    await press(tile('night'));
    await press(tile('deep'));
    await act(async () => startAnew());
    expect(tiles()).toHaveLength(5);
    await act(async () => root.render(null));
    await show('library');
    expect(tiles()).toHaveLength(5);
  });

  it('plays with the sign on the cover and opens with everything else', async () => {
    await show('library-playlists');
    await press(labeled('Pause golden'));
    expect(player.togglePlay).toHaveBeenCalledOnce();
    await press(tile('golden'));
    expect(open).toHaveBeenCalledExactlyOnceWith('spotify:playlist:golden');
    // No button is inside another one.
    expect(host.querySelector('button button')).toBeNull();

    await show('library-albums');
    await press(labeled('Play In Rainbows'));
    expect(player.play).toHaveBeenCalledExactlyOnceWith({ context_uri: album.uri });
  });

  it('shows the friends who play from something', async () => {
    const live = (name: string, context_uri: string) =>
      ({ user_uri: `spotify:user:${name}`, user_name: name, context_uri, playing: true }) as LiveFriendItem;
    await show('library', [
      live('maya', album.uri),
      live('kiki', album.uri),
      live('lou', 'spotify:user:lou:collection'),
    ]);
    const faces = [...host.querySelectorAll('[title*="playing this now"]')];
    expect(faces.map((face) => face.getAttribute('title'))).toEqual([
      'maya, kiki are playing this now',
    ]);
  });

  it('says in one line that nothing came, and tries again', async () => {
    const kept = answers;
    answers = {};
    await show('library');
    expect(host.textContent?.trim()).toBe('Spotify asks for a moment.Try again');
    answers = kept;
    await press((button) => button.textContent === 'Try again');
    expect(tiles()).toHaveLength(5);
  });

  it('counts down and auto-retries when 429 includes retry_after_secs', async () => {
    vi.useFakeTimers();
    try {
      const kept = answers;
      let rateLimited = true;
      vi.stubGlobal('fetch', async (path: string) => {
        if (rateLimited) {
          return Response.json(
            { error: 'Slow down', code: 'busy', retry_after_secs: 2 },
            { status: 429 },
          );
        }
        const answer = kept[path.split('?')[0]];
        return answer ? Response.json(answer) : Response.json({ code: 'busy' }, { status: 429 });
      });

      await show('library');
      expect(host.textContent).toContain('Spotify asks for a moment. Retrying in 2s.');
      expect(buttons().find((button) => button.textContent === 'Try again')?.disabled).toBe(true);

      rateLimited = false;
      await act(async () => vi.advanceTimersByTime(1000));
      expect(host.textContent).toContain('Spotify asks for a moment. Retrying in 1s.');

      await act(async () => {
        vi.advanceTimersByTime(1000);
        await Promise.resolve();
      });
      expect(tiles()).toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows what there is when only the albums are missing', async () => {
    delete answers['/api/library/saved'];
    await show('library');
    expect(tiles()).toContain('golden');
    expect(host.textContent).toContain('Your albums are missing. Spotify asks for a moment.');
  });

  it('stands in its own order as the library has it', async () => {
    await act(async () => setLibraryOrder('own'));
    await show('library-playlists');
    expect(tiles()).toEqual(['night', 'golden']);
  });

  const menu = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent);
  const choose = (label: string) =>
    act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === label)!
        .click(),
    );
  const onTile = (name: string, event: Event) =>
    act(async () => {
      buttons().find(tile(name))!.dispatchEvent(event);
    });
  const rightClick = () => new MouseEvent('contextmenu', { bubbles: true, cancelable: true });

  it('has a menu on playlists and folders, with the mouse and with the keys', async () => {
    await show('library');
    await onTile('golden', rightClick());
    expect(menu()).toEqual([
      // It plays already.
      'Pause',
      'Add to queue',
      'Pin to the panel',
      'Move to folder',
      'Rename',
      'Go to radio',
      'What friends played from it',
      'Open in Spotify',
      'Copy link',
      'Delete',
    ]);
    await choose('Go to radio');
    expect(open).toHaveBeenCalledWith('spotify:station:playlist:golden');
    await onTile('golden', rightClick());
    await choose('Rename');
    expect(host.querySelector('output')?.textContent).toBe('rename-playlist');

    const key = { key: 'F10', shiftKey: true, bubbles: true, cancelable: true };
    await onTile('night', new KeyboardEvent('keydown', key));
    expect(menu()).toEqual(['New playlist here', 'Rename', 'Move to folder', 'Delete folder']);
    await choose('Delete folder');

    await onTile('In Rainbows', rightClick());
    expect(menu()).toEqual([
      'Play',
      'Add to queue',
      'Remove from your library',
      'Go to Radiohead',
      'What friends played from it',
      'Open in Spotify',
      'Copy link',
    ]);
    await choose('Go to Radiohead');
    expect(open).toHaveBeenCalledWith('spotify:artist:r');

    await onTile('Liked Songs', rightClick());
    expect(menu()).toEqual(['Play', 'Add to queue', 'Open in Spotify']);
  });

  it('puts all of an album into the queue, and says how much of it', async () => {
    const said = () => host.querySelector('[role="status"]')?.textContent;
    await show('library', [], <ChangeNotice />);
    await onTile('In Rainbows', rightClick());
    player.queueAll.mockResolvedValueOnce({ added: 10, total: 10 });
    await choose('Add to queue');
    expect(player.queueAll).toHaveBeenCalledExactlyOnceWith(album.uri);
    expect(said()).toBe('Added 10 songs to the queue');

    await act(async () => hideNotice());
    await onTile('golden', rightClick());
    // The bar of the player says why.
    player.queueAll.mockResolvedValueOnce(null);
    await choose('Add to queue');
    expect(said()).toBe('');
  });

  it('takes an album out of the library, and is told what became of it', async () => {
    await show('library', [], <ChangeNotice />);
    answers['/api/library/keep'] = { library: null };
    await onTile('In Rainbows', rightClick());
    answers['/api/library/saved'] = { albums: [], artists: [] };
    await choose('Remove from your library');
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'Removed In Rainbows from your library',
    );
    await act(async () => hideNotice());
    expect(tiles()).toEqual(['Liked Songs', 'DJ', 'night', 'golden']);
  });

  it('has the pins first in the big record, which has no panel for them', async () => {
    answers['/api/library'] = {
      ...(answers['/api/library'] as object),
      pins: [playlist('sleep'), playlist('golden')],
    };
    await act(async () =>
      root.render(
        <LibraryProvider
          nav={{ selfUri: SELF, refreshTick: 0, open, showRebuilt: () => {} }}
          people={{ liveFriends: [], friends: [], avatarMap: {} }}
        >
          <StageContext value={true}>
            <LibraryPage view="library" />
          </StageContext>
        </LibraryProvider>,
      ),
    );
    expect(tiles()).toEqual(['Liked Songs', 'DJ', 'sleep', 'golden', 'In Rainbows', 'night']);
  });

  it('shows what is pinned, and pins with the sign on the cover', async () => {
    const pinned = { ...(answers['/api/library'] as object), pins: [playlist('golden')] };
    answers['/api/library/pin'] = pinned;
    await show('library');
    const signs = () => buttons().filter((b) => /^(Pin|Unpin) /.test(b.getAttribute('aria-label') ?? ''));
    expect(signs().map((b) => b.getAttribute('aria-label'))).toEqual(['Pin golden to the panel']);
    answers['/api/library'] = pinned;
    await act(async () => signs()[0].click());
    expect(signs().map((b) => b.getAttribute('aria-label'))).toEqual(['Unpin golden']);
    expect(buttons().find(tile('golden'))?.textContent).toContain('pinned');
    expect(open).not.toHaveBeenCalled();
  });

  it('makes playlists and folders, and playlists in the folder that is open', async () => {
    const newThings = async (view: LibraryKey) => {
      await show(view, [], <LibrarySort view={view} />);
      const button = buttons().find((b) => b.textContent === 'New');
      if (button) await act(async () => button.click());
      return menu();
    };
    expect(await newThings('library')).toEqual(['New playlist', 'New folder']);
    await choose('New folder');
    expect(host.querySelector('output')?.textContent).toBe('new-folder');

    await press(tile('night'));
    expect(await newThings('library')).toEqual(['New playlist here']);
    await choose('New playlist here');
    expect(host.querySelector('output')?.textContent).toBe('new-playlist');
    expect(await newThings('library-albums')).toEqual([]);
  });

  it('says how something gets into an empty folder', async () => {
    answers['/api/library'] = { entries: [folder('new', [])], liked_total: 1, pins: [], is_current: true };
    await show('library');
    expect(host.textContent).toContain('newEmpty');
    await press(tile('new'));
    expect(host.textContent).toContain('This folder is empty.');
    await press((button) => button.textContent === 'New playlist');
    expect(host.querySelector('output')?.textContent).toBe('new-playlist');
  });
});
