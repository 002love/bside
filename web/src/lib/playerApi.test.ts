import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerSnapshot, PlayerTrack } from '@/types/player';
import {
  PlaybackApiError,
  addToQueue,
  computeInterpolatedPositionMs,
  getNextRepeatMode,
  getPlayerDevices,
  getPlayerState,
  isPlayerSnapshot,
  pause,
  play,
  requestPlaybackJson,
  resume,
  seekTo,
  setRepeat,
  setShuffle,
  setVolume,
  skipNext,
  skipPrevious,
  toPlaybackApiError,
  togglePlayback,
  transferPlayback,
} from './playerApi';

function makeTrack(overrides: Partial<PlayerTrack> = {}): PlayerTrack {
  return {
    uri: 'spotify:track:abc',
    name: 'Song',
    artists: [],
    all_artists: 'Artist',
    album: null,
    cover_url: null,
    duration_ms: 200_000,
    item_type: 'track',
    spotify_url: 'https://open.spotify.com/track/abc',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
  return {
    connected: true,
    updated_at_ms: 1_000_000,
    active_device_id: 'dev-1',
    devices: [],
    is_playing: false,
    is_paused: false,
    is_buffering: false,
    playback_speed: 1,
    position_ms: 10_000,
    position_timestamp_ms: 1_000_000,
    duration_ms: 200_000,
    shuffle: false,
    repeat_mode: 'off',
    track: makeTrack(),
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
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('PlaybackApiError', () => {
  it('is a real Error subclass carrying status, code and details', () => {
    const err = new PlaybackApiError('nope', { status: 503, code: 'offline', details: { a: 1 } });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(PlaybackApiError);
    expect(err.name).toBe('PlaybackApiError');
    expect(err.message).toBe('nope');
    expect(err.status).toBe(503);
    expect(err.code).toBe('offline');
    expect(err.details).toEqual({ a: 1 });
  });
});

describe('toPlaybackApiError', () => {
  it('returns PlaybackApiError instances unchanged', () => {
    const err = new PlaybackApiError('x', { status: 400, code: 'invalid_input' });
    expect(toPlaybackApiError(err)).toBe(err);
  });

  it('wraps generic errors as network errors', () => {
    const cause = new TypeError('Failed to fetch');
    const err = toPlaybackApiError(cause);
    expect(err).toBeInstanceOf(PlaybackApiError);
    expect(err).toMatchObject({ message: 'Failed to fetch', status: 0, code: 'network_error' });
    expect(err.details).toBe(cause);
  });

  it('uses a default message for errors without one', () => {
    expect(toPlaybackApiError(new Error('')).message).toBe('Network request failed');
  });

  it.each(['boom', 42, null, { reason: 'x' }])('wraps non-Error value %j as unknown', (value) => {
    const err = toPlaybackApiError(value);
    expect(err).toMatchObject({ message: 'Unexpected playback error', status: 0, code: 'unknown' });
    expect(err.details).toBe(value);
  });
});

describe('requestPlaybackJson', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function rejectionOf(promise: Promise<unknown>): Promise<PlaybackApiError> {
    try {
      await promise;
    } catch (err) {
      expect(err).toBeInstanceOf(PlaybackApiError);
      return err as PlaybackApiError;
    }
    throw new Error('expected the request to reject');
  }

  it('returns parsed JSON on success', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, n: 1 }));
    await expect(requestPlaybackJson('/api/x')).resolves.toEqual({ ok: true, n: 1 });
  });

  it('sends Accept but no Content-Type when there is no body', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    await requestPlaybackJson('/api/x', { method: 'GET' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/x');
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ Accept: 'application/json' });
    expect(init.headers).not.toHaveProperty('Content-Type');
  });

  it('adds a JSON Content-Type when a body is sent', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    await requestPlaybackJson('/api/x', { method: 'POST', body: '{"a":1}' });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe('{"a":1}');
    expect(init.headers).toMatchObject({
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
  });

  it('lets caller headers override and extend the defaults', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    await requestPlaybackJson('/api/x', {
      method: 'POST',
      body: 'x',
      headers: { 'Content-Type': 'text/plain', 'X-Extra': '1' },
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({
      Accept: 'application/json',
      'Content-Type': 'text/plain',
      'X-Extra': '1',
    });
  });

  it('turns a rejected fetch into a network_error', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await rejectionOf(requestPlaybackJson('/api/x'));
    expect(err).toMatchObject({ status: 0, code: 'network_error', message: 'Failed to fetch' });
  });

  it.each([
    ['an empty body', ''],
    ['a non-JSON body', '<html>oops</html>'],
  ])('rejects a 2xx response with %s', async (_label, body) => {
    fetchMock.mockResolvedValue(new Response(body, { status: 200 }));
    const err = await rejectionOf(requestPlaybackJson('/api/x'));
    expect(err).toMatchObject({
      message: 'Expected JSON response from server',
      status: 200,
      code: 'unknown',
      details: body,
    });
  });

  it('treats an unreadable body as empty', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.reject(new Error('stream broke')),
    });
    const err = await rejectionOf(requestPlaybackJson('/api/x'));
    expect(err.message).toBe('Expected JSON response from server');
  });

  it('uses error, code and details from a JSON error body', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: 'No device', code: 'no_active_device', details: { tried: 2 } }, 404),
    );
    const err = await rejectionOf(requestPlaybackJson('/api/x'));
    expect(err).toMatchObject({
      message: 'No device',
      status: 404,
      code: 'no_active_device',
      details: { tried: 2 },
    });
  });

  it('falls back to "message" and uses the whole body as details', async () => {
    const body = { message: 'Bad seek position', error: '   ' };
    fetchMock.mockResolvedValue(jsonResponse(body, 422));
    const err = await rejectionOf(requestPlaybackJson('/api/x'));
    expect(err).toMatchObject({ message: 'Bad seek position', code: 'invalid_input', details: body });
  });

  it('ignores a blank code in the error body', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'Down', code: '  ' }, 503));
    const err = await rejectionOf(requestPlaybackJson('/api/x'));
    expect(err.code).toBe('offline');
  });

  it.each([
    [400, 'invalid_input'],
    [422, 'invalid_input'],
    [401, 'unauthenticated'],
    [403, 'unauthenticated'],
    [503, 'offline'],
    [404, 'command_failed'],
    [500, 'command_failed'],
  ])('maps HTTP %d without a body to %s', async (status, code) => {
    fetchMock.mockResolvedValue(new Response('', { status }));
    const err = await rejectionOf(requestPlaybackJson('/api/x'));
    expect(err).toMatchObject({
      status,
      code,
      message: `Request failed with HTTP ${status}`,
      details: undefined,
    });
  });

  it('uses a plain-text error body as the message', async () => {
    fetchMock.mockResolvedValue(new Response('  upstream timed out \n', { status: 502 }));
    const err = await rejectionOf(requestPlaybackJson('/api/x'));
    expect(err).toMatchObject({ status: 502, code: 'command_failed', message: 'upstream timed out' });
  });
});

