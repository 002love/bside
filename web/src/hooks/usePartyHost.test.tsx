// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PartyHostState, PartyRelayState } from '@/types/party';
import { usePartyHost, type UsePartyHostResult } from './usePartyHost';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = (relay: PartyRelayState) =>
  ({
    active: relay !== 'off',
    status: 'open',
    settings: {},
    guests: [],
    requests: [],
    relay: { state: relay },
  }) as unknown as PartyHostState;

it('does not go back to an older state when an answer comes after the news', async () => {
  class FakeEventSource extends EventTarget {
    static last: FakeEventSource;
    constructor() {
      super();
      FakeEventSource.last = this;
    }
    close() {}
  }
  vi.stubGlobal('EventSource', FakeEventSource);
  const news = (relay: PartyRelayState) =>
    FakeEventSource.last.dispatchEvent(
      new MessageEvent('party', { data: JSON.stringify(state(relay)) }),
    );
  let answer!: (response: Response) => void;
  const answered = new Promise<Response>((resolve) => (answer = resolve));
  vi.stubGlobal('fetch', (url: string) =>
    url === '/api/party/start' ? answered : Promise.resolve(Response.json(state('off'))),
  );

  let party!: UsePartyHostResult;
  function Probe() {
    party = usePartyHost();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  expect(party.state?.relay.state).toBe('off');

  await act(async () => {
    const started = party.start();
    news('connecting');
    news('online');
    answer(Response.json(state('connecting')));
    await started;
  });
  expect(party.state?.relay.state).toBe('online');
  await act(async () => root.unmount());
});

it('skips startup REST GET when connecting SSE delivers party state and falls back after 400ms', async () => {
  vi.useFakeTimers();
  class ConnectingEventSource extends EventTarget {
    static CLOSED = 2;
    static last: ConnectingEventSource;
    readyState = 0;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      super();
      ConnectingEventSource.last = this;
    }
    close() {
      this.readyState = 2;
    }
  }
  vi.stubGlobal('EventSource', ConnectingEventSource);
  const fetchMock = vi.fn(async () => Response.json(state('off')));
  vi.stubGlobal('fetch', fetchMock);

  let party!: UsePartyHostResult;
  function Probe() {
    party = usePartyHost();
    return null;
  }

  try {
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      ConnectingEventSource.last.readyState = 1;
      ConnectingEventSource.last.onopen?.();
      ConnectingEventSource.last.dispatchEvent(
        new MessageEvent('party', { data: JSON.stringify(state('online')) }),
      );
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(party.state?.relay.state).toBe('online');
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => root.unmount());

    // Without an SSE event, 400ms watchdog triggers REST fallback.
    const root2 = createRoot(document.createElement('div'));
    await act(async () => root2.render(<Probe />));
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(party.state?.relay.state).toBe('off');
    await act(async () => root2.unmount());
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
