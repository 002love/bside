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
    clearError: vi.fn(),
    start: done(),
    join: done(),
    leave: done(),
    rejoin: done(),
    setEveryoneControls: done(),
    removePerson: done(),
    addSong: done(),
    moveSong: done(),
    removeSong: done(),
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

  it('lets everyone sort the queue, also with the keyboard', async () => {
    await render(LISTENING);
    const press = (id: number, key: string) =>
      act(async () => {
        byLabel(`Move Song ${id}. Use the arrow keys.`)!.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true }),
        );
      });
    await press(3, 'ArrowUp');
    expect(jam.moveSong).toHaveBeenLastCalledWith(3, 2);
    await press(2, 'ArrowDown');
    expect(jam.moveSong).toHaveBeenLastCalledWith(2, null);
    await press(1, 'ArrowUp');
    expect(jam.moveSong).toHaveBeenCalledTimes(2);
    await click(byLabel('Remove Song 2'));
    expect(jam.removeSong).toHaveBeenCalledWith(2);
    await openMenu();
    expect(document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
    await click(button('Leave'));
    expect(jam.leave).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledOnce();
  });

  it('leaves only the own songs to those who may not control', async () => {
    const queue = [song(1), song(2, { is_mine: true })];
    await render({ ...LISTENING, everyone_controls: false, can_control: false, queue });
    expect(container.textContent).toContain('Maya controls the music. You can add songs.');
    expect(byLabel('Remove Song 1')).toBeNull();
    expect(byLabel('Remove Song 2')).not.toBeNull();
    expect(byLabel('Move Song 2. Use the arrow keys.')).toBeNull();
  });

  it('offers the way back to somebody who stepped out', async () => {
    await render({ ...LISTENING, sync: 'stepped_out' });
    await click(button('Listen again'));
    expect(jam.rejoin).toHaveBeenCalledOnce();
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

  it('keeps a long queue short', async () => {
    await render({ ...HOSTING, queue: Array.from({ length: 12 }, (_, n) => song(n + 1)) });
    expect(byLabel('Remove Song 8')).not.toBeNull();
    expect(byLabel('Remove Song 9')).toBeNull();
    await click(button('Show 4 more'));
    expect(byLabel('Remove Song 12')).not.toBeNull();
  });
});