describe('player command helpers', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function lastRequest(): { url: string; init: RequestInit } {
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    return { url, init };
  }

  it('reads state and devices with GET', async () => {
    await getPlayerState();
    expect(lastRequest()).toMatchObject({ url: '/api/player', init: { method: 'GET' } });
    await getPlayerDevices();
    expect(lastRequest()).toMatchObject({ url: '/api/player/devices', init: { method: 'GET' } });
  });

  it.each([
    ['play', () => play(), '/api/player/play'],
    ['pause', () => pause(), '/api/player/pause'],
    ['resume', () => resume(), '/api/player/resume'],
    ['togglePlayback', () => togglePlayback(), '/api/player/toggle'],
    ['skipNext', () => skipNext(), '/api/player/next'],
    ['skipPrevious', () => skipPrevious(), '/api/player/previous'],
  ])('%s POSTs an empty JSON object to %s', async (_name, call, path) => {
    await call();
    const { url, init } = lastRequest();
    expect(url).toBe(path);
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{}');
  });

  it.each([
    ['play', () => play({ context_uri: 'spotify:album:x', skip_to_index: 2 }), '/api/player/play', { context_uri: 'spotify:album:x', skip_to_index: 2 }],
    ['pause', () => pause({ device_id: 'd1' }), '/api/player/pause', { device_id: 'd1' }],
    ['seekTo', () => seekTo({ position_ms: 30_000 }), '/api/player/seek', { position_ms: 30_000 }],
    ['setVolume', () => setVolume({ volume_percent: 40 }), '/api/player/volume', { volume_percent: 40 }],
    ['setShuffle', () => setShuffle({ enabled: true }), '/api/player/shuffle', { enabled: true }],
    ['setRepeat', () => setRepeat({ mode: 'track' }), '/api/player/repeat', { mode: 'track' }],
    ['addToQueue', () => addToQueue({ track_uri: 'spotify:track:q' }), '/api/player/queue', { track_uri: 'spotify:track:q' }],
    ['transferPlayback', () => transferPlayback({ device_id: 'd2', play: true }), '/api/player/transfer', { device_id: 'd2', play: true }],
  ])('%s POSTs its payload to %s', async (_name, call, path, payload) => {
    await call();
    const { url, init } = lastRequest();
    expect(url).toBe(path);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(payload);
  });
});

