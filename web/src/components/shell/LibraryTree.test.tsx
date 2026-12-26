// @vitest-environment jsdom
import { act } from 'react';
import { MotionGlobalConfig } from 'motion/react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { MOODS_AWAY } from '@/components/library/openFolders';
import { TooltipProvider } from '@/components/ui/tooltip';
import { clearResourceCache } from '@/lib/resourceCache';
import { ready } from '@/components/dj/testTalk';
import { DJ_URI, type Library, type LibraryEntry, type LibraryPlaylist } from '@/types/library';
import type { DjTalk } from '@/types/dj';
import { LibraryTree } from './LibraryTree';

const player = vi.hoisted(() => ({ isPlaying: false, isPaused: false, track: null, context: null }));
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  useListenAlongState: () => ({ isFollowing: () => false }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = 52;
const list = (uri: string, isOwn = true): LibraryPlaylist => ({
  type: 'playlist',
  uri,
  name: uri,
  image_url: null,
  owner: isOwn ? null : { uri: 'maya', name: 'maya' },
  total_songs: 3,
  is_own: isOwn,
  can_edit: isOwn,
  added_at_ms: null,
});
const folder = (id: string, ...entries: LibraryEntry[]): LibraryEntry => ({
  type: 'folder',
  id,
  name: id,
  entries,
});

let root: Root;
let host: HTMLDivElement;
let library: Library;
let talk: DjTalk;
let sent: { path: string; body: unknown }[];
const open = vi.fn();
const toggle = vi.fn();
const expand = vi.fn();

const show = (openFolders: string[] = ['F'], isStrip = false) =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <LibraryProvider
          nav={{ selfUri: 'me', refreshTick: 0, open, showRebuilt: () => {} }}
          people={{ liveFriends: [], friends: [], avatarMap: {} }}
        >
          <LibraryTree
            isStrip={isStrip}
            openFolders={new Set(openFolders)}
            currentUri={null}
            onToggleFolder={toggle}
            onExpand={expand}
          />
        </LibraryProvider>
      </TooltipProvider>,
    ),
  );

const tree = () => host.querySelector<HTMLElement>('[role="tree"]')!;
const rows = () => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const names = () => rows().map((row) => row.querySelector('.truncate')?.textContent);
const rowOf = (name: string) => rows()[names().indexOf(name)];
const label = () => document.querySelector('[data-tree-label]');
const line = () => host.querySelector<HTMLElement>('[data-tree-line]');
const menu = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const point = (type: string, target: EventTarget, x: number, y: number, more: PointerEventInit = {}) =>
  act(async () => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerType: 'mouse',
        buttons: type === 'pointermove' ? 1 : 0,
        clientX: x,
        clientY: y,
        ...more,
      }),
    );
    await frame();
  });
/** The middle of a row, or `part` of the way down on it. */
const on = (name: string, part = 0.5) => (names().indexOf(name) + part) * ROW;
const press = (key: string, more: KeyboardEventInit = {}, target: EventTarget = tree()) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }),
    );
  });

beforeEach(() => {
  vi.clearAllMocks();
  MotionGlobalConfig.skipAnimations = true;
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  // jsdom has no layout: the panel is 248 wide and starts at the top of the window.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ top: 0, bottom: 700, left: 0, right: 248, width: 248, height: 700 }) as DOMRect,
  );
  library = {
    entries: [list('x', false), list('golden'), folder('F', list('b'), list('c')), list('d')],
    liked_total: 5,
    pins: [list('brat', false)],
    is_current: true,
  };
  talk = { turns: [], moods: [], takes_pictures: true };
  sent = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method) sent.push({ path, body: JSON.parse(init.body as string) });
    return Response.json(path.startsWith('/api/dj') ? talk : library);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  clearResourceCache();
});

