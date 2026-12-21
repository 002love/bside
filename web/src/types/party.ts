import type { PlayerQueueItem, PlayerTrack } from '@/types/player';

export type PartyStatus = 'inactive' | 'open' | 'paused';

export type PartyRequestStatus = 'pending' | 'playing' | 'played' | 'dismissed';

export type PartyErrorCode =
  | 'room_not_found'
  | 'room_paused'
  | 'room_not_active'
  | 'invalid_input'
  | 'guest_blocked'
  | 'name_required'
  | 'rate_limited'
  | 'guest_queue_limit'
  | 'duplicate_track'
  | 'unauthenticated'
  | 'no_active_device'
  | 'offline'
  | 'command_failed'
  | 'network_error'
  | 'unknown';

export interface PartySettings {
  room_name: string | null;
  max_tracks_per_guest: number;
  cooldown_secs: number;
  allow_duplicates: boolean;
  require_name: boolean;
  device_id: string | null;
  public_url: string | null;
}

export interface PartyNetworkInfo {
  bind_host: string;
  port: number;
  is_lan_accessible: boolean;
  lan_ip: string | null;
  suggested_lan_url: string | null;
  allowed_hosts: string[];
}

export interface PartyGuestInfo {
  id: string;
  name: string;
  joined_at_ms: number;
  last_seen_ms: number;
  queued_total: number;
  active_queued: number;
  blocked: boolean;
}

export interface PartyQueueEntry {
  id: number;
  track_uri: string;
  track_name: string;
  artist_name: string;
  album_name: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  spotify_url: string;
  guest_id: string;
  guest_name: string;
  queued_at_ms: number;
  status: PartyRequestStatus;
}

export interface PartyStats {
  total_queued: number;
  pending_queued: number;
  active_guests: number;
  blocked_guests: number;
}

export interface PartyHostState {
  active: boolean;
  status: PartyStatus;
  code: string | null;
  started_at_ms: number | null;
  updated_at_ms: number;
  host_name: string | null;
  settings: PartySettings;
  guests: PartyGuestInfo[];
  requests: PartyQueueEntry[];
  stats: PartyStats;
  network: PartyNetworkInfo;
}

export interface StartPartyPayload {
  room_name?: string;
  max_tracks_per_guest?: number;
  cooldown_secs?: number;
  allow_duplicates?: boolean;
  require_name?: boolean;
  device_id?: string;
  public_url?: string;
}

export interface UpdatePartySettingsPayload {
  room_name?: string | null;
  max_tracks_per_guest?: number;
  cooldown_secs?: number;
  allow_duplicates?: boolean;
  require_name?: boolean;
  device_id?: string | null;
  public_url?: string | null;
}

export interface GuestSelfStatus {
  guest_id: string;
  name: string;
  active_queued: number;
  max_tracks_per_guest: number;
  cooldown_remaining_secs: number;
  blocked: boolean;
}

export interface PublicPartyRequestItem {
  id: number;
  track_uri: string;
  track_name: string;
  artist_name: string;
  album_name: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  spotify_url: string;
  guest_name: string;
  queued_at_ms: number;
  status: PartyRequestStatus;
  is_mine: boolean;
}

export interface GuestPlayerSummary {
  connected: boolean;
  is_playing: boolean;
  is_paused: boolean;
  is_buffering: boolean;
  playback_speed: number;
  position_ms: number;
  position_timestamp_ms: number;
  duration_ms: number;
  track: PlayerTrack | null;
  queue_next: PlayerQueueItem[];
}

export interface PartyGuestRoomSnapshot {
  code: string;
  status: PartyStatus;
  room_name: string;
  host_name: string | null;
  max_tracks_per_guest: number;
  cooldown_secs: number;
  allow_duplicates: boolean;
  require_name: boolean;
  guest_count: number;
  updated_at_ms: number;
  player: GuestPlayerSummary;
  requests: PublicPartyRequestItem[];
  you?: GuestSelfStatus;
}

export interface SearchTrackItem {
  uri: string;
  name: string;
  artists: { uri: string; name: string }[];
  all_artists: string;
  album_name: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  explicit: boolean | null;
  spotify_url: string;
}

export interface GuestSearchResponse {
  query: string;
  items: SearchTrackItem[];
}

export interface GuestQueuePayload {
  track_uri: string;
  guest_name?: string;
  name?: string;
  artist_name?: string;
  album_name?: string | null;
  cover_url?: string | null;
  duration_ms?: number | null;
}

export interface GuestQueueResponse {
  ok: boolean;
  entry: PublicPartyRequestItem;
  you: GuestSelfStatus;
}
