// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SoloistProvider, useSoloist } from '@/hooks/useSoloist';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let phase: string;
let isAvailable: boolean;
let asked: number;
let streams: string[];
/** Lets an answer wait. */
let hold: Promise<void> | null;

const snapshot = () => ({ available: isAvailable, supported: false, phase });

function Shows({ isShown }: { isShown: boolean }) {
  const { status, updateSettings } = useSoloist(isShown);
  return <button onClick={() => void updateSettings({ enabled: true })}>{status?.phase}</button>;
}

const render = (isShown: boolean) =>
  act(async () =>
    root.render(
      <SoloistProvider>
        <Shows isShown={isShown} />
      </SoloistProvider>,
    ),
  );
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  phase = 'disabled';
  isAvailable = true;
  asked = 0;
  streams = [];
  hold = null;
  vi.stubGlobal(
    'EventSource',
    class {
      constructor(url: string) {
        streams.push(url);
      }
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.stringify(snapshot());
      if (init?.method) return new Response(JSON.stringify({ ...snapshot(), phase: 'starting' }));
      asked += 1;
      if (hold) await hold;
      return new Response(body);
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

it('asks only while something shows the player, and never takes a connection for good', async () => {
  await render(false);
  await wait(10_000);
  expect(asked).toBe(1);
  expect(container.textContent).toBe('disabled');

  await render(true);
  phase = 'ready';
  await wait(1_500);
  expect(container.textContent).toBe('ready');
  const before = asked;
  await wait(5_000);
  expect(asked).toBeGreaterThanOrEqual(before + 4);

  await render(false);
  await wait(100);
  const after = asked;
  await wait(10_000);
  expect(asked).toBe(after);
  expect(streams).toEqual([]);
});

it('does not ask again where there is no player', async () => {
  isAvailable = false;
  await render(true);
  await wait(100);
  const before = asked;
  await wait(10_000);
  expect(asked).toBe(before);
});

it('drops an answer from before a change', async () => {
  await render(true);
  let release = () => {};
  hold = new Promise((resolve) => (release = resolve));
  await wait(1_000);
  await act(async () => container.querySelector('button')?.click());
  await wait(10);
  expect(container.textContent).toBe('starting');
  hold = null;
  await act(async () => release());
  await wait(10);
  expect(container.textContent).toBe('starting');
});

it('picks up a late sign-in even after the setup screen is closed', async () => {
  phase = 'pairing';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    ...snapshot(), pairing_mode: phase === 'pairing' ? 'manual' : null,
  })));
  await render(false);
  expect(container.textContent).toBe('pairing');
  phase = 'ready';
  await wait(4_000);
  expect(container.textContent).toBe('pairing');
  await wait(1_100);
  expect(container.textContent).toBe('ready');
  const before = vi.mocked(fetch).mock.calls.length;
  await wait(12_000);
  expect(fetch).toHaveBeenCalledTimes(before);
});

it('defers /api/soloist/devices until loadDevices, skips redundant fetch on 1000->0, and pauses when hidden', async () => {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url === '/api/soloist/devices') {
        return Response.json({
          devices: [{ id: 'spk-1', name: 'Speakers', is_default: true }],
        });
      }
      return Response.json({ available: true, supported: true, phase: 'ready' });
    }),
  );

  function Probe({ isShown }: { isShown: boolean }) {
    const soloist = useSoloist(isShown);
    return (
      <button onClick={() => void soloist.loadDevices()}>
        {soloist.devices.length}
      </button>
    );
  }

  const mount = (isShown: boolean) =>
    act(async () =>
      root.render(
        <SoloistProvider>
          <Probe isShown={isShown} />
        </SoloistProvider>,
      ),
    );

  // Startup fetches only /api/soloist, NOT /api/soloist/devices.
  await mount(false);
  expect(urls).toEqual(['/api/soloist']);

  // Watching polls status, still without eagerly fetching /api/soloist/devices.
  await mount(true);
  await wait(1_100);
  const countBeforeClose = urls.filter((u) => u === '/api/soloist').length;
  expect(urls.filter((u) => u === '/api/soloist/devices')).toHaveLength(0);

  // Closing watcher (pollMs 1000 -> 0) must NOT fire a redundant /api/soloist fetch.
  await mount(false);
  await wait(2_500);
  expect(urls.filter((u) => u === '/api/soloist')).toHaveLength(countBeforeClose);

  // Explicit loadDevices() loads devices lazily once.
  await act(async () => {
    container.querySelector('button')?.click();
    container.querySelector('button')?.click();
  });
  await wait(10);
  expect(urls.filter((u) => u === '/api/soloist/devices')).toHaveLength(1);
  expect(container.textContent).toBe('1');

  // Polling pauses when tab is hidden and resumes when visible.
  await mount(true);
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  const countWhileHidden = urls.filter((u) => u === '/api/soloist').length;
  await wait(5_000);
  expect(urls.filter((u) => u === '/api/soloist')).toHaveLength(countWhileHidden);

  vis.mockReturnValue('visible');
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await wait(100);
  expect(urls.filter((u) => u === '/api/soloist').length).toBeGreaterThan(countWhileHidden);
  vis.mockRestore();
});

it('does not spawn duplicate polling chains on rapid hidden -> visible while a fetch is in flight', async () => {
  const pending: Array<() => void> = [];
  let statusCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      statusCalls += 1;
      if (statusCalls >= 2 && statusCalls <= 3) {
        await new Promise<void>((resolve) => pending.push(resolve));
      }
      return Response.json({ available: true, supported: true, phase: 'ready' });
    }),
  );

  await render(true);
  // First fetch completes and schedules the next poll at 1000ms.
  await wait(1_000);
  expect(statusCalls).toBe(2);
  expect(pending).toHaveLength(1);

  // Rapid hidden -> visible while poll #2 is still in flight starts poll #3.
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  vis.mockReturnValue('visible');
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  expect(statusCalls).toBe(3);
  expect(pending).toHaveLength(2);

  // Resolve both in-flight polls while visible.
  await act(async () => {
    pending.shift()?.();
    pending.shift()?.();
  });
  await wait(10);

  // Over the next 3 seconds (3 intervals at 1000ms), exactly 3 polls should run — not 6.
  const before = statusCalls;
  await wait(3_050);
  expect(statusCalls - before).toBe(3);
  vis.mockRestore();
});
