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
  | 'room_full'
  | 'unauthenticated'
  | 'no_active_device'
  | 'offline'
  | 'command_failed'
  | 'not_allowed'
  | 'busy'
  | 'network_error'
  // From a relay, about the way to the host.
  | 'host_away'
  | 'host_slow'
  | 'not_joined'
  | 'unknown';

export interface PartySettings {
  room_name: string | null;
  max_tracks_per_guest: number;
  cooldown_secs: number;
  allow_duplicates: boolean;
  require_name: boolean;
  /** Whether guests may pause, skip and seek. */
  guests_control: boolean;
  device_id: string | null;
  guests_via: GuestsVia;
}

/**
 * Which way guests come in: through the relay, to the owner's address, or straight to this bside
 * from the same network.
 */
export type GuestsVia = 'relay' | 'own_address' | 'local';

/**
 * `off`: no party, or the host shares it another way. `reconnecting`: the link stays the same.
 * `unavailable`: there is no link, and bside keeps trying.
 */
export type PartyRelayState = 'off' | 'connecting' | 'online' | 'reconnecting' | 'unavailable';

export interface PartyRelayStatus {
  /** Address of the relay a party would use. */
  server: string | null;
  state: PartyRelayState;
  /** The link for guests. */
  url: string | null;
  /** Why there is no connection. */
  message: string | null;
}

/** What bside runs as, which decides how phones on the same network can get to it. */
export type RunsAs = 'program' | 'container' | 'app';

export interface PartyNetworkInfo {
  runs_as: RunsAs;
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
  /** The room belongs to a Jam, which has its own page. */
  is_jam: boolean;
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
  relay: PartyRelayStatus;
  /** Where the owner says this bside can be reached, whether or not guests are sent there. */
  own_address: string | null;
}

export interface StartPartyPayload {
  room_name?: string;
  max_tracks_per_guest?: number;
  cooldown_secs?: number;
  allow_duplicates?: boolean;
  require_name?: boolean;
  guests_control?: boolean;
  device_id?: string;
  guests_via?: GuestsVia;
}

export interface UpdatePartySettingsPayload {
  room_name?: string | null;
  max_tracks_per_guest?: number;
  cooldown_secs?: number;
  allow_duplicates?: boolean;
  require_name?: boolean;
  guests_control?: boolean;
  device_id?: string | null;
  guests_via?: GuestsVia;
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
  guests_control: boolean;
  guest_count: number;
  updated_at_ms: number;
  player: GuestPlayerSummary;
  requests: PublicPartyRequestItem[];
  you?: GuestSelfStatus;
}

/** What the guest page shows, whichever way the guest came in. */
export interface PartyGuestRoom {
  /** A direct page comes from the same build. A relay can be newer than the host. */
  supports_lyrics?: boolean;
  /** Whether guests may pause, skip and seek. Missing from an older host. */
  guests_control?: boolean;
  status: PartyStatus;
  room_name: string;
  max_tracks_per_guest: number;
  require_name: boolean;
  guest_count: number;
  player: Omit<GuestPlayerSummary, 'connected' | 'track' | 'queue_next'> & {
    track: Pick<
      PlayerTrack,
      'uri' | 'name' | 'all_artists' | 'cover_url' | 'duration_ms'
    > | null;
    queue_next: Pick<PlayerQueueItem, 'uri' | 'name' | 'artist_name' | 'cover_url'>[];
  };
  requests: PartyGuestRequest[];
  you?: Pick<
    GuestSelfStatus,
    'name' | 'active_queued' | 'cooldown_remaining_secs' | 'blocked'
  >;
  /** Only while friends listen along with a bside of their own. */
  jam?: { people: { id: number; name: string }[] } | null;
}

export type PartyGuestRequest = Omit<
  PublicPartyRequestItem,
  'album_name' | 'duration_ms' | 'spotify_url'
>;

/** A track a guest can add. */
export type PartyTrackChoice = Pick<
  SearchTrackItem,
  'uri' | 'name' | 'all_artists' | 'cover_url' | 'duration_ms'
>;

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

export interface GuestQueueResponse {
  ok: boolean;
  entry: PublicPartyRequestItem;
  you: GuestSelfStatus;
}
