// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askDeleteFolder,
  askDeletePlaylist,
  askNewFolder,
  askNewPlaylist,
  askRenamePlaylist,
  question,
} from '@/components/library/edit/dialogs';
import { hideNotice, useNotice } from '@/components/library/edit/notice';
import { PlaylistDialogs } from '@/components/library/edit/PlaylistDialogs';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { clearResourceCache } from '@/lib/resourceCache';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MINE = { uri: 'spotify:playlist:mine', name: 'golden hour' };
const LIBRARY = { entries: [], liked_total: 0, pins: [], is_current: true };
const open = vi.fn();
const leave = vi.fn();

interface Sent {
  url: string;
  body: unknown;
  answer: (value: unknown, status?: number) => Promise<void>;
}
let sent: Sent[];
let root: Root;
let box: HTMLElement;

const Notice = () => useNotice()?.text ?? '';
const field = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
const title = () => document.querySelector('[role="dialog"] h2')?.textContent;
const alertText = () => document.querySelector('[role="alert"]')?.textContent;
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (el) => el.textContent === label,
  )!;
const press = (label: string) => act(async () => button(label).click());
const type = (text: string) =>
  act(async () => {
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    set!.call(field(), text);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(async () => {
  clearResourceCache();
  sent = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    init?.method !== 'POST'
      ? Promise.resolve(new Response(JSON.stringify(LIBRARY)))
      : new Promise<Response>((resolve) => {
          sent.push({
            url,
            body: JSON.parse(String(init.body)),
            answer: (value, status = 200) =>
              act(async () => resolve(new Response(JSON.stringify(value), { status }))),
          });
        }),
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: 'spotify:user:me', refreshTick: 0, open, showRebuilt: vi.fn(), leave }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <PlaylistDialogs />
        <p>
          <Notice />
        </p>
      </LibraryProvider>,
    ),
  );
});

afterEach(async () => {
  await act(async () => question.close());
  await act(async () => root.unmount());
  hideNotice();
  box.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PlaylistDialogs', () => {
  it('makes a playlist in a folder once, and opens it', async () => {
    await act(async () => askNewPlaylist({ folder: 'late-night' }));
    expect(document.activeElement).toBe(field());
    await type('   ');
    expect(button('Create').disabled).toBe(true);
    await type(' rainy window ');
    await press('Create');
    await press('Create');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: '/api/playlist/create',
      body: { name: 'rainy window', folder: 'late-night' },
    });
    await sent[0].answer({ playlist: MINE, library: LIBRARY });
    expect(open.mock.calls).toEqual([[MINE.uri]]);
    await vi.waitFor(() => expect(title()).toBeUndefined());
  });

  it('adds the song to the new playlist, and only that again when it fails', async () => {
    await act(async () => askNewPlaylist({ song: { uri: 'spotify:track:1', name: 'Flash' } }));
    expect(document.body.textContent).toContain('It starts with Flash.');
    await type(MINE.name);
    await press('Create');
    await sent[0].answer({ playlist: MINE, library: LIBRARY });
    expect(sent[1].body).toEqual({ uri: MINE.uri, songs: ['spotify:track:1'] });
    await sent[1].answer({ code: 'busy' }, 503);
    expect(alertText()).toBe('Spotify asks for a moment. Try again soon.');
    expect(field().readOnly).toBe(true);
    await press('Try again');
    expect(sent.map(({ url }) => url)).toEqual([
      '/api/playlist/create',
      '/api/playlist/songs/add',
      '/api/playlist/songs/add',
    ]);
    await sent[2].answer({ added: 1, total_songs: 1 });
    expect(box.textContent).toBe('Added to golden hour');
    expect(open).not.toHaveBeenCalled();
  });

  it('renames with the old name selected, and stays open with the reason when it fails', async () => {
    await act(async () => askRenamePlaylist(MINE));
    expect([field().value, field().selectionStart, field().selectionEnd]).toEqual([
      'golden hour',
      0,
      11,
    ]);
    await type('last light');
    await press('Rename');
    expect(sent[0].body).toEqual({ uri: MINE.uri, name: 'last light' });
    await sent[0].answer({ code: 'not_allowed' }, 403);
    expect(alertText()).toBe('Spotify does not let you change this.');
    expect([title(), field().value]).toEqual(['Rename playlist', 'last light']);
    await type(MINE.name);
    await press('Rename');
    expect(sent).toHaveLength(1);
    await vi.waitFor(() => expect(title()).toBeUndefined());
  });

  it('asks before a playlist goes, and leaves its page only after that', async () => {
    await act(async () => askDeletePlaylist(MINE));
    expect(title()).toBe('Delete golden hour?');
    expect(document.body.textContent).toContain('your Spotify account');
    expect(document.activeElement?.tagName).not.toBe('BUTTON');
    await press('Delete');
    expect(leave).not.toHaveBeenCalled();
    await sent[0].answer(LIBRARY);
    expect(leave.mock.calls).toEqual([[MINE.uri]]);
  });

  it('says that playlists stay when a folder goes', async () => {
    await act(async () => askDeleteFolder({ id: 'late-night', name: 'late night' }));
    expect(document.body.textContent).toContain('The playlists in it stay');
    await press('Cancel');
    expect(sent).toHaveLength(0);
  });

  it('tells it elsewhere when it was closed before the answer came', async () => {
    await act(async () => askNewFolder());
    await type('for later');
    await press('Create');
    await press('Cancel');
    await sent[0].answer({ code: 'not_kept' }, 500);
    expect(box.textContent).toBe('bside could not store this on the server.');
  });
});
