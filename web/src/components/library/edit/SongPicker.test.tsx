// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { ChangeNotice } from '@/components/library/edit/ChangeNotice';
import { question } from '@/components/library/edit/dialogs';
import { hideNotice } from '@/components/library/edit/notice';
import { closePicker, openPicker } from '@/components/library/edit/picker';
import { SongPicker } from '@/components/library/edit/SongPicker';
import { holdingUrl } from '@/lib/libraryApi';
import { clearResourceCache, touchResources } from '@/lib/resourceCache';
import { clearSavedSongs } from '@/lib/savedSongs';
import type { Library, LibraryPlaylist } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const list = (name: string, canEdit = true): LibraryPlaylist => ({
  type: 'playlist',
  uri: `spotify:playlist:${name}`,
  name,
  image_url: null,
  owner: null,
  total_songs: 1,
  is_own: canEdit,
  can_edit: canEdit,
  added_at_ms: null,
});
const LIBRARY: Library = {
  entries: [
    { type: 'folder', id: 'night', name: 'late night', entries: [list('3am drive'), list('walk home')] },
    { type: 'folder', id: 'party', name: 'party', entries: [list('last song')] },
    list('golden hour'),
    list('brat', false),
  ],
  liked_total: 5,
  pins: [],
  is_current: true,
};

type Reply = { status?: number; body: unknown };
/** What the server says. A promise is an answer that takes a while. */
let replies: Record<string, (body: Record<string, unknown>) => Reply | Promise<Reply>>;
let sent: [path: string, body: Record<string, unknown>][];
let song = '';
let songs = 0;
let root: Root;
let box: HTMLElement;

const REFUSED: Reply = { status: 403, body: { code: 'not_allowed', error: 'no' } };

function Asked() {
  const asked = question.use();
  return asked && <p id="asked">{JSON.stringify(asked)}</p>;
}

const picker = () => document.querySelector<HTMLElement>('[role="dialog"]');
const field = () => picker()!.querySelector('input')!;
const rows = () => [...picker()!.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const names = () => rows().map((row) => row.textContent);
const row = (name: string) => rows().find((el) => el.textContent!.startsWith(name))!;
const checked = (name: string) => row(name).getAttribute('aria-checked');
const marked = () => {
  const id = field().getAttribute('aria-activedescendant');
  return id && document.getElementById(id)?.textContent;
};
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const settle = () => act(async () => new Promise((done) => setTimeout(done, 60)));
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), text);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
/** Presses keys one after the other. True if the last one was not left to the browser. */
const press = async (...keys: string[]) => {
  let isTaken = false;
  for (const key of keys) {
    await act(async () => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(event);
      isTaken = event.defaultPrevented;
    });
  }
  return isTaken;
};
const anchor = () => box.querySelector<HTMLElement>('#anchor')!;
const open = async (from: HTMLElement | { x: number; y: number } = anchor()) => {
  await act(async () => openPicker({ songUri: song, songName: 'Nights', anchor: from }));
  await settle();
};

beforeEach(async () => {
  song = `spotify:track:${(songs += 1)}`;
  clearResourceCache();
  clearSavedSongs();
  sent = [];
  replies = {
    '/api/library': () => ({ body: LIBRARY }),
    '/api/library/holding': () => ({ body: { playlists: ['spotify:playlist:3am drive'] } }),
    '/api/library/liked': ({ uris }) =>
      Array.isArray(uris) ? { body: { saved: uris } } : { body: { saved: [song] } },
    '/api/playlist/songs/add': () => ({ body: { added: 1, total_songs: 2 } }),
    '/api/playlist/songs/remove': () => ({ body: { total_songs: 1 } }),
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const [path] = url.split('?');
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (init?.body) sent.push([path, body]);
    const { status = 200, body: said } = await replies[path](body);
    return new Response(JSON.stringify(said), { status });
  });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: 'spotify:user:me', refreshTick: 0, open: () => {}, showRebuilt: () => {} }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <button type="button" id="anchor" />
        <SongPicker />
        <ChangeNotice />
        <Asked />
      </LibraryProvider>,
    ),
  );
});

