// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UseJamResult } from '@/hooks/useJam';
import type { JamPerson, JamSong, JamState } from '@/types/jam';
import { JamTab } from './JamTab';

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

let onInvitationDone: () => void;

const render = (state: JamState, invitation: string | null = null) => {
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
  };
  onInvitationDone = vi.fn();
  return act(async () =>
    root.render(
      <JamTab
        jam={jam}
        profile={null}
        invitation={invitation}
        onInvitationDone={onInvitationDone}
      />,
    ),
  );
};
const byLabel = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
const paste = (text: string, target: Element = document.body) =>
  act(async () => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { getData: () => text } });
    target.dispatchEvent(event);
  });
const click = (el: HTMLElement | null | undefined) => act(async () => el!.click());

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('without a Jam', () => {
  it('starts one, or joins one only when asked to', async () => {
    await render(NO_JAM);
    await click(button('Start a Jam'));
    expect(jam.start).toHaveBeenCalledOnce();
    expect(button('Join')!.disabled).toBe(true);

    const input = container.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, LINK);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(jam.join).not.toHaveBeenCalled();
    await click(button('Join'));
    expect(jam.join).toHaveBeenCalledWith(LINK);
  });

  it('joins as soon as the link is pasted, wherever on the page', async () => {
    await render(NO_JAM);
    await paste('https://open.spotify.com/track/1');
    expect(jam.join).not.toHaveBeenCalled();
    await paste(` ${LINK}\n`);
    expect(jam.join).toHaveBeenCalledExactlyOnceWith(LINK);
    await paste(LINK, container.querySelector('input')!);
    expect(jam.join).toHaveBeenCalledTimes(2);

    const elsewhere = document.createElement('input');
    container.append(elsewhere);
    await paste(LINK, elsewhere);
    elsewhere.remove();
    expect(jam.join).toHaveBeenCalledTimes(2);
  });

  it('says how the last one was over', async () => {
    await render({ ...NO_JAM, ended: 'removed' });
    expect(container.textContent).toContain('The host removed you from the Jam.');
  });
});

describe('an invitation', () => {
  it('waits for the button', async () => {
    await render(NO_JAM, LINK);
    expect(container.querySelector('h1')!.textContent).toBe('Join the Jam?');
    expect(container.textContent).toContain('relay.example');
    expect(jam.join).not.toHaveBeenCalled();
    await click(button('Join'));
    expect(jam.leave).not.toHaveBeenCalled();
    expect(jam.join).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(onInvitationDone).toHaveBeenCalledOnce();
  });

  it('can be turned down', async () => {
    await render(NO_JAM, LINK);
    await click(button('Not now'));
    expect(jam.join).not.toHaveBeenCalled();
    expect(onInvitationDone).toHaveBeenCalledOnce();
  });

  it('stays there if joining does not work', async () => {
    await render(NO_JAM, LINK);
    vi.mocked(jam.join).mockResolvedValue(false);
    await click(button('Join'));
    expect(onInvitationDone).not.toHaveBeenCalled();
  });

  it('ends an own Jam only when told to, and before it joins the other one', async () => {
    const other = 'https://relay.example/p/WXYZ6789';
    await render(HOSTING, other);
    expect(container.textContent).toContain('It ends for everyone in it');
    expect(jam.leave).not.toHaveBeenCalled();
    vi.mocked(jam.leave).mockResolvedValue(false);
    await click(button('End mine and join'));
    expect(jam.join).not.toHaveBeenCalled();
    vi.mocked(jam.leave).mockResolvedValue(true);
    await click(button('End mine and join'));
    expect(jam.join).toHaveBeenCalledExactlyOnceWith(other);
  });

  it('to the Jam somebody is in already just shows that one', async () => {
    await render(LISTENING, `${LINK}/`);
    expect(container.querySelector('h1')!.textContent).toBe('Now playing');
    expect(onInvitationDone).toHaveBeenCalledOnce();
    expect(jam.join).not.toHaveBeenCalled();
  });
});

describe('in a Jam', () => {
  it('shows the host what plays, who is there and what comes next', async () => {
    await render(HOSTING);
    expect(container.querySelector('h1')!.textContent).toBe('Now playing');
    expect(container.textContent).toContain('In sync');
    expect(byLabel('In this Jam')!.textContent).toContain('Sam');
    await click(byLabel('Remove Sam from the Jam'));
    expect(jam.removePerson).toHaveBeenCalledWith('r_sam');
    expect(byLabel('Remove Maya from the Jam')).toBeNull();
    await click(container.querySelector<HTMLElement>('[role="switch"]'));
    expect(jam.setEveryoneControls).toHaveBeenCalledWith(false);
    await click(button('End Jam'));
    expect(jam.leave).toHaveBeenCalledOnce();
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
    expect(byLabel('Remove Maya from the Jam')).toBeNull();
    expect(container.querySelector('[role="switch"]')).toBeNull();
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

  it('keeps a long queue short', async () => {
    await render({ ...HOSTING, queue: Array.from({ length: 12 }, (_, n) => song(n + 1)) });
    expect(byLabel('Remove Song 8')).not.toBeNull();
    expect(byLabel('Remove Song 9')).toBeNull();
    await click(button('Show 4 more'));
    expect(byLabel('Remove Song 12')).not.toBeNull();
  });
});
