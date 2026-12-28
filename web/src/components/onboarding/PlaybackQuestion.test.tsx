// @vitest-environment jsdom
import { act, StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlayerProvider, usePlayerState } from '@/hooks/usePlayer';
import { SoloistProvider } from '@/hooks/useSoloist';
import {
  PLAYBACK_REMIND_DELAY_MS,
  resetPlaybackOfferMemory,
  type PlaybackSetup,
} from '@/lib/playbackSetup';
import { PlaybackInvitation } from '../PlaybackInvitation';
import { PlaybackQuestion } from './PlaybackQuestion';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = { context_uri: 'spotify:album:a', skip_to_uri: 'spotify:track:b', position_ms: 750 };
const initial = {
  available: true,
  supported: true,
  demo: false,
  has_key: false,
  phase: 'disabled',
  settings: { device_name: 'bside (Mac)' },
  playback: { logged_in: false },
  device_id: null,
};
const ready = {
  ...initial,
  has_key: true,
  phase: 'ready',
  device_id: 'local',
  playback: { logged_in: true },
};
let status: Record<string, unknown>;
let playerState: Record<string, unknown>;
let root: Root;
let container: HTMLDivElement;
let commands: unknown[];
let keys: unknown[];
let code: string;

function connectedPlayer(deviceType?: string) {
  const devices = deviceType
    ? [
        {
          id: 'dev-1',
          name: 'Test Device',
          device_type: deviceType,
          is_active: true,
          is_private_session: false,
          is_restricted: false,
          is_offline: false,
          volume_percent: 50,
          volume_raw: 32768,
          supports_volume: true,
          volume_steps: 100,
        },
      ]
    : [];
  return {
    connected: true,
    updated_at_ms: Date.now(),
    active_device_id: devices[0]?.id ?? null,
    devices,
    is_playing: Boolean(deviceType),
    is_paused: false,
    is_buffering: false,
    playback_speed: 1,
    position_ms: 0,
    position_timestamp_ms: Date.now(),
    duration_ms: 0,
    shuffle: false,
    repeat_mode: 'off',
    track: null,
    context: null,
    queue_next: [],
    restrictions: {
      can_pause: true,
      can_resume: true,
      can_seek: true,
      can_skip_next: true,
      can_skip_prev: true,
      can_toggle_shuffle: true,
      can_toggle_repeat_context: true,
      can_toggle_repeat_track: true,
      can_add_to_queue: true,
      can_transfer: true,
    },
  };
}

function TestApp({ ask }: { ask: boolean }) {
  const { play } = usePlayerState();
  const [request, setRequest] = useState<PlaybackSetup | null>(null);
  return (
    <>
      <button onClick={() => void play(song)}>Song</button>
      <button onClick={() => void play({ ...song, device_id: 'phone' })}>Phone</button>
      <button onClick={() => setRequest('setup')}>Manual setup</button>
      <PlaybackInvitation canAsk={ask && !request} canPlay={!request} onOpen={setRequest} />
      {request && (
        <PlaybackQuestion
          request={request}
          profile={null}
          friends={[]}
          onClose={() => setRequest(null)}
        />
      )}
    </>
  );
}

const render = (ask = false) =>
  act(async () =>
    root.render(
      <StrictMode>
        <PlayerProvider>
          <SoloistProvider>
            <TestApp ask={ask} />
          </SoloistProvider>
        </PlayerProvider>
      </StrictMode>,
    ),
  );
const remount = async (ask = false) => {
  await act(async () => root.unmount());
  root = createRoot(container);
  await render(ask);
};
const click = (text: string) =>
  act(async () => {
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === text,
    );
    if (!button) throw Error(`Missing ${text} in ${document.body.textContent}`);
    button.click();
  });
