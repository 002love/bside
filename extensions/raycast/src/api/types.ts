export type RepeatMode = "off" | "context" | "track";

export interface NamedUri {
  uri: string;
  name: string;
}

export interface PlayerDevice {
  id: string;
  name: string;
  device_type: string;
  is_active: boolean;
  is_private_session: boolean;
  is_social_connect?: boolean;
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
  artists: NamedUri[];
  all_artists: string;
  album: NamedUri | null;
  cover_url: string | null;
  duration_ms: number;
  item_type: string;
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
  artists?: NamedUri[];
  album_name: string | null;
  album_uri?: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  item_type: string;
  is_queued?: boolean;
  queue_id?: string | null;
}

export interface PlayerRestrictions {
  can_pause: boolean;
  can_resume: boolean;
  can_seek: boolean;
  can_skip_next: boolean;
  can_skip_prev: boolean;
  can_toggle_shuffle: boolean;
  can_smart_shuffle?: boolean;
  can_toggle_repeat_context: boolean;
  can_toggle_repeat_track: boolean;
  can_add_to_queue: boolean;
  can_transfer: boolean;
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
  shuffle: boolean;
  smart_shuffle?: boolean;
  repeat_mode: RepeatMode;
  track: PlayerTrack | null;
  context: PlayerContext | null;
  queue_next: PlayerQueueItem[];
  queued: number;
  restrictions: PlayerRestrictions;
}

export interface PlayerDevicesResponse {
  active_device_id: string | null;
  devices: PlayerDevice[];
}

export interface PlayerCommandResponse {
  ok: boolean;
  device_id: string;
  player: PlayerSnapshot;
  action?: string;
  position_ms?: number;
  volume_percent?: number;
  enabled?: boolean;
  mode?: RepeatMode;
  track_uri?: string;
}

export interface PlayRequest {
  track_uri?: string;
  context_uri?: string;
  position_ms?: number;
  skip_to_uri?: string;
  skip_to_index?: number;
  initially_paused?: boolean;
  device_id?: string;
}

export interface Song {
  uri: string;
  name: string;
  artists: NamedUri[];
  album: NamedUri | null;
  cover_url: string | null;
  duration_ms: number;
  explicit: boolean;
  playable: boolean;
  is_saved: boolean;
}

export interface ArtistCard {
  uri: string;
  name: string;
  image_url: string | null;
}

export interface AlbumCard {
  uri: string;
  name: string;
  kind: "album" | "single" | "ep" | "compilation";
  artists: NamedUri[];
  cover_url: string | null;
  year: number | null;
}

export interface PlaylistCard {
  uri: string;
  name: string;
  image_url: string | null;
  owner: NamedUri | null;
  total_songs: number | null;
  is_own: boolean;
  can_edit: boolean;
}

export interface Page<T> {
  items: T[];
  offset: number;
  total: number;
}

export type SearchKind = "all" | "songs" | "artists" | "albums" | "playlists";

export type SearchHit =
  | ({ type: "song" } & Song)
  | ({ type: "artist" } & ArtistCard)
  | ({ type: "album" } & AlbumCard)
  | ({ type: "playlist" } & PlaylistCard);

export interface SearchResults {
  top: SearchHit | null;
  songs: Page<Song>;
  artists: Page<ArtistCard>;
  albums: Page<AlbumCard>;
  playlists: Page<PlaylistCard>;
}

export interface LikedAnswer {
  saved: string[];
}

export interface LiveFriendItem {
  user_uri: string;
  user_name: string;
  user_image_url: string | null;
  playing: boolean;
  timestamp_ms: number;
  item_type: string;
  track_uri: string;
  track_name: string;
  all_artists: string;
  artists: NamedUri[];
  album_name: string | null;
  album_uri: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  context_name: string | null;
  context_uri: string | null;
  context_type: string | null;
  spotify_url: string;
  is_self: boolean;
}

export interface LiveSnapshot {
  connected: boolean;
  status: string;
  transport: string | null;
  message: string | null;
  account: string | null;
  account_uri: string | null;
  updated_at_ms: number | null;
  poll_interval_secs: number;
  friends: LiveFriendItem[];
}

export type ListenAlongStatus =
  | "idle"
  | "connecting"
  | "waiting"
  | "syncing"
  | "synced"
  | "host_paused"
  | "paused"
  | "diverged"
  | "error";

export interface ListenAlongTarget {
  user_uri: string;
  user_name: string;
  user_image_url: string | null;
  playing: boolean;
  timestamp_ms: number;
  track_uri: string | null;
  track_name: string | null;
  all_artists: string | null;
  album_name: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  context_uri: string | null;
  context_name: string | null;
  spotify_url: string | null;
}

export interface ListenAlongState {
  active: boolean;
  status: ListenAlongStatus;
  target: ListenAlongTarget | null;
  resolved_device_id: string | null;
  drift_ms: number | null;
  diverged: boolean;
  last_error: string | null;
  last_error_code: string | null;
  updated_at_ms: number;
}

export interface ApiErrorBody {
  error?: string;
  code?: string;
  retry_after_secs?: number;
}
