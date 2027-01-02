// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PlayerProvider,
  usePlayerClockSnapshot,
  usePlayerPositionNow,
  usePlayerProgress,
  usePlayerState,
} from './usePlayer';
import { useReportedPosition } from './useSongClock';
import { useSungLine } from './useSungLine';
import type { PlayerSnapshot, TrackLyrics } from '@/types/player';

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
  it('keeps the streamed output when a personal command returns with the same timestamp', async () => {
    let push!: (event: MessageEvent<string>) => void;
    vi.stubGlobal('EventSource', class {
      readyState = 1;
      addEventListener(type: string, handler: typeof push) {
        if (type === 'player') push = handler;
      }
      close() {}
    });
    let player!: ReturnType<typeof usePlayerState>;
    function Probe() {
      player = usePlayerState();
      return null;
    }
    await act(async () => root.render(<PlayerProvider><Probe /></PlayerProvider>));
    expect(player.activeDevice?.id).toBe('dev-1');
    let release!: () => void;
    const delayed = new Promise<void>((done) => { release = done; });
    vi.mocked(fetch).mockImplementation(async () => {
      await delayed;
      return Response.json({ ok: true, device_id: 'dev-1', player: PLAYING_SNAPSHOT });
    });
    await act(async () => {
      const pending = player.pause();
      push(new MessageEvent('player', { data: JSON.stringify({
        ...PLAYING_SNAPSHOT, active_device_id: null, devices: [], track: null,
      }) }));
      release();
      await pending;
    });
    expect(player.activeDevice).toBeNull();
    expect(player.track).toBeNull();
  });

  it('serializes slider writes, skips superseded levels and keeps a late failure behind mute', async () => {
    let player!: ReturnType<typeof usePlayerState>;
    function Probe() {
      player = usePlayerState();
      return null;
    }
    await act(async () => root.render(<PlayerProvider><Probe /></PlayerProvider>));
    const sent: unknown[] = [];
    let release!: () => void;
    const delayed = new Promise<void>((done) => { release = done; });
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url !== '/api/player/volume') return Response.json(PLAYING_SNAPSHOT);
      sent.push(JSON.parse(String(init?.body)));
      if (sent.length === 1) {
        await delayed;
        throw new Error('timeout');
      }
      return Response.json({ ok: true, device_id: 'dev-1', player: PLAYING_SNAPSHOT });
    });
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = Promise.all([player.setVolume(100), player.setVolume(75), player.setVolume(0)]);
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(sent).toEqual([{ device_id: 'dev-1', volume_percent: 100 }]);
    expect(player.volumePercent).toBe(0);
    await act(async () => {
      release();
      await pending;
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ device_id: 'dev-1', volume_percent: 0 });
    expect(player.volumePercent).toBe(0);
    expect(player.activeDevice?.volume_raw).toBe(0);
    await act(async () => vi.advanceTimersByTimeAsync(2300));
    expect(player.volumePercent).toBe(70);
  });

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

  it('knows where the song is even when the clock of the server is ahead', async () => {
    vi.stubGlobal('location', { ...window.location, hostname: '192.168.1.4' });
    const ahead = 5_000;
    vi.mocked(fetch).mockImplementation(async (address) =>
      String(address) === '/api/player/clock'
        ? Response.json({ now_ms: Date.now() + ahead })
        : Response.json({
            ...PLAYING_SNAPSHOT,
            position_ms: 10_000,
            position_timestamp_ms: 1_700_000_000_000 + ahead,
          }),
    );
    let positionMs = 0;
    function ProgressConsumer() {
      ({ positionMs } = usePlayerProgress());
      return null;
    }
    await act(async () => {
      root.render(
        <PlayerProvider options={{ tickMs: 250, fallbackPollMs: 60_000 }}>
          <ProgressConsumer />
        </PlayerProvider>,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    // Two seconds later the song is two seconds further, and not still where it was.
    expect(positionMs).toBe(12_000);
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

  it('updates usePlayerClockSnapshot on same-track seek/restart without 250ms ticks or usePlayerState re-renders', async () => {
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
    let resolveSeek!: (value: Response) => void;
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/player/seek')) {
        return new Promise<Response>((resolve) => {
          resolveSeek = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ...PLAYING_SNAPSHOT,
            position_ms: 0,
            position_timestamp_ms: 1_700_000_000_000,
            updated_at_ms: 1_700_000_000_000,
          }),
      } as Response);
    });

    const lyrics: TrackLyrics = {
      track_uri: PLAYING_SNAPSHOT.track!.uri,
      sync_type: 'synced',
      cached: true,
      lines: [
        { start_time_ms: 0, text: 'Line zero' },
        { start_time_ms: 20_000, text: 'Line one' },
        { start_time_ms: 40_000, text: 'Line two' },
      ],
    };

    let stateRenders = 0;
    let clockRenders = 0;
    const latest: {
      clockSnapshot: PlayerSnapshot | null;
      stateSnapshot: PlayerSnapshot | null;
      activeIndex: number;
    } = {
      clockSnapshot: null,
      stateSnapshot: null,
      activeIndex: -1,
    };
    let seekFn!: (ms: number) => Promise<unknown>;
    let positionNow!: () => number;

    function StateConsumer() {
      const state = usePlayerState();
      positionNow = usePlayerPositionNow();
      stateRenders += 1;
      latest.stateSnapshot = state.snapshot;
      seekFn = state.seek;
      return null;
    }

    function ClockConsumer() {
      const clockSnapshot = usePlayerClockSnapshot();
      clockRenders += 1;
      latest.clockSnapshot = clockSnapshot;
      return null;
    }

    function LyricsSyncConsumer() {
      const clockSnapshot = usePlayerClockSnapshot();
      const { positionMs, positionAt } = useReportedPosition();
      const { activeIndex } = useSungLine(
        lyrics,
        positionMs,
        Boolean(clockSnapshot?.is_playing && !clockSnapshot.is_paused),
        undefined,
        positionAt,
      );
      latest.activeIndex = activeIndex;
      return null;
    }

    await act(async () => {
      root.render(
        <PlayerProvider options={{ tickMs: 250, fallbackPollMs: 60_000 }}>
          <StateConsumer />
          <ClockConsumer />
          <LyricsSyncConsumer />
        </PlayerProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const source = MockEventSource.instances[0];
    expect(latest.clockSnapshot?.position_ms).toBe(0);
    expect(latest.activeIndex).toBe(0);

    const stateRendersAfterHydration = stateRenders;
    const clockRendersAfterHydration = clockRenders;

    // 1. Advance 2 seconds (8 timer ticks at 250ms): neither usePlayerState nor usePlayerClockSnapshot re-renders!
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(stateRenders).toBe(stateRendersAfterHydration);
    expect(clockRenders).toBe(clockRendersAfterHydration);

    // 2. Optimistic same-track seek to 42_000ms: updates clockSnapshot & lyrics immediately before fetch resolves!
    const clockRendersBeforeSeek = clockRenders;
    let seekPromise!: Promise<unknown>;
    await act(async () => {
      seekPromise = seekFn(42_000);
    });
    expect(clockRenders).toBeGreaterThan(clockRendersBeforeSeek);
    expect(latest.clockSnapshot?.position_ms).toBe(42_000);
    expect(latest.stateSnapshot?.position_ms).toBe(0);
    expect(latest.activeIndex).toBe(2);

    await act(async () => {
      resolveSeek({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            player: {
              ...PLAYING_SNAPSHOT,
              position_ms: 42_000,
              position_timestamp_ms: Date.now(),
              updated_at_ms: Date.now(),
            },
          }),
      } as Response);
      await seekPromise;
    });

    // 3. Remote same-track SSE seek / drift update: updates usePlayerClockSnapshot & lyrics
    // immediately while NEVER re-rendering usePlayerState!
    const stateRendersBeforeSse = stateRenders;
    const clockRendersBeforeSse = clockRenders;
    await act(async () => {
      source.emit('player', {
        ...PLAYING_SNAPSHOT,
        position_ms: 21_000,
        position_timestamp_ms: Date.now(),
        updated_at_ms: Date.now(),
      });
    });
    expect(stateRenders).toBe(stateRendersBeforeSse);
    expect(clockRenders).toBe(clockRendersBeforeSse + 1);
    expect(latest.clockSnapshot?.position_ms).toBe(21_000);
    expect(positionNow()).toBe(21_000);
    expect(latest.activeIndex).toBe(1);

    // 4. Same-track restart to 0:00 via SSE (even if followed by playing forward and restarting at 0:00 again):
    await act(async () => {
      source.emit('player', {
        ...PLAYING_SNAPSHOT,
        position_ms: 0,
        position_timestamp_ms: Date.now(),
        updated_at_ms: Date.now(),
      });
    });
    expect(stateRenders).toBe(stateRendersBeforeSse);
    expect(latest.clockSnapshot?.position_ms).toBe(0);
    expect(latest.activeIndex).toBe(0);

    // Play forward 25s into Line one via useSungLine's internal clock (without any new snapshot).
    await act(async () => {
      vi.advanceTimersByTime(25_000);
    });
    expect(latest.activeIndex).toBe(1);

    // Restart the same track at 0:00 again (same position_ms = 0, newer timestamp): must jump back to Line zero!
    await act(async () => {
      source.emit('player', {
        ...PLAYING_SNAPSHOT,
        position_ms: 0,
        position_timestamp_ms: Date.now(),
        updated_at_ms: Date.now(),
      });
    });
    expect(stateRenders).toBe(stateRendersBeforeSse);
    expect(latest.activeIndex).toBe(0);
  });

  it('removes queued tracks optimistically without flickering back on interleaved SSE or stale responses', async () => {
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
    const makeItem = (id: string, queued = true) => ({
      uri: `spotify:track:${id}`,
      name: id,
      artist_name: 'Artist',
      album_name: null,
      cover_url: null,
      duration_ms: 180_000,
      item_type: 'track',
      is_queued: queued,
      ...(queued ? { queue_id: id } : {}),
    });
    const initialQueue = [makeItem('q1'), makeItem('q2'), makeItem('ctx1', false), makeItem('q3')];
    const initialSnap: PlayerSnapshot = {
      ...PLAYING_SNAPSHOT,
      queued: 3,
      queue_next: initialQueue,
    };

    const pendingRemovals: Array<(value: Response) => void> = [];
    let resolveClear!: (value: Response) => void;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/player/queue/remove')) {
        return new Promise<Response>((resolve) => {
          pendingRemovals.push(resolve);
        });
      }
      if (url.includes('/api/player/queue/clear')) {
        return new Promise<Response>((resolve) => {
          resolveClear = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(initialSnap),
      } as Response);
    });

    const history: string[][] = [];
    let removeFn!: (song: { queue_id: string; track_uri: string }) => Promise<unknown>;
    let clearFn!: () => Promise<unknown>;

    function QueueConsumer() {
      const state = usePlayerState();
      removeFn = state.removeFromQueue;
      clearFn = state.clearQueue;
      history.push(state.queueNext.map((item) => item.name));
      return null;
    }

    await act(async () => {
      root.render(
        <PlayerProvider options={{ tickMs: 250, fallbackPollMs: 60_000 }}>
          <QueueConsumer />
        </PlayerProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const source = MockEventSource.instances[0];
    expect(history.at(-1)).toEqual(['q1', 'q2', 'ctx1', 'q3']);

    // Rapidly delete q1 then q2 before either HTTP call resolves.
    let p1!: Promise<unknown>;
    let p2!: Promise<unknown>;
    await act(async () => {
      p1 = removeFn({ queue_id: 'q1', track_uri: 'spotify:track:q1' });
      p2 = removeFn({ queue_id: 'q2', track_uri: 'spotify:track:q2' });
    });
    expect(history.at(-1)).toEqual(['ctx1', 'q3']);

    // Interleaved SSE from removal #1 still contains q2 — q2 must NOT flicker back.
    await act(async () => {
      source.emit('player', {
        ...PLAYING_SNAPSHOT,
        queued: 2,
        queue_next: [makeItem('q2'), makeItem('ctx1', false), makeItem('q3')],
        updated_at_ms: 1_700_000_001_000,
      });
    });
    expect(history.at(-1)).toEqual(['ctx1', 'q3']);

    // Removal #2 resolves with a stale snapshot that still contained q1 (out-of-order server race):
    // neither q1 nor q2 may flicker back.
    await act(async () => {
      pendingRemovals[1]({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            device_id: 'dev-1',
            player: {
              ...PLAYING_SNAPSHOT,
              queued: 2,
              queue_next: [makeItem('q1'), makeItem('ctx1', false), makeItem('q3')],
              updated_at_ms: 1_700_000_000_500,
            },
          }),
      } as Response);
      pendingRemovals[0]({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            device_id: 'dev-1',
            player: {
              ...PLAYING_SNAPSHOT,
              queued: 1,
              queue_next: [makeItem('ctx1', false), makeItem('q3')],
              updated_at_ms: 1_700_000_002_000,
            },
          }),
      } as Response);
      await Promise.all([p1, p2]);
    });
    expect(history.at(-1)).toEqual(['ctx1', 'q3']);

    // Clear queue drops the remaining manual song immediately while keeping ctx1,
    // and ignores a stale SSE snapshot that still has q3.
    let pClear!: Promise<unknown>;
    await act(async () => {
      pClear = clearFn();
    });
    expect(history.at(-1)).toEqual(['ctx1']);

    await act(async () => {
      source.emit('player', {
        ...PLAYING_SNAPSHOT,
        queued: 1,
        queue_next: [makeItem('ctx1', false), makeItem('q3')],
        updated_at_ms: 1_700_000_003_000,
      });
    });
    expect(history.at(-1)).toEqual(['ctx1']);

    await act(async () => {
      resolveClear({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            device_id: 'dev-1',
            player: {
              ...PLAYING_SNAPSHOT,
              queued: 0,
              queue_next: [makeItem('ctx1', false)],
              updated_at_ms: 1_700_000_004_000,
            },
          }),
      } as Response);
      await pClear;
    });
    expect(history.at(-1)).toEqual(['ctx1']);

    // The old clear guard must not hide a different speaker's queue.
    await act(async () => {
      source.emit('player', { ...initialSnap, active_device_id: 'speaker' });
    });
    expect(history.at(-1)).toEqual(['q1', 'q2', 'ctx1', 'q3']);
  });

  it('deduplicates startup REST GET when connecting SSE delivers init within 400ms and falls back otherwise', async () => {
    class ConnectingEventSource extends EventTarget {
      static CLOSED = 2;
      static instances: ConnectingEventSource[] = [];
      readyState = 0;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public url: string) {
        super();
        ConnectingEventSource.instances.push(this);
      }
      emit(type: string, data: unknown) {
        this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
      }
      close() {
        this.readyState = 2;
      }
    }

    vi.stubGlobal('EventSource', ConnectingEventSource);
    const fetchMock = vi.fn(async () => Response.json(PLAYING_SNAPSHOT));
    vi.stubGlobal('fetch', fetchMock);

    let player!: ReturnType<typeof usePlayerState>;
    function Probe() {
      player = usePlayerState();
      return null;
    }

    // Case 1: SSE delivers initial player event within 400ms -> 0 REST GET /api/player calls!
    await act(async () => {
      root.render(
        <PlayerProvider options={{ fallbackPollMs: 5_000 }}>
          <Probe />
        </PlayerProvider>,
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const source = ConnectingEventSource.instances.at(-1)!;
    await act(async () => {
      source.readyState = 1;
      source.onopen?.();
      source.emit('player', PLAYING_SNAPSHOT);
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(player.track?.uri).toBe('spotify:track:123');
    expect(fetchMock).not.toHaveBeenCalled();

    // Case 2: Fallback polling pauses while document is hidden and resumes when visible.
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => {
      source.onerror?.();
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    vis.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetchMock).toHaveBeenCalled();
    vis.mockRestore();

    // Case 3: When SSE never delivers within 400ms, watchdog triggers REST GET.
    await act(async () => root.unmount());
    fetchMock.mockClear();
    root = createRoot(container);
    await act(async () => {
      root.render(
        <PlayerProvider options={{ fallbackPollMs: 60_000 }}>
          <Probe />
        </PlayerProvider>,
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(player.track?.uri).toBe('spotify:track:123');
  });
});
