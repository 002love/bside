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
