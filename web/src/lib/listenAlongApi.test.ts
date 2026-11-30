import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListenAlongState, ListenAlongTarget } from '@/types/listenAlong';
import {
  computeEstimatedHostPositionMs,
  getListenAlongState,
  isListenAlongState,
  normalizeSpotifyUserId,
  resyncListenAlong,
  startListenAlong,
  stopListenAlong,
  updateListenAlongSettings,
} from './listenAlongApi';

function makeState(overrides: Partial<ListenAlongState> = {}): ListenAlongState {
  return {
    active: false,
    status: 'idle',
    target: null,
    settings: {
      device_id: null,
      sync_pause: true,
      auto_resync: true,
      drift_threshold_ms: 5000,
      latency_offset_ms: 500,
      auto_stop_on_manual_change: false,
    },
    resolved_device_id: null,
    started_at_ms: null,
    last_synced_at_ms: null,
    last_synced_track_uri: null,
    last_synced_position_ms: null,
    sync_count: 0,
    drift_ms: null,
    diverged: false,
    last_error: null,
    last_error_code: null,
    updated_at_ms: 1_700_000_000_000,
    ...overrides,
  };
}

function makeTarget(overrides: Partial<ListenAlongTarget> = {}): ListenAlongTarget {
  return {
    user_uri: 'spotify:user:host',
    user_name: 'Host',
    user_image_url: null,
    playing: true,
    timestamp_ms: 1_000_000,
    track_uri: 'spotify:track:abc',
    track_name: 'Song',
    all_artists: 'Artist',
    album_name: null,
    cover_url: null,
    duration_ms: 200_000,
    context_uri: null,
    context_name: null,
    context_type: null,
    context_is_private: false,
    spotify_url: null,
    ...overrides,
  };
}

describe('isListenAlongState', () => {
  it('accepts a well-formed state for every known status', () => {
    for (const status of [
      'idle',
      'connecting',
      'waiting',
      'syncing',
      'synced',
      'host_paused',
      'diverged',
      'error',
    ] as const) {
      expect(isListenAlongState(makeState({ status })), status).toBe(true);
    }
  });

  it.each([null, undefined, 42, 'state', [], {}])('rejects %j', (value) => {
    expect(isListenAlongState(value)).toBe(false);
  });

  it('rejects unknown statuses', () => {
    expect(isListenAlongState({ ...makeState(), status: 'paused' })).toBe(false);
  });

  it.each([
    ['active', 'yes'],
    ['status', 1],
    ['settings', null],
    ['settings', 'defaults'],
    ['sync_count', '0'],
    ['diverged', 0],
    ['updated_at_ms', null],
  ])('rejects a state whose %s is %j', (key, bad) => {
    expect(isListenAlongState({ ...makeState(), [key]: bad })).toBe(false);
  });

  it.each(['active', 'status', 'settings', 'sync_count', 'diverged', 'updated_at_ms'])(
    'rejects a state missing %s',
    (key) => {
      const state: Record<string, unknown> = { ...makeState() };
      delete state[key];
      expect(isListenAlongState(state)).toBe(false);
    },
  );
});

