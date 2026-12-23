// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLiveFeed } from './useLiveFeed';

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

function Probe() {
  useLiveFeed({ onHistoryAdded });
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
