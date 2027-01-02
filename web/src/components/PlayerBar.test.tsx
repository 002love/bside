// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { UseJamResult } from '@/hooks/useJam';
import type { UsePlayerResult } from '@/hooks/usePlayer';
import { clearSavedSongs } from '@/lib/savedSongs';
import type { JamState } from '@/types/jam';
import { PlayerBar, type PlayerBarProps } from './PlayerBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DEVICE = {
  id: 'dev',
  name: "Alexander's MacBook Pro 16-inch",
  device_type: 'computer',
  is_active: true,
  is_private_session: false,
  is_restricted: false,
  is_offline: false,
  volume_percent: 60,
  volume_raw: 39321,
  volume_steps: 64,
  supports_volume: true,
};

const TRACK = {
  uri: 'spotify:track:mine',
  name: 'Pier 4',
  artists: [],
  all_artists: 'Clairo',
  album: null,
  cover_url: null,
  duration_ms: 180_000,
  item_type: 'track',
  spotify_url: 'https://open.spotify.com/track/mine',
};

let player: Partial<UsePlayerResult>;
let listenAlong: Record<string, unknown>;
let soloistStatus: Record<string, unknown> | null = null;

let barRenders = 0;

vi.mock('@/headless', () => ({
  usePlayerContext: () => player,
  // Only the bar itself asks for this, so it counts how often the bar is drawn.
  useListenAlongContext: () => {
    barRenders += 1;
    return listenAlong;
  },
}));
vi.mock('@/hooks/useSoloist', () => ({
  useSoloist: () => ({ status: soloistStatus, watch: () => () => undefined }),
}));

let container: HTMLDivElement;
let root: Root;

const render = (props: Partial<PlayerBarProps> = {}) =>
  act(() =>
    root.render(
      <TooltipProvider>
        <PlayerBar
          avatarMap={{}}
          onToggleNowPlaying={() => {}}
          onToggleLyrics={() => {}}
          onToggleQueue={() => {}}
          {...props}
        />
      </TooltipProvider>,
    ),
  );
const byLabel = (label: string) => container.querySelector(`[aria-label="${label}"]`);
const click = (label: string) => act(() => (byLabel(label) as HTMLElement).click());
const popover = (label: string) => document.body.querySelector(`.bside-popover[aria-label="${label}"]`);

