// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsePlayerResult } from '@/hooks/usePlayer';
import { usePlaybackTransport, useSeekSlider } from './usePlaybackTransport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockPlayer: UsePlayerResult;

vi.mock('@/headless', () => ({
  usePlayerState: () => mockPlayer,
  usePlayerProgress: () => mockPlayer,
  usePlayerPositionNow: () => () => mockPlayer.positionMs,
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
    shuffleMode: 'off',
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
    cycleShuffle: vi.fn(),
    setRepeat: vi.fn(),
    cycleRepeat: vi.fn(),
    addToQueue: vi.fn(),
    queueAll: vi.fn(),
    removeFromQueue: vi.fn(),
    clearQueue: vi.fn(),
    moveInQueue: vi.fn(),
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
});

function Rim({ canMove }: { canMove: boolean }) {
  const { seeking } = usePlaybackTransport({ canMove });
  const { seekHandlers } = useSeekSlider(seeking, true);
  return <div {...seekHandlers} />;
}

it('seeks clockwise from twelve and drops a scrub if Jam controls change', () => {
  mockPlayer = makeMockPlayer();
  act(() => root.render(<Rim canMove />));
  const rim = container.querySelector('div')!;
  rim.setPointerCapture = vi.fn();
  rim.getBoundingClientRect = () => new DOMRect(10, 20, 200, 200);
  const point = (type: string, clientX: number, clientY: number) => {
    act(() => {
      rim.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, clientY }));
    });
  };
  for (const [x, y] of [
    [110, 20],
    [210, 120],
    [110, 220],
    [10, 120],
  ]) {
    point('pointerdown', x, y);
    point('pointerup', x, y);
  }
  expect(vi.mocked(mockPlayer.seek).mock.calls).toEqual([[0], [45000], [90000], [135000]]);
  point('pointerdown', 110, 20);
  act(() => root.render(<Rim canMove={false} />));
  point('pointerup', 210, 120);
  expect(mockPlayer.seek).toHaveBeenCalledTimes(4);
});

it('moves with the arrow keys from where the song is, and stays inside it', () => {
  mockPlayer = makeMockPlayer({ positionMs: 170_000 });
  act(() => root.render(<Rim canMove />));
  const press = (key: string, shiftKey = false) =>
    act(() => {
      container
        .querySelector('div')!
        .dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key, shiftKey }));
    });
  press('ArrowLeft');
  press('ArrowRight');
  press('ArrowRight', true);
  press('Home');
  press('End');
  expect(vi.mocked(mockPlayer.seek).mock.calls).toEqual([
    [165_000],
    [175_000],
    [180_000],
    [0],
    [180_000],
  ]);
});
