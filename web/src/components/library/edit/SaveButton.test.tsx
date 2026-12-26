// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RowSaveButton, SaveButton } from './SaveButton';
import { closePicker, useOpenedPicker } from '@/components/library/edit/picker';
import { askHeldAgain, clearHeldSongs, noteHeld } from '@/lib/heldSongs';
import { clearSavedSongs } from '@/lib/savedSongs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLElement;
const show = (uri: string) =>
  act(async () => root.render(<RowSaveButton song={{ uri, name: 'Nights' }} />));
const place = () => (box.firstElementChild as HTMLElement).className;
const label = () => box.querySelector('button')?.getAttribute('aria-label');

beforeEach(() => {
  clearSavedSongs();
  clearHeldSongs();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ saved: ['spotify:track:2'] })));
  box = document.createElement('div');
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('the plus in a row', () => {
  it('has its place before it is known whether the song is saved, so nothing moves', async () => {
    await show('spotify:track:1');
    expect(label()).toBeUndefined();
    const before = place();
    await act(async () => new Promise((done) => setTimeout(done, 40)));
    expect(label()).toBe('Save Nights to Liked Songs');
    expect(box.querySelector('button')!.className).toContain('group-hover:opacity-100');
    expect(place()).toBe(before);

    await show('spotify:track:2');
    await act(async () => new Promise((done) => setTimeout(done, 40)));
    expect(label()).toBe('Choose playlists for Nights');
    expect(box.querySelector('button')!.className).not.toContain('opacity');
  });

  it('leaves the place empty for podcasts, so the columns stay straight', async () => {
    await show('spotify:episode:1');
    await act(async () => new Promise((done) => setTimeout(done, 40)));
    expect(label()).toBeUndefined();
    expect(place()).toContain('w-[18px]');
  });
});

describe('a song that is in some playlist', () => {
  const held = 'spotify:track:held';
  let asked: string[][] = [];
  let inPlaylists: string[] = [];
  let sent: string[] = [];
  let opened: string | undefined;
  /** What an answer waits for. */
  let slow: Promise<void> | null = null;

  function Opened() {
    opened = useOpenedPicker()?.songUri;
    return null;
  }
  const showSong = (uri: string, isInPlaylist = false) =>
    act(async () =>
      root.render(
        <>
          <SaveButton song={{ uri, name: 'Nights' }} isSaved={false} isInPlaylist={isInPlaylist} />
          <Opened />
        </>,
      ),
    );
  const wait = (ms = 200) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const press = () => act(async () => box.querySelector('button')!.click());

  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    sent = [];
    inPlaylists = [held];
    slow = null;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push(url);
      if (!url.startsWith('/api/library/held')) return Response.json({ saved: [] });
      const uris = new URLSearchParams(url.split('?')[1]).get('uris')!.split(',');
      asked.push(uris);
      await slow;
      return Response.json({ held: uris.filter((uri) => inPlaylists.includes(uri)) });
    });
  });
  afterEach(() => {
    closePicker();
    vi.useRealTimers();
  });

  it('has the check from the start, and a press opens the playlists instead of saving it', async () => {
    await showSong(held);
    expect(label()).toBe('Save Nights to Liked Songs');
    await wait();
    expect(label()).toBe('Choose playlists for Nights');
    await press();
    expect(opened).toBe(held);
    expect(sent).toEqual([]);
  });

  it('is not asked about in a playlist of its own, and not when it only flew past', async () => {
    await showSong(held, true);
    expect(label()).toBe('Choose playlists for Nights');
    await wait();
    await showSong('spotify:track:past');
    await showSong('spotify:episode:none');
    await wait();
    expect(asked).toEqual([]);
  });

  it('becomes a plus again once it is out of every playlist', async () => {
    await showSong('spotify:track:new');
    await wait();
    expect(label()).toBe('Save Nights to Liked Songs');
    await act(async () => noteHeld(['spotify:track:new']));
    expect(label()).toBe('Choose playlists for Nights');
    await act(async () => askHeldAgain(['spotify:track:new']));
    expect(label()).toBe('Choose playlists for Nights');
    await wait();
    expect(label()).toBe('Save Nights to Liked Songs');
  });

  it('opens the playlists even when it is pressed before the answer is there', async () => {
    await showSong(held);
    expect(label()).toBe('Save Nights to Liked Songs');
    await press();
    expect(opened).toBe(held);
    expect(sent).toEqual([]);
  });

  it('is saved when Spotify does not say in time where it is', async () => {
    slow = new Promise(() => {});
    await showSong(held);
    await press();
    expect(sent).toEqual([]);
    await wait(2000);
    expect(opened).toBeUndefined();
    expect(sent).toHaveLength(1);
  });

  it('is not asked about while an answer is still missing, nor after it has left the screen', async () => {
    let answer = () => {};
    slow = new Promise((resolve) => {
      answer = resolve;
    });
    for (const song of ['first', 'second', 'third']) {
      await showSong(`spotify:track:${song}`);
      await wait();
    }
    expect(asked).toEqual([['spotify:track:first']]);
    await act(async () => answer());
    await wait();
    expect(asked).toEqual([['spotify:track:first'], ['spotify:track:third']]);
  });

  it('is looked up again after a while, because Spotify can change it too', async () => {
    await showSong('spotify:track:new');
    await wait();
    inPlaylists.push('spotify:track:new');
    await wait(61_000);
    expect(label()).toBe('Choose playlists for Nights');
  });
});
