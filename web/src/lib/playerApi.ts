import { wordsOf } from '@/lib/noAnswer';
import { noteOrderStart, orderStart, unsavedOrder } from '@/lib/songOrders';
import type {
  DeviceCommandPayload,
  MoveInQueuePayload,
  PlayCommandPayload,
  PlayerCommandResponse,
  PlayerDevicesResponse,
  PlayerSnapshot,
  QueueAllResponse,
  QueueCommandPayload,
  RemoveFromQueuePayload,
  RepeatCommandPayload,
  RepeatMode,
  SeekCommandPayload,
  ShuffleCommandPayload,
  ShuffleMode,
  TrackLyrics,
  TrackMood,
  TransferCommandPayload,
  VolumeCommandPayload,
} from '@/types/player';

export const PLAYER_STREAM_URL = '/api/player/stream';

export interface PlaybackApiErrorInit {
  status: number;
  code: string;
  details?: unknown;
}

export class PlaybackApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  /** Only the last untargeted Play that had nowhere to go. Never persisted. */
  playRequest?: PlayCommandPayload;

  constructor(message: string, init: PlaybackApiErrorInit) {
    super(message);
    this.name = 'PlaybackApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function defaultErrorCodeForStatus(status: number): string {
  if (status === 400 || status === 422) return 'invalid_input';
  if (status === 401 || status === 403) return 'unauthenticated';
  if (status === 503) return 'offline';
  if (status === 0) return 'network_error';
  return 'command_failed';
}

export function toPlaybackApiError(err: unknown): PlaybackApiError {
  if (err instanceof PlaybackApiError) {
    return err;
  }
  if (err instanceof Error) {
    return new PlaybackApiError(wordsOf(err, 'Network request failed'), {
      status: 0,
      code: 'network_error',
      details: err,
    });
  }
  return new PlaybackApiError('Unexpected playback error', {
    status: 0,
    code: 'unknown',
    details: err,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export async function requestPlaybackJson<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    });
  } catch (err) {
    throw toPlaybackApiError(err);
  }

  const rawText = await response.text().catch(() => '');
  let parsed: unknown = undefined;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = undefined;
    }
  }

  if (!response.ok) {
    let code = defaultErrorCodeForStatus(response.status);
    let message = `Request failed with HTTP ${response.status}`;
    let details: unknown = undefined;

    if (isRecord(parsed)) {
      if (typeof parsed.code === 'string' && parsed.code.trim()) {
        code = parsed.code;
      }
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        message = parsed.error;
      } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
        message = parsed.message;
      }
      details = 'details' in parsed ? parsed.details : parsed;
    } else if (rawText.trim()) {
      message = rawText.trim();
    }

    throw new PlaybackApiError(message, {
      status: response.status,
      code,
      details,
    });
  }

  if (parsed === undefined) {
    throw new PlaybackApiError('Expected JSON response from server', {
      status: response.status,
      code: 'unknown',
      details: rawText,
    });
  }

  return parsed as T;
}

function postJson<T>(url: string, body?: unknown): Promise<T> {
  return requestPlaybackJson<T>(url, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  });
}

export function isPlayerSnapshot(value: unknown): value is PlayerSnapshot {
  if (!isRecord(value)) return false;
  return (
    typeof value.connected === 'boolean' &&
    typeof value.updated_at_ms === 'number' &&
    Array.isArray(value.devices) &&
    typeof value.is_playing === 'boolean' &&
    typeof value.is_paused === 'boolean' &&
    typeof value.is_buffering === 'boolean' &&
    typeof value.position_ms === 'number' &&
    typeof value.duration_ms === 'number' &&
    typeof value.shuffle === 'boolean' &&
    (value.repeat_mode === 'off' ||
      value.repeat_mode === 'context' ||
      value.repeat_mode === 'track') &&
    Array.isArray(value.queue_next) &&
    isRecord(value.restrictions)
  );
}

/** How far a song may play past the expected change: news of the next one takes a moment. */
const NEWS_MS = 2_000;

/** Where the song ends for the listener: where the next one is expected to come in, else its full length. */
export function expectedEndMs(snapshot: PlayerSnapshot | null, positionMs: number): number {
  if (!snapshot) return 0;
  const playsUntilMs = snapshot.plays_until_ms;
  if (playsUntilMs != null && positionMs <= playsUntilMs + NEWS_MS) return playsUntilMs;
  return snapshot.duration_ms > 0 ? snapshot.duration_ms : snapshot.track?.duration_ms ?? 0;
}

export function computeInterpolatedPositionMs(
  snapshot: PlayerSnapshot | null,
  nowMs: number = Date.now(),
): number {
  if (!snapshot) return 0;

  const base = Number.isFinite(snapshot.position_ms)
    ? Math.max(0, snapshot.position_ms)
    : 0;
  const maxDuration =
    Number.isFinite(snapshot.duration_ms) && snapshot.duration_ms > 0
      ? snapshot.duration_ms
      : snapshot.track &&
          Number.isFinite(snapshot.track.duration_ms) &&
          snapshot.track.duration_ms > 0
        ? snapshot.track.duration_ms
        : 0;

  let estimated = base;
  if (snapshot.is_playing && !snapshot.is_paused && !snapshot.is_buffering) {
    const anchor =
      snapshot.position_timestamp_ms > 0
        ? snapshot.position_timestamp_ms
        : snapshot.updated_at_ms;
    const speed =
      Number.isFinite(snapshot.playback_speed) && snapshot.playback_speed > 0
        ? snapshot.playback_speed
        : 1;
    if (anchor > 0) {
      const elapsed = Math.max(0, nowMs - anchor);
      estimated = base + elapsed * speed;
    }
  }

  const rounded = Math.max(0, Math.round(estimated));
  return maxDuration > 0 ? Math.min(rounded, maxDuration) : rounded;
}