const tick = () => act(async () => vi.advanceTimersByTimeAsync(1100));
const dialog = () => document.querySelector('[role="dialog"]');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  localStorage.clear();
  resetPlaybackOfferMemory();
  MotionGlobalConfig.skipAnimations = true;
  status = initial;
  playerState = {};
  code = 'no_active_device';
  keys = [];
  commands = [];
  vi.stubGlobal('EventSource', undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/soloist') return Response.json(status);
      if (url === '/api/player') return Response.json(playerState);
      if (url === '/api/soloist/key') {
        keys.push(JSON.parse(String(init?.body)));
        status = {
          ...initial,
          has_key: true,
          phase: 'downloading',
          download_received: 25,
          download_total: 100,
        };
        return Response.json(status);
      }
      if (url === '/api/soloist/open-dashboard') return Response.json({ opened: true });
      if (url === '/api/player/play') {
        commands.push(JSON.parse(String(init?.body)));
        if (code === 'success') return Response.json({ player: {} });
        return Response.json({ code, error: 'cannot play' }, { status: 409 });
      }
      return Response.json({});
    }),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('offers playback once with Maybe later, snoozes for 4 days, and can be dismissed without a key', async () => {
  await render(true);
  expect(dialog()?.textContent).toContain('Play music right in bside');
  expect(dialog()?.textContent).toContain('Maybe later');
  await click('Maybe later');
  await render(true);
  expect(dialog()).toBeNull();
  expect(keys).toEqual([]);
  const stored = JSON.parse(localStorage.getItem('bside:playback-offered') ?? 'null');
  expect(stored).toMatchObject({ count: 1 });
});

it('does not show the 2nd reminder after 4 days when player is disconnected or active on a non-computer device', async () => {
  await render(true);
  await click('Maybe later');
  vi.setSystemTime(Date.now() + PLAYBACK_REMIND_DELAY_MS);

  // Disconnected player -> wait until connected.
  playerState = {};
  await remount(true);
  expect(dialog()).toBeNull();

  // Active on Smartphone -> do not interrupt.
  playerState = connectedPlayer('Smartphone');
  await remount(true);
  expect(dialog()).toBeNull();

  // Active on Speaker -> do not interrupt.
  playerState = connectedPlayer('Speaker');
  await remount(true);
  expect(dialog()).toBeNull();

  // Unknown active_device_id not present in devices list -> do not treat as idle.
  playerState = { connected: true, activeDevice: null, snapshot: { active_device_id: 'ext-1' } };
  await remount(true);
  expect(dialog()).toBeNull();
});

it('does not immediately pop up the 2nd reminder after dismissing manual setup when snooze is overdue', async () => {
  await render(true);
  await click('Maybe later');
  vi.setSystemTime(Date.now() + PLAYBACK_REMIND_DELAY_MS);

  // User opens manual setup while canAsk is false (e.g. from Settings/NowPlaying), then dismisses it.
  playerState = connectedPlayer();
  await remount(false);
  await click('Manual setup');
  expect(dialog()?.textContent).toContain('Get your key from Spotify');
  await click('Skip for now');
  expect(dialog()).toBeNull();
  expect(localStorage.getItem('bside:playback-offered')).toBe('done');

  // When canAsk becomes true immediately after, the reminder must NOT pop up in their face.
  await render(true);
  expect(dialog()).toBeNull();
});

