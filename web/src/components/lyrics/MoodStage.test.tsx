// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MoodStage } from '@/components/lyrics/MoodStage';
import { useMoodPart } from '@/hooks/useMoodStage';
import { DEFAULT_LYRICS_PREFS, updateLyricsPrefs } from '@/lib/lyricsPrefs';
import type { TrackMood } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player = vi.hoisted(() => ({
  track: { uri: 'spotify:track:one' },
  queueNext: [{ uri: 'spotify:track:two' }],
  positionMs: 900,
  isPlaying: true,
  isPaused: false,
  isBuffering: false,
}));
const getTrackMood = vi.hoisted(() => vi.fn());
vi.mock('@/headless', () => ({ usePlayerContext: () => player }));
vi.mock('@/lib/playerApi', () => ({ getTrackMood }));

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
    energy_step_ms: 1_000,
    energy: [20, 100, 100],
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

  it('does not even ask when it is off or less motion is wanted', async () => {
    updateLyricsPrefs({ mood: 'off' });
    await show();
    cleanup();
    updateLyricsPrefs({ mood: 'full' });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await show();
    draw(700);
    expect(getTrackMood).not.toHaveBeenCalled();
    expect(flare()).toBe(0);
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
});
