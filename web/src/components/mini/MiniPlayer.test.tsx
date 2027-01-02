// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askNewPlaylist, question } from '@/components/library/edit/dialogs';
import { closePicker, openPicker } from '@/components/library/edit/picker';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { chooseMini, presetKeys, presets } from '@/lib/miniPlayer';
import { whatIsOnTop } from '@/lib/onTop';
import { clearSavedSongs } from '@/lib/savedSongs';
import type { PlayerSnapshot } from '@/types/player';
import MiniPlayer from './MiniPlayer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DURATION_MS = 200_000;
const TRACK = {
  uri: 'spotify:track:mine',
  name: 'Pier 4',
  artists: [],
  all_artists: 'Clairo',
  album: null,
  cover_url: null,
  duration_ms: DURATION_MS,
  item_type: 'track',
  spotify_url: 'https://open.spotify.com/track/mine',
};

const mocks = vi.hoisted(() => {
  const store = <T,>(initial: T) => {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set: (next: T) => {
        value = next;
        listeners.forEach((listener) => listener());
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
  };
  return {
    state: store<Record<string, unknown>>({}),
    clock: store({ positionMs: 0, durationMs: 0, progress: 0 }),
    snapshot: store<unknown>(null),
    rootRenders: 0,
    lyrics: null as unknown,
    navs: new Set<unknown>(),
  };
});

const useStore = <T,>(store: { get: () => T; subscribe: (listener: () => void) => () => void }): T =>
  useSyncExternalStore(store.subscribe, store.get);

vi.mock('@/headless', async (importOriginal) => {
  const usePlayerState = () => useStore(mocks.state);
  const usePlayerProgress = () => useStore(mocks.clock);
  return {
    ...(await importOriginal<object>()),
    usePlayerState,
    usePlayerProgress,
    usePlayerContext: () => ({ ...usePlayerState(), ...usePlayerProgress() }),
    usePlayerPositionNow: () => () => mocks.clock.get().positionMs,
    usePlayerClockSnapshot: () => useStore(mocks.snapshot),
    // Only the mini player itself asks for this, so it counts how often all of it is drawn.
    useListenAlongState: () => {
      mocks.rootRenders += 1;
      return { active: false, target: null };
    },
  };
});
vi.mock('@/hooks/useLyrics', () => ({
  useLyrics: () => ({ lyrics: mocks.lyrics, loading: false, error: null, retry: () => {} }),
}));
let arrive: () => void;
const file = new Promise<void>((resolve) => {
  arrive = resolve;
});
vi.mock('./MiniDialogs', async (importOriginal) => {
  await file;
  return importOriginal();
});
vi.mock('@/components/library/edit/ChangeNotice', () => ({
  ChangeNotice: function ChangeNotice() {
    mocks.navs.add(useLibraryNav());
    mocks.navs.add(useLibraryPeople());
    return null;
  },
}));

let container: HTMLDivElement;
let root: Root;
const seek = vi.fn();
const previous = vi.fn();

const at = (positionMs: number) => ({
  positionMs,
  durationMs: DURATION_MS,
  progress: positionMs / DURATION_MS,
});
const tick = (positionMs: number) => act(() => mocks.clock.set(at(positionMs)));
const face = () => container.querySelector<HTMLElement>('.mini-face')!;
const slider = () => container.querySelector<HTMLElement>('.mini-slider')!;
const press = (label: string) =>
  act(() => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
const point = (type: string, clientX: number, clientY = 0) =>
  act(() => {
    slider().dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX, clientY }));
  });
const render = () => act(() => root.render(<MiniPlayer />));