describe('dragging in the panel', () => {
  it('shows where it lands, and moves it there when it is let go', async () => {
    await show();
    expect(names()).toEqual(['Liked Songs', 'DJ', 'brat', 'x', 'golden', 'F', 'b', 'c', 'd']);
    expect(host.querySelector('[data-pin-divider]')).not.toBeNull();
    await point('pointerdown', rowOf('d'), 100, on('d'));
    await point('pointermove', tree(), 102, on('d') - 1);
    expect(label()).toBeNull();
    await point('pointermove', tree(), 100, on('c', 0.1));
    expect(label()?.textContent).toBe('d');
    expect(line()).not.toBeNull();
    expect(sent).toEqual([]);

    await act(async () => {
      tree().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 100, clientY: on('c', 0.1) }));
      // The click that ends a drag opens nothing.
      rowOf('golden').click();
    });
    expect(sent).toEqual([
      { path: '/api/library/move', body: { item: 'd', folder: 'F', before: 'c' } },
    ]);
    expect(label()).toBeNull();
    expect(line()).toBeNull();
    expect(open).not.toHaveBeenCalled();
    await act(async () => rowOf('golden').click());
    expect(open).toHaveBeenCalledOnce();
  });

  it('opens a playlist that is only pressed', async () => {
    await show();
    await point('pointerdown', rowOf('golden'), 100, on('golden'));
    await point('pointerup', tree(), 101, on('golden'));
    await act(async () => rowOf('golden').click());
    expect(open).toHaveBeenCalledExactlyOnceWith('golden');
    expect(sent).toEqual([]);
  });

  it('pins a playlist between the pins, and says so on the label', async () => {
    await show();
    await point('pointerdown', rowOf('golden'), 100, on('golden'));
    await point('pointermove', tree(), 100, on('brat', 0.1));
    expect(label()?.querySelector('svg')).not.toBeNull();
    await point('pointerup', tree(), 100, on('brat', 0.1));
    expect(sent[0]).toMatchObject({
      path: '/api/library/pin',
      body: { uri: 'golden', before: 'brat' },
    });
  });

  it('takes the pin off atomically when dropped into a folder', async () => {
    library = { ...library, pins: [list('d')] };
    await show();
    await point('pointerdown', rowOf('d'), 100, on('d'));
    await point('pointermove', tree(), 100, on('F'));
    expect(rowOf('F').dataset.takesIn).toBe('true');
    await point('pointerup', tree(), 100, on('F'));
    expect(sent).toEqual([
      { path: '/api/library/move', body: { item: 'd', folder: 'F', before: null, unpin: true } },
    ]);
  });

  it('stops with Escape and does not open a row when the button is released', async () => {
    await show();
    await point('pointerdown', rowOf('d'), 100, on('d'));
    await point('pointermove', tree(), 100, on('golden', 0.1));
    await press('Escape', {}, document.body);
    expect(label()).toBeNull();
    await act(async () => {
      tree().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 100, clientY: on('golden', 0.1) }));
      rowOf('golden').click();
    });
    expect(sent).toEqual([]);
    expect(open).not.toHaveBeenCalled();
  });

  it('ignores pointerdown on the scroller itself (e.g. scrollbar)', async () => {
    await show();
    await point('pointerdown', tree(), 244, on('d'));
    await point('pointermove', tree(), 244, on('golden'));
    expect(label()).toBeNull();
  });

  it('does not jump out of a folder on a diagonal vertical drag', async () => {
    await show();
    // Click near the right side of d and drag diagonally up-left onto c inside folder F.
    await point('pointerdown', rowOf('d'), 210, on('d'));
    await point('pointermove', tree(), 60, on('c', 0.9));
    await point('pointerup', tree(), 60, on('c', 0.9));
    expect(sent).toEqual([
      { path: '/api/library/move', body: { item: 'd', folder: 'F', before: null } },
    ]);
  });

  it('leaves fingers and other buttons alone', async () => {
    await show();
    for (const more of [{ pointerType: 'touch' }, { button: 2 }]) {
      await point('pointerdown', rowOf('d'), 100, on('d'), more);
      await point('pointermove', tree(), 100, on('golden'), more);
      expect(label()).toBeNull();
    }
    await point('pointerdown', rowOf('Liked Songs'), 100, on('Liked Songs'));
    await point('pointermove', tree(), 100, on('d'));
    expect(label()).toBeNull();
  });

  it('opens a closed folder after a moment', async () => {
    await show([]);
    await point('pointerdown', rowOf('d'), 100, on('d'));
    await point('pointermove', tree(), 100, on('F'));
    expect(toggle).not.toHaveBeenCalled();
    await act(async () => new Promise((done) => setTimeout(done, 700)));
    expect(toggle).toHaveBeenCalledExactlyOnceWith('F');
  });
});

