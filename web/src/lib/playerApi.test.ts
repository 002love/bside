import { describe, expect, it, vi } from 'vitest';
import { testSong } from '@/components/library/testSongs';
import { clearSongOrders, finishOrder, putOrder, unsavedOrder } from '@/lib/songOrders';
import type { PlayerSnapshot } from '@/types/player';
import {
  computeInterpolatedPositionMs,
  expectedEndMs,
  play,
  requestPlaybackJson,
} from './playerApi';

describe('requestPlaybackJson', () => {
  const respond = (body: string, status: number) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));

  it('returns the parsed body', async () => {
    respond('{"ok":true}', 200);
    await expect(requestPlaybackJson('/api/x')).resolves.toEqual({ ok: true });
  });

  it("passes on the server's error message and code", async () => {
    respond('{"error":"No device","code":"no_active_device"}', 404);
    await expect(requestPlaybackJson('/api/x')).rejects.toMatchObject({
      message: 'No device',
      status: 404,
      code: 'no_active_device',
    });
  });

  it('fails cleanly when a proxy answers with something other than JSON', async () => {
    respond('upstream timed out', 502);
    await expect(requestPlaybackJson('/api/x')).rejects.toMatchObject({
      message: 'upstream timed out',
      code: 'command_failed',
    });
    respond('<html>login</html>', 200);
    await expect(requestPlaybackJson('/api/x')).rejects.toMatchObject({ code: 'unknown' });
  });

  it('reports an unreachable server as a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(requestPlaybackJson('/api/x')).rejects.toMatchObject({ code: 'network_error' });
  });
});

describe('play', () => {
  it('ignores a late reply to a save after a change of account', () => {
    const uri = 'spotify:playlist:p';
    const songs = [testSong('a')];
    const pending = { state: 'saving', songs } as const;
    putOrder(uri, pending);
    clearSongOrders();
    expect(finishOrder(uri, pending, { state: 'new', songs })).toBe(false);
    expect(unsavedOrder(uri)).toBeNull();
  });

  it('says the order that a playlist is shown in, wherever it is started', async () => {
    const uri = 'spotify:playlist:p';
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response('{"ok":true}');
    });
    const songs = ['b', 'gone', 'a'].map((id) => testSong(id, { playable: id !== 'gone' }));
    putOrder(uri, { state: 'new', songs });
    await play({ context_uri: uri });
    await play({ context_uri: 'spotify:playlist:other' });
    await play({ track_uri: 'spotify:track:a' });
    putOrder(uri, { state: 'saved', before: ['a', 'b'], after: ['b', 'a'] });
    await play({ context_uri: uri });
    clearSongOrders();
    expect(sent).toEqual([
      { context_uri: uri, order: ['spotify:track:b', 'spotify:track:a'] },
      { context_uri: 'spotify:playlist:other' },
      { track_uri: 'spotify:track:a' },
      { context_uri: uri },
    ]);
  });
});

describe('computeInterpolatedPositionMs', () => {
  const T0 = 1_000_000;
  const playing = {
    is_playing: true,
    is_paused: false,
    is_buffering: false,
    playback_speed: 1,
    position_ms: 10_000,
    position_timestamp_ms: T0,
    updated_at_ms: T0,
    duration_ms: 200_000,
    track: null,
  } as unknown as PlayerSnapshot;

  it('advances with the clock and the playback speed, up to the end of the track', () => {
    expect(computeInterpolatedPositionMs(playing, T0 + 2_500)).toBe(12_500);
    expect(computeInterpolatedPositionMs({ ...playing, playback_speed: 1.5 }, T0 + 10_000)).toBe(
      25_000,
    );
    expect(computeInterpolatedPositionMs(playing, T0 + 600_000)).toBe(200_000);
  });

  it('stands still while paused, buffering or stopped', () => {
    for (const state of [{ is_playing: false }, { is_paused: true }, { is_buffering: true }]) {
      expect(computeInterpolatedPositionMs({ ...playing, ...state }, T0 + 60_000)).toBe(10_000);
    }
  });

  it('does not jump when the server clock is ahead or sends no timestamp', () => {
    expect(computeInterpolatedPositionMs(playing, T0 - 100_000)).toBe(10_000);
    const noAnchor = { ...playing, position_timestamp_ms: 0, updated_at_ms: 0 };
    expect(computeInterpolatedPositionMs(noAnchor, T0)).toBe(10_000);
  });
});

describe('expectedEndMs', () => {
  const song = { duration_ms: 200_000, track: { duration_ms: 201_000 } } as PlayerSnapshot;

  it('is the full length without a crossfade', () => {
    expect(expectedEndMs(song, 10_000)).toBe(200_000);
    expect(expectedEndMs({ ...song, plays_until_ms: null }, 10_000)).toBe(200_000);
    expect(expectedEndMs({ ...song, duration_ms: 0 }, 10_000)).toBe(201_000);
    expect(expectedEndMs(null, 0)).toBe(0);
  });

  it('is where the next song comes in, until this one plays on past it', () => {
    const fading = { ...song, plays_until_ms: 195_000 };
    expect(expectedEndMs(fading, 10_000)).toBe(195_000);
    expect(expectedEndMs(fading, 196_900)).toBe(195_000);
    expect(expectedEndMs(fading, 197_100)).toBe(200_000);
  });
});
