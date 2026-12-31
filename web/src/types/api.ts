export interface AccountProfile {
  user_uri: string;
  username: string;
  display_name: string;
  image_url: string | null;
}

export interface TopTrackStat {
  artist_uri?: string | null;
  album_uri?: string | null;
  track_uri: string;
  track_name: string;
  artist_name: string;
  cover_url: string | null;
  spotify_url: string;
  play_count: number;
}

export interface DailyPlayCount {
  date: string; // "YYYY-MM-DD"
  plays: number;
  listened_ms: number;
}

export interface DailyHourlyRow {
  date: string; // "YYYY-MM-DD"
  weekday: number; // 0 = Mon .. 6 = Sun
  hours: number[]; // length 24
}

export interface StatsSummary {
  total_plays: number;
  /** How many of them come from the account's Spotify history. */
  imported_plays: number;
  unique_tracks: number;
  unique_artists: number;
  first_played_ms: number | null;
  last_played_ms: number | null;
  top_tracks: [string, string, number][];
  top_artists: [string, number][];
  hourly: number[];
  total_listened_ms: number;
  known_duration_plays: number;
  skipped_plays: number;
  completed_plays: number;
  most_skipped_tracks: [string, string, number][];
  avg_popularity: number | null;
  most_obscure_track: [string, string, number] | null;
  most_mainstream_track: [string, string, number] | null;
  explicit_plays: number;
  release_decades: [string, number][];
  context_breakdown: [string, number][];
  active_days: number;
  longest_streak_days: number;
  current_streak_days: number;
  weekday: number[];
  heatmap_grid: number[][];
  session_count: number;
  avg_session_ms: number | null;
  artist_links?: Record<string, { uri: string | null; cover_url: string | null }>;
  top_tracks_detailed?: TopTrackStat[];
  daily_plays?: DailyPlayCount[];
  recent_hourly_grid?: DailyHourlyRow[];
}

export interface FriendSummary {
  user_uri: string;
  user_name: string;
  image_url: string | null;
  total_plays: number;
  last_active_ms: number;
  last_active_local: string;
  latest_track_uri: string;
  latest_track_name: string;
  latest_artist_name: string;
  latest_cover_url: string | null;
  latest_spotify_url: string;
  is_live: boolean;
  is_self?: boolean;
}

export interface ListenRecord {
  id: number;
  played_at_ms: number;
  played_at_local: string;
  logged_at_ms: number;
  user_uri: string;
  user_name: string;
  user_image_url?: string | null;
  track_uri: string;
  track_name: string;
  artist_name: string;
  artist_uri: string | null;
  album_name: string | null;
  album_uri: string | null;
  context_name: string | null;
  context_uri: string | null;
  context_image_url?: string | null;
  item_type: string;
  all_artists: string | null;
  duration_ms: number | null;
  popularity: number | null;
  explicit: boolean | null;
  album_type: string | null;
  release_date: string | null;
  album_label: string | null;
  cover_url: string | null;
  isrc: string | null;
  context_type: string | null;
  context_owner: string | null;
  context_is_private: boolean;
  ended_at_ms: number | null;
  listened_ms: number | null;
  was_skipped: boolean | null;
  inferred_repeat: boolean;
  /** Taken over from the account's Spotify history instead of being recorded by bside. */
  imported: boolean;
  spotify_url: string;
}

