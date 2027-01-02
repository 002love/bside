// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListenAlongProvider, useListenAlongState } from './useListenAlong';
import type { ListenAlongState } from '@/types/listenAlong';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE_STATE: ListenAlongState = {
  active: true,
  status: 'synced',
  target: {
    user_uri: 'spotify:user:maya',
    user_name: 'Maya',
    user_image_url: null,
    playing: true,
    timestamp_ms: 1_700_000_000_000,
    track_uri: 'spotify:track:1',
    track_name: 'Song A',
    all_artists: 'Artist A',
    album_name: 'Album A',
    cover_url: null,
    duration_ms: 180_000,
    context_uri: null,
    context_name: null,
    context_type: null,
    context_is_private: false,
    spotify_url: null,
  },
  settings: {
    device_id: null,
    sync_pause: true,
    auto_resync: true,
    drift_threshold_ms: 5_000,
    latency_offset_ms: 500,
    auto_stop_on_manual_change: false,
  },
  resolved_device_id: 'dev-1',
  started_at_ms: 1_700_000_000_000,
  last_synced_at_ms: 1_700_000_000_000,
  last_synced_track_uri: 'spotify:track:1',
  last_synced_position_ms: 10_000,
  sync_count: 1,
  drift_ms: 120,
  diverged: false,
  last_error: null,
  last_error_code: null,
  updated_at_ms: 1_700_000_000_000,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(BASE_STATE),
    }),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('ListenAlongProvider SSE deduplication', () => {
  it('skips re-rendering subscribers when identical SSE state payloads arrive', async () => {
    class MockEventSource {
      static CLOSED = 2;
      static instances: MockEventSource[] = [];
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      private listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>();
      constructor(public url: string) {
        MockEventSource.instances.push(this);
      }
      addEventListener(type: string, cb: (event: MessageEvent<string>) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(cb);
      }
      emit(type: string, data: unknown) {
        const event = { data: JSON.stringify(data) } as MessageEvent<string>;
        this.listeners.get(type)?.forEach((cb) => cb(event));
      }
      close() {
        this.readyState = MockEventSource.CLOSED;
      }
    }

    vi.stubGlobal('EventSource', MockEventSource);

    let renders = 0;
    let latestSyncCount = 0;

    function Consumer() {
      const state = useListenAlongState();
      renders += 1;
      latestSyncCount = state.syncCount;
      return null;
    }

    await act(async () => {
      root.render(
        <ListenAlongProvider options={{ fallbackPollMs: 60_000 }}>
          <Consumer />
        </ListenAlongProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const source = MockEventSource.instances[0];
    expect(source).toBeDefined();

    const rendersAfterHydration = renders;

    // Duplicate payload must not trigger a re-render
    await act(async () => {
      source.emit('listen_along', { ...BASE_STATE });
    });
    expect(renders).toBe(rendersAfterHydration);

    // Distinct payload must update subscribers
    await act(async () => {
      source.emit('listen_along', { ...BASE_STATE, sync_count: 2 });
    });
    expect(renders).toBeGreaterThan(rendersAfterHydration);
    expect(latestSyncCount).toBe(2);
  });

  it('defers startup REST GET while SSE is connecting and falls back after 400ms', async () => {
    vi.useFakeTimers();
    class ConnectingEventSource extends EventTarget {
      static CLOSED = 2;
      static last: ConnectingEventSource;
      readyState = 0;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public url: string) {
        super();
        ConnectingEventSource.last = this;
      }
      close() {
        this.readyState = 2;
      }
    }
    vi.stubGlobal('EventSource', ConnectingEventSource);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(BASE_STATE),
    });
    vi.stubGlobal('fetch', fetchMock);

    let latestSync = 0;
    function Consumer() {
      latestSync = useListenAlongState().syncCount;
      return null;
    }

    try {
      await act(async () => {
        root.render(
          <ListenAlongProvider options={{ fallbackPollMs: 5_000 }}>
            <Consumer />
          </ListenAlongProvider>,
        );
      });
      expect(fetchMock).not.toHaveBeenCalled();

      // SSE delivers before 400ms -> no REST GET.
      await act(async () => {
        ConnectingEventSource.last.readyState = 1;
        ConnectingEventSource.last.onopen?.();
        ConnectingEventSource.last.dispatchEvent(
          new MessageEvent('listen_along', {
            data: JSON.stringify({ ...BASE_STATE, sync_count: 7 }),
          }),
        );
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(latestSync).toBe(7);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