beforeEach(() => {
  clearSavedSongs();
  soloistStatus = null;
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ saved: [] })));
  player = {
    track: TRACK,
    context: null,
    devices: [DEVICE],
    activeDevice: DEVICE,
    queueNext: [],
    restrictions: {
      can_seek: true,
      can_skip_next: true,
      can_skip_prev: true,
      can_toggle_shuffle: true,
      can_toggle_repeat_context: true,
      can_toggle_repeat_track: true,
    },
    connected: true,
    isPlaying: true,
    isPaused: false,
    shuffleMode: 'off',
    repeatMode: 'off',
    volumePercent: 60,
    positionMs: 1_000,
    durationMs: 180_000,
    pendingAction: null,
    error: null,
    refresh: vi.fn(),
  } as unknown as Partial<UsePlayerResult>;
  listenAlong = { active: false, status: 'idle', target: null, error: null, driftMs: null };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('PlayerBar', () => {
  it('has every control, keeping the devices button icon-only in the bar', () => {
    render();
    for (const label of [
      'Enable shuffle',
      'Previous track',
      'Pause',
      'Next track',
      'Enable repeat',
      'Seek position',
      'Show lyrics',
      'Listen along',
      'Playback queue',
      'Spotify devices',
      'Change volume',
      'Mute',
      'Volume',
      'Open now playing',
      'Open fullscreen now playing',
    ]) {
      expect(byLabel(label), label).not.toBeNull();
    }
    expect(byLabel('Spotify devices')?.textContent).toBe('');
  });

  it('marks shuffle and repeat as on, for the eye and for screen readers', () => {
    render();
    expect((byLabel('Enable shuffle') as HTMLElement).getAttribute('style')).toBeNull();

    player = { ...player, shuffleMode: 'on', repeatMode: 'track' };
    render();
    for (const label of ['Disable shuffle', 'Repeat one (click to turn off)']) {
      const button = byLabel(label) as HTMLElement;
      expect(button.getAttribute('aria-pressed')).toBe('true');
      expect(button.style.color).not.toBe('');
    }
  });

  it('offers Smart Shuffle after the plain one, where Spotify has it', () => {
    const restrictions = { ...player.restrictions!, can_smart_shuffle: true };
    player = { ...player, shuffleMode: 'on', restrictions };
    render();
    expect(byLabel('Enable Smart Shuffle')?.getAttribute('aria-pressed')).toBe('true');

    player = { ...player, shuffleMode: 'smart' };
    render();
    expect(byLabel('Disable Smart Shuffle')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('opens one popover at a time and closes it when its button is gone at a new width', () => {
    render();
    click('Change volume');
    expect(popover('Volume')).not.toBeNull();
    click('Spotify devices');
    expect(popover('Spotify Connect devices')).not.toBeNull();
    expect(byLabel('Change volume')?.getAttribute('aria-expanded')).toBe('false');

    const button = byLabel('Spotify devices') as HTMLElement;
    button.getClientRects = () => [{}] as unknown as DOMRectList;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(button.getAttribute('aria-expanded')).toBe('true');

    button.getClientRects = () => [] as unknown as DOMRectList;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens the queue in the panel, unless the page shows it already', () => {
    const onToggleQueue = vi.fn();
    render({ onToggleQueue });
    click('Spotify devices');
    click('Playback queue');
    expect(onToggleQueue).toHaveBeenCalledOnce();
    expect(byLabel('Spotify devices')!.getAttribute('aria-expanded')).toBe('false');
    expect(byLabel('Playback queue')!.getAttribute('aria-expanded')).toBe('false');
    expect(byLabel('Playback queue')!.hasAttribute('aria-controls')).toBe(false);

    render({ onToggleQueue, queueOpen: true });
    expect(byLabel('Playback queue')!.getAttribute('aria-expanded')).toBe('true');
    expect(byLabel('Playback queue')!.getAttribute('aria-controls')).toBe('side-panel');
    expect(byLabel('Playback queue')!.className.split(' ')).toContain('text-white');

    render({ onToggleQueue: undefined });
    expect(byLabel('Playback queue')).toBeNull();
  });

  it('leads from the song to its album and to everybody on it', () => {
    const onOpenThing = vi.fn();
    const links = () => [...container.querySelectorAll<HTMLElement>('[role="link"]')];
    player = {
      ...player,
      track: {
        ...TRACK,
        album: { uri: 'spotify:album:charm', name: 'Charm' },
        artists: [
          { uri: 'spotify:artist:clairo', name: 'Clairo' },
          { uri: 'spotify:artist:mac', name: 'Mac' },
        ],
        all_artists: 'Clairo, Mac',
      },
    } as unknown as Partial<UsePlayerResult>;
    render({ onOpenThing });
    expect(links().map((el) => el.textContent)).toEqual(['Pier 4', 'Clairo', 'Mac']);
    expect(container.textContent).toContain('Clairo, Mac');
    act(() => links()[0].click());
    act(() => links()[1].click());
    act(() => {
      links()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onOpenThing.mock.calls.flat()).toEqual([
      'spotify:album:charm',
      'spotify:artist:clairo',
      'spotify:artist:mac',
    ]);
  });

  it('links episodes to their show and skips fifteen seconds within the episode', () => {
    player = {
      ...player,
      track: {
        ...TRACK,
        uri: 'spotify:episode:1',
        item_type: 'episode',
        album: { uri: 'spotify:show:1', name: 'A show' },
        artists: [{ uri: '', name: 'A host' }],
        all_artists: 'A host',
      },
    } as unknown as Partial<UsePlayerResult>;
    const onOpenThing = vi.fn();
    const seek = vi.fn();
    player.seek = seek;
    render({ onOpenThing });
    act(() => container.querySelector<HTMLElement>('[role="link"]')!.click());
    expect(onOpenThing).toHaveBeenCalledWith('spotify:show:1');
    click('Back 15 seconds');
    click('Forward 15 seconds');
    expect(seek.mock.calls.flat()).toEqual([0, 16000]);
    expect(byLabel('Next track')).toBeNull();
    expect(container.textContent).toContain('Pier 4');
    expect(container.textContent).toContain('A host');
  });

  it.each([
    ['synced', TRACK.uri, 'Synced'],
    ['diverged', 'spotify:track:theirs', 'Out of sync, they play MY EYES'],
    ['host_paused', 'spotify:track:theirs', 'Host paused on MY EYES'],
  ])('says in the Listen along strip who and how it is going: %s', (status, uri, line) => {
    listenAlong = {
      ...listenAlong,
      active: true,
      status,
      diverged: status === 'diverged',
      driftMs: 800,
      target: {
        user_uri: 'spotify:user:frogboy',
        user_name: 'frogboy',
        user_image_url: null,
        playing: true,
        track_uri: uri,
        track_name: 'MY EYES',
        cover_url: null,
      },
    };
    render();
    const strip = container.querySelector('[title="Open frogboy"]');
    expect(strip?.textContent).toContain('frogboy');
    expect(strip?.textContent?.endsWith(line)).toBe(true);
    expect(byLabel('Stop listening along')).not.toBeNull();
  });

  it('has the plus next to the song, but not next to what Spotify cannot keep', async () => {
    const lookUp = () => act(async () => new Promise((done) => setTimeout(done, 40)));
    render();
    await lookUp();
    const plus = byLabel('Save Pier 4 to Liked Songs') as HTMLElement;
    // The picker keeps clear of the whole bar, not only of the button.
    expect(plus.closest('[data-picker-edge]')).not.toBeNull();
    await act(async () => plus.click());
    expect(byLabel('Choose playlists for Pier 4')).toBe(plus);

    player = { ...player, track: { ...TRACK, uri: 'spotify:local:a', name: 'Demo' } } as never;
    render();
    await lookUp();
    expect(byLabel('Save Demo to Liked Songs')).toBeNull();
  });

  it('says above the buttons that they are for a whole Jam, unless its page is open', () => {
    const state = {
      role: 'member',
      connection: 'online',
      name: 'Maya’s Jam',
      people: [],
      queue: [],
      track: null,
      sync: 'stepped_out',
    };
    const jam = { state, isOn: true, rejoin: vi.fn() } as unknown as UseJamResult;
    const show = (jamOpen: boolean) =>
      act(() =>
        root.render(
          <TooltipProvider>
            <PlayerBar
              avatarMap={{}}
              onToggleNowPlaying={() => {}}
              onToggleLyrics={() => {}}
              jam={jam}
              jamOpen={jamOpen}
              onOpenJam={() => {}}
            />
          </TooltipProvider>,
        ),
      );
    show(true);
    expect(container.textContent).not.toContain('Maya’s Jam');
    show(false);
    expect(container.querySelector('[title="Open the Jam"]')!.textContent).toContain('Maya’s Jam');
    const back = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('Listen again'),
    );
    act(() => back!.click());
    expect(jam.rejoin).toHaveBeenCalledOnce();
  });

  it('shows in the strip of a Spotify Jam that you paused, and leads back', () => {
    const face = (name: string, more: object) => ({
      name,
      image_url: null,
      sync: 'unknown',
      is_host: false,
      is_you: false,
      ...more,
    });
    const state = {
      role: 'member',
      protocol: 'spotify',
      connection: 'online',
      name: 'Maya’s Jam',
      people: [
        face('Maya', { id: 0, is_host: true }),
        face('Sam', { id: 1, is_you: true, sync: 'stepped_out' }),
        face('Kim', { id: 2 }),
      ],
      queue: [],
      track: null,
      sync: 'stepped_out',
      on_a_break: true,
    } as unknown as JamState;
    const jam = { state, isOn: true, rejoin: vi.fn() } as unknown as UseJamResult;
    render({ jam, jamOpen: false, onOpenJam: () => {} });
    const faces = [...byLabel('Who listens')!.children];
    expect(faces.map((el) => el.querySelector('[title]')!.getAttribute('title'))).toEqual([
      'Maya',
      'Kim',
      'Sam',
    ]);
    expect(faces.map((el) => el.hasAttribute('data-away'))).toEqual([false, false, true]);
    expect(container.textContent).toContain('You paused. The others go on.');
    expect(container.querySelector('[title="Open the Jam"]')!.textContent).toContain('Spotify Jam');
    const back = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('Listen again'),
    );
    act(() => back!.click());
    expect(jam.rejoin).toHaveBeenCalledOnce();
  });

  it('only offers what works for somebody in a Jam', () => {
    const setShuffle = vi.fn();
    const setRepeat = vi.fn();
    player = {
      ...player,
      setShuffle,
      setRepeat,
    };
    const state = {
      role: 'member',
      connection: 'online',
      name: 'Maya’s Jam',
      people: [],
      queue: [],
      track: null,
      context: {
        uri: 'spotify:playlist:jam',
        name: 'Late Night',
        context_type: 'playlist',
        image_url: null,
      },
      shuffle: false,
      smart_shuffle: false,
      can_smart_shuffle: true,
      repeat_mode: 'off',
      sync: 'in_sync',
      can_control: false,
    } as unknown as JamState;
    const show = (more: Partial<JamState>) => {
      const jam = { state: { ...state, ...more }, isOn: true, rejoin: vi.fn() };
      act(() =>
        root.render(
          <TooltipProvider>
            <PlayerBar
              avatarMap={{}}
              onToggleNowPlaying={() => {}}
              onToggleLyrics={() => {}}
              jam={jam as unknown as UseJamResult}
              onOpenJam={() => {}}
            />
          </TooltipProvider>,
        ),
      );
    };
    const locked = () =>
      ['Enable shuffle', 'Previous track', 'Pause', 'Next track', 'Enable repeat'].filter(
        (label) => (byLabel(label) as HTMLButtonElement).disabled,
      );
    const canSeek = () => byLabel('Seek position')!.getAttribute('aria-disabled') === 'false';

    show({});
    expect(locked()).toEqual(['Enable shuffle', 'Previous track', 'Next track', 'Enable repeat']);
    expect(canSeek()).toBe(false);

    // A controlling member gets shuffle/repeat even when their own local Spotify restrictions disallow them.
    player = {
      ...player,
      activeDevice: null,
      restrictions: {
        ...player.restrictions!,
        can_toggle_shuffle: false,
        can_toggle_repeat_context: false,
        can_toggle_repeat_track: false,
      },
    };
    show({ can_control: true });
    expect(locked()).toEqual([]);
    expect(canSeek()).toBe(true);
    click('Enable shuffle');
    expect(setShuffle).toHaveBeenLastCalledWith('on');
    click('Enable repeat');
    expect(setRepeat).toHaveBeenLastCalledWith('context');

    // Reads Jam shuffle/smart_shuffle/repeat_mode rather than the member's local snapshot.
    show({ can_control: true, shuffle: true, smart_shuffle: false, repeat_mode: 'context' });
    click('Enable Smart Shuffle');
    expect(setShuffle).toHaveBeenLastCalledWith('smart');
    click('Repeat playlist (click for repeat one)');
    expect(setRepeat).toHaveBeenLastCalledWith('track');

    // Whoever left has a player of their own again.
    player = {
      ...player,
      activeDevice: DEVICE,
      restrictions: {
        ...player.restrictions!,
        can_toggle_shuffle: true,
        can_toggle_repeat_context: true,
        can_toggle_repeat_track: true,
      },
    };
    show({ sync: 'stepped_out' });
    expect(locked()).toEqual([]);
    expect(canSeek()).toBe(true);
    show({ role: 'host', can_control: true });
    expect(locked()).toEqual([]);
  });

  it('offers the built-in player when Spotify has no active device', () => {
    soloistStatus = { available: true, supported: true, has_key: false, phase: 'needs_key' };
    const clearError = vi.fn();
    const onOpenPlayerSettings = vi.fn();
    player = {
      ...player,
      track: null,
      devices: [],
      activeDevice: null,
      error: { code: 'no_active_device', message: 'No device' },
      clearError,
    } as unknown as Partial<UsePlayerResult>;

    render({ onOpenPlayerSettings });
    const setupBtn = [...container.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === 'Set up player',
    );
    expect(setupBtn).toBeTruthy();
    act(() => setupBtn!.click());
    expect(clearError).toHaveBeenCalledOnce();
    expect(onOpenPlayerSettings).toHaveBeenCalledOnce();

    const idleBtn = [...container.querySelectorAll('button')].find(
      (el) => el.textContent?.startsWith('Play in bside'),
    );
    expect(idleBtn).toBeTruthy();
    act(() => idleBtn!.click());
    expect(onOpenPlayerSettings).toHaveBeenCalledTimes(2);
  });

  it('does not turn a full-scale blip while muted into an unmute command', () => {
    const setVolume = vi.fn();
    for (const level of [4, 0, 100, 0]) {
      player = { ...player, setVolume, activeDevice: { ...DEVICE, volume_percent: level } };
      render();
    }
    click('Unmute');
    expect(setVolume).toHaveBeenCalledWith(4, DEVICE.id);
  });

  it('keeps the previous level when mute is clicked during a full-scale blip', () => {
    const setVolume = vi.fn();
    for (const level of [4, 100, 0]) {
      player = { ...player, setVolume, activeDevice: { ...DEVICE, volume_percent: level } };
      render();
      if (level === 100) click('Mute');
    }
    click('Unmute');
    expect(setVolume).toHaveBeenLastCalledWith(4, DEVICE.id);
  });

  it('comes back at full volume if the device was really that loud', () => {
    vi.useFakeTimers();
    try {
      const setVolume = vi.fn();
      const show = (level: number) => {
        player = { ...player, setVolume, activeDevice: { ...DEVICE, volume_percent: level } };
        render();
      };
      show(4);
      show(100);
      act(() => void vi.advanceTimersByTime(2000));
      click('Mute');
      show(0);
      click('Unmute');
      expect(setVolume).toHaveBeenLastCalledWith(100, DEVICE.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it('unmutes each device at its own level after switching from a loud phone', () => {
    const setVolume = vi.fn();
    const here = { ...DEVICE, volume_percent: 4 };
    const phone = { ...DEVICE, id: 'phone', volume_percent: 100 };
    player = { ...player, setVolume, activeDevice: here };
    render();
    click('Mute');
    player = { ...player, activeDevice: phone };
    render();
    player = { ...player, activeDevice: { ...here, volume_percent: 0 } };
    render();
    click('Unmute');
    expect(setVolume.mock.calls).toEqual([[0, here.id], [4, here.id]]);
  });

  it('ignores a lost drag, a device change and mouse movement without a button', () => {
    const setVolume = vi.fn();
    player = { ...player, setVolume };
    render();
    const slider = byLabel('Volume') as HTMLElement;
    slider.setPointerCapture = vi.fn();
    slider.hasPointerCapture = () => true;
    slider.getBoundingClientRect = () => new DOMRect(0, 0, 100, 10);
    const send = (type: string, clientX: number, buttons = 1) =>
      act(() => {
        slider.dispatchEvent(new PointerEvent(type, {
          bubbles: true, clientX, buttons, pointerId: 1, isPrimary: true,
        }));
      });
    send('pointerdown', 40);
    send('lostpointercapture', 40);
    send('pointermove', 100);
    send('pointerup', 100, 0);
    send('pointerdown', 40);
    send('pointermove', 100, 0);
    send('pointerup', 100, 0);
    send('pointerdown', 40);
    player = { ...player, activeDevice: { ...DEVICE, id: 'phone' } };
    render();
    send('pointerup', 100, 0);
    expect(setVolume).not.toHaveBeenCalled();

    send('pointerdown', 70);
    send('pointermove', 105);
    expect(setVolume).not.toHaveBeenCalled();
    send('pointerup', 30, 0);
    expect(setVolume.mock.calls).toEqual([[30, 'phone']]);
    setVolume.mockClear();

    // Deliberately moving the slider to the end is still allowed.
    send('pointerdown', 70);
    send('pointerup', 100, 0);
    expect(setVolume.mock.calls).toEqual([[100, 'phone']]);
  });

  it('selects the sole available output after setup without starting playback', () => {
    const here = { ...DEVICE, is_active: false, volume_percent: 61 };
    const setVolume = vi.fn();
    const transferDevice = vi.fn();
    const togglePlay = vi.fn();
    soloistStatus = {
      available: true, supported: true, has_key: true, phase: 'ready',
      device_id: here.id, playback: { logged_in: true, is_active: false },
    };
    player = {
      ...player, activeDevice: null, volumePercent: null, isPlaying: false, isPaused: true,
      devices: [here, { ...here, id: 'offline', is_offline: true }, { ...here, id: 'restricted', is_restricted: true }],
      setVolume, transferDevice, togglePlay,
    };
    render();
    expect(byLabel('Volume')?.getAttribute('aria-valuenow')).toBe('61');
    click('Mute');
    expect(setVolume).toHaveBeenCalledWith(0, here.id);
    click('Spotify devices');
    const devices = popover('Spotify Connect devices')!;
    expect(devices.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
    expect(devices.querySelector('[aria-pressed="true"]')?.textContent).toContain('This app');
    expect(transferDevice).not.toHaveBeenCalled();
    expect(togglePlay).not.toHaveBeenCalled();
    click('Play');
    expect(togglePlay).toHaveBeenCalledOnce();
  });

  it('leaves the choice open with two idle outputs and respects an active phone', () => {
    const here = { ...DEVICE, is_active: false };
    const phone = { ...here, id: 'phone', name: 'Phone', volume_percent: 25 };
    player = { ...player, activeDevice: null, devices: [here, phone], isPlaying: false };
    render();
    click('Spotify devices');
    const selected = () => popover('Spotify Connect devices')!.querySelector('[aria-pressed="true"]');
    expect(selected()).toBeNull();
    soloistStatus = {
      available: true, supported: true, has_key: true, phase: 'ready',
      device_id: here.id, playback: { logged_in: true, is_active: false },
    };
    render();
    expect(selected()?.textContent).toContain('This app');
    expect(byLabel('Volume')?.getAttribute('aria-valuenow')).toBe('60');
    player = { ...player, activeDevice: phone };
    render();
    expect(selected()?.textContent).toContain('Phone');
    expect(byLabel('Volume')?.getAttribute('aria-valuenow')).toBe('25');
  });

  it('keeps sign-in visible in Devices alongside a phone', () => {
    soloistStatus = { available: true, supported: true, has_key: true, phase: 'pairing', pairing_mode: 'auto' };
    const onOpenPlayerSettings = vi.fn();
    render({ onOpenPlayerSettings });
    click('Spotify devices');
    const first = popover('Spotify Connect devices')!.querySelector('button')!;
    expect(first.textContent).toContain('Signing in to Spotify');
    act(() => first.click());
    expect(onOpenPlayerSettings).toHaveBeenCalledOnce();
  });

  it('lets a listener finish manual pairing from the idle bar', () => {
    soloistStatus = { available: true, supported: true, has_key: true, phase: 'pairing', pairing_mode: 'manual' };
    player = { ...player, track: null, activeDevice: null, devices: [], isPlaying: false };
    const onSetupPlayback = vi.fn();
    render({ onSetupPlayback });
    click('Finish setup');
    expect(onSetupPlayback).toHaveBeenCalledOnce();
  });

  it('puts this computer first even if another device is playing', () => {
    soloistStatus = { available: true, supported: true, has_key: false, phase: 'disabled' };
    const onSetupPlayback = vi.fn();
    render({ onSetupPlayback });
    click('Spotify devices');
    const first = popover('Spotify Connect devices')!.querySelector('button')!;
    expect(first.textContent).toContain('This computer · bside');
    act(() => first.click());
    expect(onSetupPlayback).toHaveBeenCalledOnce();
  });

  it('makes Play open setup when there is nowhere to play', () => {
    soloistStatus = { available: true, supported: true, has_key: false, phase: 'disabled' };
    player = { ...player, track: null, activeDevice: null, devices: [], isPlaying: false };
    const onSetupPlayback = vi.fn();
    render({ onSetupPlayback });
    click('Set up playback');
    expect(onSetupPlayback).toHaveBeenCalledOnce();
  });

  it('offers the built-in player in the Jam strip when no device is open', () => {
    soloistStatus = { available: true, supported: true, has_key: false, phase: 'needs_key' };
    const onOpenPlayerSettings = vi.fn();
    const state = {
      role: 'member',
      connection: 'online',
      name: 'Maya’s Jam',
      people: [],
      queue: [],
      track: null,
      sync: 'no_device',
    } as unknown as JamState;
    const jam = { state, isOn: true, rejoin: vi.fn() } as unknown as UseJamResult;
    render({ jam, jamOpen: false, onOpenJam: () => {}, onOpenPlayerSettings });
    const setupBtn = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('Set up player'),
    );
    expect(setupBtn).toBeTruthy();
    act(() => setupBtn!.click());
    expect(onOpenPlayerSettings).toHaveBeenCalledOnce();
  });

  it('closes an open tooltip when the fullscreen bar hides', () => {
    vi.useFakeTimers();
    try {
      const topSlot = document.createElement('div');
      document.body.appendChild(topSlot);
      try {
        render({ immersive: true, immersiveHidden: false, immersiveTopSlot: topSlot });

        const muteTrigger = byLabel('Mute')!.parentElement!;
        act(() => {
          const event = new MouseEvent('pointermove', { bubbles: true });
          Object.defineProperty(event, 'pointerType', { value: 'mouse' });
          muteTrigger.dispatchEvent(event);
        });
        act(() => vi.advanceTimersByTime(200));
        expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain('Mute (60%)');

        // Bar fades out while cursor is still on the button: tooltip must not hang on screen.
        render({ immersive: true, immersiveHidden: true, immersiveTopSlot: topSlot });
        expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

        // Showing the bar again must not resurrect the dismissed tooltip on its own.
        render({ immersive: true, immersiveHidden: false, immersiveTopSlot: topSlot });
        expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

        // Same for tooltips on top-right actions portaled into the fullscreen header.
        const lyricsTrigger = topSlot.querySelector('[aria-label="Show lyrics"]')!.parentElement!;
        act(() => {
          const event = new MouseEvent('pointermove', { bubbles: true });
          Object.defineProperty(event, 'pointerType', { value: 'mouse' });
          lyricsTrigger.dispatchEvent(event);
        });
        act(() => vi.advanceTimersByTime(200));
        expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain('Show lyrics');

        render({ immersive: true, immersiveHidden: true, immersiveTopSlot: topSlot });
        expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
      } finally {
        topSlot.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces repeat with the DJ reroute button during DJ playback and posts /api/dj/jump', async () => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      if (url === '/api/dj/jump') return Response.json({ ok: true });
      return Response.json({ saved: [] });
    });

    player.context = { uri: 'spotify:playlist:37i9dQZF1EYkqdzj48dyYq', name: 'DJ', context_type: 'dj', image_url: null };
    player.restrictions = { ...player.restrictions!, can_dj_jump: true };
    render();

    expect(byLabel('Enable repeat')).toBeNull();
    const jumpBtn = byLabel('Switch DJ vibe') as HTMLButtonElement;
    expect(jumpBtn).toBeTruthy();
    expect(jumpBtn.disabled).toBe(false);
    expect(jumpBtn.querySelector('svg.dj-orb')).toBeTruthy();

    await act(async () => jumpBtn.click());
    expect(calls).toContainEqual({ url: '/api/dj/jump', method: 'POST' });

    // Disabled when DJ cannot jump (e.g. paused or acknowledging).
    player.restrictions = { ...player.restrictions!, can_dj_jump: false };
    render();
    expect((byLabel('Switch DJ vibe') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows live friends in the Listen along popover and opens settings directly', () => {
    const toggle = vi.fn().mockResolvedValue(null);
    const onOpenListenAlongSettings = vi.fn();
    listenAlong = {
      ...listenAlong,
      toggle,
      isFollowing: () => false,
    };

    render({
      onOpenListenAlongSettings,
      liveFriends: [
        {
          user_uri: 'spotify:user:hgg',
          user_name: 'hgg',
          user_image_url: null,
          playing: true,
          timestamp_ms: Date.now(),
          item_type: 'track',
          track_uri: 'spotify:track:halcyon',
          track_name: 'Halcyon Age',
          all_artists: 'Vansire',
          album_name: null,
          cover_url: 'https://i.scdn.co/image/halcyon',
          duration_ms: 221_000,
          popularity: null,
          explicit: false,
          release_date: null,
          context_name: null,
          context_uri: null,
          context_type: null,
          context_owner: null,
          context_is_private: false,
          spotify_url: 'https://open.spotify.com/track/halcyon',
        },
      ],
    });

    click('Listen along');
    const pop = popover('Listen along');
    expect(pop).not.toBeNull();
    expect(pop!.textContent).toContain('hgg');
    expect(pop!.textContent).toContain('Halcyon Age · Vansire');
    expect(pop!.textContent).not.toContain('Follow any Spotify user');

    const settingsBtn = [...pop!.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('Listen along settings'),
    )!;
    act(() => settingsBtn.click());
    expect(onOpenListenAlongSettings).toHaveBeenCalledOnce();
    expect(byLabel('Listen along')?.getAttribute('aria-expanded')).toBe('false');

    click('Listen along');
    const friendBtn = [...popover('Listen along')!.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('hgg'),
    )!;
    act(() => friendBtn.click());
    expect(toggle).toHaveBeenCalledWith('spotify:user:hgg');
    expect(byLabel('Listen along')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens the host profile and settings directly from the active strip', () => {
    const onOpenThing = vi.fn();
    const onOpenListenAlongSettings = vi.fn();
    listenAlong = {
      ...listenAlong,
      active: true,
      status: 'synced',
      target: {
        user_uri: 'spotify:user:hgg',
        user_name: 'hgg',
        user_image_url: null,
        playing: true,
        track_uri: TRACK.uri,
        track_name: 'Halcyon Age',
        all_artists: 'Vansire',
        cover_url: null,
      },
      resync: vi.fn(),
      stop: vi.fn(),
    };

    render({ onOpenThing, onOpenListenAlongSettings });
    const strip = container.querySelector('[title="Open hgg"]') as HTMLButtonElement;
    act(() => strip.click());
    expect(onOpenThing).toHaveBeenCalledWith('spotify:user:hgg');

    click('Listen along settings');
    expect(onOpenListenAlongSettings).toHaveBeenCalledOnce();
    expect(byLabel('Listen along')?.getAttribute('aria-expanded')).toBe('false');
  });

  describe('what changes often', () => {
    const pointer = (el: Element, type: string, clientX: number, buttons = 1) =>
      act(() => {
        el.dispatchEvent(
          new PointerEvent(type, { bubbles: true, clientX, buttons, pointerId: 1, isPrimary: true }),
        );
      });
    const grip = (label: string) => {
      const slider = byLabel(label) as HTMLElement;
      const measure = vi.fn(() => new DOMRect(0, 0, 100, 10));
      slider.setPointerCapture = vi.fn();
      slider.hasPointerCapture = () => true;
      slider.getBoundingClientRect = measure;
      return { slider, measure };
    };

    it('counts a sleep timer down without drawing the bar anew', async () => {
      vi.useFakeTimers();
      try {
        const now = Date.now();
        vi.stubGlobal('fetch', async (path: string) =>
          Response.json(
            path === '/api/player/sleep-timer'
              ? {
                  active: true,
                  mode: 'duration',
                  ends_at_ms: now + 90_000,
                  remaining_ms: 90_000,
                  duration_ms: 90_000,
                  track_uri: null,
                  track_name: null,
                  updated_at_ms: now,
                }
              : { saved: [] },
          ),
        );
        render();
        await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
        const button = () => byLabel('Sleep timer, 1:27 remaining');
        expect(container.textContent).toContain('1:30');

        const before = barRenders;
        await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
        expect(button()?.textContent).toBe('1:27');
        expect(barRenders).toBe(before);

        act(() => (button() as HTMLElement).click());
        expect(popover('Sleep timer')?.textContent).toContain('1:27');
        const open = barRenders;
        await act(async () => void (await vi.advanceTimersByTimeAsync(7_000)));
        expect(popover('Sleep timer')?.textContent).toContain('1:20');
        expect(barRenders).toBe(open);
      } finally {
        act(() => root.render(null));
        vi.useRealTimers();
      }
    });

    it('drags the volume by itself, and measures the slider once', () => {
      player = { ...player, setVolume: vi.fn() };
      render();
      const { slider, measure } = grip('Volume');
      const before = barRenders;
      pointer(slider, 'pointerdown', 40);
      pointer(slider, 'pointermove', 30);
      pointer(slider, 'pointermove', 20);
      expect(slider.getAttribute('aria-valuenow')).toBe('20');
      expect(slider.querySelector<HTMLElement>('[style]')!.style.transform).toBe('translateX(-80%)');
      pointer(slider, 'pointermove', 0);
      expect(byLabel('Unmute')).not.toBeNull();
      expect(barRenders).toBe(before);
      expect(measure).toHaveBeenCalledOnce();

      pointer(slider, 'pointerup', 50, 0);
      expect(player.setVolume).toHaveBeenLastCalledWith(50, DEVICE.id);
      expect(slider.getAttribute('aria-valuenow')).toBe('60');
      pointer(slider, 'pointerdown', 40);
      expect(measure).toHaveBeenCalledTimes(2);
    });

    it('measures the seek line once per drag', () => {
      const seek = vi.fn();
      player = { ...player, seek };
      render();
      const { slider, measure } = grip('Seek position');
      pointer(slider, 'pointerdown', 10);
      pointer(slider, 'pointermove', 20);
      pointer(slider, 'pointermove', 30);
      pointer(slider, 'pointerup', 50, 0);
      expect(seek.mock.calls).toEqual([[90_000]]);
      expect(measure).toHaveBeenCalledOnce();
      pointer(slider, 'pointerdown', 10);
      expect(measure).toHaveBeenCalledTimes(2);
      pointer(slider, 'pointercancel', 10);
      pointer(slider, 'pointerdown', 10);
      expect(measure).toHaveBeenCalledTimes(3);
    });

    it('leaves an open popover listening when the player reports something new', () => {
      render();
      click('Spotify devices');
      const add = vi.spyOn(document, 'addEventListener');
      player = { ...player, devices: [{ ...DEVICE, volume_percent: 30 }] };
      render();
      expect(add.mock.calls.map(([type]) => type)).not.toContain('pointerdown');
      add.mockRestore();
    });
  });
});
