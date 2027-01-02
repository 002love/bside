// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider, type LibraryPeople } from '@/components/library/LibraryNav';
import { testSong } from '@/components/library/testSongs';
import type { UseJamResult } from '@/hooks/useJam';
import type { SideTab } from '@/hooks/useSidePanel';
import { clearResourceCache } from '@/lib/resourceCache';
import { clearSavedSongs } from '@/lib/savedSongs';
import { clearSongOrders, putOrder } from '@/lib/songOrders';
import type { ListenRecord, LiveFriendItem } from '@/types/api';
import type { JamState } from '@/types/jam';
import type { PartyHostState } from '@/types/party';
import { SidePanel, type SidePanelProps } from './SidePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SELF = 'spotify:user:robin';
const MIN = 60_000;

const song = (id: string) => ({
  uri: `spotify:track:${id}`,
  name: id,
  artist_name: `${id} artist`,
  cover_url: null,
});

const play = vi.fn();
const refresh = vi.fn(() => Promise.resolve(null));
const removeFromQueue = vi.fn();
const clearQueue = vi.fn(() => Promise.resolve({ ok: true }));
const moveInQueue = vi.fn(() => Promise.resolve({ ok: true }));
let player: Record<string, unknown>;
const listenAlong = {
  isFollowing: (uri: string) => uri === 'spotify:user:maya',
  toggle: vi.fn(),
};
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  useListenAlongState: () => listenAlong,
}));

const friend = (name: string, playing: boolean, minutesAgo: number): LiveFriendItem =>
  ({
    user_uri: `spotify:user:${name}`,
    user_name: name,
    user_image_url: null,
    playing,
    timestamp_ms: Date.now() - minutesAgo * MIN,
    track_uri: `spotify:track:${name}`,
    track_name: `${name}s song`,
    all_artists: 'Somebody',
    cover_url: null,
    context_uri: null,
    context_type: null,
    context_name: null,
    spotify_url: '',
  }) as LiveFriendItem;

const record = (id: number, minutesAgo: number): ListenRecord =>
  ({
    id,
    played_at_ms: Date.now() - minutesAgo * MIN,
    track_uri: `spotify:track:${id}`,
    track_name: `Song ${id}`,
    artist_name: 'Artist',
    all_artists: 'Artist',
    artist_uri: null,
    album_uri: null,
    context_uri: null,
    cover_url: null,
    spotify_url: '',
  }) as ListenRecord;

const NO_JAM = { state: null, isOn: false } as unknown as UseJamResult;
const party = (guests: number, requests: unknown[] = []) =>
  ({ requests, stats: { active_guests: guests } }) as unknown as PartyHostState;

let container: HTMLDivElement;
let root: Root;
let people: LibraryPeople;
let history: ListenRecord[];
let asked: URL[];
let liked: string[];
let saved: unknown[];
let reachEnd: () => void;
const open = vi.fn();
const onOpenJam = vi.fn();
const onOpenParty = vi.fn();
const onTabChange = vi.fn();
const onClose = vi.fn();

const render = (tab: SideTab, more: Partial<SidePanelProps> = {}, refreshTick = 0) =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: SELF, refreshTick, open, showRebuilt: () => {} }}
        people={people}
      >
        <SidePanel
          tab={tab}
          onTabChange={onTabChange}
          onClose={onClose}
          jam={NO_JAM}
          party={null}
          onOpenParty={onOpenParty}
          onOpenJam={onOpenJam}
          {...more}
        />
      </LibraryProvider>,
    ),
  );

/** The tab one looks at. The others are still there, but hidden. */
const shown = () =>
  [...container.querySelectorAll<HTMLElement>('[role="tabpanel"]')].find(
    (el) => el.style.display !== 'none',
  )!;
const text = () => shown().textContent!;
const button = (words: string) =>
  [...shown().querySelectorAll('button')].find((el) => el.textContent!.includes(words));
const named = (words: string) => shown().querySelector(`[aria-label="${words}"]`);
/** Until it is known which songs are saved, there is no plus. */
const lookUp = () => act(async () => new Promise((done) => setTimeout(done, 40)));
const click = (el: Element | undefined | null) => act(async () => (el as HTMLElement).click());
const rightClick = (el: Element | undefined) =>
  act(async () => void el!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
const menu = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent!.trim());
const choose = (label: string) =>
  click([...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === label));

