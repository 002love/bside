// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { askFirstLive } from '@/lib/firstLive';
import { useLiveFeed, type UseLiveFeedResult } from './useLiveFeed';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeEventSource extends EventTarget {
  static CLOSED = 2;
  static latest: FakeEventSource;
  readyState = 1;
  constructor(public url: string) {
    super();
    FakeEventSource.latest = this;
  }
  close() {}
}

let root: Root;
const onHistoryAdded = vi.fn();

const drawn: UseLiveFeedResult['snapshot'][] = [];

function Probe() {
  drawn.push(useLiveFeed({ onHistoryAdded }).snapshot);
  return null;
}

beforeEach(async () => {
  onHistoryAdded.mockReset();
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', async () => Response.json({ status: 'connecting', friends: [] }));
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('passes on that past plays were added, once per message', async () => {
  expect(onHistoryAdded).not.toHaveBeenCalled();

  await act(async () => {
    FakeEventSource.latest.dispatchEvent(new MessageEvent('history_added', { data: '{}' }));
  });

  expect(onHistoryAdded).toHaveBeenCalledTimes(1);
});

it('says nothing about ordinary live updates', async () => {
  await act(async () => {
    FakeEventSource.latest.dispatchEvent(
      new MessageEvent('snapshot', { data: '{"status":"live","friends":[]}' }),
    );
  });

  expect(onHistoryAdded).not.toHaveBeenCalled();
});

it('begins with what was asked for before the app was drawn, and does not ask twice', async () => {
  await act(async () => root.unmount());
  const ask = vi.fn(async () => Response.json({ status: 'live', friends: [] }));
  vi.stubGlobal('fetch', ask);
  await askFirstLive();
  drawn.length = 0;
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  expect(drawn[0]?.status).toBe('live');
  expect(ask).toHaveBeenCalledTimes(1);

  // Only once: the next one may be drawn much later.
  await act(async () => root.unmount());
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  expect(ask).toHaveBeenCalledTimes(2);
});

const friend = (name: string, song: string) => ({ user_uri: name, track_uri: song, playing: true });
const hear = (friends: object[], at: number) =>
  act(async () => {
    const data = JSON.stringify({ status: 'live', friends, updated_at_ms: at });
    FakeEventSource.latest.dispatchEvent(new MessageEvent('snapshot', { data }));
  });

it('hands out the same answer when only its time is new', async () => {
  await hear([friend('maya', 'one')], 1);
  const before = drawn.at(-1);
  await hear([friend('maya', 'one')], 2);
  expect(drawn.at(-1)).toBe(before);
});

it('keeps a friend as they were while another one goes on to the next song', async () => {
  await hear([friend('maya', 'one'), friend('lou', 'one')], 1);
  const before = drawn.at(-1)!.friends;
  await hear([friend('lou', 'two'), friend('maya', 'one')], 2);
  const after = drawn.at(-1)!.friends;
  expect(after.map((one) => one.track_uri)).toEqual(['two', 'one']);
  expect(after[1]).toBe(before[0]);
  expect(after[0]).not.toBe(before[1]);
});
