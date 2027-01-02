import { act } from 'react';
import { vi } from 'vitest';
import type { PlayerSnapshot } from '@/types/player';

const NOTHING_ON: PlayerSnapshot = {
  connected: true,
  is_playing: false,
  is_paused: false,
  is_buffering: false,
  position_ms: 0,
  duration_ms: 200_000,
  playback_speed: 1,
  position_timestamp_ms: 0,
  shuffle: false,
  repeat_mode: 'off',
  active_device_id: null,
  devices: [],
  track: null,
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
  updated_at_ms: 1,
};

export interface Playing {
  song?: string | null;
  from?: string | null;
  isPaused?: boolean;
}

/** What the player says, for tests: a song, or nothing at all. */
function snapshotOf({ song = null, from = null, isPaused = false }: Playing, at: number): PlayerSnapshot {
  return {
    ...NOTHING_ON,
    is_playing: song !== null,
    is_paused: isPaused,
    updated_at_ms: at,
    track: song
      ? {
          uri: song,
          name: song,
          artists: [],
          all_artists: '',
          album: null,
          cover_url: null,
          duration_ms: 200_000,
          item_type: 'track',
          spotify_url: null,
        }
      : null,
    context: from ? { uri: from, name: from, context_type: 'playlist', image_url: null } : null,
  } as PlayerSnapshot;
}

/** Stands in for the stream of the real `PlayerProvider`. Put it in place before rendering. */
export function stubPlayerStream(): (now: Playing) => Promise<void> {
  type Handler = (event: MessageEvent<string>) => void;
  const handlers = new Set<Handler>();
  let at = 1;
  vi.stubGlobal(
    'EventSource',
    class {
      static CLOSED = 2;
      readyState = 1;
      addEventListener(type: string, handler: Handler) {
        if (type === 'player') handlers.add(handler);
      }
      close() {}
    },
  );
  return (now) =>
    act(async () => {
      at += 1;
      const data = JSON.stringify(snapshotOf(now, at));
      for (const handler of handlers) handler(new MessageEvent('player', { data }));
    });
}
