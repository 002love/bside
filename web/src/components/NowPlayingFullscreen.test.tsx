// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NowPlayingFullscreen, type NowPlayingFullscreenProps } from './NowPlayingFullscreen';
import { DEFAULT_LYRICS_PREFS, updateLyricsPrefs } from '@/lib/lyricsPrefs';
import type { TrackLyrics } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LYRICS: TrackLyrics = {
  track_uri: 'spotify:track:one',
  sync_type: 'synced',
  cached: false,
  lines: [
    { start_time_ms: 5_000, text: 'Line zero' },
    { start_time_ms: 15_000, text: 'Line one' },
    { start_time_ms: 25_000, text: 'Line two' },
    { start_time_ms: 35_000, text: 'Line three' },
  ],
};

/** What the player said last. It says nothing more while a test runs. */
const playing = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  clock: {} as Record<string, unknown>,
}));

vi.mock('@/headless', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/headless')>()),
  usePlayerState: () => playing.state,
  usePlayerClockSnapshot: () => playing.clock,
  usePlayerProgress: () => ({ positionMs: 0, durationMs: 200_000, progress: 0 }),
  useListenAlongState: () => ({ active: false, target: null }),
}));
vi.mock('@/hooks/useLyrics', () => ({
  useLyrics: (_track: unknown, enabled: boolean) => ({
    lyrics: enabled ? LYRICS : null,
    loading: false,
    error: null,
    retry: () => {},
  }),
}));
vi.mock('@/hooks/useSoloist', () => ({ useSoloist: () => ({ status: null }) }));
const openNav = vi.fn();
vi.mock('@/components/library/LibraryNav', () => ({
  useLibraryNav: () => ({ open: openNav }),
  useOptionalLibraryNav: () => ({ open: openNav }),
}));
vi.mock('@/lib/savedSongs', () => ({
  canSave: (uri?: string | null) => Boolean(uri?.startsWith('spotify:track:')),
  useSavedSong: () => false,
}));
vi.mock('@/lib/playerApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/playerApi')>()),
  getTrackMood: () => new Promise(() => {}),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  Element.prototype.scrollTo = () => {};
  openNav.mockReset();
  const track = {
    uri: 'spotify:track:one',
    name: 'Borderline',
    artists: [{ uri: 'spotify:artist:tame', name: 'Tame Impala' }],
    all_artists: 'Tame Impala',
    duration_ms: 200_000,
    cover_url: 'https://example.com/cover.jpg',
    album: { uri: 'spotify:album:slow-rush', name: 'The Slow Rush' },
  };
  playing.state = {
    track,
    activeDevice: null,
    devices: [],
    queueNext: [],
    context: null,
    durationMs: 200_000,
    isPlaying: true,
    isPaused: false,
    isBuffering: false,
    restrictions: { can_seek: true },
    seek: async () => {},
    togglePlay: async () => {},
    addToQueue: async () => {},
    play: async () => {},
  };
  playing.clock = {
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
  updateLyricsPrefs({ ...DEFAULT_LYRICS_PREFS, moves: 'off' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
  act(() => void vi.advanceTimersByTime(32));
  vi.useRealTimers();
});

async function show(props: Partial<NowPlayingFullscreenProps> = {}) {
  await act(async () =>
    root.render(
      <NowPlayingFullscreen open lyricsOpen avatarMap={{}} onClose={() => {}} {...props} />,
    ),
  );
}

const play = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

/** The line that is lit, in the words that came last: the ones before them are fading out. */
function sungLine() {
  const words = [...document.querySelectorAll('.lyrics-scroll')];
  return words.at(-1)?.querySelector('[aria-current="true"]')?.textContent;
}

describe('NowPlayingFullscreen lyrics', () => {
  it('stay with the song while the queue opens and closes', async () => {
    updateLyricsPrefs({ look: 'lines' });
    await show();
    expect(sungLine()).toBe('Line zero');

    for (let press = 0; press < 20; press++) {
      await play(500);
      await show({ side: press % 2 === 0 ? 'beside' : null });
    }
    await play(100);
    // 16 seconds into the song.
    expect(sungLine()).toBe('Line one');
  });

  it('are where the song is when the record shows the whole text', async () => {
    updateLyricsPrefs({ look: 'record' });
    await show();
    await play(20_000);

    await act(async () => {
      document
        .querySelector('.lyrics-record-room')!
        .dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 80 }));
    });
    // 26 seconds into the song, at once and not only at the next tick.
    expect(sungLine()).toBe('Line two');
  });

  it('restores record opacity when re-entering record mode after exit finishes during cover handoff', async () => {
    const advance = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 16) {
        await act(async () => {
          const raf = new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
          vi.advanceTimersByTime(16);
          await raf;
        });
      }
    };
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const box = this.closest('.lyrics-record')
          ? { x: 48, y: 180, left: 48, top: 180, width: 260, height: 260, right: 308, bottom: 440 }
          : { x: 120, y: 220, left: 120, top: 220, width: 320, height: 320, right: 440, bottom: 540 };
        return { ...box, toJSON: () => box } as DOMRect;
      });
    try {
      updateLyricsPrefs({ look: 'lines', layout: 'cover' });
      await show({ lyricsOpen: true });
      await advance(64);
      await act(async () => updateLyricsPrefs({ look: 'record' }));
      await advance(600);

      // Leave record mode long enough for the 160ms section exit to complete, while the
      // 450ms shared-cover transition still holds the record section mounted.
      await act(async () => updateLyricsPrefs({ look: 'lines' }));
      await advance(240);

      // Verify the record section is still mounted after its 160ms exit finished (opacity 0).
      const exitingRecord = [...document.querySelectorAll<HTMLElement>('section[aria-label="Song lyrics"]')].find(
        (el) => el.querySelector('.lyrics-record'),
      );
      expect(exitingRecord).toBeDefined();
      expect(exitingRecord!.style.opacity).toBe('0');

      // Switch back to record mode (and repeat clicks) inside that window.
      await act(async () => updateLyricsPrefs({ look: 'record' }));
      await act(async () => updateLyricsPrefs({ look: 'record' }));
      await advance(350);

      const recordSection = [...document.querySelectorAll<HTMLElement>('section[aria-label="Song lyrics"]')].find(
        (el) => el.querySelector('.lyrics-record'),
      );
      expect(recordSection).toBeDefined();
      expect(recordSection!.style.opacity).not.toBe('0');
      expect(Number(getComputedStyle(recordSection!).opacity)).toBe(1);
    } finally {
      rectSpy.mockRestore();
    }
  });
});