describe('the keyboard in the panel', () => {
  it('moves the marked row with Alt, and says where it is', async () => {
    await show();
    await press('End');
    await press('ArrowRight', { altKey: true });
    expect(sent).toEqual([
      { path: '/api/library/move', body: { item: 'd', folder: 'F', before: null } },
    ]);
    expect(host.querySelector('[aria-live]')?.textContent).toBe('d is 3 of 3 in F');
  });

  it('opens the folder it goes into', async () => {
    await show([]);
    await press('End');
    await press('ArrowRight', { altKey: true });
    expect(toggle).toHaveBeenCalledExactlyOnceWith('F');
  });

  it('opens the menu of the marked row', async () => {
    await show();
    await press('End');
    await press('F10', { shiftKey: true });
    expect(menu()).toEqual([
      'Play',
      'Add to queue',
      'Pin to the panel',
      'Move to folder',
      'Rename',
      'What friends played from it',
      'Delete',
    ]);
    expect(document.activeElement?.textContent).toBe('Play');
  });
});

describe('the menus of the rows', () => {
  const rightClick = (name: string) => point('contextmenu', rowOf(name), 10, 10, { button: 2 });

  /** Pinned, but not in the library. */
  const OF_MAYA = [
    'Play',
    'Add to queue',
    'Save to your library',
    'Unpin',
    'What friends played from it',
  ];

  it('has what is possible with a playlist or a folder', async () => {
    await show();
    await rightClick('brat');
    expect(menu()).toEqual(OF_MAYA);
    await rightClick('F');
    expect(menu()).toEqual(['New playlist here', 'Rename', 'Move to folder', 'Delete folder']);
  });

  it('has only little for the DJ and for Liked Songs', async () => {
    await show();
    await rightClick('DJ');
    expect(menu()).toEqual(['Play', 'What friends played from it', 'Open in Spotify', 'Copy link']);
    await rightClick('Liked Songs');
    expect(menu()).toEqual(['Play', 'Add to queue', 'Open in Spotify']);
  });

  it('is there in the strip as well, with the pins', async () => {
    await show([], true);
    const names = rows().map((row) => row.getAttribute('aria-label'));
    expect(names).toEqual(['Liked Songs', 'DJ', 'brat, pinned', 'x', 'golden', 'F', 'd']);
    await point('contextmenu', rows()[2], 10, 10, { button: 2 });
    expect(menu()).toEqual(OF_MAYA);
  });
});

describe('the moods of the DJ', () => {
  beforeEach(() => {
    talk.moods = [ready('Night drive'), ready('Workout')];
  });

  it('stand below it and play, while its own row opens its page', async () => {
    await show([]);
    expect(names().slice(0, 5)).toEqual(['Liked Songs', 'DJ', 'Night drive', 'Workout', 'brat']);
    await act(async () => rowOf('Workout').click());
    expect(sent).toEqual([
      { path: '/api/dj/ask', body: { words: 'Workout, please', mood_id: 'Workout' } },
    ]);
    expect(open).not.toHaveBeenCalled();
    await act(async () => rowOf('DJ').click());
    expect(open).toHaveBeenCalledExactlyOnceWith(DJ_URI);
  });

  it('can be put away, with the sign on the row or with a key', async () => {
    await show([]);
    await act(async () => rowOf('DJ').querySelector<HTMLElement>('[title="Hide moods"]')!.click());
    expect(toggle).toHaveBeenCalledExactlyOnceWith(MOODS_AWAY);
    expect(open).not.toHaveBeenCalled();
    await press('ArrowLeft');
    expect(toggle).toHaveBeenCalledTimes(2);

    await show([MOODS_AWAY]);
    expect(names().slice(0, 3)).toEqual(['Liked Songs', 'DJ', 'brat']);
    expect(rowOf('DJ').getAttribute('aria-expanded')).toBe('false');
  });

  it('have a menu of their own and are not in the strip', async () => {
    await show([]);
    await point('contextmenu', rowOf('Workout'), 10, 10, { button: 2 });
    expect(menu()).toEqual(['Play', 'Edit', 'Delete mood']);
    await show([], true);
    expect(rows().map((row) => row.getAttribute('aria-label'))).not.toContain('Play Workout');
    expect(rows()[1].hasAttribute('aria-expanded')).toBe(false);
  });

  it('do not get in the way of moving things', async () => {
    await show(['F']);
    await point('pointerdown', rowOf('Workout'), 100, on('Workout'));
    await point('pointermove', tree(), 100, on('golden'));
    expect(label()).toBeNull();
    await point('pointerup', tree(), 100, on('golden'));

    await point('pointerdown', rowOf('d'), 100, on('d'));
    await point('pointermove', tree(), 102, on('d') - 1);
    await point('pointermove', tree(), 100, on('c', 0.1));
    await act(async () => {
      tree().dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: 100, clientY: on('c', 0.1) }),
      );
    });
    expect(sent).toEqual([
      { path: '/api/library/move', body: { item: 'd', folder: 'F', before: 'c' } },
    ]);
  });
});
