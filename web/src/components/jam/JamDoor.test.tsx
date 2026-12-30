// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UseJamResult } from '@/hooks/useJam';
import { lookIntoJam } from '@/lib/jamApi';
import type { JamLook, JamState } from '@/types/jam';
import { isFramed } from './framed';
import { JamDoor, type JamDoorProps } from './JamDoor';

vi.mock('@/lib/jamApi', async (original) => ({
  ...(await original<typeof import('@/lib/jamApi')>()),
  lookIntoJam: vi.fn(),
}));
vi.mock('./framed', () => ({ isFramed: vi.fn(() => false) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LINK = 'https://relay.example/p/ABCD2345';
const OTHER = 'https://relay.example/p/WXYZ6789';
const SPOTIFY_LINK = 'https://open.spotify.com/socialsession/2A3b4C5d';

const LOOK: JamLook = {
  status: 'open',
  name: "maya's Jam",
  people: ['maya', 'kiki', 'Theo'].map((name, index) => ({
    name,
    image_url: null,
    is_host: index === 0,
  })),
  track: {
    uri: 'spotify:track:1',
    name: 'Video Games',
    artist_name: 'Lana Del Rey',
    cover_url: null,
    duration_ms: 282_000,
  },
  is_playing: true,
  position_ms: 1_000,
  position_timestamp_ms: Date.now(),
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

let container: HTMLDivElement;
let root: Root;
let jam: UseJamResult;
let props: JamDoorProps;

const show = (more: Partial<JamDoorProps> = {}) => {
  props = { ...props, ...more };
  return act(async () => root.render(<JamDoor {...props} />));
};
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const open = async (link: string | null = LINK, state: Partial<JamState> = {}) => {
  jam.state = { ...NO_JAM, ...state };
  await show({ invite: { link } });
  await pass(500);
};
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
const click = (el: HTMLElement | null | undefined) => act(async () => el!.click());
const paste = (text: string, target: Element = document.body) =>
  act(async () => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { getData: () => text } });
    target.dispatchEvent(event);
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.mocked(isFramed).mockReturnValue(false);
  vi.mocked(lookIntoJam).mockReset().mockResolvedValue(LOOK);
  const done = () => vi.fn(() => Promise.resolve(true));
  jam = {
    state: NO_JAM,
    isOn: false,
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
  };
  props = {
    jam,
    profile: null,
    invite: null,
    isBlocked: false,
    onInvite: vi.fn(),
    onEnter: vi.fn(),
    onClose: vi.fn(),
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('an invitation', () => {
  it('shows who is there and waits for the button', async () => {
    await open();
    expect(dialog()!.textContent).toContain('Join maya’s Jam?');
    expect(dialog()!.textContent).toContain('Video Games by Lana Del Rey is playing.');
    expect(dialog()!.textContent).toContain('You hear it together with kiki and Theo.');
    await pass(60_000);
    expect(jam.join).not.toHaveBeenCalled();

    await click(button('Join'));
    expect(jam.leave).not.toHaveBeenCalled();
    expect(jam.join).toHaveBeenCalledExactlyOnceWith(LINK);
    // They see themselves among the others first.
    expect(button('You are in')).toBeDefined();
    expect(props.onEnter).not.toHaveBeenCalled();
    await pass(1_000);
    expect(props.onEnter).toHaveBeenCalledOnce();
  });

  it('ignores a click that comes too soon to be meant', async () => {
    await show({ invite: { link: LINK } });
    await pass(200);
    await click(button('Join'));
    expect(jam.join).not.toHaveBeenCalled();
    await pass(300);
    await click(button('Join'));
    expect(jam.join).toHaveBeenCalledOnce();
  });

  it('does not put the focus on the button', async () => {
    await open();
    expect(document.activeElement).toBe(dialog());
  });

  it('can be turned down', async () => {
    await open();
    await click(button('Not now'));
    expect(jam.join).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it('stays there if joining does not work, and says why', async () => {
    await open();
    vi.mocked(jam.join).mockResolvedValue(false);
    jam.error = 'The relay cannot be reached.';
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await click(button('Join'));
    await show();
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(jam.error);
    expect(button('Join')).toBeDefined();
    await pass(1_000);
    expect(props.onEnter).not.toHaveBeenCalled();
    await click(button('Not now'));
    expect(jam.clearError).toHaveBeenCalledOnce();
  });

  it('confirms replacing an active host Jam and passes replace_active: true', async () => {
    await open(OTHER, { role: 'host', protocol: 'bside', link: LINK });
    expect(dialog()!.textContent).toContain('bside Jam');
    expect(dialog()!.textContent).toContain('It ends for everyone in it');
    await click(button('End current Jam and join'));
    expect(jam.leave).not.toHaveBeenCalled();
    expect(jam.join).toHaveBeenCalledExactlyOnceWith(OTHER, { replace_active: true });
  });

  it('confirms replacing an active member Jam and passes replace_active: true', async () => {
    await open(SPOTIFY_LINK, { role: 'member', protocol: 'bside', link: LINK });
    expect(dialog()!.textContent).toContain('Spotify Jam');
    expect(dialog()!.textContent).toContain('Leave it and join this one?');
    await click(button('Leave current Jam and join'));
    expect(jam.join).toHaveBeenCalledExactlyOnceWith(SPOTIFY_LINK, { replace_active: true });
  });

  it('prompts to replace when join returns 409 conflict', async () => {
    await open(SPOTIFY_LINK);
    vi.mocked(jam.join).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    jam.error = 'Another Jam is already active';
    jam.errorStatus = 409;
    await click(button('Join'));
    await show();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(dialog()!.textContent).toContain('Another Jam is already active.');
    await click(button('Leave current Jam and join'));
    expect(jam.join).toHaveBeenLastCalledWith(SPOTIFY_LINK, { replace_active: true });
  });

  it('lets a Spotify guest choose the host speaker without losing switch confirmation', async () => {
    vi.mocked(lookIntoJam).mockResolvedValue({ ...LOOK, protocol: 'spotify' });
    await open(SPOTIFY_LINK, { role: 'member', link: LINK });
    const choices = dialog()!.querySelectorAll<HTMLInputElement>('input[type=radio]');
    expect(choices[0].checked).toBe(true);
    await click(choices[1]);
    await click(button('Leave current Jam and join'));
    expect(jam.join).toHaveBeenCalledWith(SPOTIFY_LINK, { shared_speaker: true, replace_active: true });
  });

  it('identifies Spotify Jam invites even when look returns unknown', async () => {
    vi.mocked(lookIntoJam).mockResolvedValue({ ...LOOK, status: 'unknown', name: '', people: [], protocol: 'spotify' });
    await open(SPOTIFY_LINK);
    expect(dialog()!.textContent).toContain('Spotify Jam');
    expect(dialog()!.textContent).toContain('in a Spotify Jam and share one queue');
    expect(dialog()!.textContent).not.toContain('goes through');
  });

  it('to the Jam somebody is in already just shows that one', async () => {
    await open(`${LINK}/`, { role: 'member', link: LINK });
    expect(dialog()).toBeNull();
    expect(props.onEnter).toHaveBeenCalled();
    expect(lookIntoJam).not.toHaveBeenCalled();
  });

  it('through a server bside does not ask still says where it goes', async () => {
    vi.mocked(lookIntoJam).mockRejectedValue(new Error('404'));
    await open();
    expect(dialog()!.textContent).toContain('Join this Jam?');
    expect(dialog()!.textContent).toContain('The Jam goes through relay.example.');
    expect(button('Join')).toBeDefined();
  });

  it('that is over or for a party cannot be joined', async () => {
    vi.mocked(lookIntoJam).mockResolvedValue({ ...LOOK, status: 'over', name: '', people: [] });
    await open();
    expect(dialog()!.textContent).toContain('This Jam is over');
    expect(button('Join')).toBeUndefined();
    expect(button('Close')).toBeDefined();

    vi.mocked(lookIntoJam).mockResolvedValue({ ...LOOK, status: 'party', name: '', people: [] });
    await open(OTHER);
    expect(button('Join')).toBeUndefined();
    expect(dialog()!.querySelector('a')!.href).toBe(OTHER);
  });

  it('waits until nothing more important is open, and never shows inside another page', async () => {
    await show({ isBlocked: true });
    await open();
    expect(dialog()).toBeNull();
    expect(lookIntoJam).not.toHaveBeenCalled();
    vi.mocked(isFramed).mockReturnValue(true);
    await show({ isBlocked: false });
    expect(dialog()).toBeNull();
    vi.mocked(isFramed).mockReturnValue(false);
    await show();
    expect(dialog()).not.toBeNull();
  });
});

describe('a pasted link', () => {
  it('asks first, wherever on the page that was, but not in a text field', async () => {
    await show();
    await paste('https://open.spotify.com/track/1');
    expect(props.onInvite).not.toHaveBeenCalled();
    const field = document.createElement('input');
    container.append(field);
    await paste(LINK, field);
    field.remove();
    expect(props.onInvite).not.toHaveBeenCalled();
    await paste(` ${LINK}\n`);
    expect(props.onInvite).toHaveBeenCalledExactlyOnceWith({ link: LINK });
    expect(jam.join).not.toHaveBeenCalled();
    await paste(` ${SPOTIFY_LINK}\n`);
    expect(props.onInvite).toHaveBeenLastCalledWith({ link: SPOTIFY_LINK });
  });

  it('can also go into the field of the window', async () => {
    await open(null);
    const field = dialog()!.querySelector('input')!;
    expect(document.activeElement).toBe(field);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, LINK);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(props.onInvite).toHaveBeenCalledExactlyOnceWith({ link: LINK });
  });
});