async function rightClick(element: Element) {
  let event!: MouseEvent;
  await act(async () => {
    event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 160,
    });
    element.dispatchEvent(event);
  });
  return event;
}

function menuLabels() {
  return [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((el) =>
    el.textContent?.trim(),
  );
}

describe('NowPlayingFullscreen context menu', () => {
  it('keeps the menu open as lyrics follow the song and closes it on page scroll', async () => {
    updateLyricsPrefs({ look: 'lines' });
    await show();
    await rightClick(document.querySelector('h2')!);
    expect(menuLabels()).toContain('Pause');

    await play(10_000);
    expect(sungLine()).toBe('Line one');
    // jsdom does not dispatch scroll events for scrollTo.
    await act(async () => {
      document.querySelector('.lyrics-scroll')!.dispatchEvent(new Event('scroll'));
    });
    expect(menuLabels()).toContain('Pause');

    await act(async () => {
      document.dispatchEvent(new Event('scroll'));
    });
    expect(menuLabels()).toHaveLength(0);
  });

  it('opens the track context menu from cover, title, and artist and prevents default', async () => {
    await show({ lyricsOpen: false });

    const cover = document.querySelector('main .aspect-square')!;
    const title = document.querySelector('h2')!;
    const artist = [...document.querySelectorAll('[role="link"]')].find(
      (el) => el.textContent === 'Tame Impala',
    )!;
    expect(cover).not.toBeNull();
    expect(title).not.toBeNull();
    expect(artist).not.toBeNull();

    for (const target of [cover, title, artist]) {
      const event = await rightClick(target);
      expect(event.defaultPrevented).toBe(true);
      expect(menuLabels()).toEqual(
        expect.arrayContaining([
          'Pause',
          'Add to queue',
          'Add to playlist',
          'Save to Liked Songs',
          'Go to Tame Impala',
          'Go to The Slow Rush',
        ]),
      );
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(document.querySelector('[role="menu"]')).toBeNull();
    }
  });

  it('closes only the context menu on Escape without closing fullscreen', async () => {
    const onClose = vi.fn();
    await show({ lyricsOpen: false, onClose });

    await rightClick(document.querySelector('h2')!);
    expect(document.querySelector('[role="menu"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens the track context menu in record mode from cover, title, and artist', async () => {
    updateLyricsPrefs({ look: 'record', layout: 'cover' });
    await show({ lyricsOpen: true });

    const record = document.querySelector('.lyrics-record')!;
    const cover = record.querySelector('.aspect-square')!;
    const title = record.querySelector('h2')!;
    const artist = record.querySelector('p')!;
    expect(cover).not.toBeNull();
    expect(title).not.toBeNull();
    expect(artist).not.toBeNull();

    for (const target of [cover, title, artist]) {
      const event = await rightClick(target);
      expect(event.defaultPrevented).toBe(true);
      expect(menuLabels()).toContain('Add to queue');
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
    }
  });
});

describe('NowPlayingFullscreen layout & idle chrome optimizations', () => {
  it('transitions cover and lyrics panes via LeaveInPlace without injecting <style> tags', async () => {
    updateLyricsPrefs({ look: 'lines', layout: 'cover' });
    const addedTags: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        addedTags.push(...[...addedNodes].map((node) => node.nodeName));
      }
    });
    observer.observe(document.head, { childList: true });
    try {
      await show({ lyricsOpen: true });
      await act(async () => updateLyricsPrefs({ layout: 'text' }));
      await act(async () => updateLyricsPrefs({ layout: 'cover' }));
      await show({ lyricsOpen: true, side: 'beside' });
      await show({ lyricsOpen: false, side: null });
      expect(addedTags.filter((tag) => tag === 'STYLE')).toEqual([]);
    } finally {
      observer.disconnect();
    }
  });

  it('toggles data-chrome-hidden via ChromeActivityWatcher on idle and pointer wake', async () => {
    const onChromeVisibleChange = vi.fn();
    await show({ lyricsOpen: false, onChromeVisibleChange });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.dataset.chromeHidden).toBeUndefined();
    expect(onChromeVisibleChange).toHaveBeenLastCalledWith(true);

    await play(3_100);
    expect(dialog.dataset.chromeHidden).toBe('true');
    expect(onChromeVisibleChange).toHaveBeenLastCalledWith(false);

    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 60 }));
    });
    expect(dialog.dataset.chromeHidden).toBeUndefined();
    expect(onChromeVisibleChange).toHaveBeenLastCalledWith(true);
  });
});