beforeEach(() => {
  vi.clearAllMocks();
  clearResourceCache();
  clearSavedSongs();
  clearSongOrders();
  player = {
    snapshot: { queued: 1 },
    queueNext: [song('Nights'), song('Myth'), song('Alison')],
    context: { uri: 'spotify:playlist:gold', name: 'golden hour', context_type: 'playlist' },
    track: null,
    play,
    refresh,
    removeFromQueue,
    clearQueue,
    moveInQueue,
  };
  people = { liveFriends: [], friends: [], avatarMap: {} };
  history = [record(2, 4), record(1, 90)];
  asked = [];
  liked = [];
  saved = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://bside');
    if (url.pathname === '/api/library/liked') {
      if (init?.body) saved.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ saved: liked }));
    }
    // Comes a moment later, or on a busy computer while a test still counts what is asked for.
    if (url.pathname === '/api/library/held') return new Response(JSON.stringify({ held: [] }));
    asked.push(url);
    const offset = Number(url.searchParams.get('offset'));
    const limit = Number(url.searchParams.get('limit'));
    const items = history.slice(offset, offset + limit);
    const page = { items, total: history.length, limit, offset, has_more: offset + limit < history.length };
    return new Response(JSON.stringify(page));
  });
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        reachEnd = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('the head', () => {
  it('has three tabs and a way to close it', async () => {
    await render('queue');
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    expect(tabs.map((el) => el.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    await act(async () => {
      tabs[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    expect(onTabChange).toHaveBeenCalledWith('friends');
    await click(container.querySelector('[aria-label="Close"]'));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('the queue', () => {
  it('passes the preview index of the selected copy, excluding the manual queue', async () => {
    const uri = 'spotify:playlist:gold';
    const songs = ['X', 'Myth', 'Myth', 'C', 'B'].map((id) => testSong(id));
    putOrder(uri, { state: 'new', songs });
    player.queueNext = [
      song('Nights'),
      { ...song('Myth'), order_index: 1 },
      { ...song('Myth'), order_index: 2 },
      { ...song('C'), order_index: 3 },
    ];
    await render('queue');
    const copies = [...shown().querySelectorAll('button')].filter((el) => el.textContent?.includes('Myth'));
    await click(copies[1]);
    expect(play).toHaveBeenLastCalledWith({
      context_uri: uri, skip_to_uri: 'spotify:track:Myth', skip_to_index: 2,
    });
  });

  it('keeps the preview when playing a later playlist song, leaving manual entries alone', async () => {
    const uri = 'spotify:playlist:gold';
    const songs = ['Nights', 'Myth', 'Alison'].map((id) => testSong(id));
    putOrder(uri, { state: 'new', songs });
    await render('queue');
    await click(button('Alison'));
    expect(play).toHaveBeenLastCalledWith({ context_uri: uri, skip_to_uri: 'spotify:track:Alison' });
    await click(button('Nights'));
    expect(play).toHaveBeenLastCalledWith({ queue_item: { index: 0, uri: 'spotify:track:Nights' } });
  });

  it('leaves the DJ on when one of its songs is pressed', async () => {
    const uri = 'spotify:playlist:37i9dQZF1EYkqdzj48dyYq';
    player.context = { uri, name: 'DJ', context_type: 'dj' };
    await render('queue');
    await click(button('Myth'));
    expect(play).toHaveBeenCalledWith({ queue_item: { index: 1, uri: 'spotify:track:Myth' } });
  });

  it('says what was added and what follows from where, and plays what is pressed', async () => {
    await render('queue');
    expect(text()).toMatch(/^Next from golden hourClear queueNights.*Added by handMyth.*Alison/);
    await click(button('Myth'));
    expect(play).toHaveBeenCalledWith({ queue_item: { index: 1, uri: 'spotify:track:Myth' } });
    await click(shown().querySelector('[role="link"]'));
    expect(open).toHaveBeenCalledWith('spotify:playlist:gold');
  });

  it('skips to the selected occurrence in a mixed queue, also through the menu', async () => {
    player.queueNext = [
      { ...song('Myth'), is_queued: false, context_uid: 'first' },
      { ...song('Myth'), is_queued: true, queue_id: 'manual' },
      { ...song('Myth'), is_queued: false, context_uid: 'last' },
    ];
    await render('queue');
    const rows = shown().querySelectorAll('li');
    expect(rows).toHaveLength(3);
    expect(shown().querySelectorAll('[title="Added by hand"]')).toHaveLength(1);
    expect(rows[1].querySelector('[title="Added by hand"]')).not.toBeNull();
    await click(rows[2].querySelector('[data-row-play]'));
    expect(play).toHaveBeenLastCalledWith({
      queue_item: { index: 2, uri: 'spotify:track:Myth', uid: 'last' },
    });
    await rightClick(rows[1].querySelector('[data-row-play]')!);
    await choose('Play');
    expect(play).toHaveBeenLastCalledWith({
      queue_item: { index: 1, uri: 'spotify:track:Myth', uid: 'manual' },
    });
  });

  it('clears only user-added songs with the Clear queue button, and hides it when none are added or in a Jam', async () => {
    await render('queue');
    await click(button('Clear queue'));
    expect(clearQueue).toHaveBeenCalledOnce();
    expect(play).not.toHaveBeenCalled();

    // Hidden when nothing was added by hand.
    player = { ...player, snapshot: { queued: 0 }, queueNext: [song('Myth'), song('Alison')] };
    await render('queue');
    expect(button('Clear queue')).toBeUndefined();
  });

  it('has the plus next to every song that Spotify can keep, and plays nothing with it', async () => {
    const talk = { ...song('Talk'), uri: 'spotify:episode:1' };
    player = { ...player, queueNext: [song('Nights'), talk] };
    await render('queue');
    await lookUp();
    expect(named('Save Talk to Liked Songs')).toBeNull();
    await click(named('Save Nights to Liked Songs'));
    expect(saved).toEqual([{ uris: ['spotify:track:Nights'], saved: true }]);
    expect(named('Choose playlists for Nights')).not.toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it('takes out what somebody added, with the cross and from the menu', async () => {
    const nights = {
      ...song('Nights'),
      queue_id: 'q7',
      artists: [{ uri: 'spotify:artist:f', name: 'Frank Ocean' }],
      album_name: 'Blonde',
      album_uri: 'spotify:album:b',
    };
    player = { ...player, queueNext: [nights, song('Myth')] };
    await render('queue');
    // It follows by itself.
    expect(named('Remove Myth from the queue')).toBeNull();
    await click(named('Remove Nights from the queue'));
    const gone = { queue_id: 'q7', track_uri: 'spotify:track:Nights' };
    expect(removeFromQueue).toHaveBeenLastCalledWith(gone);

    await rightClick(button('Nights'));
    expect(menu()).toEqual([
      'Play',
      'Add to queue',
      'Add to playlist',
      'Save to Liked Songs',
      'Remove from queue',
      'Go to radio',
      'Go to Frank Ocean',
      'Go to Blonde',
      'Open in Spotify',
      'Copy Spotify link',
    ]);
    await choose('Remove from queue');
    expect(removeFromQueue).toHaveBeenCalledTimes(2);
    expect(play).not.toHaveBeenCalled();
  });

  it('looks for news whenever it is shown', async () => {
    await render('friends');
    expect(refresh).not.toHaveBeenCalled();
    await render('queue');
    await render('history');
    await render('queue');
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('says so in one line when nothing is there', async () => {
    player = { ...player, queueNext: [], context: null };
    await render('queue');
    expect(text()).toMatch(/^Nothing is up next\./);
  });

  it('shows the guest who added a song, and leads to the party', async () => {
    const request = {
      track_uri: 'spotify:track:Nights',
      guest_name: 'Jordan',
      status: 'pending',
      queued_at_ms: 1,
    };
    await render('queue', { party: party(1, [request]) });
    expect(button('Nights')!.closest('li')!.textContent).toContain('Added by Jordan');
    expect(button('Party queue')!.textContent).toContain('1 guest');
    expect(button('Jam')).toBeUndefined();
    await click(button('Party queue'));
    expect(onOpenParty).toHaveBeenCalledOnce();
    await render('queue', { party: party(2) });
    expect(button('Party queue')!.textContent).toContain('2 guests');
  });

  it('offers a Jam and a party while there is neither', async () => {
    await render('queue');
    await click(button('Listen together in a Jam'));
    await click(button('Let guests add songs'));
    expect(onOpenJam).toHaveBeenCalledOnce();
    expect(onOpenParty).toHaveBeenCalledOnce();
  });

  it('shows the full Jam queue, lets controlling users jump/clear, and keeps Add to queue for restricted guests', async () => {
    const state = {
      role: 'member',
      sync: 'in_sync',
      can_control: false,
      context: {
        uri: 'spotify:playlist:jamlist',
        name: 'Late Night',
        context_type: 'playlist',
        image_url: null,
      },
      people: [],
      queue: [
        {
          ...song('For everyone'),
          id: 1,
          is_queued: true,
          queue_id: 'q1',
          added_by: 'Maya',
          is_mine: false,
          artists: [{ uri: 'spotify:artist:f', name: 'Frank Ocean' }],
          album_uri: 'spotify:album:b',
          album_name: 'Blonde',
        },
        { ...song('Mine'), id: 2, is_queued: true, queue_id: 'q2', added_by: 'Robin', is_mine: true },
        {
          ...song('Next track'),
          id: null,
          is_queued: false,
          context_uid: 'c3',
          added_by: null,
          is_mine: false,
        },
      ],
    } as unknown as JamState;
    const playQueueItem = vi.fn(() => Promise.resolve(true));
    const removeSong = vi.fn(() => Promise.resolve(true));
    const clearJamQueue = vi.fn(() => Promise.resolve(true));
    const jam = (more: Partial<JamState>) =>
      ({
        state: { ...state, ...more },
        isOn: true,
        playQueueItem,
        removeSong,
        clearQueue: clearJamQueue,
        moveSong: vi.fn(() => Promise.resolve(true)),
      }) as unknown as UseJamResult;
    await render('queue', { jam: jam({}) });
    expect(text()).toContain('Next from Late Night');
    expect(text()).toContain('For everyone');
    expect(text()).toContain('Added by Maya');
    expect(text()).toContain('Next track');
    expect(text()).not.toContain('Nights');
    expect(button('Clear queue')).toBeUndefined();
    expect(button('For everyone')).toBeUndefined();
    await rightClick(shown().querySelector('[title^="For everyone"]')!);
    expect(menu()).toEqual([
      'Add to queue',
      'Add to playlist',
      'Save to Liked Songs',
      'Go to Frank Ocean',
      'Go to Blonde',
      'Open in Spotify',
      'Copy Spotify link',
    ]);
    expect(named('Remove For everyone from the queue')).toBeNull();
    expect(named('Remove Next track from the queue')).toBeNull();
    await click(named('Remove Mine from the queue'));
    expect(removeSong).toHaveBeenCalledExactlyOnceWith({
      id: 2,
      queue_id: 'q2',
      track_uri: 'spotify:track:Mine',
    });
    expect(removeFromQueue).not.toHaveBeenCalled();
    await lookUp();
    expect(named('Save For everyone to Liked Songs')).not.toBeNull();
    expect(button('Let guests')).toBeUndefined();
    await click(button('Open the Jam'));
    expect(onOpenJam).toHaveBeenCalledOnce();

    // Controlling members can click any queue song to jump and can clear manual entries via Jam endpoints.
    await render('queue', { jam: jam({ can_control: true }) });
    await click(button('Next track'));
    expect(playQueueItem).toHaveBeenCalledExactlyOnceWith({
      index: 2,
      uri: 'spotify:track:Next track',
      uid: 'c3',
    });
    expect(play).not.toHaveBeenCalled();
    await click(button('Clear queue'));
    expect(clearJamQueue).toHaveBeenCalledOnce();
    expect(clearQueue).not.toHaveBeenCalled();

    // Whoever left has a player of their own again.
    await render('queue', { jam: jam({ sync: 'stepped_out' }) });
    expect(text()).not.toContain('For everyone');
    expect(button('Nights')).toBeDefined();
  });

  it('drags songs added by hand to reorder them, without playing on drop', async () => {
    const queued = (id: string) => ({ ...song(id), queue_id: `q-${id}` });
    let finishMove!: (value: { ok: true }) => void;
    moveInQueue.mockImplementationOnce(
      () => new Promise((resolve) => { finishMove = resolve; }),
    );
    player = {
      ...player,
      snapshot: { queued: 3 },
      queueNext: [queued('First'), queued('Second'), queued('Third'), song('FromPlaylist')],
    };
    await render('queue');

    const lists = shown().querySelectorAll('ol');
    const list = lists[0]!;
    expect(lists).toHaveLength(1);
    const scroller = shown().firstElementChild as HTMLElement;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 200));
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 400));

    const pointer = (type: string, y: number, buttons = 1, pointerType = 'mouse') => {
      const event = new MouseEvent(type, { bubbles: true, clientX: 60, clientY: y, button: 0, buttons });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      return event;
    };

    // Drag Third (row 2, y=125) above First (gap 0, y=5).
    await act(async () => {
      button('Third')!.dispatchEvent(pointer('pointerdown', 125));
      window.dispatchEvent(pointer('pointermove', 80));
      window.dispatchEvent(pointer('pointermove', 5));
      window.dispatchEvent(pointer('pointerup', 5, 0));
      // A stray synthetic click right after pointerup must not play the song.
      button('Third')!.click();
    });

    expect(moveInQueue).toHaveBeenCalledExactlyOnceWith({
      from_index: 2,
      to_index: 0,
      queue_id: 'q-Third',
      track_uri: 'spotify:track:Third',
      before_queue_id: 'q-First',
      before_track_uri: 'spotify:track:First',
    });
    expect(play).not.toHaveBeenCalled();
    // Optimistically reordered immediately while the request is in flight.
    const names = [...list.querySelectorAll('li')].map((li) => li.textContent);
    expect(names[0]).toContain('Third');
    expect(names[1]).toContain('First');
    expect(names[2]).toContain('Second');

    await act(async () => finishMove({ ok: true }));

    // Move the first row just before the playlist song.
    moveInQueue.mockClear();
    await act(async () => {
      button('First')!.dispatchEvent(pointer('pointerdown', 25));
      window.dispatchEvent(pointer('pointermove', 90));
      window.dispatchEvent(pointer('pointermove', 148));
      window.dispatchEvent(pointer('pointerup', 148, 0));
    });
    expect(moveInQueue).toHaveBeenCalledExactlyOnceWith({
      from_index: 0,
      to_index: 3,
      before_track_uri: 'spotify:track:FromPlaylist',
      queue_id: 'q-First',
      track_uri: 'spotify:track:First',
    });

    // Escape cancels an active drag without calling moveInQueue.
    moveInQueue.mockClear();
    await act(async () => {
      button('Second')!.dispatchEvent(pointer('pointerdown', 75));
      window.dispatchEvent(pointer('pointermove', 10));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      window.dispatchEvent(pointer('pointerup', 10, 0));
    });
    expect(moveInQueue).not.toHaveBeenCalled();
  });

  it('drags upcoming songs from Next from even when nothing was added by hand, and survives WebKit pointer-capture errors', async () => {
    player = {
      ...player,
      snapshot: { queued: 0 },
      queueNext: [song('Alpha'), song('Beta'), song('Gamma')],
    };
    await render('queue');

    const nextList = shown().querySelector('ol')!;
    const scroller = shown().firstElementChild as HTMLElement;
    const host = nextList.closest('div')!;
    vi.spyOn(nextList, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 280, 150));
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 400));
    // Simulate WebKit throwing on setPointerCapture and firing lostpointercapture.
    host.setPointerCapture = vi.fn(() => {
      throw new DOMException('capture failed', 'InvalidStateError');
    });

    const pointer = (type: string, y: number, buttons = 1, pointerType = 'mouse') => {
      const event = new MouseEvent(type, { bubbles: true, clientX: 60, clientY: y, button: 0, buttons });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      return event;
    };

    // Drag Gamma (index 2) above Alpha (gap 0).
    await act(async () => {
      button('Gamma')!.dispatchEvent(pointer('pointerdown', 165));
      window.dispatchEvent(pointer('pointermove', 110));
      host.dispatchEvent(new Event('lostpointercapture'));
      window.dispatchEvent(pointer('pointermove', 45));
      window.dispatchEvent(pointer('pointerup', 45, 0));
    });

    expect(moveInQueue).toHaveBeenCalledExactlyOnceWith({
      track_uri: 'spotify:track:Gamma',
      from_index: 2,
      before_track_uri: 'spotify:track:Alpha',
      to_index: 0,
    });
    expect(play).not.toHaveBeenCalled();

    // Touch drag works from the grip handle, while touching the row body does not hijack scroll.
    moveInQueue.mockClear();
    await act(async () => {
      button('Beta')!.dispatchEvent(pointer('pointerdown', 115, 1, 'touch'));
      window.dispatchEvent(pointer('pointermove', 45, 1, 'touch'));
      window.dispatchEvent(pointer('pointerup', 45, 0, 'touch'));
    });
    expect(moveInQueue).not.toHaveBeenCalled();

    const grips = shown().querySelectorAll('[data-row-drag]');
    await act(async () => {
      grips[1]!.dispatchEvent(pointer('pointerdown', 115, 1, 'touch'));
      window.dispatchEvent(pointer('pointermove', 45, 1, 'touch'));
      window.dispatchEvent(pointer('pointerup', 45, 0, 'touch'));
    });
    expect(moveInQueue).toHaveBeenCalledExactlyOnceWith({
      track_uri: 'spotify:track:Beta',
      from_index: 1,
      before_track_uri: 'spotify:track:Alpha',
      to_index: 0,
    });

    // A normal click outside the queue right after a drag is not swallowed.
    const closeBtn = container.querySelector('[aria-label="Close"]') as HTMLElement;
    await act(async () => {
      closeBtn.dispatchEvent(pointer('pointerdown', 10));
      closeBtn.click();
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('reorders playlist songs without giving them a manual badge or Clear queue during the move', async () => {
    let finishMove!: (value: { ok: true }) => void;
    moveInQueue.mockImplementationOnce(
      () => new Promise((resolve) => { finishMove = resolve; }),
    );
    player = {
      ...player,
      snapshot: { queued: 0 },
      queueNext: [song('Alpha'), song('Beta'), song('Gamma')],
    };
    await render('queue');

    const nextList = shown().querySelector('ol')!;
    const scroller = shown().firstElementChild as HTMLElement;
    vi.spyOn(nextList, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 280, 150));
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 400));

    const pointer = (type: string, y: number, buttons = 1) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: 60, clientY: y, button: 0, buttons });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      Object.defineProperty(event, 'pointerType', { value: 'mouse' });
      return event;
    };

    await act(async () => {
      button('Gamma')!.dispatchEvent(pointer('pointerdown', 165));
      window.dispatchEvent(pointer('pointermove', 45));
    });
    // While dragging, [data-drag-active] is mounted so panel Escape handlers yield.
    expect(document.querySelector('[data-drag-active]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(pointer('pointerup', 45, 0));
    });

    const check = () => {
      expect(shown().querySelectorAll('ol')).toHaveLength(1);
      expect(shown().querySelector('li')!.textContent).toContain('Gamma');
      expect(shown().querySelector('[title="Added by hand"]')).toBeNull();
      expect(button('Clear queue')).toBeUndefined();
    };
    check();
    player = { ...player, queueNext: [song('Gamma'), song('Alpha'), song('Beta')] };
    await render('queue');
    check();
    await act(async () => finishMove({ ok: true }));
  });

  it('keeps the marker, removal and play target on the moved manual entry', async () => {
    let finishMove!: (value: { ok: true }) => void;
    moveInQueue.mockImplementationOnce(
      () => new Promise((resolve) => { finishMove = resolve; }),
    );
    player.queueNext = [
      { ...song('Nights'), is_queued: true, queue_id: 'q1' },
      { ...song('Myth'), is_queued: false },
      { ...song('Alison'), is_queued: false },
    ];
    await render('queue');
    await act(async () => {
      button('Nights')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
      );
    });
    expect(moveInQueue).toHaveBeenCalledExactlyOnceWith({
      queue_id: 'q1', track_uri: 'spotify:track:Nights', from_index: 0,
      before_track_uri: 'spotify:track:Alison', to_index: 2,
    });
    const rows = shown().querySelectorAll('li');
    expect(rows[0].textContent).toContain('Myth');
    expect(rows[0].querySelector('[title="Added by hand"]')).toBeNull();
    expect(rows[1].querySelector('[title="Added by hand"]')).not.toBeNull();
    expect(rows[1].contains(named('Remove Nights from the queue'))).toBe(true);
    await click(button('Nights'));
    expect(play).toHaveBeenLastCalledWith({
      queue_item: { index: 1, uri: 'spotify:track:Nights', uid: 'q1' },
    });
    await act(async () => finishMove({ ok: true }));
  });

  it('reorders queued songs with Alt and the arrow keys', async () => {
    const queued = (id: string) => ({ ...song(id), queue_id: `q-${id}` });
    player = {
      ...player,
      snapshot: { queued: 3 },
      queueNext: [queued('One'), queued('Two'), queued('Three')],
    };
    await render('queue');

    const two = button('Two')!;
    two.focus();
    await act(async () => {
      two.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    });
    expect(moveInQueue).toHaveBeenCalledExactlyOnceWith({
      from_index: 1,
      to_index: 0,
      queue_id: 'q-Two',
      track_uri: 'spotify:track:Two',
      before_queue_id: 'q-One',
      before_track_uri: 'spotify:track:One',
    });
  });

  it('drags songs in a Jam queue only when allowed to control', async () => {
    const moveSong = vi.fn(() => Promise.resolve(true));
    const state = {
      role: 'host',
      sync: 'in_sync',
      can_control: true,
      people: [],
      queue: [
        { ...song('Alpha'), id: 10, is_queued: true, queue_id: 'q10', added_by: 'Maya', is_mine: true },
        { ...song('Beta'), id: 20, is_queued: true, queue_id: 'q20', added_by: 'Robin', is_mine: false },
      ],
    } as unknown as JamState;
    const jam = (canControl: boolean) =>
      ({
        state: { ...state, can_control: canControl },
        isOn: true,
        playQueueItem: vi.fn(() => Promise.resolve(true)),
        moveSong,
        removeSong: vi.fn(() => Promise.resolve(true)),
        clearQueue: vi.fn(() => Promise.resolve(true)),
      }) as unknown as UseJamResult;

    await render('queue', { jam: jam(false) });
    let list = shown().querySelector('ol')!;
    let scroller = shown().firstElementChild as HTMLElement;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 100));
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 400));
    const pointer = (type: string, y: number, buttons = 1) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: 60, clientY: y, button: 0, buttons });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      Object.defineProperty(event, 'pointerType', { value: 'mouse' });
      return event;
    };

    await act(async () => {
      list.querySelectorAll('li')[1].firstElementChild!.dispatchEvent(pointer('pointerdown', 75));
      window.dispatchEvent(pointer('pointermove', 5));
      window.dispatchEvent(pointer('pointerup', 5, 0));
    });
    expect(moveSong).not.toHaveBeenCalled();

    await render('queue', { jam: jam(true) });
    list = shown().querySelector('ol')!;
    scroller = shown().firstElementChild as HTMLElement;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 100));
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 400));

    await act(async () => {
      list.querySelectorAll('li')[1].firstElementChild!.dispatchEvent(pointer('pointerdown', 75));
      window.dispatchEvent(pointer('pointermove', 5));
      window.dispatchEvent(pointer('pointerup', 5, 0));
    });
    expect(moveSong).toHaveBeenCalledExactlyOnceWith({
      track_uri: 'spotify:track:Beta',
      queue_id: 'q20',
      from_index: 1,
      before_queue_id: 'q10',
      before_track_uri: 'spotify:track:Alpha',
      to_index: 0,
    });
    expect(moveInQueue).not.toHaveBeenCalled();
  });
});

