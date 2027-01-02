// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MoodLamps } from '@/components/lyrics/MoodLamps';
import { MoodRings } from '@/components/lyrics/MoodRings';
import { MoodStage } from '@/components/lyrics/MoodStage';
import { useMoodPart, useMoodStage } from '@/hooks/useMoodStage';
import { DEFAULT_LYRICS_PREFS, updateLyricsPrefs } from '@/lib/lyricsPrefs';
import * as moodLampsLib from '@/lib/moodLamps';
import type { TrackMood } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player = vi.hoisted(() => ({
  track: { uri: 'spotify:track:one' },
  queueNext: [{ uri: 'spotify:track:two' }],
  positionMs: 900,
  positionTimestampMs: 0,
  isPlaying: true,
  isPaused: false,
  isBuffering: false,
}));
const getTrackMood = vi.hoisted(() => vi.fn());
vi.mock('@/headless', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/headless')>();
  return {
    ...actual,
    usePlayerState: () => player,
    usePlayerClockSnapshot: () => ({
      connected: true,
      is_playing: player.isPlaying,
      is_paused: player.isPaused,
      is_buffering: player.isBuffering,
      position_ms: player.positionMs,
      duration_ms: 200_000,
      playback_speed: 1,
      position_timestamp_ms: player.positionTimestampMs,
      updated_at_ms: player.positionTimestampMs,
      track: player.track,
    }),
  };
});
vi.mock('@/lib/playerApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/playerApi')>()),
  getTrackMood,
}));

let songIndex = 0;
let now = 0;
let frames: FrameRequestCallback[] = [];
/** Lets the page draw for so long, 50 ms at a time. */
function draw(ms: number) {
  for (let end = now + ms; now < end; ) {
    now += 50;
    const due = frames;
    frames = [];
    act(() => due.forEach((frame) => frame(now)));
  }
}

function moodOf(track_uri: string): TrackMood {
  return {
    track_uri,
    kind: 'dance',
    beats_ms: [],
    kicks: [],
    snares: [],
    notes: [],
    chords: [],
    energy_step_ms: 1_000,
    energy: [20, 100, 100],
    wall: [],
    drops: [{ at_ms: 1_500, quiet_from_ms: 500, power: 100 }],
  };
}

function Flare() {
  return <div ref={useMoodPart('flare')} data-flare />;
}
const flare = () => Number(document.querySelector<HTMLElement>('[data-flare]')!.style.opacity || 0);

let root: Root | null = null;
const cleanup = () => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
};
/** Shows the page, or shows it again with what has changed about the player. */
const show = async () => {
  root ??= createRoot(document.body.appendChild(document.createElement('div')));
  const page = (
    <MoodStage>
      <Flare />
    </MoodStage>
  );
  await act(async () => root!.render(page));
};

