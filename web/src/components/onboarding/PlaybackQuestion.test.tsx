// @vitest-environment jsdom
import { act, StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlayerProvider, usePlayerState } from '@/hooks/usePlayer';
import { SoloistProvider } from '@/hooks/useSoloist';
import type { PlaybackSetup } from '@/lib/playbackSetup';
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
let root: Root;
let container: HTMLDivElement;
let commands: unknown[];
let keys: unknown[];
let code: string;

function TestApp({ ask }: { ask: boolean }) {
  const { play } = usePlayerState();
  const [request, setRequest] = useState<PlaybackSetup | null>(null);
  return (
    <>
      <button onClick={() => void play(song)}>Song</button>
      <button onClick={() => void play({ ...song, device_id: 'phone' })}>Phone</button>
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
  MotionGlobalConfig.skipAnimations = true;
  status = initial;
  code = 'no_active_device';
  keys = [];
  commands = [];
  vi.stubGlobal('EventSource', undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/soloist') return Response.json(status);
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

it('offers playback once and can be dismissed without a key', async () => {
  await render(true);
  expect(dialog()?.textContent).toContain('Play music right in bside');
  await click('Maybe later');
  await render(true);
  expect(dialog()).toBeNull();
  expect(keys).toEqual([]);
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
  },
);