describe('friends', () => {
  it('lists who plays, then the others by how long ago that was', async () => {
    const live = [friend('kiki', true, 2), friend('maya', true, 1)];
    people = {
      ...people,
      liveFriends: live,
      friends: [friend('noor', false, 70), ...live, friend('ren', false, 12)],
    };
    await render('friends');
    const rows = [...shown().querySelectorAll('button')].map((el) => el.textContent);
    expect(rows.map((row) => /kiki|maya|ren|noor/.exec(row!)![0])).toEqual([
      'kiki',
      'maya',
      'ren',
      'noor',
    ]);
    expect(rows[0]).toContain('kikis song, Somebody');
    expect(rows[2]).toContain('rens song, 12 min ago');
    expect(rows[3]).toContain('noors song, 1 h ago');
    expect(button('maya')!.querySelector('[aria-label="You listen along"]')).not.toBeNull();
    expect(button('kiki')!.querySelector('[aria-label="You listen along"]')).toBeNull();
  });

  it('opens their page, and has the menu with a right click', async () => {
    const kiki = {
      ...friend('kiki', true, 2),
      artists: [{ uri: 'spotify:artist:s', name: 'Somebody' }],
    };
    people = { ...people, liveFriends: [kiki], friends: [kiki] };
    await render('friends');
    await click(button('kiki'));
    expect(open).toHaveBeenCalledWith('spotify:user:kiki');
    await rightClick(button('kiki'));
    expect(menu().slice(0, 6)).toEqual([
      'Play',
      'Add to queue',
      'Add to playlist',
      'Save to Liked Songs',
      'Listen along with kiki',
      'Open kiki',
    ]);
    await choose('Go to Somebody');
    expect(open).toHaveBeenLastCalledWith('spotify:artist:s');
  });

  it('says so in one line when nobody is there', async () => {
    await render('friends');
    expect(text()).toBe('None of your friends are here yet.');
  });
});

