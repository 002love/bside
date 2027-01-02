// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LyricsBreak } from '@/components/lyrics/LyricsBreak';
import { SungText } from '@/components/lyrics/SungText';
import { useSungLine } from '@/hooks/useSungLine';
import { DEFAULT_LYRICS_PREFS, updateLyricsPrefs } from '@/lib/lyricsPrefs';
import type { PlayerSnapshot, TrackLyrics } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LYRICS: TrackLyrics = {
  track_uri: 'spotify:track:cue-test',
  sync_type: 'synced',
  cached: false,
  lines: [
    { start_time_ms: 5_000, text: 'Line zero' },
    { start_time_ms: 15_000, text: 'Line one' },
    { start_time_ms: 25_000, text: 'Line two' },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useSungLine cue-driven scheduling', () => {
  it('uses cue-driven setTimeout instead of setInterval and stops after the last line', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');

    let latestIndex = -1;
    function Probe({
      positionMs,
      positionAt,
      isRunning,
    }: {
      positionMs: number;
      positionAt: number;
      isRunning: boolean;
    }) {
      const { activeIndex } = useSungLine(LYRICS, positionMs, isRunning, undefined, positionAt);
      latestIndex = activeIndex;
      return <span data-index={activeIndex} />;
    }

    const startAt = performance.now();
    await act(async () => root.render(<Probe positionMs={0} positionAt={startAt} isRunning />));
    expect(latestIndex).toBe(0); // intro break added by withBreaks because first line >= 5000ms
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

    // Advance across all 3 lines (0 -> 30s): only 1 timeout fired per cue boundary, never 60ms polling!
    await act(async () => vi.advanceTimersByTime(30_000));
    expect(latestIndex).toBe(3); // Line two
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(setTimeoutSpy.mock.calls.length).toBeLessThanOrEqual(4);

    // After the last line, advancing another 60s schedules zero additional timers.
    const callsAtEnd = setTimeoutSpy.mock.calls.length;
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(setTimeoutSpy.mock.calls.length).toBe(callsAtEnd);
  });

  it('re-arms on playback_speed, lyricsOffset, seek, is_buffering, visibilitychange, and >50ms drift', async () => {
    let latestIndex = -1;
    function Probe(props: {
      positionMs: number;
      positionAt: number;
      isRunning: boolean;
      speed?: number;
      snapshot?: PlayerSnapshot | null;
    }) {
      const { activeIndex } = useSungLine(
        LYRICS,
        props.positionMs,
        props.isRunning,
        undefined,
        props.positionAt,
        props.speed ?? 1,
        props.snapshot ?? null,
      );
      latestIndex = activeIndex;
      return null;
    }

    // 1. playback_speed = 2x: 10s between Line zero (5s) and Line one (15s) takes only 5s wall time!
    await act(async () =>
      root.render(<Probe positionMs={5_000} positionAt={performance.now()} isRunning speed={2} />),
    );
    expect(latestIndex).toBe(1); // Line zero
    await act(async () => vi.advanceTimersByTime(4_900));
    expect(latestIndex).toBe(2); // Line one (4.9s * 2 + 280ms lead > 10s)

    // 2. lyricsOffset change re-arms immediately.
    await act(async () => updateLyricsPrefs({ offsetMs: 10_000 }));
    expect(latestIndex).toBe(3); // Line two
    await act(async () => updateLyricsPrefs({ offsetMs: 0 }));

    // 3. Seek back to 6s re-arms immediately.
    await act(async () =>
      root.render(<Probe positionMs={6_000} positionAt={performance.now()} isRunning speed={1} />),
    );
    expect(latestIndex).toBe(1);

    // 4. Buffering stops scheduling; resuming advances cleanly.
    await act(async () =>
      root.render(<Probe positionMs={6_000} positionAt={performance.now()} isRunning={false} />),
    );
    await act(async () => vi.advanceTimersByTime(20_000));
    expect(latestIndex).toBe(1);

    // 5. visibilitychange -> hidden pauses, visible snaps & re-arms immediately.
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    const startedAt = performance.now();
    await act(async () =>
      root.render(<Probe positionMs={6_000} positionAt={startedAt} isRunning speed={1} />),
    );
    visibility = 'hidden';
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => vi.advanceTimersByTime(20_000));
    expect(latestIndex).toBe(1); // did not fire while hidden
    visibility = 'visible';
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(latestIndex).toBe(3); // snapped straight to Line two (26s)

    // 6. >50ms drift vs computeInterpolatedPositionMs (e.g., OS sleep advances Date.now ahead of performance.now).
    const anchorWall = Date.now();
    const anchorPerf = performance.now();
    const snap: PlayerSnapshot = {
      connected: true,
      is_playing: true,
      is_paused: false,
      is_buffering: false,
      position_ms: 6_000,
      duration_ms: 200_000,
      playback_speed: 1,
      position_timestamp_ms: anchorWall,
      updated_at_ms: anchorWall,
      shuffle: false,
      smart_shuffle: false,
      repeat_mode: 'off',
      active_device_id: null,
      devices: [],
      context: null,
      track: null,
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
        can_dj_jump: false,
      },
    };
    await act(async () =>
      root.render(
        <Probe
          positionMs={6_000}
          positionAt={anchorPerf}
          isRunning
          speed={1}
          snapshot={snap}
        />,
      ),
    );
    expect(latestIndex).toBe(1);

    // Simulate OS suspend: Date.now() jumps +20s while performance.now() stays stuck, then tab wakes.
    vi.spyOn(Date, 'now').mockReturnValue(anchorWall + 20_000);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(latestIndex).toBe(3); // recovered >50ms drift to 26s (Line two)

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
  });

  it('invalidates stale ticked index synchronously on resume (false -> true) without snapping back on pause', async () => {
    const seenOnRender: number[] = [];
    function Probe({
      positionMs,
      positionAt,
      isRunning,
    }: {
      positionMs: number;
      positionAt: number;
      isRunning: boolean;
    }) {
      const { activeIndex } = useSungLine(LYRICS, positionMs, isRunning, undefined, positionAt);
      seenOnRender.push(activeIndex);
      return <span data-index={activeIndex} />;
    }

    const anchorAt = performance.now();
    // Start at Line zero (6s).
    await act(async () => root.render(<Probe positionMs={6_000} positionAt={anchorAt} isRunning />));
    expect(seenOnRender.at(-1)).toBe(1);

    // Advance +10s so cue timer fires and populates `ticked` with Line one (index 2).
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(seenOnRender.at(-1)).toBe(2);

    // Pause/cover (`isRunning: true -> false`) with same server report: must NOT snap back to Line zero!
    seenOnRender.length = 0;
    await act(async () =>
      root.render(<Probe positionMs={6_000} positionAt={anchorAt} isRunning={false} />),
    );
    expect(seenOnRender).toEqual([2]);

    // Advance another +10s (song is now at 26s -> Line two, index 3) with NO new server report.
    await act(async () => vi.advanceTimersByTime(10_000));

    // Resume (`isRunning: false -> true`) with same server report: FIRST render must already be
    // Line two (index 3), never flashing stale Line one (index 2) for a frame before useEffect runs.
    seenOnRender.length = 0;
    await act(async () => root.render(<Probe positionMs={6_000} positionAt={anchorAt} isRunning />));
    expect(seenOnRender).toEqual([3]);
  });
});

