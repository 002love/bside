// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PartyApiError } from '@/lib/partyApi';
import type { PartyGuestApi, PartyGuestEvents } from '@/lib/partyGuest';
import type { PartyGuestRoom, PartyGuestRequest } from '@/types/party';
import { PartyGuestPage } from './PartyGuestPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = {
  uri: 'spotify:track:0123456789012345678901',
  name: 'Midnight',
  all_artists: 'Maya',
  cover_url: null,
  duration_ms: 180000,
};
const request: PartyGuestRequest = {
  id: 1,
  track_uri: song.uri,
  track_name: song.name,
  artist_name: song.all_artists,
  cover_url: null,
  guest_name: 'Sam',
  queued_at_ms: 1,
  status: 'pending',
  is_mine: true,
};
const room: PartyGuestRoom = {
  room_name: 'Friday',
  guest_count: 2,
  max_tracks_per_guest: 2,
  require_name: false,
  status: 'open',
  requests: [],
  player: {
    track: null,
    is_playing: false,
    is_paused: false,
    is_buffering: false,
    playback_speed: 1,
    position_ms: 0,
    position_timestamp_ms: 0,
    duration_ms: 0,
    queue_next: [{ ...song, artist_name: song.all_artists }],
  },
};

let root: Root;
let container: HTMLDivElement;
let events: PartyGuestEvents;
const rename = vi.fn<PartyGuestApi['rename']>();
const search = vi.fn<PartyGuestApi['search']>();
const queue = vi.fn<PartyGuestApi['queue']>();
const lyrics = vi.fn<PartyGuestApi['lyrics']>();
const control = vi.fn<PartyGuestApi['control']>();
/** The name this browser remembers. */
let saved = 'Sam';
const api: PartyGuestApi = {
  lyrics,
  watch: (handlers) => {
    events = handlers;
    return () => {};
  },
  savedName: () => saved,
  rename,
  search,
  queue,
  control,
};

const update = (patch: Partial<PartyGuestRoom> = {}) =>
  act(async () => events.onRoom({ ...room, ...patch }));
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent.trim()) === label,
  );
