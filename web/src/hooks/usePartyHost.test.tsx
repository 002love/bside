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