it.each([
  ['Computer', 'Computer'],
  ['no active device', undefined],
])(
  'shows the 2nd reminder after 4 days when connected with %s, offers Don’t ask again, and never re-opens',
  async (_label, deviceType) => {
    await render(true);
    await click('Maybe later');
    vi.setSystemTime(Date.now() + PLAYBACK_REMIND_DELAY_MS);

    playerState = connectedPlayer(deviceType);
    await remount(true);
    expect(dialog()?.textContent).toContain('Play music right in bside');
    expect(dialog()?.textContent).toContain('Don’t ask again');
    expect(dialog()?.textContent).not.toContain('Maybe later');

    await click('Don’t ask again');
    expect(dialog()).toBeNull();
    expect(localStorage.getItem('bside:playback-offered')).toBe('done');

    // Never opens automatically again even 30 days later.
    vi.setSystemTime(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await remount(true);
    expect(dialog()).toBeNull();

    // Pending track playback and manual setup still open even after Don't ask again.
    await click('Song');
    expect(dialog()?.textContent).toContain('Play music right in bside');
    await click('Maybe later');
    expect(dialog()).toBeNull();

    await click('Manual setup');
    expect(dialog()?.textContent).toContain('Get your key from Spotify');
    await click('Skip for now');
    expect(dialog()).toBeNull();
    expect(localStorage.getItem('bside:playback-offered')).toBe('done');
  },
);

it('marks the 2nd reminder permanently done when dismissed via Escape or a later step', async () => {
  await render(true);
  await click('Maybe later');
  vi.setSystemTime(Date.now() + PLAYBACK_REMIND_DELAY_MS);
  playerState = connectedPlayer();
  await remount(true);
  expect(dialog()?.textContent).toContain('Don’t ask again');

  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(dialog()).toBeNull();
  expect(localStorage.getItem('bside:playback-offered')).toBe('done');

  vi.setSystemTime(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await remount(true);
  expect(dialog()).toBeNull();

  // Also verify skipping from a later step after clicking "Set up playback" on a reminder.
  localStorage.setItem(
    'bside:playback-offered',
    JSON.stringify({ count: 1, nextAt: Date.now() }),
  );
  await remount(true);
  expect(dialog()?.textContent).toContain('Don’t ask again');
  await click('Set up playback');
  await click('Skip for now');
  expect(dialog()).toBeNull();
  expect(localStorage.getItem('bside:playback-offered')).toBe('done');
});

it('migrates legacy "yes" silently and reminds 4 days later, or marks done when key exists', async () => {
  localStorage.setItem('bside:playback-offered', 'yes');
  playerState = connectedPlayer();
  await render(true);
  expect(dialog()).toBeNull();

  vi.setSystemTime(Date.now() + PLAYBACK_REMIND_DELAY_MS);
  await remount(true);
  expect(dialog()?.textContent).toContain('Don’t ask again');

  // Legacy "yes" with an existing key marks done immediately without snoozing.
  localStorage.setItem('bside:playback-offered', 'yes');
  status = ready;
  await remount(true);
  expect(dialog()).toBeNull();
  expect(localStorage.getItem('bside:playback-offered')).toBe('done');
});

const testKey = 'spak_' + 'a1B2'.repeat(8);

async function openKeyForm(readText: () => Promise<string>) {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { readText } });
  await render();
  await click('Song');
  await click('Set up playback');
  await click('Get my Soloist key');
}

it('reads on one explicit click and plays the selection only after pairing', async () => {
  const readText = vi.fn().mockResolvedValue('  ' + testKey + '\n');
  await openKeyForm(readText);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(readText).not.toHaveBeenCalled();
  await click('Paste & Play');
  expect(readText).toHaveBeenCalledOnce();
  expect(keys).toEqual([{ api_key: testKey, enable: true }]);
  expect(dialog()?.querySelector('progress')?.value).toBe(25);
  expect(commands).toEqual([song]);
  code = 'success';
  status = ready;
  await tick();
  await tick();
  expect(commands).toEqual([song, { ...song, device_id: 'local' }]);
  expect(dialog()).toBeNull();
});

it.each([
  '',
  'https://developer.spotify.com/dashboard/soloist',
  'unrelated-secret',
  testKey + 'extra',
  testKey + '\nother',
])('never saves or displays unrecognized clipboard data %#', async (content) => {
  await openKeyForm(async () => content);
  await click('Paste & Play');
  expect(keys).toEqual([]);
  expect(dialog()?.querySelector('[role=alert]')?.textContent).toContain('No Soloist key');
  const input = dialog()?.querySelector<HTMLInputElement>('input[type=password]');
  expect(input?.value).toBe('');
  expect(document.activeElement).toBe(input);
  if (content) expect(document.body.textContent).not.toContain(content);
});