beforeEach(() => {
  now = 0;
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  getTrackMood.mockReset().mockImplementation((uri: string) => Promise.resolve(moodOf(uri)));
  // Both songs need fresh URIs because the cache is shared across mounts.
  songIndex += 1;
  Object.assign(player, {
    positionMs: 900,
    positionTimestampMs: 0,
    isPaused: false,
    isBuffering: false,
    track: { uri: `spotify:track:current${songIndex}` },
    queueNext: [{ uri: `spotify:track:next${songIndex}` }],
  });
});
afterEach(() => {
  cleanup();
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('MoodStage', () => {
  it('moves what is inside of it with the song', async () => {
    await show();
    draw(550);
    expect(flare()).toBeLessThan(0.05);
    draw(100);
    expect(flare()).toBeGreaterThan(0.7);
  });

  it('lets go of everything when the song is paused, and then rests', async () => {
    await show();
    draw(650);
    expect(flare()).toBeGreaterThan(0.7);
    player.isPaused = true;
    await show();
    draw(700);
    expect(flare()).toBe(0);
    expect(frames).toHaveLength(0);
  });

  it('turns the lamps on with the drums and the notes, and off when it is paused', async () => {
    getTrackMood.mockResolvedValue({
      ...moodOf(player.track.uri),
      drops: [],
      energy: [100, 100, 100],
      kicks: [[1_400, 100]],
      notes: [[1_400, 3, 100]],
    });
    const size = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1_200);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(700);
    const lit = () =>
      [...document.querySelectorAll<HTMLElement>('.mood-lamp')].flatMap((lamp, index) =>
        lamp.style.visibility === 'visible' ? [index] : [],
      );
    const page = () => (
      <MoodStage>
        <MoodLamps color="rgb(200 40 40)" />
      </MoodStage>
    );
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root!.render(page()));
    draw(400);
    expect(lit()).toEqual([]);
    size.mockClear();
    draw(200);
    // The one below, and the first of those for notes.
    expect(lit()).toEqual([0, 7]);
    expect(size).not.toHaveBeenCalled();
    player.isPaused = true;
    await act(async () => root!.render(page()));
    draw(700);
    expect(lit()).toEqual([]);
  });

  it('gets the mood of the next song ahead of time', async () => {
    await show();
    const [next] = player.queueNext;
    expect(getTrackMood.mock.calls.map(([uri]) => uri)).toEqual([player.track.uri, next.uri]);
    // Even when the next track reports the same position, its clock starts anew.
    draw(650);
    player.track = next;
    player.queueNext = [];
    await show();
    draw(550);
    expect(flare()).toBe(0);
    draw(100);
    expect(flare()).toBeGreaterThan(0.7);
    expect(getTrackMood).toHaveBeenCalledTimes(2);
  });

  it('follows a seek and the timing correction even between player updates', async () => {
    await show();
    draw(650);
    expect(flare()).toBeGreaterThan(0.7);
    player.positionMs = 500;
    await show();
    draw(50);
    expect(flare()).toBe(0);
    act(() => updateLyricsPrefs({ offsetMs: 950 }));
    draw(50);
    expect(flare()).toBeGreaterThan(0.7);
  });

  it('re-anchors when the same track restarts at the same position with a new timestamp', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    player.positionMs = 900;
    player.positionTimestampMs = 1_700_000_000_000;
    await show();
    draw(650);
    expect(flare()).toBeGreaterThan(0.7);

    // Track restarts at the exact same position_ms (900) with a newer anchor timestamp.
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_010_000);
    player.positionTimestampMs = 1_700_000_010_000;
    await show();
    draw(50);
    expect(flare()).toBeLessThan(0.05);
  });

  it('does not even ask when it is off or the system wants less motion', async () => {
    updateLyricsPrefs({ moves: 'off' });
    await show();
    cleanup();
    updateLyricsPrefs({ moves: null });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await show();
    draw(700);
    expect(getTrackMood).not.toHaveBeenCalled();
    expect(flare()).toBe(0);
  });

  it('moves for those who chose it, whatever the system wants', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    updateLyricsPrefs({ moves: 'full' });
    await show();
    draw(700);
    expect(flare()).toBeGreaterThan(0.7);
  });

  it('stays still when there is no answer, and asks again the next time', async () => {
    getTrackMood.mockImplementation(() => Promise.reject(new Error('offline')));
    await show();
    draw(700);
    expect(flare()).toBe(0);
    cleanup();
    await show();
    expect(getTrackMood).toHaveBeenCalledTimes(2);
  });

  it('ignores a late response from a song skipped before it loaded', async () => {
    let finish!: (value: TrackMood) => void;
    const skipped = player.track.uri;
    getTrackMood.mockReturnValueOnce(new Promise<TrackMood>((resolve) => (finish = resolve)));
    await show();
    player.track = player.queueNext[0];
    player.queueNext = [];
    await show();
    await act(async () => finish(moodOf(skipped)));
    draw(650);
    expect(flare()).toBeGreaterThan(0.7);
    expect(getTrackMood).toHaveBeenCalledTimes(2);
  });

  it('does not run an animation loop without analysis', async () => {
    getTrackMood.mockResolvedValueOnce({ ...moodOf(player.track.uri), energy: [], drops: [] });
    await show();
    expect(frames).toHaveLength(0);
    expect(flare()).toBe(0);
  });

  it('pauses the rAF loop when the document becomes hidden and resumes when visible', async () => {
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    try {
      await show();
      draw(100);
      expect(frames.length).toBeGreaterThan(0);

      visibility = 'hidden';
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(frames).toHaveLength(0);

      visibility = 'visible';
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(frames.length).toBeGreaterThan(0);
      draw(600);
      expect(flare()).toBeGreaterThan(0.7);
    } finally {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
    }
  });

  it('pauses the rAF loop while the paused prop is true', async () => {
    root ??= createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () =>
      root!.render(
        <MoodStage paused>
          <Flare />
        </MoodStage>,
      ),
    );
    expect(frames).toHaveLength(0);

    await act(async () =>
      root!.render(
        <MoodStage paused={false}>
          <Flare />
        </MoodStage>,
      ),
    );
    expect(frames.length).toBeGreaterThan(0);
    draw(650);
    expect(flare()).toBeGreaterThan(0.7);
  });

  it('performs zero per-frame layout reads and caches animations during rAF', async () => {
    getTrackMood.mockResolvedValue({ ...moodOf(player.track.uri), notes: [[1_600, 0, 100]] });
    const getAnimationsSpy = vi.fn(() => [
      {
        playbackRate: 1,
        playState: 'running',
        updatePlaybackRate: vi.fn(),
      } as unknown as Animation,
    ]);
    function StageWithRingsAndDrift() {
      const driftRef = useMoodPart('drift');
      const coverRef = useMoodPart('cover');
      return (
        <div data-stage-root style={{ position: 'relative' }}>
          <div ref={coverRef} data-cover />
          <div ref={driftRef} data-drift />
          <MoodLamps color="rgb(200 40 40)" />
          <div style={{ position: 'relative' }}>
            <MoodRings />
          </div>
        </div>
      );
    }

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute('data-cover')) {
          return { left: 100, top: 200, width: 300, height: 300, right: 400, bottom: 500, x: 100, y: 200, toJSON: () => {} };
        }
        return { left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800, x: 0, y: 0, toJSON: () => {} };
      });
    const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const offsetWidthSpy = vi.fn(() => 1280);
    const offsetHeightSpy = vi.fn(() => 800);
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: offsetWidthSpy,
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: offsetHeightSpy,
    });

    try {
      root ??= createRoot(document.body.appendChild(document.createElement('div')));
      await act(async () =>
        root!.render(
          <MoodStage>
            <StageWithRingsAndDrift />
          </MoodStage>,
        ),
      );

      const stageRoot = document.querySelector<HTMLElement>('[data-stage-root]')!;
      const grooves = stageRoot.querySelector<HTMLElement>('.mood-ring')!.parentElement!;
      Object.defineProperty(grooves, 'offsetParent', {
        configurable: true,
        get: () => stageRoot,
      });
      const driftEl = document.querySelector<HTMLElement>('[data-drift]')!;
      driftEl.getAnimations = getAnimationsSpy;
      // Notify geometry cache after stubbing offsetParent in jsdom.
      window.dispatchEvent(new Event('resize'));

      // Warm up one frame so initial geometry & animation refs are synced.
      draw(50);
      rectSpy.mockClear();
      offsetWidthSpy.mockClear();
      offsetHeightSpy.mockClear();
      getAnimationsSpy.mockClear();

      // Run 15 frames across the drop (1_500 ms) — zero synchronous layout reads or getAnimations calls.
      draw(750);
      expect(rectSpy).not.toHaveBeenCalled();
      expect(offsetWidthSpy).not.toHaveBeenCalled();
      expect(offsetHeightSpy).not.toHaveBeenCalled();
      expect(getAnimationsSpy).not.toHaveBeenCalled();

      // The light of a note is behind the cover (100 + 300 / 2 = 250), a little above its middle for C.
      const note = document.querySelectorAll<HTMLElement>('.mood-lamp')[7];
      expect(note.style.visibility).toBe('visible');
      expect(note.style.transform).toContain('translate3d(250px, 242px, 0');

      // Active ring becomes visible and scales against RING_BASE_PX (256); unused rings stay hidden.
      const rings = [...document.querySelectorAll<HTMLElement>('.mood-ring')];
      expect(rings).toHaveLength(5);
      expect(rings[0].style.visibility).toBe('visible');
      expect(rings[0].style.willChange).toBe('transform, opacity');
      expect(rings[0].style.transform).toContain('translate(-50%, -50%) scale(');
      expect(rings[4].style.visibility).toBe('hidden');

      // Continuing well past the old 1.5s MEASURE_MS interval performs ZERO periodic layout reads.
      draw(3_000);
      expect(rectSpy).not.toHaveBeenCalled();
      expect(offsetWidthSpy).not.toHaveBeenCalled();
      expect(offsetHeightSpy).not.toHaveBeenCalled();
    } finally {
      if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth);
      if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
    }
  });

  it('skips layout sync on unrelated child re-renders and updates immediately on layoutKey change', async () => {
    getTrackMood.mockResolvedValue({ ...moodOf(player.track.uri), notes: [[1_600, 0, 100]] });
    let coverLeft = 100;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute('data-cover')) {
          return {
            left: coverLeft,
            top: 200,
            width: 300,
            height: 300,
            right: coverLeft + 300,
            bottom: 500,
            x: coverLeft,
            y: 200,
            toJSON: () => {},
          };
        }
        return { left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800, x: 0, y: 0, toJSON: () => {} };
      });
    const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 1280 });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 800 });

    function Stage({ tick }: { tick: number }) {
      const coverRef = useMoodPart('cover');
      return (
        <div data-tick={tick}>
          <div ref={coverRef} data-cover />
          <MoodLamps color="rgb(200 40 40)" share={1} />
          <MoodLamps color="rgb(200 40 40)" share={0.45} />
        </div>
      );
    }

    try {
      root ??= createRoot(document.body.appendChild(document.createElement('div')));
      await act(async () =>
        root!.render(
          <MoodStage layoutKey="cover">
            <Stage tick={1} />
          </MoodStage>,
        ),
      );
      draw(750);
      rectSpy.mockClear();

      // Re-rendering with new child props (same layoutKey) must NOT force cache.sync().
      await act(async () =>
        root!.render(
          <MoodStage layoutKey="cover">
            <Stage tick={2} />
          </MoodStage>,
        ),
      );
      expect(rectSpy).not.toHaveBeenCalled();

      // Changing layoutKey (e.g. NowPlayingSide opening) refreshes cover position immediately.
      coverLeft = 320;
      await act(async () =>
        root!.render(
          <MoodStage layoutKey="beside">
            <Stage tick={2} />
          </MoodStage>,
        ),
      );
      expect(rectSpy).toHaveBeenCalled();
      draw(750);
      // Both MoodLamps containers render the updated cover center (320 + 300 / 2 = 470).
      const containers = [...document.querySelectorAll<HTMLElement>('[data-share]')];
      expect(containers).toHaveLength(2);
      for (const lampBox of containers) {
        const noteLamp = lampBox.querySelectorAll<HTMLElement>('.mood-lamp')[7];
        expect(noteLamp.style.visibility).toBe('visible');
        expect(noteLamp.style.transform).toContain('translate3d(470px, 242px, 0');
      }
    } finally {
      if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth);
      if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
    }
  });

  it('re-syncs vinyl MoodLamps and restores lampsOfInto deduplication after entrance transform calls invalidateLayout', async () => {
    getTrackMood.mockResolvedValue({ ...moodOf(player.track.uri), notes: [[1_600, 0, 100]] });
    // Simulate RecordLyrics's motion.div starting shifted +154px right (12% of 1280px) before settling to 0.
    let vinylRoomLeft = 154;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.hasAttribute('data-cover')) {
        return {
          left: 100,
          top: 200,
          width: 300,
          height: 300,
          right: 400,
          bottom: 500,
          x: 100,
          y: 200,
          toJSON: () => {},
        };
      }
      if (this.dataset.share === '0.45') {
        return {
          left: vinylRoomLeft,
          top: 0,
          width: 1280,
          height: 800,
          right: vinylRoomLeft + 1280,
          bottom: 800,
          x: vinylRoomLeft,
          y: 0,
          toJSON: () => {},
        };
      }
      return {
        left: 0,
        top: 0,
        width: 1280,
        height: 800,
        right: 1280,
        bottom: 800,
        x: 0,
        y: 0,
        toJSON: () => {},
      };
    });
    const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 1280 });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 800 });

    const lampsOfIntoSpy = vi.spyOn(moodLampsLib, 'lampsOfInto');
    function RecordLikeStage() {
      const stage = useMoodStage();
      const coverRef = useMoodPart('cover');
      return (
        <div>
          <button type="button" data-invalidate onClick={() => stage?.invalidateLayout()} />
          <div ref={coverRef} data-cover />
          <MoodLamps color="rgb(200 40 40)" share={1} />
          <MoodLamps color="rgb(200 40 40)" share={0.45} />
        </div>
      );
    }

    try {
      root ??= createRoot(document.body.appendChild(document.createElement('div')));
      await act(async () =>
        root!.render(
          <MoodStage>
            <RecordLikeStage />
          </MoodStage>,
        ),
      );

      // While shifted +154px, vinyl lamp box has a different cover.x (96px instead of 250px) so lampsOfInto runs twice/frame.
      draw(750);
      const vinylBox = document.querySelector<HTMLElement>('[data-share="0.45"]')!;
      expect(vinylBox.querySelectorAll<HTMLElement>('.mood-lamp')[7].style.transform).toContain(
        'translate3d(96px, 242px, 0',
      );

      // Entrance animation finishes (x -> 0) and invokes stage.invalidateLayout().
      vinylRoomLeft = 0;
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-invalidate]')!.click();
      });
      lampsOfIntoSpy.mockClear();
      draw(50);

      // Vinyl lamps align identically with backdrop lamps (250px) and lampsOfInto runs ONCE for both containers!
      expect(vinylBox.querySelectorAll<HTMLElement>('.mood-lamp')[7].style.transform).toContain(
        'translate3d(250px, 242px, 0',
      );
      expect(lampsOfIntoSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth);
      if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
    }
  });
});
