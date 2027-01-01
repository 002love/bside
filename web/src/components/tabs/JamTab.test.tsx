// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import QRCode from 'qrcode';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { UseJamResult } from '@/hooks/useJam';
import type { JamPerson, JamSong, JamState } from '@/types/jam';
import { JamTab } from './JamTab';

// Pictures come straight from their source here, like on any other computer.
vi.mock('@/lib/pictures', () => ({ pictureUrl: (url: string) => url }));
const soloist = vi.hoisted(() => ({
  status: null as { available: boolean; supported: boolean; has_key: boolean; phase: string } | null,
}));
vi.mock('@/hooks/useSoloist', () => ({ useSoloist: () => soloist }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LINK = 'https://relay.example/p/ABCD2345';

const song = (id: number, more: Partial<JamSong> = {}): JamSong => ({
  id,
  is_queued: true,
  uri: `spotify:track:${id}`,
  name: `Song ${id}`,
  artist_name: 'Artist',
  cover_url: null,
  duration_ms: 200_000,
  added_by: 'Sam',
  is_mine: false,
  ...more,
});

const maya: JamPerson = { id: 0, name: 'Maya', sync: 'in_sync', is_host: true, is_you: true };
const sam: JamPerson = {
  id: 1,
  name: 'Sam',
  sync: 'in_sync',
  is_host: false,
  is_you: false,
  guest_id: 'r_sam',
};

const NO_JAM: JamState = {
  role: 'none',
  can_start: true,
  connection: 'off',
  message: null,
  ended: null,
  link: null,
  name: '',
  everyone_controls: false,
  can_control: false,
  people: [],
  track: null,
  context: null,
  shuffle: false,
  smart_shuffle: false,
  repeat_mode: 'off',
  added_by: null,
  is_playing: false,
  position_ms: 0,
  position_timestamp_ms: 0,
  queue: [],
  sync: 'waiting',
  on_a_break: false,
  drift_ms: null,
};

const HOSTING: JamState = {
  ...NO_JAM,
  role: 'host',
  connection: 'online',
  link: LINK,
  name: 'Maya’s Jam',
  everyone_controls: true,
  can_control: true,
  people: [maya, sam],
  track: song(100, { name: 'Now playing' }),
  is_playing: true,
  sync: 'in_sync',
  queue: [song(1), song(2), song(3)],
};

const LISTENING: JamState = {
  ...HOSTING,
  role: 'member',
  people: [
    { ...maya, is_you: false },
    { ...sam, is_you: true, guest_id: undefined },
  ],
};

let container: HTMLDivElement;
let root: Root;
let jam: UseJamResult;
let onExit: Mock<() => void>;
let onOpenLink: Mock<(link: string | null) => void>;
let onOpenPlayerSettings: Mock<() => void>;

const render = (state: JamState, more: Partial<UseJamResult> = {}) => {
  const done = () => vi.fn(() => Promise.resolve(true));
  jam = {
    state,
    isOn: state.role !== 'none',
    pending: null,
    error: null,
    errorAction: null,
    errorStatus: null,
    clearError: vi.fn(),
    start: done(),
    join: done(),
    leave: done(),
    rejoin: done(),
    setEveryoneControls: done(),
    setPreferredProtocol: done(),
    removePerson: done(),
    addSong: done(),
    playQueueItem: done(),
    moveSong: done(),
    removeSong: done(),
    clearQueue: done(),
    ...more,
  };
  onOpenLink = vi.fn();
  onOpenPlayerSettings = vi.fn();
  return act(async () =>
    root.render(
      <JamTab
        jam={jam}
        onExit={onExit}
        profile={null}
        onOpenLink={onOpenLink}
        onOpenPlayerSettings={onOpenPlayerSettings}
      />,
    ),
  );
};
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
const openMenu = () => click(byLabel('More about this Jam'));
const type = (input: HTMLInputElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const click = (el: HTMLElement | null | undefined) => act(async () => el!.click());

beforeEach(() => {
  onExit = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('without a Jam', () => {
  it('starts one, or asks about the one behind a link', async () => {
    await render(NO_JAM);
    await click(button('Start a Jam'));
    expect(jam.start).toHaveBeenCalledOnce();

    const input = container.querySelector('input')!;
    await type(input, 'https://open.spotify.com/track/1');
    expect(onOpenLink).not.toHaveBeenCalled();
    await act(async () => input.form!.requestSubmit());
    expect(container.textContent).toContain('This is not a link to a Jam.');
    await type(input, ` ${LINK}`);
    expect(onOpenLink).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(jam.join).not.toHaveBeenCalled();
  });

  it('shows the room as soon as somebody starts one', async () => {
    await render(NO_JAM, { pending: 'start' });
    expect(button('Start a Jam')).toBeUndefined();
    expect(container.textContent).toContain('Making a link…');
    expect(button('Invite')!.disabled).toBe(true);
    await openMenu();
    expect(button('Show QR code')).toBeUndefined();
  });

  it('says how the last one was over, and what is missing', async () => {
    await render({ ...NO_JAM, ended: 'removed', can_start: false });
    expect(container.textContent).toContain('The host removed you from the Jam.');
    expect(container.textContent).toContain('A Jam needs a relay.');
    expect(button('Start a Jam')!.disabled).toBe(true);
  });

  it('switches Jam protocol, disables unavailable modes with hints, and handles 409 replace prompts', async () => {
    await render({
      ...NO_JAM,
      preferred_protocol: 'bside',
      can_start_bside: true,
      can_start_spotify: true,
    });
    await click(button('Spotify Jam'));
    expect(jam.setPreferredProtocol).toHaveBeenCalledExactlyOnceWith('spotify');

    // When only Spotify Jam can start, bside Jam is disabled with a helpful hint.
    await render({
      ...NO_JAM,
      preferred_protocol: 'bside',
      can_start: false,
      can_start_bside: false,
      can_start_spotify: true,
    });
    expect(button('bside Jam')!.disabled).toBe(true);
    expect(button('Spotify Jam')!.disabled).toBe(false);
    expect(container.textContent).toContain('Or switch to Spotify Jam.');

    // When starting goes through pending: 'start' (unmounting JamStart) and returns 409,
    // remounting JamStart still opens the replace confirmation dialog and sends replace_active: true.
    const spotifyReady: JamState = {
      ...NO_JAM,
      preferred_protocol: 'spotify',
      can_start: true,
      can_start_bside: true,
      can_start_spotify: true,
    };
    const startMock = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await render(spotifyReady, { start: startMock });
    await click(button('Start a Jam'));
    expect(startMock).toHaveBeenCalledExactlyOnceWith({ protocol: 'spotify' });
    // Simulates JamTab switching to optimistic JamRoom while pending === 'start'.
    await render(spotifyReady, { start: startMock, pending: 'start' });
    expect(button('Start a Jam')).toBeUndefined();
    // Simulates POST /api/jam/start returning 409 and JamStart remounting.
    await render(spotifyReady, {
      start: startMock,
      pending: null,
      error: 'Another Jam is active',
      errorAction: 'start',
      errorStatus: 409,
    });
    expect(document.body.textContent).toContain('Replace active Jam?');
    await click(button('Leave current Jam and start'));
    expect(startMock).toHaveBeenLastCalledWith({ protocol: 'spotify', replace_active: true });
  });
});

describe('in a Jam', () => {
  it('shows the host what plays, who is there and what comes next', async () => {
    await render(HOSTING);
    expect(container.querySelector('h1')!.textContent).toBe('Now playing');
    expect(container.textContent).toContain('In sync');
    expect(byLabel('In this Jam')!.textContent).toContain('Sam');
    await openMenu();
    await click(document.querySelector<HTMLElement>('[role="menuitemcheckbox"]'));
    expect(jam.setEveryoneControls).toHaveBeenCalledWith(false);
    await click(button('End Jam'));
    expect(jam.leave).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledOnce();
  });

  it('stays in the Jam if ending it fails', async () => {
    await render(HOSTING, { leave: async () => false });
    await openMenu();
    await click(button('End Jam'));
    expect(onExit).not.toHaveBeenCalled();
  });

  it('shows a QR code for the same link as Invite only on request', async () => {
    const create = vi.spyOn(QRCode, 'create');
    await render(LISTENING);
    expect(create).not.toHaveBeenCalled();
    await openMenu();
    await click(button('Show QR code'));
    expect(create).toHaveBeenCalledWith(LINK, expect.anything());
    expect(byLabel('QR code for the Jam link')?.querySelector('path')).toBeTruthy();
    await click(byLabel('Close'));
    expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    expect(onExit).not.toHaveBeenCalled();
  });

  it('lets the host remove people from the list of everyone', async () => {
    await render(HOSTING);
    expect(byLabel('Remove Sam from the Jam')).toBeNull();
    await click([...byLabel('In this Jam')!.querySelectorAll('button')].at(-1));
    expect(byLabel('Remove Maya from the Jam')).toBeNull();
    await click(byLabel('Remove Sam from the Jam'));
    expect(jam.removePerson).toHaveBeenCalledWith('r_sam');
  });

  it('shows as many people as fit and a number for the others', async () => {
    const guests = Array.from({ length: 49 }, (_, n) => ({
      ...sam,
      id: n + 1,
      name: `Guest ${n + 1}`,
      guest_id: `r_${n + 1}`,
    }));
    await render({ ...HOSTING, people: [maya, ...guests] });
    const rim = byLabel('In this Jam')!;
    expect(rim.querySelectorAll('li')).toHaveLength(7);
    expect(rim.textContent).toContain('+44');
    await openMenu();
    await click(button('Who is here (50)'));
    expect(byLabel('Remove Guest 49 from the Jam')).not.toBeNull();
  });

  it('has a free place that copies the link while nobody else is there', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await render({ ...HOSTING, people: [maya], queue: [] });
    const place = byLabel('In this Jam')!.querySelectorAll('button');
    await click(place[place.length - 1]);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(container.textContent).toContain('Link copied');
    await click(button('Join a friend’s Jam instead'));
    expect(onOpenLink).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('shows the picture of whoever added a song', async () => {
    const people = [maya, { ...sam, image_url: 'https://i.scdn.co/image/sam' }];
    await render({ ...HOSTING, people, queue: [song(1), song(2, { added_by: 'Gone' })] });
    const rows = document.querySelectorAll('section li');
    expect(rows[0].querySelector('img[src$="/sam"]')).not.toBeNull();
    expect(rows[1].querySelector('img')).toBeNull();
    expect(rows[1].textContent).toContain('Gone');
  });

  it('adds what the search finds, also with the keyboard', async () => {
    vi.useFakeTimers();
    const found = [1, 2].map((id) => ({
      uri: `spotify:track:f${id}`,
      name: `Found ${id}`,
      all_artists: 'Artist',
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items: found })))),
    );
    await render(HOSTING);
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    const press = (key: string) =>
      act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    await type(input, 'found');
    await act(async () => vi.advanceTimersByTimeAsync(400));
    vi.useRealTimers();
    expect(byLabel('Add Found 2 by Artist')).not.toBeNull();
    await press('ArrowDown');
    await press('Enter');
    expect(jam.addSong).toHaveBeenCalledExactlyOnceWith(found[1]);
    expect(input.value).toBe('');
  });

  it('lets everyone sort, jump and clear the queue when allowed to control', async () => {
    const queue = [
      song(1, { queue_id: 'q1' }),
      song(2, { queue_id: 'q2' }),
      song(3, { id: null, is_queued: false, added_by: null, context_uid: 'c3' }),
    ];
    await render({
      ...LISTENING,
      context: {
        uri: 'spotify:playlist:gold',
        name: 'golden hour',
        context_type: 'playlist',
        image_url: null,
      },
      queue,
    });
    expect(container.textContent).toContain('Next from golden hour');

    const press = (id: number, key: string) =>
      act(async () => {
        byLabel(`Move Song ${id}. Use the arrow keys.`)!.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true }),
        );
      });
    await press(3, 'ArrowUp');
    expect(jam.moveSong).toHaveBeenLastCalledWith({
      track_uri: 'spotify:track:3',
      queue_id: null,
      from_index: 2,
      before_queue_id: 'q2',
      before_track_uri: 'spotify:track:2',
      to_index: 1,
    });
    await press(2, 'ArrowDown');
    expect(jam.moveSong).toHaveBeenLastCalledWith({
      track_uri: 'spotify:track:2',
      queue_id: 'q2',
      from_index: 1,
      before_queue_id: null,
      before_track_uri: null,
      to_index: 3,
    });
    await press(1, 'ArrowUp');
    expect(jam.moveSong).toHaveBeenCalledTimes(2);

    // Upcoming context songs cannot be removed, only clicked to play or reordered.
    expect(byLabel('Remove Song 3')).toBeNull();
    await click(byLabel('Play Song 3'));
    expect(jam.playQueueItem).toHaveBeenLastCalledWith({
      index: 2,
      uri: 'spotify:track:3',
      uid: 'c3',
    });

    await click(byLabel('Remove Song 2'));
    expect(jam.removeSong).toHaveBeenCalledWith({
      id: 2,
      queue_id: 'q2',
      track_uri: 'spotify:track:2',
    });

    await click(button('Clear queue'));
    expect(jam.clearQueue).toHaveBeenCalledOnce();

    await openMenu();
    expect(document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
    await click(button('Leave'));
    expect(jam.leave).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledOnce();
  });

  it('leaves only the own songs to those who may not control', async () => {
    const queue = [
      song(1, { queue_id: 'q1' }),
      song(2, { is_mine: true, queue_id: 'q2' }),
      song(3, { id: null, is_queued: false, added_by: null, context_uid: 'c3' }),
    ];
    await render({ ...LISTENING, everyone_controls: false, can_control: false, queue });
    expect(container.textContent).toContain('Maya controls the music. You can add songs.');
    expect(container.textContent).toContain('Song 3');
    expect(button('Clear queue')).toBeUndefined();
    expect(byLabel('Play Song 1')).toBeNull();
    expect(byLabel('Remove Song 1')).toBeNull();
    expect(byLabel('Remove Song 2')).not.toBeNull();
    expect(byLabel('Remove Song 3')).toBeNull();
    expect(byLabel('Move Song 2. Use the arrow keys.')).toBeNull();
  });

  it('offers the way back to somebody who stepped out', async () => {
    await render({ ...LISTENING, sync: 'stepped_out' });
    await click(button('Listen again'));
    expect(jam.rejoin).toHaveBeenCalledOnce();
  });

  it('moves whoever paused away from the others', async () => {
    const kim: JamPerson = { ...sam, id: 2, name: 'Kim', guest_id: 'r_kim' };
    const places = async (people: JamPerson[]) => {
      await render({ ...HOSTING, people });
      return [...byLabel('In this Jam')!.children].map((place) => ({
        name: place.querySelector('[title]')!.getAttribute('title'),
        isAway: place.hasAttribute('data-away'),
      }));
    };
    expect(await places([maya, sam, kim])).toEqual([
      { name: 'Maya', isAway: false },
      { name: 'Sam', isAway: false },
      { name: 'Kim', isAway: false },
    ]);
    expect(await places([maya, { ...sam, sync: 'stepped_out' }, kim])).toEqual([
      { name: 'Maya', isAway: false },
      { name: 'Kim', isAway: false },
      { name: 'Sam', isAway: true },
    ]);
  });

  it('shows Spotify Jam badge, leads back after a pause, and confirms switching protocols', async () => {
    await render({
      ...LISTENING,
      protocol: 'spotify',
      can_start_bside: true,
      can_start_spotify: true,
      sync: 'stepped_out',
      on_a_break: true,
      drift_ms: null,
    });
    expect(container.textContent).toContain('Spotify Jam');
    await click(button('Listen again'));
    expect(jam.rejoin).toHaveBeenCalledOnce();

    await openMenu();
    await click(button('Switch to bside Jam'));
    expect(document.body.textContent).toContain('Switch to bside Jam?');
    await click(button('Leave current Jam and start'));
    expect(jam.start).toHaveBeenCalledExactlyOnceWith({
      protocol: 'bside',
      replace_active: true,
    });
  });

  it('shows errors inside the protocol-switch dialog and clears them on close', async () => {
    const activeSpotify: JamState = {
      ...LISTENING,
      protocol: 'spotify',
      can_start_bside: true,
      can_start_spotify: true,
    };
    const startMock = vi.fn(() => Promise.resolve(false));
    const clearError = vi.fn();
    await render(activeSpotify, { start: startMock, clearError });
    await openMenu();
    await click(button('Switch to bside Jam'));
    await click(button('Leave current Jam and start'));
    await render(activeSpotify, {
      start: startMock,
      clearError,
      error: 'Could not start bside Jam.',
      errorAction: 'start',
      errorStatus: 400,
    });
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe('Could not start bside Jam.');
    await click(button('Not now'));
    expect(clearError).toHaveBeenCalledOnce();
  });

  it('offers the built-in player when no Spotify device is open', async () => {
    soloist.status = { available: true, supported: true, has_key: false, phase: 'needs_key' };
    try {
      await render({ ...LISTENING, sync: 'no_device' });
      await click(button('Set up player'));
      expect(onOpenPlayerSettings).toHaveBeenCalledOnce();
    } finally {
      soloist.status = null;
    }
  });

  it('shows the full shared queue without truncating', async () => {
    const queue = [
      ...Array.from({ length: 6 }, (_, n) => song(n + 1, { queue_id: `q${n + 1}` })),
      ...Array.from({ length: 6 }, (_, n) =>
        song(n + 7, {
          id: null,
          is_queued: false,
          added_by: null,
          context_uid: `c${n + 7}`,
        }),
      ),
    ];
    await render({ ...HOSTING, queue });
    expect(byLabel('Remove Song 6')).not.toBeNull();
    expect(byLabel('Play Song 12')).not.toBeNull();
    expect(container.textContent).toContain('Song 12');
    expect(container.textContent).not.toContain('Show');
  });
});