export interface PaginatedHistoryResponse {
  items: ListenRecord[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface PreviousPeriodSummary {
  total_plays: number;
  imported_plays: number;
  first_played_ms: number | null;
}

export interface OverviewResponse {
  stats: StatsSummary;
  friends_summary: FriendSummary[];
  recent_listens: ListenRecord[];
  /** Totals for the doubled timeframe (days * 2) so the Stats tab avoids a second full overview fetch. */
  previous_period?: PreviousPeriodSummary | null;
}

export interface ContextListener {
  user_uri: string;
  user_name: string;
  image_url?: string | null;
}

export interface ContextSummary {
  user_uri: string;
  user_name: string;
  context_uri: string;
  context_name: string;
  context_type: string;
  context_owner: string | null;
  is_private: boolean;
  image_url?: string | null;
  listeners?: ContextListener[];
  unique_tracks: number;
  total_plays: number;
  first_seen_ms: number;
  last_seen_ms: number;
}

export interface RebuiltTrack {
  artist_name?: string;
  artist_uri?: string | null;
  album_uri?: string | null;
  track_uri: string;
  track_name: string;
  all_artists: string;
  album_name: string | null;
  cover_url?: string | null;
  duration_ms: number | null;
  release_date: string | null;
  popularity: number | null;
  play_count: number;
  first_seen_ms: number;
  last_seen_ms: number;
  spotify_url: string;
}

export interface BridgeTrackRecommendation {
  artist_name: string;
  track_name: string;
  track_uri: string;
  target_plays: number;
}

export interface BridgeArtistRecommendation {
  artist_name: string;
  target_plays: number;
  sample_track_name: string;
  sample_track_uri: string;
  sample_track_plays: number;
}

export interface TasteBridge {
  shared_artist_tracks: BridgeTrackRecommendation[];
  core_artists: BridgeArtistRecommendation[];
}

export interface FriendPairOverlap {
  friend_a: string;
  friend_b: string;
  friend_a_uri?: string;
  friend_b_uri?: string;
  shared_artists: number;
  total_union_artists: number;
  artist_jaccard: number;
  artist_similarity: number;
  shared_tracks: number;
  total_union_tracks: number;
  track_jaccard: number;
  track_similarity: number;
  /** Genre-vector similarity; null until both friends have genre-tagged artists. */
  genre_similarity?: number | null;
  /** Share of the match score taken by genres (0 when coverage is too thin). */
  genre_weight?: number;
  /** The weaker friend's share of music plays with genre tags. */
  genre_coverage?: number;
  compatibility_score: number;
  top_shared_artists: string[];
  top_shared_genres?: string[];
  genre_overlap?: PairGenreShare[];
  bridge_for_a?: TasteBridge | null;
  bridge_for_b?: TasteBridge | null;
}

export interface TasteBridgeResponse {
  bridge_for_a: TasteBridge;
  bridge_for_b: TasteBridge;
  genre_overlap?: PairGenreShare[];
}

export interface PairGenreShare {
  genre: string;
  share_a: number;
  share_b: number;
}

export interface GenreShare {
  genre: string;
  /** Fraction of the friend's genre-tagged plays. */
  share: number;
  top_artists: string[];
}

export interface FriendGenreProfile {
  friend_uri?: string;
  friend: string;
  coverage: number;
  /** Shares aligned with GenreMap.genres. */
  shares: number[];
  top_genres: GenreShare[];
}

export interface GenreCoverage {
  artists_total: number;
  artists_tagged: number;
  artists_untagged: number;
  artists_pending: number;
}

export interface GenreMap {
  genres: string[];
  friends: FriendGenreProfile[];
  coverage: GenreCoverage;
}

export interface TrendsetterTrack {
  artist_name: string;
  track_name: string;
  track_uri: string;
  friends_who_played: string[];
  /** Null when the earliest play comes from a Spotify history, which only covers one person. */
  first_player_name: string | null;
  first_played_ms: number;
  total_plays: number;
}

export interface OverlapReport {
  friend_pairs: FriendPairOverlap[];
  shared_artists: [string, string[], number][];
  shared_tracks: TrendsetterTrack[];
  trendsetter_leaderboard: [string, number][];
  genre_map?: GenreMap;
  /** Total shared artist count before compact capping (if capped). */
  total_shared_artists?: number;
  /** Total shared track count before compact capping (if capped). */
  total_shared_tracks?: number;
  /** False when bridges were omitted for compact payloads and should be fetched on demand. */
  bridges_included?: boolean;
}

export interface NamedUri {
  uri: string;
  name: string;
}

export interface PublicPlaylist {
  uri: string;
  name: string;
  owner_name: string | null;
  owner_uri: string | null;
  followers_count: number | null;
  image_url: string | null;
}

export interface PublicProfile {
  user_uri: string;
  user_name: string;
  image_url: string | null;
  color: number | null;
  followers_count: number | null;
  following_count: number | null;
  recently_played_artists: NamedUri[];
  public_playlists: PublicPlaylist[];
  total_public_playlists_count?: number | null;
}

export interface StoredProfile extends PublicProfile {
  first_seen_ms: number;
  updated_at_ms: number;
  is_self?: boolean;
}

export interface ProfileEvent {
  id: number;
  detected_at_ms: number;
  detected_at_local: string;
  user_uri: string;
  user_name: string;
  event_type: string;
  summary: string;
}

export interface SocialEdgeItem {
  target_uri: string;
  target_name: string;
  target_image_url: string | null;
  target_type: 'user' | 'artist' | string;
  status: 'active' | 'removed' | string;
  first_seen_ms: number;
  last_seen_ms: number;
  removed_at_ms: number | null;
  is_mutual: boolean;
  is_new: boolean;
  is_tracked_friend: boolean;
}

export interface SocialCounts {
  followers_active: number;
  following_active: number;
  mutuals: number;
  new_followers: number;
  lost_followers: number;
  new_following: number;
  unfollowed: number;
}

export interface UserSocialReport {
  user_uri: string;
  user_name: string;
  followers_synced_at_ms: number | null;
  following_synced_at_ms: number | null;
  initial_followers_sync_ms: number | null;
  initial_following_sync_ms: number | null;
  followers: SocialEdgeItem[];
  following: SocialEdgeItem[];
  recent_changes: ProfileEvent[];
  counts: SocialCounts;
}

export interface CircleConnection {
  from_uri: string;
  from_name: string;
  from_image_url: string | null;
  to_uri: string;
  to_name: string;
  to_image_url: string | null;
  is_mutual: boolean;
  first_seen_ms: number;
}

export interface SocialNetworkSummary {
  connections: CircleConnection[];
  recent_changes: ProfileEvent[];
  tracked_user_count: number;
}

export type TimeframeKey = '7' | '30' | '90' | 'all';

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
  /** With their addresses. A server that was not updated yet does not say them. */
  artists?: { uri: string; name: string }[];
  album_name: string | null;
  album_uri?: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  popularity: number | null;
  explicit: boolean | null;
  release_date: string | null;
  context_name: string | null;
  context_uri: string | null;
  context_type: string | null;
  context_owner: string | null;
  context_is_private: boolean;
  context_image_url?: string | null;
  is_self?: boolean;
  spotify_url: string;
}

export type LiveTransportMode = 'dealer_push' | 'mercury_push' | 'http_polling' | 'offline';

export interface LiveSnapshot {
  connected: boolean;
  status: string; // "live" | "connecting" | "offline" | "unauthenticated" | "error"
  transport?: LiveTransportMode | string | null;
  message: string | null;
  account: string | null;
  account_uri?: string | null;
  account_profile?: AccountProfile | null;
  updated_at_ms: number | null;
  poll_interval_secs: number;
  friends: LiveFriendItem[];
}

export interface AvatarLookupEntry {
  user_uri: string;
  name: string;
  imageUrl: string | null;
  isSelf?: boolean;
}

export type AvatarMap = Record<string, AvatarLookupEntry>;

export function buildUsersParam(selectedUsers: string[]): string | null {
  const cleaned = selectedUsers.map((u) => u.trim()).filter(Boolean);
  if (cleaned.length === 0) return null;
  return cleaned.join(',');
}