describe('the history', () => {
  it('asks for what the account itself played, only when it is shown', async () => {
    await render('queue');
    expect(asked).toEqual([]);
    await render('history');
    expect(asked).toHaveLength(1);
    expect(asked[0].searchParams.get('users')).toBe(SELF);
    expect(text()).toBe('Song 2Artist4 minSong 1Artist1 h');
    await click(button('Song 1'));
    expect(play).toHaveBeenCalledWith({ track_uri: 'spotify:track:1' });
    await rightClick(button('Song 1'));
    expect(menu().slice(0, 2)).toEqual(['Play', 'Add to queue']);
  });

  it('asks once for all it missed while another tab was open, and for nothing if that is nothing', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await render('history');
    await render('friends');
    await render('history');
    expect(asked).toHaveLength(1);

    await render('friends', {}, 1);
    history = [record(3, 0), ...history];
    await render('friends', {}, 2);
    expect(asked).toHaveLength(1);
    await render('history', {}, 2);
    expect(asked).toHaveLength(2);
    expect(text()).toMatch(/^Song 3Artistnow/);
  });

  it('asks for what was played while the panel was closed', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await render('history');
    await act(async () => root.render(null));
    history = [record(3, 0), ...history];
    await render('history', {}, 1);
    expect(asked).toHaveLength(2);
    expect(text()).toMatch(/^Song 3Artistnow/);
  });

  it('asks again if another tab was opened before the answer was there', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await render('history');
    const answering = globalThis.fetch;
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    await render('history', {}, 1);
    await render('friends', {}, 1);
    vi.stubGlobal('fetch', answering);
    history = [record(3, 0), ...history];
    await render('history', {}, 1);
    expect(text()).toMatch(/^Song 3Artistnow/);
  });

  it('shows which songs are saved', async () => {
    liked = ['spotify:track:2'];
    await render('history');
    await lookUp();
    expect(named('Choose playlists for Song 2')).not.toBeNull();
    expect(named('Save Song 1 to Liked Songs')).not.toBeNull();
  });

  it('puts a song that comes in on top, and leaves those who have scrolled where they are', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await render('history');
    const scroller = shown().firstElementChild as HTMLElement;
    scroller.scrollTop = 40;
    history = [record(3, 0), ...history];
    await render('history', {}, 1);
    expect(text()).toMatch(/^Song 3Artistnow/);
    expect(scroller.scrollTop).toBe(90);
  });

  it('asks for more near the end until there is no more', async () => {
    history = Array.from({ length: 70 }, (_, index) => record(100 - index, index));
    await render('history');
    await act(async () => reachEnd());
    expect(asked.map((url) => url.searchParams.get('offset'))).toEqual(['0', '50']);
    const list = shown().querySelector<HTMLElement>('[style*="height"]')!;
    expect(list.style.height).toBe(`${70 * 50}px`);
    await act(async () => reachEnd());
    expect(asked).toHaveLength(2);
  });

  it('counts the minutes on its own', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      history = [record(1, 4)];
      await render('history');
      expect(text()).toContain('4 min');
      act(() => void vi.advanceTimersByTime(MIN));
      expect(text()).toContain('5 min');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so in one line when there is nothing', async () => {
    history = [];
    await render('history');
    expect(text()).toBe('What you play shows up here.');
  });
});
