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
let answers: Record<string, () => Promise<Response>>;

function Probe() {
  seen(useJam());
  return null;
}

beforeEach(async () => {
  FakeEventSource.open = [];
  onServer = state('none');
  answers = {};
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', (url: string) =>
    answers[url] ? answers[url]() : Promise.resolve(Response.json(onServer)),
  );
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

it('says why something did not work', async () => {
  const refusal = { error: 'This Jam is over', code: 'room_not_found' };
  answers['/api/jam/join'] = () => Promise.resolve(Response.json(refusal, { status: 404 }));
  let worked = true;
  await act(async () => void (worked = await jam().join('link')));
  expect(worked).toBe(false);
  expect(jam().error).toBe('This Jam is over');
  expect(jam().pending).toBeNull();
});
