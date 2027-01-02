// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { ChangeNotice } from '@/components/library/edit/ChangeNotice';
import { hideNotice } from '@/components/library/edit/notice';
import { closePicker, useOpenedPicker } from '@/components/library/edit/picker';
import { useTrackContextMenu, type TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { clearResourceCache } from '@/lib/resourceCache';
import { clearSavedSongs } from '@/lib/savedSongs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const playerHook = vi.fn(() => ({ track: null, play: vi.fn(), addToQueue: vi.fn() }));
const listenAlongHook = vi.fn(() => ({ isFollowing: () => false, toggle: vi.fn() }));

vi.mock('@/headless', () => ({
  usePlayerState: () => playerHook(),
  useListenAlongState: () => listenAlongHook(),
}));

const SONG = 'spotify:track:1';
let root: Root;
let box: HTMLElement;
let sent: [string, unknown][];
let status: number;

function Row({ target }: { target: TrackContextMenuTarget }) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  return (
    <>
      <button type="button" onContextMenu={(event) => openTrackMenu(event, target)} />
      {contextMenu}
    </>
  );
}
function Opened() {
  const request = useOpenedPicker();
  return request && <p id="picker">{JSON.stringify([request.songUri, request.anchor])}</p>;
}

const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const labels = () => items().map((el) => el.textContent);
const choose = (label: string) =>
  act(async () => items().find((el) => el.textContent === label)!.click());
const open = async (target: TrackContextMenuTarget) => {
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: null, refreshTick: 0, open: () => {}, showRebuilt: () => {} }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <Row target={target} />
        <Opened />
        <ChangeNotice />
      </LibraryProvider>,
    ),
  );
  await act(async () => {
    const event = { bubbles: true, cancelable: true, clientX: 40, clientY: 50 };
    box.querySelector('button')!.dispatchEvent(new MouseEvent('contextmenu', event));
  });
};

beforeEach(() => {
  clearResourceCache();
  clearSavedSongs();
  playerHook.mockClear();
  listenAlongHook.mockClear();
  sent = [];
  status = 200;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.body) sent.push([url, JSON.parse(String(init.body))]);
    const body = status === 200 ? { saved: [] } : { code: 'not_allowed', error: 'no' };
    return new Response(JSON.stringify(body), { status });
  });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => {
    closePicker();
    hideNotice();
  });
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

describe('the menu of a song', () => {
  it('begins with what can be done with the song', async () => {
    const onRemoveFromPlaylist = vi.fn();
    await open({
      trackUri: SONG,
      isSaved: true,
      onRemoveFromPlaylist,
      userUri: 'spotify:user:kiki',
      userName: 'kiki',
    });
    expect(labels()).toEqual([
      'Play',
      'Add to queue',
      'Add to playlist',
      'Remove from Liked Songs',
      'Remove from this playlist',
      'Listen along with kiki',
      'Go to radio',
      'Open in Spotify',
      'Copy Spotify link',
    ]);
    await choose('Remove from this playlist');
    expect(onRemoveFromPlaylist).toHaveBeenCalledOnce();
    expect(items()).toEqual([]);
  });

  it('stays inside the window, measured without the scale it opens with', async () => {
    const size = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400);
    vi.stubGlobal('innerHeight', 420);
    await open({ trackUri: SONG });
    expect(document.querySelector<HTMLElement>('[role="menu"]')!.style.top).toBe('12px');
    size.mockRestore();
  });

  it('opens the picker where the menu was', async () => {
    await open({ trackUri: SONG, trackName: 'Nights', isSaved: false });
    await choose('Add to playlist');
    expect(box.querySelector('#picker')!.textContent).toBe(
      JSON.stringify([SONG, { x: 40, y: 50 }]),
    );
  });

  it('saves the song, and says so when that does not work', async () => {
    await open({ trackUri: SONG, isSaved: false });
    status = 403;
    await choose('Save to Liked Songs');
    expect(sent).toEqual([['/api/library/liked', { uris: [SONG], saved: true }]]);
    expect(box.querySelector('[role="status"]')!.textContent).toBe(
      'Spotify does not let you change this.',
    );
  });

  it('offers to save a song that nobody has asked about yet', async () => {
    await open({ trackUri: SONG });
    expect(labels()).toContain('Save to Liked Songs');
  });

  it('has neither for podcasts and files', async () => {
    await open({ trackUri: 'spotify:episode:1' });
    expect(labels()).toEqual(['Play', 'Add to queue', 'Open in Spotify', 'Copy Spotify link']);
  });

  it('comes up from the bottom on phones, with the song on top', async () => {
    const phone = { matches: true, addEventListener: () => {}, removeEventListener: () => {} };
    vi.stubGlobal('matchMedia', () => phone);
    const song = { trackUri: SONG, trackName: 'Nights', artistNames: 'Frank Ocean' };
    await open({ ...song, isSaved: false });
    const sheet = document.querySelector('[role="dialog"]')!;
    expect(sheet.textContent).toContain('NightsFrank Ocean');
    expect(sheet.querySelectorAll('[role="menuitem"]')).toHaveLength(7);
    await choose('Add to playlist');
    expect(box.querySelector('#picker')).not.toBeNull();
  });

  it('unmounts inner menu subscriptions on phones after the close exit animation completes', async () => {
    vi.useFakeTimers();
    try {
      const phone = { matches: true, addEventListener: () => {}, removeEventListener: () => {} };
      vi.stubGlobal('matchMedia', () => phone);
      const song = { trackUri: SONG, trackName: 'Nights', artistNames: 'Frank Ocean', isSaved: false };
      await open(song);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();

      await choose('Copy Spotify link');
      // After exit completes, TrackContextMenu is unmounted and no longer subscribes on re-render.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      playerHook.mockClear();
      listenAlongHook.mockClear();

      await act(async () =>
        root.render(
          <LibraryProvider
            nav={{ selfUri: null, refreshTick: 1, open: () => {}, showRebuilt: () => {} }}
            people={{ liveFriends: [], friends: [], avatarMap: {} }}
          >
            <Row target={song} />
            <Opened />
            <ChangeNotice />
          </LibraryProvider>,
        ),
      );

      expect(playerHook).not.toHaveBeenCalled();
      expect(listenAlongHook).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
