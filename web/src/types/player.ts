import type { StreamInfo } from '@/lib/soloistApi';

export type RepeatMode = 'off' | 'context' | 'track';

export type PlayerErrorCode =
  | 'no_active_device'
  | 'unauthenticated'
  | 'offline'
  | 'invalid_input'
  | 'command_failed'
  | 'network_error'
  | 'unknown';

export interface PlayerNamedUri {
  uri: string;
  name: string;
}

export interface PlayerDevice {
  id: string;
  name: string;
  device_type: string;
  is_active: boolean;
  is_private_session: boolean;
  is_restricted: boolean;
  is_offline: boolean;
  volume_percent: number;
  volume_raw: number;
  supports_volume: boolean;
  volume_steps: number;
}

export interface PlayerTrack {
  uri: string;
  name: string;
  artists: PlayerNamedUri[];
  all_artists: string;
  album: PlayerNamedUri | null;
  cover_url: string | null;
  duration_ms: number;
  item_type: 'track' | 'episode' | string;
  spotify_url: string;
}

export interface PlayerContext {
  uri: string;
  name: string | null;
  context_type: string;
  image_url: string | null;
}

export interface PlayerQueueItem {
  uri: string;
  name: string;
  artist_name: string;
  album_name: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  item_type: string;
  /** With their addresses, if the player knows them. */
  artists?: PlayerNamedUri[];
  album_uri?: string;
  /** Per occurrence. Older servers only sent the length of the manual prefix. */
  is_queued?: boolean;
  context_uid?: string;
  /** Only songs explicitly added to the queue can be removed by id. */
  queue_id?: string;
  /** Position in the current Smart reorder preview, excluding manually queued songs. */
  order_index?: number;
  /** Smart Shuffle put it there. */
  is_pick?: boolean;
}

export interface PlayerRestrictions {
  can_pause: boolean;
  can_resume: boolean;
  can_seek: boolean;
  can_skip_next: boolean;
  can_skip_prev: boolean;
  can_toggle_shuffle: boolean;
  can_toggle_repeat_context: boolean;
  can_toggle_repeat_track: boolean;
  can_add_to_queue: boolean;
  can_transfer: boolean;
  /** The DJ can switch to a different vibe right now (`jump` signal). */
  can_dj_jump?: boolean;
  /** There is a Smart Shuffle for what plays. */
  can_smart_shuffle?: boolean;
}

export interface PlayerSnapshot {
  connected: boolean;
  updated_at_ms: number;
  active_device_id: string | null;
  devices: PlayerDevice[];
  is_playing: boolean;
  is_paused: boolean;
  is_buffering: boolean;
  playback_speed: number;
  position_ms: number;
  position_timestamp_ms: number;
  duration_ms: number;
  /** Where Spotify goes on to the next song, if that is expected before the end. */
  plays_until_ms?: number | null;
  shuffle: boolean;
  /** Only while `shuffle` is on. */
  smart_shuffle?: boolean;
  repeat_mode: RepeatMode;
  track: PlayerTrack | null;
  context: PlayerContext | null;
  queue_next: PlayerQueueItem[];
  /** Total number of manually added songs, wherever they play. */
  queued?: number;
  restrictions: PlayerRestrictions;
  /** Measured audio stream when playing through the built-in Soloist player. */
  audio_quality?: StreamInfo | null;
}

export interface PlayerDevicesResponse {
  active_device_id: string | null;
  devices: PlayerDevice[];
}

export interface PlayCommandPayload {
  queue_item?: { index: number; uri: string; uid?: string };
  track_uri?: string;
  context_uri?: string;
  position_ms?: number;
  skip_to_uri?: string;
  skip_to_index?: number;
  initially_paused?: boolean;
  device_id?: string;
}

export interface DeviceCommandPayload {
  device_id?: string;
}

export interface SeekCommandPayload {
  position_ms: number;
  device_id?: string;
}

export interface VolumeCommandPayload {
  volume_percent: number;
  device_id?: string;
}

/** `smart`: Spotify puts songs of its own between those of the playlist. */
export type ShuffleMode = 'off' | 'on' | 'smart';

export interface ShuffleCommandPayload {
  enabled: boolean;
  /** Smart Shuffle. */
  smart?: boolean;
  device_id?: string;
}

export interface RepeatCommandPayload {
  mode: RepeatMode;
  device_id?: string;
}

export interface QueueCommandPayload {
  track_uri: string;
  device_id?: string;
}

export interface RemoveFromQueuePayload {
  queue_id: string;
  track_uri: string;
}

export interface MoveInQueuePayload {
  queue_id?: string | null;
  track_uri: string;
  /** Index in `queue_next` when moving upcoming songs across sections. */
  from_index?: number;
  /** The queued song it should come before, or omitted/null to put it at the end. */
  before_queue_id?: string | null;
  before_track_uri?: string | null;
  /** Target gap index in `queue_next` (0..=queue_next.length) before removal. */
  to_index?: number;
}

export interface TransferCommandPayload {
  device_id: string;
  play?: boolean;
}

export interface PlayerCommandResponse {
  ok: boolean;
  device_id: string;
  player: PlayerSnapshot;
  action?: 'paused' | 'resumed';
  position_ms?: number;
  volume_percent?: number;
  enabled?: boolean;
  mode?: RepeatMode;
  track_uri?: string;
}

/** The answer to a whole album or playlist that goes into the queue. */
export interface QueueAllResponse {
  ok: boolean;
  player: PlayerSnapshot;
  added: number;
  /** How many songs it has. The queue only takes the first hundred. */
  total: number;
}

export type LyricsSyncType = 'synced' | 'unsynced' | 'instrumental' | 'none';
export type LyricsSource = 'spotify' | 'lrclib' | 'demo';

export interface LyricSyllable {
  start_time_ms: number;
  end_time_ms?: number;
  text: string;
}

export interface LyricLine {
  start_time_ms: number | null;
  /** When the singing stops, if the source says so. */
  end_time_ms?: number;
  text: string;
  /** Only a few songs have these. Their texts add up to `text`. */
  syllables?: LyricSyllable[];
}

export interface TrackLyrics {
  track_uri: string;
  sync_type: LyricsSyncType;
  lines: LyricLine[];
  source?: LyricsSource;
  provider?: string;
  language?: string;
  is_rtl?: boolean;
  cached: boolean;
}

/** What kind of song it is, for how the page moves with it. */
export type MoodKind = 'dance' | 'hard' | 'rap' | 'soft' | 'warm';

export interface SongDrop {
  at_ms: number;
  /** Since when the song has been building up to it. The same moment if it comes out of nowhere. */
  quiet_from_ms: number;
  /** From 0 to 100. Below about 45 the song only opens up, as with many a chorus. */
  power: number;
}

/**
 * What happens in a song. Everything is empty if Spotify does not know. Times are in milliseconds,
 * everything else goes from 0 to 100.
 */
export interface TrackMood {
  track_uri: string;
  kind: MoodKind;
  /** Empty if there is no steady beat. */
  beats_ms: number[];
  /** When a drum is hit, and how hard: the low one, and the one that cracks. */
  kicks: [at: number, power: number][];
  snares: [at: number, power: number][];
  /** When a note stands out, which one from 0 for C to 11 for B, and how much. */
  notes: [at: number, name: number, power: number][];
  /** When the harmony changes, and to which of the song's own four, from 0. */
  chords: [at: number, chord: number][];
  energy_step_ms: number;
  /** Compared with the loud parts of the same song. */
  energy: number[];
  /** How much of a wall of sound it is, in the same steps. Empty if it never is one. */
  wall: number[];
  drops: SongDrop[];
}
