// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerQueueItem, PlayerTrack, TrackLyrics } from '@/types/player';
import { useLyrics, type UseLyricsResult } from './useLyrics';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getTrackLyrics = vi.hoisted(() => vi.fn());
vi.mock('@/lib/playerApi', () => ({
  getTrackLyrics,
  toPlaybackApiError: (err: Error) => ({ message: err.message }),
}));

const song = (id: string) =>
  ({
    uri: `spotify:track:${id}`,
    name: id,
    artists: [],
    all_artists: 'Clairo',
    album: null,
    duration_ms: 180_000,
  }) as unknown as PlayerTrack;
const queued = (id: string, item_type = 'track') =>
  ({
    uri: `spotify:${item_type}:${id}`,
    name: id,
    artist_name: 'Clairo',
    album_name: null,
    duration_ms: 180_000,
    item_type,
  }) as PlayerQueueItem;
const lyricsOf = (uri: string) =>
  ({ track_uri: uri, sync_type: 'synced', lines: [], cached: false }) as TrackLyrics;

let root: Root;
const seen: { result: UseLyricsResult | null } = { result: null };
const asked = () => getTrackLyrics.mock.calls.map(([params]) => params.trackUri);

function Probe(props: { track: PlayerTrack; enabled: boolean; next?: PlayerQueueItem }) {
  const result = useLyrics(props.track, props.enabled, props.next);
  useEffect(() => {
    seen.result = result;
  });
  return null;
}
const render = (props: Parameters<typeof Probe>[0]) =>
  act(async () => root.render(<Probe {...props} />));

beforeEach(() => {
  getTrackLyrics.mockReset();
  getTrackLyrics.mockImplementation(async ({ trackUri }) => lyricsOf(trackUri));
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(() => root.unmount()));

describe('useLyrics', () => {
  it('asks for nothing while lyrics are closed', async () => {
    await render({ track: song('closed-1'), enabled: false, next: queued('closed-2') });
    expect(asked()).toEqual([]);
  });

  it('has the lyrics of the next song before it starts', async () => {
    await render({ track: song('now-1'), enabled: true, next: queued('next-1') });
    expect(asked()).toEqual(['spotify:track:now-1', 'spotify:track:next-1']);

    await render({ track: song('next-1'), enabled: true });
    expect(seen.result?.loading).toBe(false);
    expect(seen.result?.lyrics?.track_uri).toBe('spotify:track:next-1');
    expect(asked()).toHaveLength(2);
  });

  it('waits for the name of a song instead of asking with its URI', async () => {
    vi.useFakeTimers();
    try {
      const unnamed = { ...song('raw-1'), name: 'spotify:track:raw-1' };
      await render({ track: unnamed, enabled: true });
      expect(asked()).toEqual([]);
      expect(seen.result?.loading).toBe(true);
      await render({ track: song('raw-1'), enabled: true });
      expect(getTrackLyrics.mock.calls.map(([params]) => params.trackName)).toEqual(['raw-1']);

      await render({ track: { ...song('raw-2'), name: 'spotify:track:raw-2' }, enabled: true });
      await act(async () => vi.advanceTimersByTime(3000));
      expect(asked()).toEqual(['spotify:track:raw-1', 'spotify:track:raw-2']);
      expect(getTrackLyrics.mock.lastCall?.[0].trackName).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the lyrics that are already on their way', async () => {
    let arrive: (lyrics: TrackLyrics) => void = () => {};
    getTrackLyrics.mockImplementation(({ trackUri }) =>
      trackUri.endsWith('slow')
        ? new Promise((resolve) => (arrive = resolve))
        : Promise.resolve(lyricsOf(trackUri)),
    );
    await render({ track: song('now-2'), enabled: true, next: queued('slow') });
    await render({ track: song('slow'), enabled: true });
    expect(seen.result?.loading).toBe(true);
    await act(async () => arrive(lyricsOf('spotify:track:slow')));
    expect(seen.result?.lyrics?.track_uri).toBe('spotify:track:slow');
    expect(asked()).toHaveLength(2);
  });

  it('leaves podcasts in the queue alone', async () => {
    await render({ track: song('now-3'), enabled: true, next: queued('talk', 'episode') });
    expect(asked()).toEqual(['spotify:track:now-3']);
  });

  it('asks again after an error', async () => {
    getTrackLyrics.mockRejectedValueOnce(new Error('No answer'));
    await render({ track: song('broken'), enabled: true });
    expect(seen.result?.error).toBe('No answer');
    await act(async () => seen.result?.retry());
    expect(seen.result?.error).toBeNull();
    expect(seen.result?.lyrics?.track_uri).toBe('spotify:track:broken');
  });
});
