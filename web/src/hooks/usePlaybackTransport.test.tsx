// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsePlayerResult } from '@/hooks/usePlayer';
import { usePlaybackTransport } from './usePlaybackTransport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockPlayer: UsePlayerResult;

vi.mock('@/headless', () => ({
  usePlayerContext: () => mockPlayer,
}));

function makeMockPlayer(overrides: Partial<UsePlayerResult> = {}): UsePlayerResult {
  return {
    snapshot: null,
    loading: false,
    connected: true,
    isPlaying: false,
    isPaused: true,
    isBuffering: false,
    track: {
      uri: 'spotify:track:abc',
      name: 'Test Track',
      artists: [],
      all_artists: 'Test Artist',
      album: null,
      cover_url: null,
      duration_ms: 180_000,
      item_type: 'track',
      spotify_url: 'https://open.spotify.com/track/abc',
    },
    context: null,
    devices: [],
    activeDevice: null,
    queueNext: [],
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
    shuffle: false,
    repeatMode: 'off',
    volumePercent: 80,
    positionMs: 0,
    durationMs: 180_000,
    progress: 0,
    pendingAction: null,
    error: null,
    refresh: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    togglePlay: vi.fn(),
    next: vi.fn(),
    previous: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setShuffle: vi.fn(),
    toggleShuffle: vi.fn(),
    setRepeat: vi.fn(),
    cycleRepeat: vi.fn(),
    addToQueue: vi.fn(),
    transferDevice: vi.fn(),
    clearError: vi.fn(),
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function Probe() {
  const transport = usePlaybackTransport();
  return (
    <span
      data-playing={String(transport.isActivelyPlaying)}
      data-busy={String(transport.playToggleBusy)}
      data-can-toggle={String(transport.canPlayPause)}
    />
  );
}

function renderProbe() {
  act(() => {
    root.render(<Probe />);
  });
  const el = container.querySelector('span')!;
  return {
    isActivelyPlaying: el.dataset.playing === 'true',
    playToggleBusy: el.dataset.busy === 'true',
    canPlayPause: el.dataset.canToggle === 'true',
  };
}

beforeEach(() => {
  mockPlayer = makeMockPlayer();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('usePlaybackTransport', () => {
  it('does not lock the play/pause button into a spinner on player.isBuffering', () => {
    mockPlayer = makeMockPlayer({
      isPlaying: true,
      isPaused: false,
      isBuffering: true,
      pendingAction: null,
    });
    const res = renderProbe();
    expect(res.isActivelyPlaying).toBe(true);
    expect(res.playToggleBusy).toBe(false);
    expect(res.canPlayPause).toBe(true);
  });

  it('shows playToggleBusy only while a play/pause command is in flight', () => {
    for (const action of ['togglePlay', 'play', 'pause', 'resume']) {
      mockPlayer = makeMockPlayer({ pendingAction: action });
      expect(renderProbe().playToggleBusy).toBe(true);
    }

    mockPlayer = makeMockPlayer({ pendingAction: 'next' });
    expect(renderProbe().playToggleBusy).toBe(false);
  });
});
