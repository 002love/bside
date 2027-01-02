// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LyricsPage } from './LyricsPage';
import { DEFAULT_LYRICS_PREFS, updateLyricsPrefs } from '@/lib/lyricsPrefs';
import type { TrackLyrics } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LYRICS: TrackLyrics = {
  track_uri: 'spotify:track:page-1',
  sync_type: 'synced',
  cached: false,
  lines: [
    { start_time_ms: 5_000, text: 'First line' },
    { start_time_ms: 15_000, text: 'Second line' },
    { start_time_ms: 25_000, text: 'Third line' },
  ],
};

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    state: {} as Record<string, unknown>,
    clock: {} as Record<string, unknown>,
    progressCalls: 0,
    useLyricsCalls: 0,
    listeners,
    emitClock(next: Record<string, unknown>) {
      this.clock = next;
      listeners.forEach((fn) => fn());
    },
  };
});

vi.mock('@/headless', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/headless')>();
  const { useSyncExternalStore } = await import('react');
  return {
    ...actual,
    usePlayerState: () => mocks.state,
    usePlayerClockSnapshot: () =>
      useSyncExternalStore(
        (cb) => {
          mocks.listeners.add(cb);
          return () => mocks.listeners.delete(cb);
        },
        () => mocks.clock,
      ),
    usePlayerProgress: () => {
      mocks.progressCalls += 1;
      return { positionMs: 6_000, durationMs: 200_000, progress: 0.03 };
    },
    useListenAlongState: () => ({ active: false, target: null }),
  };
});

vi.mock('@/hooks/useLyrics', () => ({
  useLyrics: () => {
    mocks.useLyricsCalls += 1;
    return { lyrics: LYRICS, loading: false, error: null, retry: () => {} };
  },
}));

vi.mock('@/lib/playerApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/playerApi')>()),
  getTrackMood: () => new Promise(() => {}),
}));

let container: HTMLDivElement;
let root: Root;
let releaseLock: ReturnType<typeof vi.fn>;
let requestLock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  Element.prototype.scrollTo = () => {};
  mocks.progressCalls = 0;
  mocks.useLyricsCalls = 0;
  mocks.listeners.clear();

  releaseLock = vi.fn(() => Promise.resolve());
  requestLock = vi.fn(() => Promise.resolve({ release: releaseLock }));
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: { request: requestLock },
  });

  const track = {
    uri: 'spotify:track:page-1',
    name: 'Test Track',
    artists: [{ uri: 'spotify:artist:1', name: 'Tester' }],
    all_artists: 'Tester',
    duration_ms: 200_000,
    cover_url: null,
    album: { uri: 'spotify:album:1', name: 'Album' },
  };
  mocks.state = {
    track,
    queueNext: [],
    durationMs: 200_000,
    isPlaying: true,
    isPaused: false,
    isBuffering: false,
    restrictions: { can_seek: true },
    seek: async () => {},
  };
  mocks.clock = {
    connected: true,
    is_playing: true,
    is_paused: false,
    is_buffering: false,
    position_ms: 6_000,
    position_timestamp_ms: Date.now(),
    updated_at_ms: Date.now(),
    playback_speed: 1,
    duration_ms: 200_000,
    track,
  };
  updateLyricsPrefs({ ...DEFAULT_LYRICS_PREFS, look: 'lines', moves: 'off', background: 'gradient' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
  vi.useRealTimers();
});

async function show(isCovered: boolean) {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <LyricsPage
          onClose={() => {}}
          profile={null}
          avatarMap={{}}
          isCovered={isCovered}
          canMove
        />
      </TooltipProvider>,
    );
  });
}

describe('LyricsPage covered freeze', () => {
  it('pauses backdrop glow, wake lock, and lyric timers while isCovered is true and resumes seamlessly', async () => {
    await show(false);
    expect(requestLock).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.glow-still')).toBeNull();
    expect(container.querySelector('[aria-current="true"]')?.textContent).toBe('First line');

    // Cover under fullscreen: wake lock releases, glow pauses, no active lyric cue timer runs.
    await show(true);
    expect(releaseLock).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.glow-still')).not.toBeNull();

    // Advance 12s while covered: lyrics underneath remain frozen on First line.
    await act(async () => {
      vi.advanceTimersByTime(12_000);
    });
    expect(container.querySelector('[aria-current="true"]')?.textContent).toBe('First line');

    // Uncover: wake lock re-acquires, glow resumes, and lyrics snap immediately to Second line.
    await show(false);
    expect(requestLock).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.glow-still')).toBeNull();
    expect(container.querySelector('[aria-current="true"]')?.textContent).toBe('Second line');
  });

  it('pauses vinyl spin and detaches LiveDiscProgress when covered in record mode', async () => {
    updateLyricsPrefs({ look: 'record', moves: 'off', background: 'gradient' });
    await show(false);
    const spin = () => container.querySelector<HTMLElement>('.lyrics-record-spin')!;
    expect(spin().style.animationPlayState).toBe('running');
    expect(mocks.progressCalls).toBeGreaterThan(0);

    const callsBeforeCover = mocks.progressCalls;
    await show(true);
    expect(spin().style.animationPlayState).toBe('paused');
    expect(container.querySelector('.glow-still')).not.toBeNull();

    // Heartbeat while covered must NOT mount/invoke LiveDiscProgress again.
    await act(async () => {
      mocks.emitClock({
        ...mocks.clock,
        position_ms: 16_000,
        position_timestamp_ms: Date.now(),
        updated_at_ms: Date.now(),
      });
    });
    expect(mocks.progressCalls).toBe(callsBeforeCover);

    // Uncover restores spinning and live disc progress.
    await show(false);
    expect(spin().style.animationPlayState).toBe('running');
    expect(mocks.progressCalls).toBeGreaterThan(callsBeforeCover);
  });

  it('isolates useReportedPosition heartbeats so LyricsPage root does not re-render', async () => {
    await show(false);
    const rootRendersBefore = mocks.useLyricsCalls;
    await act(async () => {
      mocks.emitClock({
        ...mocks.clock,
        position_ms: 16_000,
        position_timestamp_ms: Date.now(),
        updated_at_ms: Date.now(),
      });
    });
    // LiveLyricsView updates immediately to Second line while LyricsPageView did NOT re-render!
    expect(container.querySelector('[aria-current="true"]')?.textContent).toBe('Second line');
    expect(mocks.useLyricsCalls).toBe(rootRendersBefore);
  });
});
