// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSleepTimer, type UseSleepTimerResult } from '@/hooks/useSleepTimer';
import type { SleepTimerState } from '@/types/sleepTimer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listeners: Array<{
  on?: { sleep_timer?: (data: string) => void };
  onOpen?: () => void;
}> = [];

vi.mock('@/lib/appStream', () => ({
  listenToServer: (listener: { on?: { sleep_timer?: (data: string) => void }; onOpen?: () => void }) => {
    listeners.push(listener);
    return () => {
      const idx = listeners.indexOf(listener);
      if (idx >= 0) listeners.splice(idx, 1);
    };
  },
}));

function makeState(overrides: Partial<SleepTimerState> = {}): SleepTimerState {
  return {
    active: false,
    mode: null,
    ends_at_ms: null,
    remaining_ms: null,
    duration_ms: null,
    track_uri: null,
    track_name: null,
    updated_at_ms: Date.now(),
    ...overrides,
  };
}

describe('useSleepTimer', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    listeners.length = 0;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('loads initial state and stays in sync with SSE sleep_timer events', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify(makeState()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    let current: UseSleepTimerResult | null = null;
    function Harness() {
      current = useSleepTimer();
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/player/sleep-timer',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(current!.active).toBe(false);

    const endsAt = Date.now() + 15 * 60_000;
    await act(async () => {
      for (const listener of listeners) {
        listener.on?.sleep_timer?.(
          JSON.stringify(
            makeState({
              active: true,
              mode: 'duration',
              ends_at_ms: endsAt,
              remaining_ms: 15 * 60_000,
              duration_ms: 15 * 60_000,
            }),
          ),
        );
      }
    });

    expect(current!.active).toBe(true);
    expect(current!.mode).toBe('duration');
    expect(current!.remainingMs).not.toBeNull();
    expect(current!.remainingMs!).toBeGreaterThan(14 * 60_000);
  });

  it('sets duration, sets end of track, and cancels via REST endpoints', async () => {
    const endsAt = Date.now() + 30 * 60_000;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeState()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            makeState({
              active: true,
              mode: 'duration',
              ends_at_ms: endsAt,
              remaining_ms: 30 * 60_000,
              duration_ms: 30 * 60_000,
            }),
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            makeState({
              active: true,
              mode: 'end_of_track',
              track_uri: 'spotify:track:abc',
              track_name: 'Night Song',
            }),
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeState()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    let current: UseSleepTimerResult | null = null;
    function Harness() {
      current = useSleepTimer();
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    await act(async () => {
      await current!.setDuration(30);
    });
    expect(current!.active).toBe(true);
    expect(current!.mode).toBe('duration');

    await act(async () => {
      await current!.setEndOfTrack();
    });
    expect(current!.mode).toBe('end_of_track');
    expect(current!.state?.track_name).toBe('Night Song');

    await act(async () => {
      await current!.cancel();
    });
    expect(current!.active).toBe(false);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/player/sleep-timer',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
