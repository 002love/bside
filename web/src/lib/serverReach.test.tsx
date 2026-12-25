// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StreamListener } from './appStream';
import { useServerGone } from './serverReach';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stream = vi.hoisted(() => ({ listener: null as StreamListener | null }));
vi.mock('@/lib/appStream', () => ({
  listenToServer: (listener: StreamListener) => {
    stream.listener = listener;
    return () => {
      stream.listener = null;
    };
  },
}));

let root: Root;
let host: HTMLDivElement;
let answer: () => Promise<Response>;

function Page() {
  return <p>{useServerGone() ? 'gone' : 'there'}</p>;
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(async () => {
  vi.useFakeTimers();
  answer = async () => Promise.reject(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', vi.fn(() => answer()));
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<Page />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('says so when bside is gone, and when it is back', async () => {
  stream.listener?.onLost?.(false);
  await wait(1_000);
  expect(host.textContent).toBe('there');
  await wait(1_000);
  expect(host.textContent).toBe('gone');

  answer = async () => new Response('{}');
  await wait(5_000);
  expect(host.textContent).toBe('there');
});

it('counts a proxy that answers for it as gone, but not a page that is locked', async () => {
  answer = async () => new Response('', { status: 401 });
  stream.listener?.onLost?.(true);
  await wait(2_000);
  expect(host.textContent).toBe('there');

  answer = async () => new Response('', { status: 502 });
  stream.listener?.onLost?.(true);
  await wait(2_000);
  expect(host.textContent).toBe('gone');
  await act(async () => stream.listener?.onOpen?.());
  expect(host.textContent).toBe('there');
});

it('does not mind a short break', async () => {
  stream.listener?.onLost?.(false);
  await wait(500);
  stream.listener?.onOpen?.();
  await wait(5_000);
  expect(fetch).not.toHaveBeenCalled();
  expect(host.textContent).toBe('there');
});