beforeEach(() => {
  clearSavedSongs();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ saved: [] })));
  chooseMini({ preset: 'sleeve' });
  mocks.rootRenders = 0;
  mocks.navs.clear();
  mocks.lyrics = null;
  mocks.clock.set(at(10_000));
  mocks.snapshot.set(null);
  mocks.state.set({
    track: TRACK,
    context: null,
    devices: [],
    activeDevice: null,
    restrictions: { can_seek: true },
    isPlaying: true,
    isPaused: false,
    isBuffering: false,
    shuffleMode: 'off',
    repeatMode: 'off',
    durationMs: DURATION_MS,
    pendingAction: null,
    error: null,
    seek,
    previous,
    next: vi.fn(),
    togglePlay: vi.fn(),
    setVolume: vi.fn(),
  });
  seek.mockClear();
  previous.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  closePicker();
  question.close();
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('MiniPlayer', () => {
  it('lets Escape cancel the picker and playlist dialog before their file arrives', async () => {
    render();
    const anchor = container.querySelector<HTMLButtonElement>('[aria-label="Player options"]')!;
    anchor.focus();
    for (const open of [
      () => openPicker({ songUri: TRACK.uri, songName: TRACK.name, anchor }),
      () => askNewPlaylist(),
    ]) {
      await act(async () => open());
      expect(whatIsOnTop()?.getAttribute('aria-busy')).toBe('true');
      await act(async () => {
        anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(whatIsOnTop()).toBeNull();
    }
    await act(async () => {
      arrive();
      await import('./MiniDialogs');
    });
    expect(whatIsOnTop()).toBeNull();
    expect(document.activeElement).toBe(anchor);
  });

  for (const preset of presetKeys) {
    it(`moves only the seek bar every second as ${presets[preset].name}`, () => {
      chooseMini({ preset });
      render();
      const before = mocks.rootRenders;

      tick(50_000);
      expect(slider().style.getPropertyValue('--played')).toBe('25%');
      expect(slider().getAttribute('aria-valuenow')).toBe('50000');
      expect(slider().getAttribute('aria-valuetext')).toBe('00:50');
      expect(slider().getAttribute('aria-valuemax')).toBe('200000');
      const times = [...container.querySelectorAll('.mini-seek > span')].map((e) => e.textContent);
      expect(times).toEqual(['00:50', '03:20']);

      tick(100_000);
      expect(slider().style.getPropertyValue('--played')).toBe('50%');
      // Set up here, every element of the player would be styled again each second.
      expect(face().style.getPropertyValue('--played')).toBe('');
      expect(mocks.rootRenders).toBe(before);
    });
  }

  it('moves the ring on the record of the sleeve', () => {
    render();
    const ring = () =>
      [...container.querySelectorAll<HTMLElement>('.mini-disc > div')]
        .map((part) => part.getAttribute('style') ?? '')
        .find((style) => style.includes('conic-gradient'));
    const before = mocks.rootRenders;
    tick(50_000);
    expect(ring()).toContain('25%');
    tick(150_000);
    expect(ring()).toContain('75%');
    expect(mocks.rootRenders).toBe(before);
  });

  it('follows a drag without drawing the player or measuring again', () => {
    render();
    const measure = vi.fn(() => new DOMRect(100, 0, 200, 18));
    slider().getBoundingClientRect = measure;
    slider().setPointerCapture = vi.fn();
    const before = mocks.rootRenders;

    point('pointerdown', 150);
    expect(slider().style.getPropertyValue('--played')).toBe('25%');
    point('pointermove', 200);
    point('pointermove', 250);
    expect(slider().style.getPropertyValue('--played')).toBe('75%');
    expect(container.querySelector('.mini-seek > span')!.textContent).toBe('02:30');
    // The song goes on below the finger, and the bar stays with the finger.
    tick(12_000);
    expect(slider().style.getPropertyValue('--played')).toBe('75%');
    expect(measure).toHaveBeenCalledTimes(1);
    expect(mocks.rootRenders).toBe(before);

    point('pointerup', 250);
    expect(seek.mock.calls).toEqual([[150_000]]);
    expect(slider().style.getPropertyValue('--played')).toBe('6%');
  });

  it('starts the song again or goes back by where the song is now', () => {
    render();
    press('Previous');
    expect(seek.mock.calls).toEqual([[0]]);
    expect(previous).not.toHaveBeenCalled();
    tick(2_000);
    press('Previous');
    expect(previous).toHaveBeenCalledTimes(1);
  });

  it('keeps the same library around the dialogs when it is drawn again', () => {
    render();
    act(() => mocks.state.set({ ...mocks.state.get(), isPlaying: false }));
    expect(mocks.rootRenders).toBeGreaterThan(1);
    expect(mocks.navs.size).toBe(2);
  });

  it('does not look for the options button after it is gone', () => {
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
      frames.set(frames.size + 1, run);
      return frames.size;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => void frames.delete(id));
    render();
    frames.clear();
    press('Player options');
    press('Back to player');
    expect(frames.size).toBe(1);
    act(() => root.unmount());
    expect(frames.size).toBe(0);
    root = createRoot(container);
  });

  it('gives the focus back to the options button', async () => {
    render();
    press('Player options');
    press('Back to player');
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Player options');
  });
});

describe('MiniLyrics', () => {
  it('reckons the line from when the position was true, not from every second', () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    mocks.lyrics = {
      track_uri: TRACK.uri,
      sync_type: 'synced',
      is_rtl: false,
      lines: [
        { start_time_ms: 10_000, end_time_ms: 11_000, text: 'One' },
        { start_time_ms: 11_500, end_time_ms: 12_500, text: 'Two' },
        { start_time_ms: 13_000, end_time_ms: 14_000, text: 'Three' },
      ],
    };
    mocks.snapshot.set({
      track: TRACK,
      is_playing: true,
      is_paused: false,
      is_buffering: false,
      position_ms: 10_000,
      position_timestamp_ms: Date.now(),
      updated_at_ms: Date.now(),
      duration_ms: DURATION_MS,
      playback_speed: 1,
    } as unknown as PlayerSnapshot);
    chooseMini({ preset: 'lyrics' });
    render();
    const line = () => container.querySelector('.mini-lines strong')!.textContent;
    expect(line()).toBe('One');
    // A late tick of the clock must not pull the words back.
    act(() => vi.advanceTimersByTime(1_600));
    tick(10_200);
    expect(line()).toBe('Two');
    act(() => vi.advanceTimersByTime(1_500));
    expect(line()).toBe('Three');
  });
});