const click = (label: string) => act(async () => button(label)!.click());
const type = (value: string) =>
  act(async () => {
    const field = document.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = (key: string, on: Element) =>
  act(async () => on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });

beforeEach(async () => {
  vi.useFakeTimers();
  lyrics.mockReset();
  control.mockReset().mockResolvedValue();
  saved = 'Sam';
  rename.mockReset().mockImplementation(async (name) => {
    saved = name;
  });
  search.mockReset().mockResolvedValue([song]);
  queue.mockReset().mockImplementation(async () => {
    events.onRoom({ ...room, requests: [request] });
    return request;
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<PartyGuestPage api={api} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

/** The page as somebody opens it who has never been to the party. */
const arriveNew = async () => {
  saved = '';
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<PartyGuestPage api={api} />));
};

describe('Party guest queue', () => {
  it('shows a quiet bside attribution footer on welcome, active, and closed views', async () => {
    const checkFooter = () => {
      const footer = document.querySelector('footer');
      expect(footer?.textContent?.trim()).toBe('Runs on bside');
      const link = footer?.querySelector('a');
      expect(link?.getAttribute('href')).toBe('https://bside.dentry.rocks');
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    };

    await arriveNew();
    await update();
    checkFooter();

    await type('Sam');
    await click('Join the party');
    checkFooter();

    await act(async () => events.onClosed());
    checkFooter();
  });

  it('asks a newcomer for a name first and greets them by it', async () => {
    await arriveNew();
    await update();
    expect(button('Add a song')).toBeUndefined();
    await type('  ');
    expect(button('Join the party')!.disabled).toBe(true);
    await type(' Sam ');
    await click('Join the party');
    expect(rename).toHaveBeenCalledWith('Sam');
    expect(document.body.textContent).toContain('Hi, Sam!');
    // Twice: React only starts the second clock once the first one has run out.
    for (let part = 0; part < 2; part++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    }
    // Nothing of the greeting may stay, or it would lie over the page and take the taps.
    expect(document.body.textContent).not.toContain('Hi, Sam!');
    expect(button('Add a song')).toBeDefined();
    expect(button('Change your name')!.textContent).toContain('Sam');
  });

  it('asks for a name in a Jam too, and says when that is over', async () => {
    await arriveNew();
    await update({ jam: { people: [] } });
    await type('Sam');
    await click('Continue');
    expect(rename).toHaveBeenCalledWith('Sam');
    expect(button('Add a song')).toBeDefined();
    expect(document.body.textContent).toContain('Music doesn’t play on this page.');
    await act(async () => events.onClosed());
    expect(document.body.textContent).toContain('This Jam is over');
  });

  it('loads lyrics only on demand, follows the room clock and drops the old song', async () => {
    Element.prototype.scrollTo = vi.fn();
    const player = {
      ...room.player,
      track: song,
      is_playing: true,
      position_ms: 1000,
      position_timestamp_ms: 90000,
    };
    lyrics.mockResolvedValueOnce({
      now_ms: 100000,
      lyrics: {
        track_uri: song.uri,
        sync_type: 'synced',
        cached: false,
        lines: [
          { start_time_ms: 0, text: 'First line' },
          { start_time_ms: 10000, text: 'Next line' },
        ],
      },
    });
    await update({ player });
    expect(lyrics).not.toHaveBeenCalled();
    await click('Lyrics');
    const active = () => document.querySelector<HTMLButtonElement>('[aria-current=true]');
    expect(active()?.textContent).toBe('Next line');
    expect(active()?.disabled).toBe(true);
    await update({ player: { ...player, is_paused: true } });
    expect(active()?.textContent).toBe('First line');
    expect(lyrics).toHaveBeenCalledTimes(1);

    lyrics.mockImplementationOnce(() => new Promise(() => {}));
    await update({ player: { ...player, track: { ...song, uri: 'next' } } });
    expect(lyrics).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain('First line');
    await click('Back to queue');
    expect(lyrics.mock.calls[1][0].aborted).toBe(true);
    expect(button('Add a song')).toBeDefined();
  });

  it('shows the right line at once when lyrics open between two ticks of the page', async () => {
    Element.prototype.scrollTo = vi.fn();
    await update({
      player: {
        ...room.player,
        track: song,
        is_playing: true,
        position_ms: 1000,
        position_timestamp_ms: Date.now(),
      },
    });
    await act(() => vi.advanceTimersByTimeAsync(900));
    lyrics.mockResolvedValueOnce({
      now_ms: Date.now(),
      lyrics: {
        track_uri: song.uri,
        sync_type: 'synced',
        cached: false,
        lines: [
          { start_time_ms: 0, text: 'First line' },
          { start_time_ms: 1800, text: 'Next line' },
        ],
      },
    });
    await click('Lyrics');
    expect(document.querySelector('[aria-current=true]')?.textContent).toBe('Next line');
  });

  it('lets guests control the music only if the host wants it', async () => {
    const player = { ...room.player, track: song, is_playing: true, duration_ms: 200000 };
    await update({ player });
    expect(button('Pause')).toBeUndefined();
    expect(document.querySelector('[role=slider]')).toBeNull();
    await update({ player, guests_control: true, status: 'paused' });
    expect(button('Pause')).toBeUndefined();

    await update({ player, guests_control: true });
    await click('Pause');
    expect(control).toHaveBeenCalledWith('pause', song.uri, 0);
    // At once, also while the host still reports the old state.
    await update({ player: { ...player }, guests_control: true, guest_count: 9 });
    expect(button('Play')).toBeDefined();
    await update({ player: { ...player, is_paused: true }, guests_control: true });
    expect(button('Play')).toBeDefined();
    // And from then on the host's word counts, when somebody else presses play.
    await update({ player: { ...player }, guests_control: true });
    expect(button('Pause')).toBeDefined();
  });

  it('skips once and says so when a button did not work', async () => {
    const player = { ...room.player, track: song, is_playing: true, duration_ms: 200000 };
    await update({ player, guests_control: true });
    await click('Next song');
    const next = button('Next song')!;
    expect(next.getAttribute('aria-disabled')).toBe('true');
    // It keeps the keyboard's focus, but does nothing until the next song is there.
    expect((next as HTMLButtonElement).disabled).toBe(false);
    await click('Next song');
    expect(control).toHaveBeenCalledTimes(1);
    await update({ player: { ...player, track: { ...song, uri: 'next' } }, guests_control: true });
    expect(next.getAttribute('aria-disabled')).toBe('false');

    control.mockRejectedValueOnce(
      new PartyApiError('The host keeps the controls to themselves', 'not_allowed', 403),
    );
    await click('Pause');
    expect(button('Pause')).toBeDefined();
    expect(document.body.textContent).toContain('The host keeps the controls to themselves');
  });

  it('moves the song from the lyrics too', async () => {
    Element.prototype.scrollTo = vi.fn();
    lyrics.mockImplementation(() => new Promise(() => {}));
    const player = { ...room.player, track: song, is_playing: true, duration_ms: 200000 };
    await update({ player: { ...player, position_ms: 60000 }, guests_control: true });
    await click('Lyrics');
    const sheet = document.querySelector('[role=dialog]')!;
    expect(sheet.querySelector('[aria-label=Pause]')).not.toBeNull();
    const slider = sheet.querySelector('[role=slider]')!;
    // A held key repeats, and would use up what the host allows in a minute.
    for (let times = 0; times < 3; times++) await press('ArrowRight', slider);
    expect(slider.getAttribute('aria-valuenow')).toBe('75000');
    expect(control).not.toHaveBeenCalled();
    await settle();
    expect(control).toHaveBeenCalledExactlyOnceWith('seek', song.uri, 75000);
  });

  it('keeps showing what the guest asked for last, until the host has done that', async () => {
    const at = (position_ms: number, position_timestamp_ms: number, is_paused = false) =>
      update({
        player: {
          ...room.player,
          track: song,
          is_playing: true,
          duration_ms: 200000,
          position_ms,
          position_timestamp_ms,
          is_paused,
        },
        guests_control: true,
      });
    const shown = () =>
      Number(document.querySelector('[role=slider]')!.getAttribute('aria-valuenow'));
    const start = Date.now();
    await at(100000, start);
    const slider = document.querySelector('[role=slider]')!;
    await press('ArrowLeft', slider);
    await settle();
    await press('ArrowLeft', slider);
    await settle();
    expect(control).toHaveBeenCalledTimes(2);
    const target = control.mock.calls[1][2];
    // The host has only done the first one so far.
    await at(control.mock.calls[0][2], start + 600);
    expect(Math.abs(shown() - target)).toBeLessThan(1500);
    await at(target, start + 1000);
    expect(Math.abs(shown() - target)).toBeLessThan(1500);

    // The start of the song counts as soon as the button is pressed.
    await click('Previous song');
    expect(shown()).toBeLessThan(1500);
    await at(0, Date.now());

    // Pause and play right after each other: the report of the pause changes nothing anymore.
    await click('Pause');
    await click('Play');
    await at(500, Date.now(), true);
    expect(button('Pause')).toBeDefined();
  });

  it('lets go of the song when the host takes the controls away', async () => {
    const player = { ...room.player, track: song, is_playing: true, duration_ms: 200000 };
    await update({ player: { ...player, position_ms: 10000 }, guests_control: true });
    const slider = () => document.querySelector('[role=slider]')!;
    await press('ArrowRight', slider());
    expect(slider().getAttribute('aria-valuenow')).toBe('15000');
    await update({ player: { ...player, position_ms: 10000 } });
    await settle();
    expect(control).not.toHaveBeenCalled();
    await update({ player: { ...player, position_ms: 10000 }, guests_control: true });
    expect(slider().getAttribute('aria-valuenow')).toBe('10000');
  });

  it('can retry a missing connection without leaving lyrics', async () => {
    lyrics.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      now_ms: 1000,
      lyrics: {
        track_uri: song.uri,
        sync_type: 'instrumental',
        cached: false,
        lines: [],
      },
    });
    await update({ player: { ...room.player, track: song } });
    await click('Lyrics');
    await click('Try again');
    expect(document.body.textContent).toContain('No words in this one');
  });

  it('lets a guest change the size of the words and keeps it on the device', async () => {
    lyrics.mockResolvedValueOnce({
      now_ms: 1000,
      lyrics: {
        track_uri: song.uri,
        sync_type: 'instrumental',
        cached: false,
        lines: [],
      },
    });
    await update({ player: { ...room.player, track: song } });
    await click('Lyrics');
    expect(button('Larger text')).toBeUndefined();
    await click('Text size');
    await click('Larger text');
    expect(document.querySelector('output')?.textContent).toBe('120%');
    expect(window.localStorage.getItem('bside:lyrics')).toContain('"size":1.2');
    await click('Smaller text');
    expect(document.querySelector('output')?.textContent).toBe('100%');
    await click('Text size');
    expect(button('Larger text')).toBeUndefined();
  });

  it('asks again for the words when a full party is busy', async () => {
    lyrics
      .mockRejectedValueOnce(new PartyApiError('Busy', 'rate_limited', 429, 2))
      .mockResolvedValueOnce({
        now_ms: 1000,
        lyrics: { track_uri: song.uri, sync_type: 'instrumental', cached: false, lines: [] },
      });
    await update({ player: { ...room.player, track: song } });
    await click('Lyrics');
    expect(button('Try again')).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(lyrics).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain('No words in this one');
  });

  it('holds the place of a first search and keeps the matches while a word grows', async () => {
    const searching = () => document.body.textContent.includes('Searching…');
    await update();
    await click('Add a song');
    await type('mid');
    expect(searching()).toBe(true);
    await settle();
    expect(searching()).toBe(false);
    search.mockImplementation(() => new Promise(() => {}));
    await type('midn');
    await settle();
    expect(button('Add Midnight')).toBeDefined();
    expect(searching()).toBe(false);
    await type('other');
    expect(button('Add Midnight')).toBeUndefined();
    expect(searching()).toBe(true);
  });

  it('keeps a row when the queue moves up, so only new songs appear', async () => {
    const first = { ...song, artist_name: 'Maya' };
    const second = { ...song, uri: 'second', name: 'Second', artist_name: 'Leo' };
    const row = () =>
      [...document.querySelectorAll('[aria-label=Queue] div')].find(
        (node) => node.textContent === 'Second',
      );
    await update({ player: { ...room.player, queue_next: [first, second] } });
    const before = row();
    expect(before).toBeDefined();
    await update({ player: { ...room.player, queue_next: [second] } });
    expect(row()).toBe(before);
  });

  it('shows the new pick only once and says who asked for it', async () => {
    await update({ require_name: true });
    await click('Add a song');
    await type('mid');
    await settle();
    await click('Add Midnight');
    expect(queue).toHaveBeenCalledWith(song);
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(button('Your songs')?.getAttribute('aria-pressed')).toBe('true');
    const list = document.querySelector('[aria-label=Queue]')!;
    expect(list.textContent.match(/Midnight/g)).toHaveLength(1);
    await click('Up next');
    expect(list.textContent).toContain('You');
  });

  it('keeps the query when a host starts requiring names during a search', async () => {
    await update();
    await click('Add a song');
    await type('mid');
    await settle();
    queue.mockRejectedValueOnce(new PartyApiError('Name needed', 'name_required'));
    await click('Add Midnight');
    expect(document.querySelector('[autocomplete=nickname]')).not.toBeNull();
    await type('Sam');
    await click('Continue');
    expect(document.querySelector<HTMLInputElement>('[type=search]')?.value).toBe('mid');
    expect(queue).toHaveBeenCalledTimes(1);
    await click('Add Midnight');
    expect(queue).toHaveBeenCalledTimes(2);
  });

  it('prevents a second request until the host allows it and closes search if blocked', async () => {
    await update();
    await click('Add a song');
    await type('mid');
    await settle();
    queue.mockRejectedValueOnce(new PartyApiError('Wait', 'rate_limited', 429, 2));
    await click('Add Midnight');
    expect(button('Add Midnight')!.disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(button('Add Midnight')!.disabled).toBe(false);
    await update({
      you: {
        name: 'Guest',
        active_queued: 0,
        cooldown_remaining_secs: 0,
        blocked: true,
      },
    });
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(button('Add a song')).toBeUndefined();
    await update();
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('hides stale matches, honors a pause, and accepts a link when lookup fails', async () => {
    await update();
    await click('Add a song');
    await type('mid');
    await settle();
    expect(button('Add Midnight')).toBeDefined();
    search.mockRejectedValue(new Error('offline'));
    await type(song.uri);
    expect(button('Add Midnight')).toBeUndefined();
    await settle();
    await update({ status: 'paused' });
    expect(button('Add the pasted song')).toBeUndefined();
    await update();
    await settle();
    await click('Add the pasted song');
    expect(queue).toHaveBeenCalledWith({ uri: song.uri });
  });
});
