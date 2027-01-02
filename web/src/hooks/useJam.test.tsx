// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { JamState } from '@/types/jam';
import { useJam, type UseJamResult } from './useJam';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = (role: JamState['role'], name = '') =>
  ({ role, name, people: [], queue: [] }) as unknown as JamState;

class FakeEventSource extends EventTarget {
  static open: FakeEventSource[] = [];
  constructor() {
    super();
    FakeEventSource.open.push(this);
  }
  close() {
    FakeEventSource.open = FakeEventSource.open.filter((source) => source !== this);
  }
}

let root: Root;
const seen = vi.fn<(jam: UseJamResult) => void>();
const jam = () => seen.mock.lastCall![0];
let onServer: JamState;
let answers: Record<string, (init?: RequestInit) => Promise<Response>>;
let requests: { url: string; body: unknown }[];

function Probe() {
  seen(useJam());
  return null;
}

beforeEach(async () => {
  FakeEventSource.open = [];
  onServer = state('none');
  answers = {};
  requests = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ url, body });
    return answers[url] ? answers[url](init) : Promise.resolve(Response.json(onServer));
  });
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('is on while the server says so', async () => {
  expect(jam().state?.role).toBe('none');

  onServer = state('host', 'My Jam');
  await act(async () => void (await jam().start()));
  expect(jam().isOn).toBe(true);

  onServer = state('none');
  await act(async () => void (await jam().leave()));
  expect(jam().isOn).toBe(false);

  // Another window started one.
  const news = new MessageEvent('jam', { data: JSON.stringify(state('host', 'Theirs')) });
  await act(async () => void FakeEventSource.open[0].dispatchEvent(news));
  expect(jam().state?.name).toBe('Theirs');
});

it('does not go back to an older state when an answer comes after the news', async () => {
  onServer = state('member', 'first');
  await act(async () => void (await jam().join('link')));
  let answer!: (response: Response) => void;
  answers['/api/jam/settings'] = () => new Promise((resolve) => (answer = resolve));

  await act(async () => {
    const asked = jam().setEveryoneControls(false);
    const news = new MessageEvent('jam', { data: JSON.stringify(state('member', 'newer')) });
    FakeEventSource.open[0].dispatchEvent(news);
    answer(Response.json(state('member', 'older')));
    await asked;
  });
  expect(jam().state?.name).toBe('newer');
});

it('does not go back when an earlier look at the Jam is answered after a later one', async () => {
  const waiting: ((response: Response) => void)[] = [];
  answers['/api/jam'] = () => new Promise((resolve) => waiting.push(resolve));
  const look = () => document.dispatchEvent(new Event('visibilitychange'));
  await act(async () => {
    look();
    look();
  });
  expect(waiting).toHaveLength(2);
  await act(async () => waiting[1](Response.json(state('member', 'newer'))));
  await act(async () => waiting[0](Response.json(state('member', 'older'))));
  expect(jam().state?.name).toBe('newer');
});

it('says why something did not work and records HTTP status for 409 conflicts', async () => {
  const refusal = { error: 'Another Jam is active', code: 'conflict' };
  answers['/api/jam/join'] = () => Promise.resolve(Response.json(refusal, { status: 409 }));
  let worked = true;
  await act(async () => void (worked = await jam().join('link')));
  expect(worked).toBe(false);
  expect(jam().error).toBe('Another Jam is active');
  expect(jam().errorAction).toBe('join');
  expect(jam().errorStatus).toBe(409);
  expect(jam().pending).toBeNull();

  await act(async () => jam().clearError());
  expect(jam().error).toBeNull();
  expect(jam().errorAction).toBeNull();
  expect(jam().errorStatus).toBeNull();
});

it('forwards protocol, preferred_protocol, and replace_active payloads', async () => {
  onServer = { ...state('none'), preferred_protocol: 'spotify' };
  await act(async () => void (await jam().setPreferredProtocol('spotify')));
  expect(requests.at(-1)).toEqual({
    url: '/api/jam/settings',
    body: { preferred_protocol: 'spotify' },
  });

  onServer = { ...state('host', 'Spotify Jam'), protocol: 'spotify' };
  await act(async () => void (await jam().start({ protocol: 'spotify', replace_active: true })));
  expect(requests.at(-1)).toEqual({
    url: '/api/jam/start',
    body: { protocol: 'spotify', replace_active: true },
  });

  await act(async () =>
    void (await jam().join('https://open.spotify.com/socialsession/abc', { replace_active: true })),
  );
  expect(requests.at(-1)).toEqual({
    url: '/api/jam/join',
    body: { link: 'https://open.spotify.com/socialsession/abc', replace_active: true },
  });
});

it('ignores malformed SSE jam JSON without breaking subsequent updates', async () => {
  await act(async () => {
    FakeEventSource.open[0].dispatchEvent(new MessageEvent('jam', { data: '{not-valid-json' }));
  });
  expect(jam().state?.role).toBe('none');

  await act(async () => {
    FakeEventSource.open[0].dispatchEvent(
      new MessageEvent('jam', { data: JSON.stringify(state('host', 'Recovered')) }),
    );
  });
  expect(jam().state?.name).toBe('Recovered');
});