describe('normalizeSpotifyUserId', () => {
  it.each([
    ['', ''],
    ['   ', ''],
    ['Bob', 'bob'],
    ['  Bob  ', 'bob'],
    ['spotify:user:Alice', 'alice'],
    ['SPOTIFY:USER:alice', 'alice'],
    ['spotify:user:', ''],
    ['https://open.spotify.com/user/Alice', 'alice'],
    ['http://open.spotify.com/user/alice', 'alice'],
    ['https://open.spotify.com/user/alice?si=abc123', 'alice'],
    ['https://open.spotify.com/user/alice#top', 'alice'],
    ['https://open.spotify.com/user/alice/playlists', 'alice'],
    ['https://open.spotify.com/intl-de/user/alice', 'alice'],
    ['https://open.spotify.com/user/j%C3%B6rg', 'jörg'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(normalizeSpotifyUserId(input)).toBe(expected);
  });

  it('makes the URI, link and bare id forms of a user compare equal', () => {
    const forms = [
      'spotify:user:Some.User',
      'https://open.spotify.com/user/some.user?si=1',
      ' some.user ',
    ];
    expect(new Set(forms.map(normalizeSpotifyUserId))).toEqual(new Set(['some.user']));
  });

  it('leaves non-user links as lowercased input', () => {
    expect(normalizeSpotifyUserId('https://open.spotify.com/playlist/ABC')).toBe(
      'https://open.spotify.com/playlist/abc',
    );
  });
});

describe('computeEstimatedHostPositionMs', () => {
  it('returns null when there is nothing playing to follow', () => {
    expect(computeEstimatedHostPositionMs(null, 2_000_000)).toBeNull();
    expect(computeEstimatedHostPositionMs(makeTarget({ playing: false }), 2_000_000)).toBeNull();
    expect(computeEstimatedHostPositionMs(makeTarget({ track_uri: null }), 2_000_000)).toBeNull();
    expect(computeEstimatedHostPositionMs(makeTarget({ track_uri: '' }), 2_000_000)).toBeNull();
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'returns null for an invalid timestamp %s',
    (timestamp_ms) => {
      expect(computeEstimatedHostPositionMs(makeTarget({ timestamp_ms }), 2_000_000)).toBeNull();
    },
  );

  it('returns the rounded time elapsed since the host timestamp', () => {
    const target = makeTarget({ timestamp_ms: 1_000_000 });
    expect(computeEstimatedHostPositionMs(target, 1_000_000)).toBe(0);
    expect(computeEstimatedHostPositionMs(target, 1_012_345.4)).toBe(12_345);
    expect(computeEstimatedHostPositionMs(target, 1_012_345.6)).toBe(12_346);
  });

  it('never goes negative when the local clock is behind the host', () => {
    expect(computeEstimatedHostPositionMs(makeTarget({ timestamp_ms: 1_000_000 }), 990_000)).toBe(0);
  });

  it('clamps to the track duration', () => {
    const target = makeTarget({ timestamp_ms: 1_000_000, duration_ms: 180_000 });
    expect(computeEstimatedHostPositionMs(target, 1_000_000 + 179_999)).toBe(179_999);
    expect(computeEstimatedHostPositionMs(target, 1_000_000 + 500_000)).toBe(180_000);
  });

  it.each([null, 0, -5, Number.NaN])('does not clamp when duration is %s', (duration_ms) => {
    const target = makeTarget({ timestamp_ms: 1_000_000, duration_ms });
    expect(computeEstimatedHostPositionMs(target, 1_000_000 + 500_000)).toBe(500_000);
  });

  it('defaults nowMs to the current time', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000 + 42_000);
      expect(computeEstimatedHostPositionMs(makeTarget({ timestamp_ms: 1_000_000 }))).toBe(42_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('listen-along HTTP commands', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const state = makeState({ active: true, status: 'synced' });

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify(state), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function lastRequest(): { url: string; init: RequestInit } {
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    return { url, init };
  }

  it('fetches the current state with GET and no body', async () => {
    await expect(getListenAlongState()).resolves.toEqual(state);
    const { url, init } = lastRequest();
    expect(url).toBe('/api/listen-along');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  it('starts a session with the given payload', async () => {
    const payload = { user_uri: 'spotify:user:bob', latency_offset_ms: 250 };
    await expect(startListenAlong(payload)).resolves.toEqual(state);
    const { url, init } = lastRequest();
    expect(url).toBe('/api/listen-along/start');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(payload);
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
  });

  it('stops with an empty JSON body by default and forwards options', async () => {
    await stopListenAlong();
    expect(lastRequest().url).toBe('/api/listen-along/stop');
    expect(lastRequest().init.method).toBe('POST');
    expect(lastRequest().init.body).toBe('{}');

    await stopListenAlong({ pause_playback: true });
    expect(JSON.parse(lastRequest().init.body as string)).toEqual({ pause_playback: true });
  });

  it('resyncs with an empty JSON body by default and forwards the device', async () => {
    await resyncListenAlong();
    expect(lastRequest().url).toBe('/api/listen-along/resync');
    expect(lastRequest().init.method).toBe('POST');
    expect(lastRequest().init.body).toBe('{}');

    await resyncListenAlong({ device_id: 'dev-1' });
    expect(JSON.parse(lastRequest().init.body as string)).toEqual({ device_id: 'dev-1' });
  });

  it('PATCHes settings updates', async () => {
    await updateListenAlongSettings({ drift_threshold_ms: 8000 });
    const { url, init } = lastRequest();
    expect(url).toBe('/api/listen-along/settings');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ drift_threshold_ms: 8000 });
  });

  it('rejects with a typed error when the server refuses', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Cannot follow yourself', code: 'self_target' }), {
        status: 400,
      }),
    );
    await expect(startListenAlong({ user_uri: 'spotify:user:me' })).rejects.toMatchObject({
      name: 'PlaybackApiError',
      status: 400,
      code: 'self_target',
      message: 'Cannot follow yourself',
    });
  });
});
