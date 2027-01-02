// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isStreamConnecting, listenToServer } from './appStream';

class FakeEventSource extends EventTarget {
  static CLOSED = 2;
  static open: FakeEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    super();
    FakeEventSource.open.push(this);
  }
  close() {
    this.readyState = 2;
    FakeEventSource.open = FakeEventSource.open.filter((source) => source !== this);
  }
  say(name: string, data: string) {
    this.dispatchEvent(new MessageEvent(name, { data }));
  }
}

const stops: (() => void)[] = [];
const listen = (...args: Parameters<typeof listenToServer>) => {
  const stop = listenToServer(...args);
  stops.push(stop);
  return stop;
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.open = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('has one connection for everybody who listens', () => {
  const player = vi.fn();
  const jam = vi.fn();
  const stopPlayer = listen({ on: { player } });
  const stopJam = listen({ on: { jam } });
  expect(FakeEventSource.open.map((source) => source.url)).toEqual(['/api/stream']);

  FakeEventSource.open[0].say('player', '1');
  FakeEventSource.open[0].say('jam', '2');
  expect(player.mock.calls).toEqual([['1']]);
  expect(jam.mock.calls).toEqual([['2']]);

  stopPlayer();
  FakeEventSource.open[0].say('player', '3');
  expect(player).toHaveBeenCalledTimes(1);
  stopJam();
  expect(FakeEventSource.open).toEqual([]);
});

it('says when everything comes by itself, also to those who came later', () => {
  const early = { on: {}, onOpen: vi.fn(), onLost: vi.fn() };
  const late = { on: {}, onOpen: vi.fn() };
  listen(early);
  expect(early.onOpen).not.toHaveBeenCalled();
  FakeEventSource.open[0].onopen?.();
  listen(late);
  expect(early.onOpen).toHaveBeenCalledTimes(1);
  expect(late.onOpen).toHaveBeenCalledTimes(1);

  // The browser is on it.
  FakeEventSource.open[0].onerror?.();
  expect(early.onLost).toHaveBeenLastCalledWith(false);
  expect(FakeEventSource.open).toHaveLength(1);
});

it('tries again after the server said no', () => {
  const onLost = vi.fn();
  listen({ on: {}, onLost });
  const refused = FakeEventSource.open[0];
  refused.readyState = 2;
  refused.onerror?.();
  expect(onLost).toHaveBeenLastCalledWith(true);
  expect(FakeEventSource.open).toHaveLength(0);
  vi.advanceTimersByTime(10_000);
  expect(FakeEventSource.open).toHaveLength(1);
});

it('gives the connection back while the page is only kept to go back to', () => {
  const player = vi.fn();
  listen({ on: { player } });
  window.dispatchEvent(new Event('pagehide'));
  expect(FakeEventSource.open).toHaveLength(0);
  window.dispatchEvent(new Event('pageshow'));
  expect(FakeEventSource.open).toHaveLength(1);
  FakeEventSource.open[0].say('player', 'again');
  expect(player).toHaveBeenCalledWith('again');
});

it('gives the connection back while nobody looks at the tab', () => {
  const look = (state: DocumentVisibilityState) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const player = vi.fn();
  listen({ on: { player } });
  look('hidden');
  vi.advanceTimersByTime(3_000);
  look('visible');
  vi.advanceTimersByTime(10_000);
  expect(FakeEventSource.open).toHaveLength(1);

  look('hidden');
  vi.advanceTimersByTime(5_000);
  expect(FakeEventSource.open).toHaveLength(0);
  look('visible');
  expect(FakeEventSource.open).toHaveLength(1);
  FakeEventSource.open[0].say('player', 'again');
  expect(player).toHaveBeenCalledWith('again');
  vi.restoreAllMocks();
});

it('isolates throwing subscribers so other listeners still receive events', () => {
  const after = vi.fn();
  const afterOpen = vi.fn();
  const afterLost = vi.fn();
  listen({
    on: {
      player: () => {
        throw new Error('boom');
      },
    },
    onOpen: () => {
      throw new Error('open boom');
    },
    onLost: () => {
      throw new Error('lost boom');
    },
  });
  listen({
    on: { player: after },
    onOpen: afterOpen,
    onLost: afterLost,
  });

  expect(isStreamConnecting()).toBe(true);
  FakeEventSource.open[0].onopen?.();
  expect(isStreamConnecting()).toBe(false);
  expect(afterOpen).toHaveBeenCalledTimes(1);

  FakeEventSource.open[0].say('player', 'payload');
  expect(after).toHaveBeenCalledWith('payload');

  FakeEventSource.open[0].onerror?.();
  expect(afterLost).toHaveBeenCalledTimes(1);
});

it('does not call a listener unsubscribed during dispatch', () => {
  const second = vi.fn();
  let stopSecond = () => {};
  listen({
    on: {
      player: () => stopSecond(),
    },
  });
  stopSecond = listen({ on: { player: second } });
  FakeEventSource.open[0].say('player', 'hello');
  expect(second).not.toHaveBeenCalled();
});
