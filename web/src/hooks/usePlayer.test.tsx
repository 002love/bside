// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerProvider, usePlayerProgress, usePlayerState } from './usePlayer';
import type { PlayerSnapshot } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAYING_SNAPSHOT: PlayerSnapshot = {
  connected: true,
  is_playing: true,
  is_paused: false,
  is_buffering: false,
  position_ms: 10_000,
  duration_ms: 200_000,
  playback_speed: 1,
  position_timestamp_ms: 1_700_000_000_000,
  shuffle: false,
  repeat_mode: 'off',
  active_device_id: 'dev-1',
  devices: [
    {
      id: 'dev-1',
      name: 'Desktop',
      device_type: 'computer',
      is_active: true,
      is_private_session: false,
      is_restricted: false,
      is_offline: false,
      volume_percent: 70,
      volume_raw: 45875,
      volume_steps: 64,
      supports_volume: true,
    },
  ],
  track: {
    uri: 'spotify:track:123',
    name: 'Test Track',
    artists: [],
    all_artists: 'Test Artist',
    album: null,
    cover_url: null,
    duration_ms: 200_000,
    item_type: 'track',
    spotify_url: 'https://open.spotify.com/track/123',
  },
  context: null,
  queue_next: [],
  restrictions: {
    can_pause: true,
    can_resume: true,
    can_seek: true,
    can_skip_next: true,
    can_skip_prev: true,
    can_toggle_shuffle: true,
    can_toggle_repeat_context: true,
    can_toggle_repeat_track: true,
    can_add_to_queue: true,
    can_transfer: true,
  },
  updated_at_ms: 1_700_000_000_000,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  vi.stubGlobal('EventSource', undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(PLAYING_SNAPSHOT),
    }),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PlayerProvider context split', () => {
  it('ticks usePlayerProgress without re-rendering usePlayerState consumers', async () => {
    let stateRenders = 0;
    let progressRenders = 0;
    let latestPosition = 0;

    function StateConsumer() {
      const state = usePlayerState();
      stateRenders += 1;
      return <span data-testid="track">{state.track?.uri ?? ''}</span>;
    }

    function ProgressConsumer() {
      const progress = usePlayerProgress();
      progressRenders += 1;
      latestPosition = progress.positionMs;
      return <span data-testid="pos">{progress.positionMs}</span>;
    }

    await act(async () => {
      root.render(
        <PlayerProvider options={{ tickMs: 250, fallbackPollMs: 60_000 }}>
          <StateConsumer />
          <ProgressConsumer />
        </PlayerProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const stateRendersAfterHydration = stateRenders;
    const progressRendersAfterHydration = progressRenders;

    // Advance 2 seconds (8 playback ticks at 250ms)
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    // Progress consumer must update with interpolated position
    expect(progressRenders).toBeGreaterThan(progressRendersAfterHydration);
    expect(latestPosition).toBeGreaterThan(11_000);

    // State consumer (PlayableCover, QueueButton, PlaylistsTab, etc.) must NOT re-render on clock ticks!
    expect(stateRenders).toBe(stateRendersAfterHydration);
  });

  it('ends the song where the next one comes in, not at its full length', async () => {
    const fading = { ...PLAYING_SNAPSHOT, position_ms: 190_000, plays_until_ms: 195_000 };
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(fading),
    } as Response);
    let clock = { positionMs: 0, durationMs: 0, progress: 0 };
    function ProgressConsumer() {
      clock = usePlayerProgress();
      return null;
    }

    await act(async () => {
      root.render(
        <PlayerProvider options={{ tickMs: 250, fallbackPollMs: 60_000 }}>
          <ProgressConsumer />
        </PlayerProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(clock.durationMs).toBe(195_000);

    // News of the next song takes a moment: the bar waits at its end instead of running past it.
    await act(async () => {
      vi.advanceTimersByTime(6_000);
    });
    expect(clock).toEqual({ positionMs: 195_000, durationMs: 195_000, progress: 1 });

    // This song plays on after all.
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(clock).toEqual({ positionMs: 198_000, durationMs: 200_000, progress: 0.99 });
  });

  it('deduplicates volatile SSE position heartbeats for usePlayerState while updating usePlayerProgress', async () => {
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

    let stateRenders = 0;
    let latestPosition = 0;
    let latestTrackUri: string | null = null;

    function StateConsumer() {
      const state = usePlayerState();
      stateRenders += 1;
      latestTrackUri = state.track?.uri ?? null;
      return null;
    }

    function ProgressConsumer() {
      const progress = usePlayerProgress();
      latestPosition = progress.positionMs;
      return null;
    }

    await act(async () => {
      root.render(
        <PlayerProvider options={{ tickMs: 250, fallbackPollMs: 60_000 }}>
          <StateConsumer />
          <ProgressConsumer />
        </PlayerProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const source = MockEventSource.instances[0];
    expect(source).toBeDefined();

    const rendersAfterHydration = stateRenders;

    // Emit SSE update where ONLY volatile position/timestamp fields changed (e.g. remote seek/heartbeat)
    await act(async () => {
      source.emit('player', {
        ...PLAYING_SNAPSHOT,
        position_ms: 45_000,
        position_timestamp_ms: 1_700_000_000_000,
        updated_at_ms: 1_700_000_005_000,
      });
    });

    expect(stateRenders).toBe(rendersAfterHydration);
    expect(latestPosition).toBe(45_000);

    // Emit SSE update where structural playback state changes (new track)
    await act(async () => {
      source.emit('player', {
        ...PLAYING_SNAPSHOT,
        position_ms: 0,
        position_timestamp_ms: 1_700_000_000_000,
        updated_at_ms: 1_700_000_010_000,
        track: {
          ...PLAYING_SNAPSHOT.track!,
          uri: 'spotify:track:456',
          name: 'Next Track',
        },
      });
    });

    expect(stateRenders).toBeGreaterThan(rendersAfterHydration);
    expect(latestTrackUri).toBe('spotify:track:456');
    expect(latestPosition).toBe(0);
  });
});
