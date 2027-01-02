// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useSleepTimer,
  useSleepTimerRemaining,
  type UseSleepTimerResult,
} from '@/hooks/useSleepTimer';
import type { SleepTimerState } from '@/types/sleepTimer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Listener {
  on?: { sleep_timer?: (data: string) => void };
  onOpen?: () => void;
  onLost?: (isRefused: boolean) => void;
}

const listeners: Listener[] = [];
let isConnecting = false;

vi.mock('@/lib/appStream', () => ({
  INIT_REST_WATCHDOG_MS: 400,
  isStreamConnecting: () => isConnecting,
  listenToServer: (listener: Listener) => {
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
    isConnecting = false;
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
    vi.unstubAllGlobals();
    vi.useRealTimers();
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

  const running = (remainingMs: number) =>
    makeState({
      active: true,
      mode: 'duration',
      ends_at_ms: Date.now() + remainingMs,
      remaining_ms: remainingMs,
      duration_ms: remainingMs,
    });
  const send = (state: SleepTimerState) =>
    act(async () => {
      for (const listener of [...listeners]) listener.on?.sleep_timer?.(JSON.stringify(state));
    });
  const answerWith = (state: SleepTimerState) =>
    vi.fn(async () => new Response(JSON.stringify(state), { status: 200 }));
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const setVisibility = (state: DocumentVisibilityState) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    return act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  };

  it('listens and asks once for all who use it', async () => {
    const fetchMock = answerWith(makeState());
    vi.stubGlobal('fetch', fetchMock);
    function User() {
      useSleepTimer();
      return null;
    }
    await act(async () =>
      root.render(
        <>
          <User />
          <User />
          <User />
        </>,
      ),
    );
    expect(listeners).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => root.render(null));
    expect(listeners).toHaveLength(0);
  });

  it('leaves the first state to a stream that is connecting, and asks if it says nothing', async () => {
    vi.useFakeTimers();
    isConnecting = true;
    const fetchMock = answerWith(makeState());
    vi.stubGlobal('fetch', fetchMock);
    function User() {
      useSleepTimer();
      return null;
    }
    await act(async () => root.render(<User />));
    await act(async () => listeners[0].onOpen?.());
    await send(makeState());
    await wait(5_000);
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => root.render(null));
    await act(async () => root.render(<User />));
    await wait(399);
    expect(fetchMock).not.toHaveBeenCalled();
    await wait(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks right away when the stream is lost before it said anything', async () => {
    vi.useFakeTimers();
    isConnecting = true;
    const fetchMock = answerWith(running(60_000));
    vi.stubGlobal('fetch', fetchMock);
    let active = false;
    function User() {
      active = useSleepTimer().active;
      return null;
    }
    await act(async () => root.render(<User />));
    await act(async () => listeners[0].onLost?.(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(active).toBe(true);
    await wait(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not let an older answer undo what the stream said', async () => {
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = resolve)));
    let active = false;
    function User() {
      active = useSleepTimer().active;
      return null;
    }
    await act(async () => root.render(<User />));
    await send(running(60_000));
    await act(async () => answer(new Response(JSON.stringify(makeState()))));
    expect(active).toBe(true);
  });

  it('forgets an answer that comes when nobody listens any more', async () => {
    const answers: Array<(response: Response) => void> = [];
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => answers.push(resolve)));
    let current: UseSleepTimerResult | null = null;
    function User() {
      current = useSleepTimer();
      return null;
    }
    await act(async () => root.render(<User />));
    const setting = current!.setDuration(15);
    await act(async () => root.render(null));
    await act(async () => {
      answers[1](new Response(JSON.stringify(running(60_000))));
      await setting;
    });
    await act(async () => root.render(<User />));
    expect(current!.active).toBe(false);
    expect(answers).toHaveLength(3);
  });

  describe('counting down', () => {
    let rootRenders: number;
    let shown: number | null;
    function Badge() {
      shown = useSleepTimerRemaining();
      return null;
    }
    function Page({ hasBadge = true }: { hasBadge?: boolean }) {
      useSleepTimer();
      rootRenders += 1;
      return hasBadge ? <Badge /> : null;
    }

    beforeEach(async () => {
      vi.useFakeTimers();
      vi.stubGlobal('fetch', answerWith(makeState()));
      rootRenders = 0;
      shown = null;
    });

    it('moves only what shows it', async () => {
      await act(async () => root.render(<Page />));
      expect(vi.getTimerCount()).toBe(0);

      await send(running(60_000));
      expect(shown).toBe(60_000);
      expect(vi.getTimerCount()).toBe(1);
      const before = rootRenders;
      await wait(3_000);
      expect(shown).toBe(57_000);
      expect(rootRenders).toBe(before);
    });

    it('runs no clock without a badge, at its end, or once it is cancelled', async () => {
      await act(async () => root.render(<Page hasBadge={false} />));
      await send(running(5_000));
      expect(vi.getTimerCount()).toBe(0);

      await act(async () => root.render(<Page />));
      expect(vi.getTimerCount()).toBe(1);
      await wait(6_000);
      expect(shown).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      await send(running(5_000));
      expect(vi.getTimerCount()).toBe(1);
      await send(makeState());
      expect(shown).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('shows the right time at once when a badge comes later', async () => {
      await act(async () => root.render(<Page hasBadge={false} />));
      await send(running(60_000));
      await wait(20_000);
      const seen: Array<number | null> = [];
      function LateBadge() {
        seen.push(useSleepTimerRemaining());
        return null;
      }
      await act(async () => root.render(<LateBadge />));
      expect(seen[0]).toBe(40_000);
    });

    it('rests while the page is hidden and is right as soon as it is back', async () => {
      await act(async () => root.render(<Page />));
      await send(running(60_000));
      await setVisibility('hidden');
      expect(vi.getTimerCount()).toBe(0);
      await wait(30_000);
      expect(shown).toBe(60_000);

      await setVisibility('visible');
      expect(shown).toBe(30_000);
      await wait(1_000);
      expect(shown).toBe(29_000);
    });
  });
});
