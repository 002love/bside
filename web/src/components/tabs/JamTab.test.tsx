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

const render = (state: JamState) => {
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
  return act(async () => root.render(<JamTab jam={jam} profile={null} />));
};
const byLabel = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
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

  it('says how the last one was over', async () => {
    await render({ ...NO_JAM, ended: 'removed' });
    expect(container.textContent).toContain('The host removed you from the Jam.');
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