export function getShuffleMode(snapshot: PlayerSnapshot | null): ShuffleMode {
  if (!snapshot?.shuffle) return 'off';
  return snapshot.smart_shuffle ? 'smart' : 'on';
}

export function getNextShuffleMode(current: ShuffleMode, hasSmartShuffle: boolean): ShuffleMode {
  switch (current) {
    case 'off':
      return 'on';
    case 'on':
      return hasSmartShuffle ? 'smart' : 'off';
    case 'smart':
      return 'off';
  }
}

export function getNextRepeatMode(current: RepeatMode): RepeatMode {
  switch (current) {
    case 'off':
      return 'context';
    case 'context':
      return 'track';
    case 'track':
      return 'off';
  }
}

export function getPlayerState(): Promise<PlayerSnapshot> {
  return requestPlaybackJson<PlayerSnapshot>('/api/player', {
    method: 'GET',
  });
}

export function getPlayerDevices(): Promise<PlayerDevicesResponse> {
  return requestPlaybackJson<PlayerDevicesResponse>('/api/player/devices', {
    method: 'GET',
  });
}

export function play(
  payload?: PlayCommandPayload,
): Promise<PlayerCommandResponse> {
  if (payload?.queue_item) return postJson<PlayerCommandResponse>('/api/player/play', payload);
  // A playlist plays in the order it is shown in, wherever somebody starts it.
  const order = payload?.context_uri ? unsavedOrder(payload.context_uri) : null;
  const request = postJson<PlayerCommandResponse>(
    '/api/player/play',
    order ? { ...payload, order } : payload,
  );
  noteOrderStart(order && payload?.context_uri ? payload.context_uri : null, request);
  return request;
}

/**
 * Lets a playlist that is on go on in this order, or in its own. The song that plays stays. Shuffle
 * goes off for it, unless only the songs changed.
 */
export async function playInOrder(
  contextUri: string,
  songs: readonly string[] | null,
  { keepsShuffle = false } = {},
): Promise<void> {
  if (!songs) {
    const start = orderStart(contextUri);
    if (start) {
      await start;
      // Another play, sign-out or a new preview has since superseded this Undo.
      if (orderStart(contextUri) !== start || unsavedOrder(contextUri)) return;
    }
  }
  const request = postJson('/api/player/order', {
    context_uri: contextUri,
    songs,
    keeps_shuffle: keepsShuffle,
  });
  if (songs) noteOrderStart(contextUri, request);
  await request;
}

export function pause(
  payload?: DeviceCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/pause', payload);
}

export function resume(
  payload?: DeviceCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/resume', payload);
}

export function togglePlayback(
  payload?: DeviceCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/toggle', payload);
}

export function skipNext(
  payload?: DeviceCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/next', payload);
}

export function skipPrevious(
  payload?: DeviceCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/previous', payload);
}

export function seekTo(
  payload: SeekCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/seek', payload);
}

export function setVolume(
  payload: VolumeCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/volume', payload);
}

export function setShuffle(
  payload: ShuffleCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/shuffle', payload);
}

export function setRepeat(
  payload: RepeatCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/repeat', payload);
}

export function addToQueue(
  payload: QueueCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/queue', payload);
}

/** Puts all songs of an album, a playlist or Liked Songs into the queue. */
export function queueAll(uri: string): Promise<QueueAllResponse> {
  return postJson<QueueAllResponse>('/api/player/queue/all', { uri });
}

export function removeFromQueue(
  payload: RemoveFromQueuePayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/queue/remove', payload);
}

export function clearQueue(): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/queue/clear');
}

export function moveInQueue(
  payload: MoveInQueuePayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/queue/move', payload);
}

export function transferPlayback(
  payload: TransferCommandPayload,
): Promise<PlayerCommandResponse> {
  return postJson<PlayerCommandResponse>('/api/player/transfer', payload);
}

export interface TrackLyricsParams {
  trackUri: string;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  durationMs?: number;
  refresh?: boolean;
}

export function getTrackLyrics(
  params: TrackLyricsParams,
  signal?: AbortSignal,
): Promise<TrackLyrics> {
  const query = new URLSearchParams();
  query.set('track_uri', params.trackUri);
  if (params.trackName) query.set('track_name', params.trackName);
  if (params.artistName) query.set('artist_name', params.artistName);
  if (params.albumName) query.set('album_name', params.albumName);
  if (params.durationMs && params.durationMs > 0) {
    query.set('duration_ms', String(Math.round(params.durationMs)));
  }
  if (params.refresh) query.set('refresh', 'true');
  return requestPlaybackJson<TrackLyrics>(`/api/player/lyrics?${query.toString()}`, {
    method: 'GET',
    signal,
  });
}

export async function getTrackMood(trackUri: string): Promise<TrackMood> {
  // Browsers keep an answer for a day. The number changes along with what is in it.
  const query = new URLSearchParams({ track_uri: trackUri, v: '2' });
  const mood = await requestPlaybackJson<Partial<TrackMood> & Pick<TrackMood, 'track_uri'>>(
    `/api/player/mood?${query.toString()}`,
    { method: 'GET' },
  );
  // A server that was not updated yet knows less.
  return {
    kind: 'warm',
    beats_ms: [],
    kicks: [],
    snares: [],
    notes: [],
    chords: [],
    energy_step_ms: 1_000,
    energy: [],
    wall: [],
    drops: [],
    ...mood,
  };
}