describe('SungText & LyricsBreak scheduling', () => {
  it('SungText uses cue-driven setTimeout (zero setInterval) and stops when paused or hidden', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const syllables = [
      { start_time_ms: 1_000, end_time_ms: 1_500, text: 'Hel' },
      { start_time_ms: 1_500, end_time_ms: 2_000, text: 'lo ' },
      { start_time_ms: 2_000, end_time_ms: 2_600, text: 'world' },
    ];
    const pos = 1_000;
    const getPos = () => pos;

    // Paused: zero timers scheduled, Arabic/RTL padding class preserved.
    await act(async () =>
      root.render(<SungText syllables={syllables} getPositionMs={getPos} isRtl isRunning={false} />),
    );
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    const spans = [...container.querySelectorAll('span')];
    expect(spans).toHaveLength(3);
    expect(spans[0].className).toContain('py-[0.3em]');
    expect(spans[0].style.backgroundImage).toContain('270deg');

    // Running: schedules exact cue timeouts and advances syllables cleanly.
    const started = performance.now();
    const livePos = () => 1_000 + (performance.now() - started);
    await act(async () =>
      root.render(<SungText syllables={syllables} getPositionMs={livePos} isRtl={false} isRunning />),
    );
    expect(setIntervalSpy).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1_200));
    const places = [...container.querySelectorAll('span')].map((s) => s.style.backgroundPositionX);
    expect(places).toEqual(['0%', '0%', '0%']);

    // Once all syllables have begun, advancing further schedules zero additional timers.
    const countAfterAll = setTimeoutSpy.mock.calls.length;
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(setTimeoutSpy.mock.calls.length).toBe(countAfterAll);
  });

  it('SungText schedules zero rAFs and keeps partial syllable fills frozen while paused or hidden', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const syllables = [
      { start_time_ms: 1_000, end_time_ms: 1_500, text: 'Hel' },
      { start_time_ms: 1_500, end_time_ms: 2_000, text: 'lo ' },
      { start_time_ms: 2_000, end_time_ms: 2_600, text: 'world' },
    ];
    // WORD_LEAD_MS is 110ms: pos=1590 => 1700ms => 200ms/500ms = 40% through syllable 1 ("lo ").
    let currentPos = 1_590;
    const getPos = () => currentPos;

    // 1. Mounted paused mid-syllable: zero rAFs, zero timeouts, exact 40% fill (60% posX LTR), no transition.
    await act(async () =>
      root.render(
        <SungText
          syllables={syllables}
          getPositionMs={getPos}
          isRtl={false}
          isRunning={false}
          clockKey="paused-1"
        />,
      ),
    );
    expect(rafSpy).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    const readState = () =>
      [...container.querySelectorAll('span')].map((s) => ({
        posX: s.style.backgroundPositionX,
        transition: s.style.transition,
      }));
    expect(readState()).toEqual([
      { posX: '0%', transition: '' },
      { posX: '60%', transition: '' },
      { posX: '100%', transition: '' },
    ]);

    // 2. Advancing timers and firing visibilitychange while paused must NOT schedule rAF or fill to 100%.
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(rafSpy).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(readState()[1]).toEqual({ posX: '60%', transition: '' });

    // 3. Seeking while paused (`clockKey` changes) updates frozen partial fill synchronously without transition.
    // pos=2190 => 2300ms => 300ms/600ms = 50% through syllable 2 ("world").
    currentPos = 2_190;
    await act(async () =>
      root.render(
        <SungText
          syllables={syllables}
          getPositionMs={getPos}
          isRtl={false}
          isRunning={false}
          clockKey="paused-2"
        />,
      ),
    );
    expect(rafSpy).not.toHaveBeenCalled();
    expect(readState()).toEqual([
      { posX: '0%', transition: '' },
      { posX: '0%', transition: '' },
      { posX: '50%', transition: '' },
    ]);

    // 4. Resuming schedules rAF and transitions syllable 2 to 100%, then pausing again cancels and freezes cleanly.
    await act(async () =>
      root.render(
        <SungText
          syllables={syllables}
          getPositionMs={getPos}
          isRtl={false}
          isRunning
          clockKey="playing-1"
        />,
      ),
    );
    expect(rafSpy).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(20));
    expect(readState()[2].posX).toBe('0%');
    expect(readState()[2].transition).toContain('background-position-x');

    // Pause again mid-syllable: zero new rAFs, syllable freezes immediately without transition.
    rafSpy.mockClear();
    currentPos = 1_590;
    await act(async () =>
      root.render(
        <SungText
          syllables={syllables}
          getPositionMs={getPos}
          isRtl={false}
          isRunning={false}
          clockKey="paused-3"
        />,
      ),
    );
    expect(rafSpy).not.toHaveBeenCalled();
    expect(readState()).toEqual([
      { posX: '0%', transition: '' },
      { posX: '60%', transition: '' },
      { posX: '100%', transition: '' },
    ]);
  });

  it('LyricsBreak pauses interval when not running or hidden', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const getPos = () => 15_000;

    await act(async () =>
      root.render(
        <LyricsBreak startMs={0} endMs={30_000} isActive isRunning={false} getPositionMs={getPos} />,
      ),
    );
    expect(setIntervalSpy).not.toHaveBeenCalled();

    let visibility: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    await act(async () =>
      root.render(
        <LyricsBreak startMs={0} endMs={30_000} isActive isRunning getPositionMs={getPos} />,
      ),
    );
    expect(setIntervalSpy).not.toHaveBeenCalled();

    visibility = 'visible';
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
  });
});