afterEach(async () => {
  await act(async () => {
    closePicker();
    question.close();
    hideNotice();
  });
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

describe('the picker', () => {
  it('opens on the field, with the folders open that hold the song', async () => {
    await open();
    expect(picker()!.getAttribute('aria-label')).toBe('Playlists for Nights');
    expect(document.activeElement).toBe(field());
    expect(names()).toEqual([
      'Liked Songs',
      'late night',
      '3am drive',
      'walk home',
      'party',
      'golden hour',
    ]);
    expect(checked('Liked Songs')).toBe('true');
    expect(checked('3am drive')).toBe('true');
    expect(checked('walk home')).toBe('false');
    expect(row('late night').getAttribute('aria-expanded')).toBe('true');
    expect(row('party').getAttribute('aria-expanded')).toBe('false');
  });

  it('has the list at once and leaves the marks open until they are known', async () => {
    let answer: (reply: Reply) => void = () => {};
    replies['/api/library/holding'] = () => new Promise((done) => (answer = done));
    await open();
    expect(names()).toEqual(['Liked Songs', 'late night', 'party', 'golden hour']);
    expect(checked('golden hour')).toBeNull();
    await act(async () => answer({ body: { playlists: ['spotify:playlist:last song'] } }));
    // The list draws rows that are new with the next frame.
    await settle();
    expect(checked('golden hour')).toBe('false');
    expect(names()).toContain('last song');
  });

  it('does not move the rows any more once somebody is on them', async () => {
    let answer: (reply: Reply) => void = () => {};
    replies['/api/library/holding'] = () => new Promise((done) => (answer = done));
    await open();
    await act(async () => {
      row('party').dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    });
    await act(async () => answer({ body: { playlists: ['spotify:playlist:last song'] } }));
    expect(names()).toEqual(['Liked Songs', 'late night', 'partyThis song is in here', 'golden hour']);
  });

  it('puts the song in and takes it out with one press each', async () => {
    await open();
    await click(row('golden hour'));
    expect(checked('golden hour')).toBe('true');
    await click(row('3am drive'));
    await click(row('Liked Songs'));
    expect(checked('3am drive')).toBe('false');
    expect(checked('Liked Songs')).toBe('false');
    await settle();
    expect(sent).toEqual([
      ['/api/playlist/songs/add', { uri: 'spotify:playlist:golden hour', songs: [song] }],
      [
        '/api/playlist/songs/remove',
        { uri: 'spotify:playlist:3am drive', song_uri: song, row_id: null },
      ],
      ['/api/library/liked', { uris: [song], saved: false }],
    ]);
    // Taking out the last one does not close its folder.
    expect(names()).toContain('3am drive');
  });

  it('goes back and says why at the row that Spotify refuses', async () => {
    replies['/api/playlist/songs/add'] = () => REFUSED;
    await open();
    await click(row('golden hour'));
    await settle();
    expect(checked('golden hour')).toBe('false');
    expect(row('golden hour').textContent).toBe(
      'golden hourSpotify does not let you change this.',
    );
    replies['/api/playlist/songs/add'] = () => ({ body: { added: 1, total_songs: 2 } });
    await click(row('golden hour'));
    expect(row('golden hour').textContent).toBe('golden hour');
  });

  it('says it at the bottom of the window if it is closed by then', async () => {
    let answer: (reply: Reply) => void = () => {};
    replies['/api/playlist/songs/add'] = () => new Promise((done) => (answer = done));
    await open();
    await click(row('golden hour'));
    await act(async () => closePicker());
    await act(async () => answer(REFUSED));
    await settle();
    expect(box.querySelector('[role="status"]')!.textContent).toBe(
      'golden hour: Spotify does not let you change this.',
    );
  });

  it('still adds when nobody can say where the song is', async () => {
    replies['/api/library/holding'] = () => ({ status: 502, body: { code: 'spotify_failed' } });
    replies['/api/playlist/songs/add'] = () => ({ body: { added: 0, total_songs: 2 } });
    await open();
    expect(picker()!.textContent).toContain('Cannot see which have it.');
    await click(row('golden hour'));
    await settle();
    expect(checked('golden hour')).toBe('true');
    expect(row('golden hour').textContent).toContain('It already had this song.');
    await open({ x: 1, y: 1 });
    expect(checked('golden hour')).toBeNull();
  });

  it('clears stale marks when a refresh fails in the open picker', async () => {
    await open();
    expect(checked('3am drive')).toBe('true');
    replies['/api/library/holding'] = () => ({ status: 502, body: { code: 'spotify_failed' } });
    await act(async () => touchResources(holdingUrl(song)));
    expect(checked('3am drive')).toBeNull();
    expect(picker()!.textContent).toContain('Cannot see which have it.');
    expect(sent).toEqual([]);
  });

  it('does not present old checks as current if the next lookup fails, and can retry', async () => {
    replies['/api/library/holding'] = () => ({ body: { playlists: ['spotify:playlist:golden hour'] } });
    await open();
    expect(checked('golden hour')).toBe('true');

    let reply!: (answer: Reply) => void;
    replies['/api/library/holding'] = () => new Promise((done) => (reply = done));
    await open({ x: 1, y: 1 });
    expect(checked('golden hour')).toBeNull();
    await act(async () => reply({ status: 502, body: { code: 'spotify_failed' } }));
    expect(checked('golden hour')).toBeNull();
    expect(checked('Liked Songs')).toBe('true');
    expect(picker()!.textContent).toContain('Cannot see which have it.');

    replies['/api/library/holding'] = () => ({ body: { playlists: [] } });
    await click([...picker()!.querySelectorAll('button')].find((el) => el.textContent === 'Try again')!);
    expect(checked('golden hour')).toBe('false');
    expect(picker()!.textContent).not.toContain('Cannot see which have it.');
    expect(sent).toEqual([]);
  });

  it('gives way to the question for a new playlist', async () => {
    await open();
    await click([...picker()!.querySelectorAll('button')].find((el) => el.textContent === 'New playlist')!);
    expect(JSON.parse(box.querySelector('#asked')!.textContent!)).toEqual({
      kind: 'new-playlist',
      folder: null,
      song: { uri: song, name: 'Nights' },
    });
    await settle();
    expect(document.activeElement).toBe(anchor());
  });

  it('closes with a second press on its button, and opens for another song there', async () => {
    await open();
    await act(async () => openPicker({ songUri: song, songName: 'Nights', anchor: anchor() }));
    await vi.waitFor(() => expect(picker()).toBeNull());
    await open();
    await act(async () => openPicker({ songUri: 'spotify:track:x', songName: 'Myth', anchor: anchor() }));
    expect(picker()!.getAttribute('aria-label')).toBe('Playlists for Myth');
  });

  it('stays when its button is gone, and goes with a press outside', async () => {
    await open();
    await act(async () => {
      anchor().style.display = 'none';
      window.dispatchEvent(new Event('scroll'));
    });
    await settle();
    expect(picker()).not.toBeNull();
    await act(async () => {
      box.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    await vi.waitFor(() => expect(picker()).toBeNull());
  });
});

describe('searching', () => {
  it('shows what matches without folders, and says so when nothing does', async () => {
    await open();
    await type('H');
    expect(names()).toEqual(['walk homelate night', 'golden hour']);
    await type('zzz');
    expect(rows()).toEqual([]);
    expect(picker()!.textContent).toContain('No playlist is called “zzz”.');
  });

  it('puts the song into the first match with Enter', async () => {
    await open();
    await type('walk');
    expect(marked()).toBe('walk homelate night');
    await press('Enter');
    expect(checked('walk home')).toBe('true');
  });
});

describe('the keyboard', () => {
  it('goes through the rows with arrows and changes them with Enter and Space', async () => {
    await open();
    expect(marked()).toBeNull();
    // Nothing is marked, so this is a space in the field.
    expect(await press(' ')).toBe(false);
    await press('ArrowDown');
    expect(marked()).toBe('New playlist');
    await press('ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown');
    expect(marked()).toBe('walk home');
    await press('Enter');
    expect(checked('walk home')).toBe('true');
    expect(await press(' ')).toBe(true);
    expect(checked('walk home')).toBe('false');
    expect(document.activeElement).toBe(field());
  });

  it('opens and closes folders', async () => {
    await open();
    await press('ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowLeft');
    expect(marked()).toBe('late night');
    await press('ArrowLeft');
    expect(names()).not.toContain('3am drive');
    await press('ArrowRight', 'ArrowRight');
    expect(marked()).toBe('3am drive');
  });

  it('closes with Escape, which nobody else hears, and gives the focus back', async () => {
    const heard = vi.fn();
    document.addEventListener('keydown', heard);
    anchor().focus();
    await open();
    await press('Escape');
    document.removeEventListener('keydown', heard);
    expect(heard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(anchor());
    await vi.waitFor(() => expect(picker()).toBeNull());
  });

  it('stays inside with Tab', async () => {
    await open();
    await press('Tab');
    expect(document.activeElement?.textContent).toBe('New playlist');
    await press('Tab');
    expect(document.activeElement).toBe(field());
  });
});

describe('the picker on phones', () => {
  const PHONE = { matches: true, addEventListener: () => {}, removeEventListener: () => {} };

  it('comes up from the bottom, and leaves the keyboard away until the field is pressed', async () => {
    vi.stubGlobal('matchMedia', () => PHONE);
    await open();
    expect(picker()!.textContent).toContain('Nights');
    expect(document.activeElement).not.toBe(field());
    await click(row('golden hour'));
    await settle();
    expect(checked('golden hour')).toBe('true');
    expect(sent.at(-1)).toEqual([
      '/api/playlist/songs/add',
      { uri: 'spotify:playlist:golden hour', songs: [song] },
    ]);
  });
});