it('supports manual entry after clipboard permission is denied', async () => {
  const readText = vi.fn().mockRejectedValue(new DOMException('blocked', 'NotAllowedError'));
  await openKeyForm(readText);
  await click('Paste & Play');
  expect(keys).toEqual([]);
  expect(dialog()?.querySelector('[role=alert]')?.textContent).toContain('Paste your Soloist key');
  const input = dialog()!.querySelector('input[type=password]')!;
  expect(document.activeElement).toBe(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'manual-key',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(dialog()?.querySelector('[role=alert]')).toBeNull();
  await click('Enable playback');
  expect(readText).toHaveBeenCalledOnce();
  expect(keys).toEqual([{ api_key: 'manual-key', enable: true }]);
});

it('ignores a clipboard response after closing the setup window', async () => {
  let finish!: (value: string) => void;
  await openKeyForm(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  await click('Paste & Play');
  expect(dialog()?.textContent).toContain('Reading clipboard');
  await click('Cancel playback');
  await act(async () => finish(testKey));
  expect(keys).toEqual([]);
  expect(commands).toEqual([song]);
});

it('starts exactly the chosen album track once after confirmed login, even if replay fails', async () => {
  await render();
  await click('Song');
  await click('Set up playback');
  await click('Get my Soloist key');
  const input = document.querySelector('input[type=password]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      ' test-key ',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Enable playback');
  expect(keys).toEqual([{ api_key: 'test-key', enable: true }]);
  expect(dialog()?.querySelector('progress')?.value).toBe(25);
  status = { ...ready, phase: 'pairing', pairing_mode: 'auto', playback: { logged_in: false } };
  await tick();
  expect(dialog()?.textContent).toContain('Signing in');
  expect(dialog()?.querySelector('[role=progressbar]')?.getAttribute('aria-label')).toBe(
    'Signing in to Spotify',
  );
  expect(dialog()?.textContent).toContain('keep the Spotify app closed');
  status = { ...status, pairing_attempt: 2 };
  await act(async () => vi.advanceTimersByTimeAsync(260));
  expect(dialog()?.textContent).toContain('attempt 2');
  expect(dialog()?.textContent).not.toContain('device list');
  status = { ...ready, device_id: null };
  await tick();
  expect(commands).toEqual([song]);
  status = ready;
  await tick();
  await tick();
  expect(dialog()?.textContent).toContain('Spotify didn’t confirm playback');
  expect(commands).toEqual([song, { ...song, device_id: 'local' }]);
  code = 'success';
  await click('Play again');
  expect(dialog()).toBeNull();
  expect(commands).toEqual([
    song,
    { ...song, device_id: 'local' },
    { ...song, device_id: 'local' },
  ]);
});

it('forgets the song when setup is cancelled and never redirects a targeted command', async () => {
  await render();
  await click('Phone');
  expect(dialog()).toBeNull();
  await click('Song');
  await click('Maybe later');
  status = ready;
  await tick();
  expect(commands).toEqual([{ ...song, device_id: 'phone' }, song]);
  expect(dialog()).toBeNull();
});

it('does not open for an unrelated error', async () => {
  code = 'network_error';
  await render();
  await click('Song');
  expect(dialog()).toBeNull();
});

it.each([{ demo: true }, { supported: false }, { available: false }])(
  'skips unavailable players %o',
  async (patch) => {
    status = { ...initial, ...patch };
    await render(true);
    await click('Song');
    expect(dialog()).toBeNull();
  },
);

it('sends an in-place retry only when automatic sign-in needs help', async () => {
  status = { ...initial, has_key: true, phase: 'pairing', pairing_mode: 'manual' };
  await render();
  await click('Song');
  expect(dialog()?.textContent).toContain('bside (Mac)');
  await click('Try again');
  expect(fetch).toHaveBeenCalledWith(
    '/api/soloist/repair?retry=true',
    expect.objectContaining({ method: 'POST' }),
  );
});

it('continues setup in the background without playing after dismissal', async () => {
  status = {
    ...initial,
    has_key: true,
    phase: 'pairing',
    pairing_mode: 'auto',
    pairing_attempt: 0,
  };
  await render();
  await click('Song');
  expect(dialog()?.textContent).toContain('Waiting for your Spotify session');
  await click('Continue without playing');
  status = ready;
  await tick();
  expect(dialog()).toBeNull();
  expect(commands).toEqual([song]);
});

it.each(['remote_server', 'rate_limited', 'declined'])(
  'avoids futile retries for %s',
  async (error_code) => {
    status = { ...initial, has_key: true, phase: 'pairing', pairing_mode: 'manual', error_code };
    await render();
    await click('Song');
    expect(dialog()?.textContent).toContain('bside (Mac)');
    expect(dialog()?.textContent).not.toContain('Try again');
    expect(dialog()?.querySelector('[role=progressbar]')).toBeNull();
    if (error_code === 'remote_server') {
      expect(dialog()?.textContent).toContain(
        'Your remote bside server needs an update for automatic sign-in.',
      );
    }
  },
);