describe('isPlayerSnapshot', () => {
  it('accepts a well-formed snapshot for every repeat mode', () => {
    for (const repeat_mode of ['off', 'context', 'track'] as const) {
      expect(isPlayerSnapshot(makeSnapshot({ repeat_mode }))).toBe(true);
    }
  });

  it.each([null, undefined, 'snapshot', 1, [], {}])('rejects %j', (value) => {
    expect(isPlayerSnapshot(value)).toBe(false);
  });

  it.each([
    ['connected', 'yes'],
    ['updated_at_ms', '1'],
    ['devices', {}],
    ['is_playing', 1],
    ['is_paused', null],
    ['is_buffering', undefined],
    ['position_ms', null],
    ['duration_ms', '200000'],
    ['shuffle', 'false'],
    ['repeat_mode', 'all'],
    ['queue_next', null],
    ['restrictions', null],
  ])('rejects a snapshot whose %s is %j', (key, bad) => {
    expect(isPlayerSnapshot({ ...makeSnapshot(), [key]: bad })).toBe(false);
  });
});

describe('computeInterpolatedPositionMs', () => {
  it('returns 0 without a snapshot', () => {
    expect(computeInterpolatedPositionMs(null, 5_000_000)).toBe(0);
  });

  it('does not advance while paused, buffering or stopped', () => {
    const later = 1_000_000 + 60_000;
    expect(computeInterpolatedPositionMs(makeSnapshot({ is_playing: false }), later)).toBe(10_000);
    expect(
      computeInterpolatedPositionMs(makeSnapshot({ is_playing: true, is_paused: true }), later),
    ).toBe(10_000);
    expect(
      computeInterpolatedPositionMs(makeSnapshot({ is_playing: true, is_buffering: true }), later),
    ).toBe(10_000);
  });

  it('advances from position_timestamp_ms while playing', () => {
    const snap = makeSnapshot({ is_playing: true, position_timestamp_ms: 1_000_000 });
    expect(computeInterpolatedPositionMs(snap, 1_000_000)).toBe(10_000);
    expect(computeInterpolatedPositionMs(snap, 1_002_500.6)).toBe(12_501);
  });

  it('falls back to updated_at_ms when there is no position timestamp', () => {
    const snap = makeSnapshot({
      is_playing: true,
      position_timestamp_ms: 0,
      updated_at_ms: 2_000_000,
    });
    expect(computeInterpolatedPositionMs(snap, 2_003_000)).toBe(13_000);
  });

  it('does not advance without any anchor timestamp', () => {
    const snap = makeSnapshot({ is_playing: true, position_timestamp_ms: 0, updated_at_ms: 0 });
    expect(computeInterpolatedPositionMs(snap, 9_999_999)).toBe(10_000);
  });

  it('never moves backwards when the anchor is in the future', () => {
    const snap = makeSnapshot({ is_playing: true, position_timestamp_ms: 1_000_000 });
    expect(computeInterpolatedPositionMs(snap, 900_000)).toBe(10_000);
  });

  it('scales elapsed time by playback speed', () => {
    const snap = makeSnapshot({ is_playing: true, playback_speed: 1.5 });
    expect(computeInterpolatedPositionMs(snap, 1_000_000 + 10_000)).toBe(25_000);
  });

  it.each([0, -1, Number.NaN])('treats playback speed %s as 1x', (playback_speed) => {
    const snap = makeSnapshot({ is_playing: true, playback_speed });
    expect(computeInterpolatedPositionMs(snap, 1_000_000 + 10_000)).toBe(20_000);
  });

  it('clamps to the snapshot duration', () => {
    const snap = makeSnapshot({ is_playing: true, duration_ms: 15_000 });
    expect(computeInterpolatedPositionMs(snap, 1_000_000 + 60_000)).toBe(15_000);
  });

  it('falls back to the track duration when the snapshot has none', () => {
    const snap = makeSnapshot({
      is_playing: true,
      duration_ms: 0,
      track: makeTrack({ duration_ms: 12_000 }),
    });
    expect(computeInterpolatedPositionMs(snap, 1_000_000 + 60_000)).toBe(12_000);
  });

  it('does not clamp when no duration is known', () => {
    const snap = makeSnapshot({ is_playing: true, duration_ms: 0, track: null });
    expect(computeInterpolatedPositionMs(snap, 1_000_000 + 60_000)).toBe(70_000);
  });

  it('sanitizes negative or non-finite positions to 0', () => {
    expect(computeInterpolatedPositionMs(makeSnapshot({ position_ms: -500 }), 0)).toBe(0);
    expect(computeInterpolatedPositionMs(makeSnapshot({ position_ms: Number.NaN }), 0)).toBe(0);
  });

  it('defaults nowMs to the current time', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000 + 4_000);
      expect(computeInterpolatedPositionMs(makeSnapshot({ is_playing: true }))).toBe(14_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('getNextRepeatMode', () => {
  it('cycles off -> context -> track -> off', () => {
    expect(getNextRepeatMode('off')).toBe('context');
    expect(getNextRepeatMode('context')).toBe('track');
    expect(getNextRepeatMode('track')).toBe('off');
  });
});
