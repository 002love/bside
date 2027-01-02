//! QR Party Queue (Party / Discord Jukebox mode).
//!
//! Only the host's `bside` instance holds the Spotify session. Guests open `/party/:code`
//! on their phone or browser, search or paste tracks, and queue them onto the host's
//! active Spotify device subject to host-configured anti-spam rules.
//!
//! Guests who are not on the host's network come in through a relay, see
//! [`crate::web::relay`]. The relay has a room code of its own; the link to it only knows the
//! guest methods of [`PartyManager`].
//!
//! In a [`jam`] guests may listen along with a bside of their own.

pub mod jam;

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::sync::{Arc, RwLock as StdRwLock};
use std::time::Duration;

use chrono::Utc;
use oauth2::CsrfToken;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, broadcast};
use url::Url;

use self::jam::{Jam, JamRoom};
use crate::library::LibraryHub;
use crate::listen_along::BoxFuture;
use crate::spotify::{
    PlayerContext, PlayerError, PlayerQueueItem, PlayerSnapshot, PlayerTrack, QueueMove,
    QueueTarget, RepeatMode, SearchTrackItem, TrackLyrics, parse_spotify_track_uri,
    spotify_track_web_url,
};
use crate::update::Distribution;

pub const DEFAULT_MAX_TRACKS_PER_GUEST: u32 = 3;
pub const MIN_MAX_TRACKS_PER_GUEST: u32 = 1;
pub const MAX_MAX_TRACKS_PER_GUEST: u32 = 20;

pub const DEFAULT_COOLDOWN_SECS: u64 = 15;
pub const MAX_COOLDOWN_SECS: u64 = 300;

const ROOM_CODE_LEN: usize = 8;
const ROOM_CODE_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_QUEUE_LOG_ENTRIES: usize = 100;
/// How many of the newest requests guests get to see.
const MAX_SHOWN_REQUESTS: usize = 30;
/// Bounds what someone who keeps coming back as a new guest can take.
const MAX_GUESTS: usize = 300;
const MAX_GUEST_NAME_LEN: usize = 32;
const MAX_ROOM_NAME_LEN: usize = 64;
const SEARCH_RATE_MAX_REQUESTS: usize = 30;
const CONTROL_RATE_MAX_REQUESTS: usize = 40;
/// Spotify reports the next song a moment after a skip. Until then the old one still seems to play.
const SKIP_SETTLES_AFTER_MS: i64 = 4_000;
/// Other guests wait for the one before them.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(5);
const BROADCAST_CAPACITY: usize = 64;

/// Adapter bridging [`PartyManager`] to either the real [`crate::web::PlayerHub`]
/// or the simulated [`crate::demo::player::DemoPlayer`].
pub trait PartyPlayerAdapter: Send + Sync {
    fn add_to_queue(
        &self,
        track_uri: String,
        device_id: Option<String>,
    ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>>;

    fn search_tracks(
        &self,
        query: String,
        limit: usize,
    ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>>;

    fn lookup_track(
        &self,
        track_uri: String,
    ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>>;

    fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot>;

    fn lyrics(&self, track: PlayerTrack) -> BoxFuture<'_, Result<TrackLyrics, PlayerError>> {
        Box::pin(async move { Ok(TrackLyrics::empty(track.uri)) })
    }

    /// For Jams, and for parties whose guests may control the music.
    fn command(&self, _command: PlayerCommand) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async { Err(PlayerError::command_failed("This player takes no commands")) })
    }

    /// Queues an entire album, playlist, or Liked Songs onto the host's Spotify.
    /// Returns `(queued_track_uris, total_playable_tracks)`.
    fn queue_all(&self, _uri: String) -> BoxFuture<'_, Result<(Vec<String>, usize), PlayerError>> {
        Box::pin(async {
            Err(PlayerError::command_failed(
                "This player cannot queue albums or playlists",
            ))
        })
    }

    /// Optional hook to attach the host's library so `queue_all` can resolve albums/playlists.
    fn attach_library(&self, _library: Arc<LibraryHub>) {}
}

/// What a Jam or the guests of a party do with the host's Spotify.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlayerCommand {
    Play(String),
    /// Play a single track immediately while keeping the current context and queue behind it.
    PlayNow(String),
    PlayContext {
        context_uri: String,
        skip_to_uri: Option<String>,
        skip_to_index: Option<u32>,
        position_ms: Option<i64>,
    },
    PlayQueueItem(QueueTarget),
    Pause,
    Resume,
    Next,
    Previous,
    Seek(i64),
    StopRepeatingTrack,
    Shuffle {
        enabled: bool,
        smart: bool,
    },
    Repeat(RepeatMode),
    RemoveFromQueue {
        queue_id: String,
        track_uri: String,
    },
    MoveQueueItem(QueueMove),
    MoveInQueue {
        queue_id: String,
        track_uri: String,
        before: Option<(String, String)>,
    },
    ClearQueue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PartyStatus {
    #[default]
    Inactive,
    Open,
    Paused,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PartyRequestStatus {
    Pending,
    Playing,
    Played,
    Dismissed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartySettings {
    pub room_name: Option<String>,
    pub max_tracks_per_guest: u32,
    pub cooldown_secs: u64,
    pub allow_duplicates: bool,
    pub require_name: bool,
    /// Whether guests may pause, skip and seek.
    #[serde(default)]
    pub guests_control: bool,
    pub device_id: Option<String>,
    pub guests_via: GuestsVia,
}

/// Which way guests come in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GuestsVia {
    /// Through the relay, from any network.
    #[default]
    Relay,
    /// To the address the owner gave this bside, see [`PartyHostState::own_address`].
    OwnAddress,
    /// Straight to this bside, from the same network.
    Local,
}

impl Default for PartySettings {
    fn default() -> Self {
        Self {
            room_name: None,
            max_tracks_per_guest: DEFAULT_MAX_TRACKS_PER_GUEST,
            cooldown_secs: DEFAULT_COOLDOWN_SECS,
            allow_duplicates: false,
            require_name: false,
            guests_control: false,
            device_id: None,
            guests_via: GuestsVia::default(),
        }
    }
}

/// Unknown fields are refused: a page from before `guests_via` says in another way that it wants no
/// relay, and must not get one.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartPartyRequest {
    #[serde(default)]
    pub room_name: Option<String>,
    #[serde(default)]
    pub max_tracks_per_guest: Option<u32>,
    #[serde(default)]
    pub cooldown_secs: Option<u64>,
    #[serde(default)]
    pub allow_duplicates: Option<bool>,
    #[serde(default)]
    pub require_name: Option<bool>,
    #[serde(default)]
    pub guests_control: Option<bool>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub guests_via: Option<GuestsVia>,
}

/// In the doubly optional fields `null` clears the setting and a missing field keeps it. Unknown
/// fields are refused as in [`StartPartyRequest`].
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdatePartySettingsRequest {
    #[serde(default, deserialize_with = "present")]
    pub room_name: Option<Option<String>>,
    #[serde(default)]
    pub max_tracks_per_guest: Option<u32>,
    #[serde(default)]
    pub cooldown_secs: Option<u64>,
    #[serde(default)]
    pub allow_duplicates: Option<bool>,
    #[serde(default)]
    pub require_name: Option<bool>,
    #[serde(default)]
    pub guests_control: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    pub device_id: Option<Option<String>>,
    #[serde(default)]
    pub guests_via: Option<GuestsVia>,
}

fn present<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PartyRelayState {
    /// No party, or the host shares it another way.
    #[default]
    Off,
    /// Opening the room for the first time.
    Connecting,
    Online,
    /// The room was open and the connection is lost. Its link comes back unchanged.
    Reconnecting,
    /// There is no room. bside keeps trying.
    Unavailable,
}

/// How the party is doing on the relay.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct PartyRelayStatus {
    /// Address of the relay a party would use, `None` if there is none.
    pub server: Option<String>,
    pub state: PartyRelayState,
    /// The link for guests, once there is a room.
    pub url: Option<String>,
    /// Why there is no room.
    pub message: Option<String>,
}

/// What bside runs as. It decides how phones on the same network can get to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunsAs {
    /// The `bside` program, which listens where `--host` says.
    #[default]
    Program,
    /// In a container, where its own address and port mean nothing to anyone outside.
    Container,
    /// The desktop app, which only this computer can open.
    App,
}

impl From<Distribution> for RunsAs {
    fn from(distribution: Distribution) -> Self {
        match distribution {
            Distribution::Cli => Self::Program,
            Distribution::Docker => Self::Container,
            Distribution::DesktopBundle | Distribution::DesktopArchive => Self::App,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartyNetworkInfo {
    pub runs_as: RunsAs,
    pub bind_host: String,
    pub port: u16,
    pub is_lan_accessible: bool,
    pub lan_ip: Option<String>,
    pub suggested_lan_url: Option<String>,
    pub allowed_hosts: Vec<String>,
}

impl Default for PartyNetworkInfo {
    fn default() -> Self {
        Self {
            runs_as: RunsAs::default(),
            bind_host: "127.0.0.1".to_string(),
            port: 8787,
            is_lan_accessible: false,
            lan_ip: None,
            suggested_lan_url: None,
            allowed_hosts: Vec::new(),
        }
    }
}

impl PartyNetworkInfo {
    pub fn from_bind(
        runs_as: RunsAs,
        bind_ip: IpAddr,
        port: u16,
        allowed_hosts: Vec<String>,
    ) -> Self {
        let lan_ip = match bind_ip {
            // It would be the address of the container, which phones cannot reach.
            _ if runs_as == RunsAs::Container => None,
            IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified() => Some(v4.to_string()),
            _ => detect_lan_ipv4().map(|ip| ip.to_string()),
        };
        let is_lan_accessible = match bind_ip {
            IpAddr::V4(v4) => v4.is_unspecified() || !v4.is_loopback(),
            IpAddr::V6(v6) => v6.is_unspecified() || !v6.is_loopback(),
        };
        let suggested_lan_url = lan_ip.as_ref().map(|ip| format!("http://{ip}:{port}"));
        Self {
            runs_as,
            bind_host: bind_ip.to_string(),
            port,
            is_lan_accessible,
            lan_ip,
            suggested_lan_url,
            allowed_hosts,
        }
    }
}

/// Detects the machine's primary non-loopback LAN IPv4 address using the OS routing table
/// (no packets are sent).
pub fn detect_lan_ipv4() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartyGuestInfo {
    pub id: String,
    pub name: String,
    pub joined_at_ms: i64,
    pub last_seen_ms: i64,
    pub queued_total: u32,
    pub active_queued: u32,
    pub blocked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartyQueueEntry {
    pub id: u64,
    pub track_uri: String,
    pub track_name: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
    pub spotify_url: String,
    pub guest_id: String,
    pub guest_name: String,
    pub queued_at_ms: i64,
    pub status: PartyRequestStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartyStats {
    pub total_queued: u32,
    pub pending_queued: u32,
    pub active_guests: u32,
    pub blocked_guests: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartyHostState {
    pub active: bool,
    /// Whether it is a Jam, which has a page and an API of its own.
    #[serde(default)]
    pub is_jam: bool,
    pub status: PartyStatus,
    pub code: Option<String>,
    pub started_at_ms: Option<i64>,
    pub updated_at_ms: i64,
    pub host_name: Option<String>,
    pub settings: PartySettings,
    pub guests: Vec<PartyGuestInfo>,
    pub requests: Vec<PartyQueueEntry>,
    pub stats: PartyStats,
    pub network: PartyNetworkInfo,
    pub relay: PartyRelayStatus,
    /// Where the owner says this bside can be reached, whether or not guests are sent there.
    pub own_address: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GuestSelfStatus {
    pub guest_id: String,
    pub name: String,
    pub active_queued: u32,
    pub max_tracks_per_guest: u32,
    pub cooldown_remaining_secs: u64,
    pub blocked: bool,
    /// Who they are among the people who hear a Jam.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublicPartyRequestItem {
    pub id: u64,
    pub track_uri: String,
    pub track_name: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
    pub spotify_url: String,
    pub guest_name: String,
    pub queued_at_ms: i64,
    pub status: PartyRequestStatus,
    pub is_mine: bool,
}

impl From<&PartyQueueEntry> for PublicPartyRequestItem {
    fn from(entry: &PartyQueueEntry) -> Self {
        Self {
            id: entry.id,
            track_uri: entry.track_uri.clone(),
            track_name: entry.track_name.clone(),
            artist_name: entry.artist_name.clone(),
            album_name: entry.album_name.clone(),
            cover_url: entry.cover_url.clone(),
            duration_ms: entry.duration_ms,
            spotify_url: entry.spotify_url.clone(),
            guest_name: entry.guest_name.clone(),
            queued_at_ms: entry.queued_at_ms,
            status: entry.status,
            is_mine: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GuestPlayerSummary {
    pub connected: bool,
    pub is_playing: bool,
    pub is_paused: bool,
    pub is_buffering: bool,
    pub playback_speed: f64,
    pub position_ms: i64,
    pub position_timestamp_ms: i64,
    pub duration_ms: i64,
    #[serde(default)]
    pub shuffle: bool,
    #[serde(default)]
    pub smart_shuffle: bool,
    #[serde(default)]
    pub can_smart_shuffle: bool,
    #[serde(default)]
    pub repeat_mode: RepeatMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<PlayerContext>,
    pub track: Option<PlayerTrack>,
    pub queue_next: Vec<PlayerQueueItem>,
}

impl From<&PlayerSnapshot> for GuestPlayerSummary {
    fn from(snap: &PlayerSnapshot) -> Self {
        Self {
            connected: snap.connected,
            is_playing: snap.is_playing,
            is_paused: snap.is_paused,
            is_buffering: snap.is_buffering,
            playback_speed: snap.playback_speed,
            position_ms: snap.position_ms,
            position_timestamp_ms: snap.position_timestamp_ms,
            duration_ms: snap.duration_ms,
            shuffle: snap.shuffle,
            smart_shuffle: snap.smart_shuffle,
            can_smart_shuffle: snap.restrictions.can_smart_shuffle,
            repeat_mode: snap.repeat_mode,
            context: snap.context.clone(),
            track: snap.track.clone(),
            queue_next: snap.queue_next.clone(),
        }
    }
}

impl GuestPlayerSummary {
    pub fn same_state(&self, other: &Self, updated_a: i64, updated_b: i64) -> bool {
        if self.connected != other.connected
            || self.is_playing != other.is_playing
            || self.is_paused != other.is_paused
            || self.is_buffering != other.is_buffering
            || self.playback_speed != other.playback_speed
            || self.duration_ms != other.duration_ms
            || self.shuffle != other.shuffle
            || self.smart_shuffle != other.smart_shuffle
            || self.can_smart_shuffle != other.can_smart_shuffle
            || self.repeat_mode != other.repeat_mode
            || self.context != other.context
            || self.track != other.track
            || self.queue_next != other.queue_next
        {
            return false;
        }
        let is_advancing = self.is_playing && !self.is_paused && !self.is_buffering;
        let anchor_a = if self.position_timestamp_ms > 0 {
            self.position_timestamp_ms
        } else {
            updated_a
        };
        let anchor_b = if other.position_timestamp_ms > 0 {
            other.position_timestamp_ms
        } else {
            updated_b
        };
        crate::spotify::player::same_playback_position(
            is_advancing,
            self.playback_speed,
            self.position_ms,
            anchor_a,
            other.position_ms,
            anchor_b,
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PartyGuestRoomSnapshot {
    pub code: String,
    pub status: PartyStatus,
    pub room_name: String,
    pub host_name: Option<String>,
    pub max_tracks_per_guest: u32,
    pub cooldown_secs: u64,
    pub allow_duplicates: bool,
    pub require_name: bool,
    /// Whether guests may pause, skip and seek. In a Jam that is up to [`JamRoom`].
    #[serde(default)]
    pub guests_control: bool,
    pub guest_count: u32,
    pub updated_at_ms: i64,
    pub player: GuestPlayerSummary,
    /// Newest first. In a Jam it is the queue instead: what plays now, then what comes next.
    pub requests: Vec<PublicPartyRequestItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub you: Option<GuestSelfStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jam: Option<JamRoom>,
}

impl PartyGuestRoomSnapshot {
    /// Whether `self` and `other` carry the same guest-visible room state, ignoring heartbeat
    /// `updated_at_ms` bumps and normal playback progression along the same timeline.
    pub fn same_state(&self, other: &Self) -> bool {
        self.code == other.code
            && self.status == other.status
            && self.room_name == other.room_name
            && self.host_name == other.host_name
            && self.max_tracks_per_guest == other.max_tracks_per_guest
            && self.cooldown_secs == other.cooldown_secs
            && self.allow_duplicates == other.allow_duplicates
            && self.require_name == other.require_name
            && self.guests_control == other.guests_control
            && self.guest_count == other.guest_count
            && self.requests == other.requests
            && self.you == other.you
            && self.jam == other.jam
            && self
                .player
                .same_state(&other.player, self.updated_at_ms, other.updated_at_ms)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GuestQueueResponse {
    pub ok: bool,
    pub entry: PublicPartyRequestItem,
    pub you: GuestSelfStatus,
}

/// What only one guest may know about themselves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartyGuestView {
    pub status: GuestSelfStatus,
    /// Which of the shown requests are theirs.
    pub request_ids: Vec<u64>,
}

/// The room for many guests at once: one snapshot for all, without `you`, and the rest per guest.
#[derive(Debug, Clone, PartialEq)]
pub struct PartyRoomView {
    pub room: PartyGuestRoomSnapshot,
    /// Whether what plays is about to change, so the room should not be shown yet.
    pub is_changing: bool,
    pub guests: Vec<PartyGuestView>,
}

#[derive(Debug, Clone, Default)]
pub struct GuestTrackMetadataHint {
    pub name: Option<String>,
    pub artist_name: Option<String>,
    pub album_name: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct PartyGuardSnapshot {
    pub is_jam: bool,
    pub active_code: Option<String>,
    /// Host name of the owner's address while guests are sent there.
    pub own_address_host: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PartyErrorCode {
    RoomNotFound,
    RoomPaused,
    RoomNotActive,
    RoomFull,
    InvalidInput,
    GuestBlocked,
    NameRequired,
    RateLimited,
    GuestQueueLimit,
    DuplicateTrack,
    /// Only somebody else may do that.
    NotAllowed,
    /// Something else is on.
    Busy,
    Unauthenticated,
    NoActiveDevice,
    Offline,
    CommandFailed,
}

impl PartyErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RoomNotFound => "room_not_found",
            Self::RoomPaused => "room_paused",
            Self::RoomNotActive => "room_not_active",
            Self::RoomFull => "room_full",
            Self::InvalidInput => "invalid_input",
            Self::GuestBlocked => "guest_blocked",
            Self::NameRequired => "name_required",
            Self::RateLimited => "rate_limited",
            Self::GuestQueueLimit => "guest_queue_limit",
            Self::DuplicateTrack => "duplicate_track",
            Self::NotAllowed => "not_allowed",
            Self::Busy => "busy",
            Self::Unauthenticated => "unauthenticated",
            Self::NoActiveDevice => "no_active_device",
            Self::Offline => "offline",
            Self::CommandFailed => "command_failed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartyError {
    pub code: PartyErrorCode,
    pub message: String,
    pub retry_after_secs: Option<u64>,
}

impl PartyError {
    pub fn new(code: PartyErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            retry_after_secs: None,
        }
    }

    pub fn rate_limited(message: impl Into<String>, retry_after_secs: u64) -> Self {
        Self {
            code: PartyErrorCode::RateLimited,
            message: message.into(),
            retry_after_secs: Some(retry_after_secs),
        }
    }

    pub fn from_player_error(err: PlayerError) -> Self {
        use crate::spotify::PlayerErrorCode;
        let code = match err.code {
            PlayerErrorCode::NoActiveDevice => PartyErrorCode::NoActiveDevice,
            PlayerErrorCode::Unauthenticated => PartyErrorCode::Unauthenticated,
            PlayerErrorCode::Offline => PartyErrorCode::Offline,
            PlayerErrorCode::InvalidInput => PartyErrorCode::InvalidInput,
            PlayerErrorCode::Refused | PlayerErrorCode::CommandFailed => {
                PartyErrorCode::CommandFailed
            }
        };
        Self::new(code, err.message)
    }
}

impl fmt::Display for PartyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for PartyError {}

struct GuestRecord {
    id: String,
    name: String,
    /// Only for those who listen in a Jam.
    image_url: Option<String>,
    ip: Option<String>,
    joined_at_ms: i64,
    last_seen_ms: i64,
    last_queued_at_ms: Option<i64>,
    queued_total: u32,
    blocked: bool,
    search_timestamps_ms: VecDeque<i64>,
    control_timestamps_ms: VecDeque<i64>,
}

struct PartyInner {
    status: PartyStatus,
    code: Option<String>,
    started_at_ms: Option<i64>,
    updated_at_ms: i64,
    host_name: Option<String>,
    /// The host's picture on Spotify, for the people of a Jam.
    host_image_url: Option<String>,
    settings: PartySettings,
    guests: HashMap<String, GuestRecord>,
    blocked_ips: HashSet<String>,
    requests: VecDeque<PartyQueueEntry>,
    next_entry_id: u64,
    network: PartyNetworkInfo,
    relay: PartyRelayStatus,
    own_address: Option<String>,
    /// What only a Jam has. A party has `None`.
    jam: Option<Jam>,
    /// The song a guest has skipped, and when.
    skipped: Option<(String, i64)>,
}

impl PartyInner {
    fn new(network: PartyNetworkInfo) -> Self {
        Self {
            status: PartyStatus::Inactive,
            code: None,
            started_at_ms: None,
            updated_at_ms: 0,
            host_name: None,
            host_image_url: None,
            settings: PartySettings::default(),
            guests: HashMap::new(),
            blocked_ips: HashSet::new(),
            requests: VecDeque::new(),
            next_entry_id: 1,
            network,
            relay: PartyRelayStatus::default(),
            own_address: None,
            jam: None,
            skipped: None,
        }
    }

    fn is_active(&self) -> bool {
        self.status != PartyStatus::Inactive && self.code.is_some()
    }

    fn matches_code(&self, candidate: &str) -> bool {
        let Some(active) = self.code.as_deref() else {
            return false;
        };
        self.is_active() && normalize_room_code(candidate) == active
    }

    fn wants_relay(&self) -> bool {
        // The settings are about parties. A Jam only works through a relay.
        let is_shared = self.jam.is_some() || self.settings.guests_via == GuestsVia::Relay;
        self.is_active() && is_shared && self.relay.server.is_some()
    }

    /// Call after anything [`Self::wants_relay`] depends on has changed.
    fn refresh_relay(&mut self) {
        if !self.wants_relay() {
            self.reset_relay();
        } else if self.relay.state == PartyRelayState::Off {
            self.relay.state = PartyRelayState::Connecting;
        }
    }

    fn reset_relay(&mut self) {
        self.relay = PartyRelayStatus {
            server: self.relay.server.take(),
            ..Default::default()
        };
    }

    /// The requests guests see, newest first, or the queue of a Jam.
    fn shown_requests(&self) -> Vec<&PartyQueueEntry> {
        if self.jam.is_some() {
            return self.jam_queue().collect();
        }
        self.requests
            .iter()
            .rev()
            .filter(|e| e.status != PartyRequestStatus::Dismissed)
            .take(MAX_SHOWN_REQUESTS)
            .collect()
    }

    fn check_guest_fits(&self, guest_id: &str) -> Result<(), PartyError> {
        if self.guests.len() < MAX_GUESTS || self.guests.contains_key(guest_id) {
            return Ok(());
        }
        Err(PartyError::new(
            PartyErrorCode::RoomFull,
            "This party has no room for more guests",
        ))
    }

    fn guest_view(&self, guest: &GuestRecord, now_ms: i64) -> PartyGuestView {
        PartyGuestView {
            status: self.guest_self_status(&guest.id, guest.ip.as_deref(), now_ms),
            request_ids: self
                .shown_requests()
                .into_iter()
                .filter(|e| e.guest_id == guest.id)
                .map(|e| e.id)
                .collect(),
        }
    }

    fn pending_count_for_guest(&self, guest_id: &str) -> u32 {
        self.requests
            .iter()
            .filter(|e| e.guest_id == guest_id && e.status == PartyRequestStatus::Pending)
            .count() as u32
    }

    fn sync_requests_with_player(&mut self, snap: &PlayerSnapshot, now_ms: i64) -> bool {
        if self.jam.is_some() {
            let has_changed = self.follow_jam(snap, now_ms);
            if has_changed {
                self.updated_at_ms = now_ms;
            }
            return has_changed;
        }
        let current_uri = snap.track.as_ref().map(|t| t.uri.as_str());
        let mut changed = false;

        for entry in &mut self.requests {
            match entry.status {
                PartyRequestStatus::Playing => {
                    if current_uri != Some(entry.track_uri.as_str()) {
                        entry.status = PartyRequestStatus::Played;
                        changed = true;
                    }
                }
                PartyRequestStatus::Pending => {
                    if current_uri == Some(entry.track_uri.as_str())
                        && now_ms.saturating_sub(entry.queued_at_ms) >= 1_500
                    {
                        entry.status = PartyRequestStatus::Playing;
                        changed = true;
                    }
                }
                PartyRequestStatus::Played | PartyRequestStatus::Dismissed => {}
            }
        }
        if changed {
            self.updated_at_ms = now_ms;
        }
        changed
    }

    fn is_guest_blocked(&self, guest_id: &str, remote_ip: Option<&str>) -> bool {
        if self.guests.get(guest_id).is_some_and(|g| g.blocked) {
            return true;
        }
        if let Some(ip) = remote_ip.filter(|ip| !is_loopback_ip(ip))
            && self.blocked_ips.contains(ip)
        {
            return true;
        }
        false
    }

    fn ensure_guest(
        &mut self,
        guest_id: &str,
        requested_name: Option<&str>,
        remote_ip: Option<&str>,
        now_ms: i64,
    ) -> &mut GuestRecord {
        let sanitized_name = requested_name.and_then(sanitize_guest_name);
        let non_loopback_ip = remote_ip
            .map(str::trim)
            .filter(|s| !s.is_empty() && !is_loopback_ip(s))
            .map(str::to_string);
        let ip_blocked = non_loopback_ip
            .as_deref()
            .is_some_and(|ip| self.blocked_ips.contains(ip));

        let next_num = self.guests.len() + 1;
        let record = self
            .guests
            .entry(guest_id.to_string())
            .or_insert_with(|| GuestRecord {
                id: guest_id.to_string(),
                name: sanitized_name
                    .clone()
                    .unwrap_or_else(|| format!("Guest {next_num}")),
                image_url: None,
                ip: non_loopback_ip.clone(),
                joined_at_ms: now_ms,
                last_seen_ms: now_ms,
                last_queued_at_ms: None,
                queued_total: 0,
                blocked: ip_blocked,
                search_timestamps_ms: VecDeque::new(),
                control_timestamps_ms: VecDeque::new(),
            });

        record.last_seen_ms = now_ms;
        if let Some(name) = sanitized_name {
            record.name = name;
        }
        if let Some(ip) = non_loopback_ip {
            record.ip = Some(ip);
        }
        if ip_blocked {
            record.blocked = true;
        }
        record
    }

    /// How many songs of one guest can wait at once.
    fn max_tracks_per_guest(&self) -> u32 {
        match self.jam {
            Some(_) => jam::MAX_WAITING as u32,
            None => self.settings.max_tracks_per_guest,
        }
    }

    fn cooldown_remaining_secs(&self, guest_id: &str, now_ms: i64) -> u64 {
        if self.jam.is_some() {
            return 0;
        }
        let cooldown_ms = (self.settings.cooldown_secs as i64).saturating_mul(1_000);
        if cooldown_ms <= 0 {
            return 0;
        }
        let Some(last_ms) = self.guests.get(guest_id).and_then(|g| g.last_queued_at_ms) else {
            return 0;
        };
        let elapsed = now_ms.saturating_sub(last_ms);
        if elapsed >= cooldown_ms {
            0
        } else {
            ((cooldown_ms - elapsed + 999) / 1_000) as u64
        }
    }

    fn effective_room_name(&self) -> String {
        if self.jam.is_some() {
            return format!("{}'s Jam", self.host_display_name());
        }
        if let Some(custom) = self.settings.room_name.as_deref()
            && !custom.is_empty()
        {
            return custom.to_string();
        }
        if let Some(host) = self.host_name.as_deref()
            && !host.is_empty()
        {
            return format!("{host}'s Party Queue");
        }
        "Party Queue".to_string()
    }

    fn host_state(&self) -> PartyHostState {
        let mut guests: Vec<PartyGuestInfo> = self
            .guests
            .values()
            .map(|g| PartyGuestInfo {
                id: g.id.clone(),
                name: g.name.clone(),
                joined_at_ms: g.joined_at_ms,
                last_seen_ms: g.last_seen_ms,
                queued_total: g.queued_total,
                active_queued: self.pending_count_for_guest(&g.id),
                blocked: g.blocked,
            })
            .collect();
        guests.sort_by(|a, b| {
            a.blocked
                .cmp(&b.blocked)
                .then_with(|| b.last_seen_ms.cmp(&a.last_seen_ms))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        let requests: Vec<PartyQueueEntry> = self.requests.iter().rev().cloned().collect();
        let pending_queued = self
            .requests
            .iter()
            .filter(|e| e.status == PartyRequestStatus::Pending)
            .count() as u32;
        let total_queued = self.guests.values().map(|g| g.queued_total).sum();
        let active_guests = guests.iter().filter(|g| !g.blocked).count() as u32;
        let blocked_guests = guests.iter().filter(|g| g.blocked).count() as u32;

        PartyHostState {
            active: self.is_active(),
            is_jam: self.jam.is_some(),
            status: self.status,
            code: self.code.clone(),
            started_at_ms: self.started_at_ms,
            updated_at_ms: self.updated_at_ms,
            host_name: self.host_name.clone(),
            settings: self.settings.clone(),
            guests,
            requests,
            stats: PartyStats {
                total_queued,
                pending_queued,
                active_guests,
                blocked_guests,
            },
            network: self.network.clone(),
            relay: self.relay.clone(),
            own_address: self.own_address.clone(),
        }
    }

    fn guest_self_status(&self, guest_id: &str, remote_ip: Option<&str>, now_ms: i64) -> GuestSelfStatus {
        let blocked = self.is_guest_blocked(guest_id, remote_ip);
        let name = self
            .guests
            .get(guest_id)
            .map(|g| g.name.clone())
            .unwrap_or_default();
        GuestSelfStatus {
            guest_id: guest_id.to_string(),
            name,
            active_queued: self.pending_count_for_guest(guest_id),
            max_tracks_per_guest: self.max_tracks_per_guest(),
            cooldown_remaining_secs: self.cooldown_remaining_secs(guest_id, now_ms),
            blocked,
            person: self.jam.as_ref().and_then(|jam| jam.person_of(guest_id)),
        }
    }

    fn guest_room_snapshot(
        &self,
        player: &PlayerSnapshot,
        guest_id: Option<&str>,
        remote_ip: Option<&str>,
        now_ms: i64,
    ) -> Option<PartyGuestRoomSnapshot> {
        if !self.is_active() {
            return None;
        }
        let code = self.code.clone()?;
        let requests: Vec<PublicPartyRequestItem> = self
            .shown_requests()
            .into_iter()
            .map(|e| PublicPartyRequestItem {
                is_mine: guest_id.is_some_and(|gid| gid == e.guest_id),
                ..PublicPartyRequestItem::from(e)
            })
            .collect();
        let guest_count = self.guests.values().filter(|g| !g.blocked).count() as u32;
        let you = guest_id.map(|gid| self.guest_self_status(gid, remote_ip, now_ms));
        let jam = self.jam_room(player, guest_id);
        let summary = GuestPlayerSummary::from(player);

        Some(PartyGuestRoomSnapshot {
            code,
            status: self.status,
            room_name: self.effective_room_name(),
            host_name: self.host_name.clone(),
            max_tracks_per_guest: self.max_tracks_per_guest(),
            cooldown_secs: self.settings.cooldown_secs,
            allow_duplicates: self.settings.allow_duplicates,
            require_name: self.settings.require_name && jam.is_none(),
            guests_control: self.settings.guests_control && jam.is_none(),
            guest_count,
            updated_at_ms: self.updated_at_ms.max(player.updated_at_ms),
            player: summary,
            requests,
            you,
            jam,
        })
    }

    fn guard_snapshot(&self) -> PartyGuardSnapshot {
        if !self.is_active() {
            return PartyGuardSnapshot::default();
        }
        if self.jam.is_some() {
            // Its guests only come through the relay, so this bside stays closed for them.
            return PartyGuardSnapshot {
                is_jam: true,
                ..Default::default()
            };
        }
        let own_address_host = self
            .own_address
            .as_deref()
            .filter(|_| self.settings.guests_via == GuestsVia::OwnAddress)
            .and_then(host_name_of);
        PartyGuardSnapshot {
            is_jam: false,
            active_code: self.code.clone(),
            own_address_host,
        }
    }
}

pub struct PartyManager {
    adapter: Arc<dyn PartyPlayerAdapter>,
    inner: Mutex<PartyInner>,
    guard_cache: StdRwLock<PartyGuardSnapshot>,
    host_tx: broadcast::Sender<PartyHostState>,
    guest_notify_tx: broadcast::Sender<i64>,
    /// Held by whoever changes what the host's Spotify plays for a Jam, or as a guest.
    jam_turn: Mutex<()>,
    /// Guests who open the words together share the first lookup through the player's cache.
    lyrics_turn: Mutex<()>,
}

impl PartyManager {
    pub fn new(adapter: Arc<dyn PartyPlayerAdapter>, network: PartyNetworkInfo) -> Self {
        let (host_tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        let (guest_notify_tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        Self {
            adapter,
            inner: Mutex::new(PartyInner::new(network)),
            guard_cache: StdRwLock::new(PartyGuardSnapshot::default()),
            host_tx,
            guest_notify_tx,
            jam_turn: Mutex::default(),
            lyrics_turn: Mutex::default(),
        }
    }

    pub fn attach_library(&self, library: Arc<LibraryHub>) {
        self.adapter.attach_library(library);
    }

    pub fn with_guests_via(mut self, guests_via: GuestsVia) -> Self {
        self.inner.get_mut().settings.guests_via = guests_via;
        self
    }

    pub fn subscribe_host(&self) -> broadcast::Receiver<PartyHostState> {
        self.host_tx.subscribe()
    }

    pub fn subscribe_guest_updates(&self) -> broadcast::Receiver<i64> {
        self.guest_notify_tx.subscribe()
    }

    /// Synchronous snapshot read used by `local_request_guard` on every request.
    pub fn guard_snapshot(&self) -> PartyGuardSnapshot {
        self.guard_cache
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// Keeps everybody else waiting.
    #[cfg(test)]
    pub async fn occupy(&self, time: Duration) {
        let _inner = self.inner.lock().await;
        tokio::time::sleep(time).await;
    }

    fn publish_locked(&self, inner: &PartyInner) -> PartyHostState {
        if let Ok(mut guard) = self.guard_cache.write() {
            *guard = inner.guard_snapshot();
        }
        let state = inner.host_state();
        let _ = self.host_tx.send(state.clone());
        let _ = self.guest_notify_tx.send(state.updated_at_ms);
        state
    }

    pub async fn host_state(&self) -> PartyHostState {
        let snap = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if inner.sync_requests_with_player(&snap, now_ms) {
            return self.publish_locked(&inner);
        }
        inner.host_state()
    }

    pub async fn set_host_name(&self, host_name: Option<String>) {
        let cleaned = host_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let mut inner = self.inner.lock().await;
        if inner.host_name != cleaned {
            inner.host_name = cleaned;
            if inner.is_active() {
                inner.updated_at_ms = Utc::now().timestamp_millis();
                self.publish_locked(&inner);
            }
        }
    }

    pub async fn start(
        &self,
        req: StartPartyRequest,
        host_name: Option<String>,
    ) -> Result<PartyHostState, PartyError> {
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if inner.jam.is_some() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "A Jam is on. End it before you start a party.",
            ));
        }

        if let Some(name) = host_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            inner.host_name = Some(name);
        }

        apply_start_settings(&mut inner.settings, req);

        if !inner.is_active() {
            inner.code = Some(generate_room_code());
            inner.started_at_ms = Some(now_ms);
            inner.guests.clear();
            inner.blocked_ips.clear();
            inner.requests.clear();
        }
        inner.status = PartyStatus::Open;
        inner.updated_at_ms = now_ms;
        inner.refresh_relay();
        Ok(self.publish_locked(&inner))
    }

    pub async fn stop(&self) -> PartyHostState {
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        inner.status = PartyStatus::Inactive;
        inner.jam = None;
        inner.code = None;
        inner.started_at_ms = None;
        inner.guests.clear();
        inner.blocked_ips.clear();
        inner.requests.clear();
        inner.updated_at_ms = now_ms;
        inner.refresh_relay();
        self.publish_locked(&inner)
    }

    pub async fn pause(&self) -> Result<PartyHostState, PartyError> {
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.is_active() {
            return Err(PartyError::new(
                PartyErrorCode::RoomNotActive,
                "No active party room to pause",
            ));
        }
        inner.status = PartyStatus::Paused;
        inner.updated_at_ms = now_ms;
        Ok(self.publish_locked(&inner))
    }

    pub async fn resume(&self) -> Result<PartyHostState, PartyError> {
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.is_active() {
            return Err(PartyError::new(
                PartyErrorCode::RoomNotActive,
                "No active party room to resume",
            ));
        }
        inner.status = PartyStatus::Open;
        inner.updated_at_ms = now_ms;
        Ok(self.publish_locked(&inner))
    }

    pub async fn regenerate_code(&self) -> Result<PartyHostState, PartyError> {
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.is_active() {
            return Err(PartyError::new(
                PartyErrorCode::RoomNotActive,
                "Start a party room before regenerating its code",
            ));
        }
        let prev = inner.code.clone();
        let mut next = generate_room_code();
        if prev.as_deref() == Some(next.as_str()) {
            next = generate_room_code();
        }
        inner.code = Some(next);
        inner.updated_at_ms = now_ms;
        // The old room closes with the old code.
        inner.reset_relay();
        inner.refresh_relay();
        Ok(self.publish_locked(&inner))
    }

    pub async fn update_settings(
        &self,
        req: UpdatePartySettingsRequest,
    ) -> Result<PartyHostState, PartyError> {
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        apply_update_settings(&mut inner.settings, req);
        inner.updated_at_ms = now_ms;
        inner.refresh_relay();
        Ok(self.publish_locked(&inner))
    }

    pub async fn block_guest(&self, guest_id: &str) -> Result<PartyHostState, PartyError> {
        let gid = guest_id.trim();
        if gid.is_empty() {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "guest_id must not be empty",
            ));
        }
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.is_active() {
            return Err(PartyError::new(
                PartyErrorCode::RoomNotActive,
                "No active party room",
            ));
        }
        let Some(guest) = inner.guests.get_mut(gid) else {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "Guest not found in this party room",
            ));
        };
        guest.blocked = true;
        // Everyone on one Wi-Fi reaches a public address from the same IP. While others are at
        // the party from there, only this guest is blocked, not the whole house.
        if let Some(ip) = guest.ip.clone()
            && !is_loopback_ip(&ip)
            && !inner
                .guests
                .values()
                .any(|g| !g.blocked && g.ip.as_deref() == Some(ip.as_str()))
        {
            inner.blocked_ips.insert(ip);
        }
        if let Some(jam) = &mut inner.jam {
            jam.forget_member(gid);
        }
        // Mark their pending party requests dismissed in the visible log.
        for entry in &mut inner.requests {
            if entry.guest_id == gid && entry.status == PartyRequestStatus::Pending {
                entry.status = PartyRequestStatus::Dismissed;
            }
        }
        inner.updated_at_ms = now_ms;
        Ok(self.publish_locked(&inner))
    }

    pub async fn unblock_guest(&self, guest_id: &str) -> Result<PartyHostState, PartyError> {
        let gid = guest_id.trim();
        if gid.is_empty() {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "guest_id must not be empty",
            ));
        }
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.is_active() {
            return Err(PartyError::new(
                PartyErrorCode::RoomNotActive,
                "No active party room",
            ));
        }
        let Some(guest) = inner.guests.get_mut(gid) else {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "Guest not found in this party room",
            ));
        };
        guest.blocked = false;
        let ip_to_unblock = guest.ip.clone();
        if let Some(ip) = ip_to_unblock {
            // Otherwise the address would block them again. Others who are blocked stay blocked.
            inner.blocked_ips.remove(&ip);
        }
        inner.updated_at_ms = now_ms;
        Ok(self.publish_locked(&inner))
    }

    pub async fn dismiss_request(&self, entry_id: u64) -> Result<PartyHostState, PartyError> {
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if let Some(entry) = inner.requests.iter_mut().find(|e| e.id == entry_id) {
            entry.status = PartyRequestStatus::Dismissed;
            inner.updated_at_ms = now_ms;
            return Ok(self.publish_locked(&inner));
        }
        Err(PartyError::new(
            PartyErrorCode::InvalidInput,
            "Queue request not found",
        ))
    }

    // --- The relay's side of the party ---

    /// Sets the addresses parties can use: that of the relay and the owner's own.
    pub async fn set_addresses(&self, relay_server: Option<String>, own_address: Option<String>) {
        let mut inner = self.inner.lock().await;
        if inner.relay.server == relay_server && inner.own_address == own_address {
            return;
        }
        if inner.relay.server != relay_server {
            inner.relay.server = relay_server;
            inner.reset_relay();
            inner.refresh_relay();
        }
        inner.own_address = own_address;
        self.publish_locked(&inner);
    }

    /// Code of the party that should have a room on the relay right now.
    pub async fn code_for_relay(&self) -> Option<String> {
        let inner = self.inner.lock().await;
        inner.code.clone().filter(|_| inner.wants_relay())
    }

    /// Records how the room of the party `code` is doing. Ignored once that party is over.
    pub async fn set_relay_room(
        &self,
        code: &str,
        state: PartyRelayState,
        url: Option<String>,
        message: Option<String>,
    ) {
        let mut inner = self.inner.lock().await;
        if !inner.wants_relay() || !inner.matches_code(code) {
            return;
        }
        let next = PartyRelayStatus {
            server: inner.relay.server.clone(),
            state,
            url,
            message,
        };
        if inner.relay != next {
            inner.relay = next;
            self.publish_locked(&inner);
        }
    }

    /// The room as all guests see it, and what each of them sees besides.
    pub async fn room_view(&self, code: &str) -> Option<PartyRoomView> {
        let player = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.matches_code(code) {
            return None;
        }
        if inner.sync_requests_with_player(&player, now_ms) {
            self.publish_locked(&inner);
        }
        Some(PartyRoomView {
            is_changing: false,
            room: inner.guest_room_snapshot(&player, None, None, now_ms)?,
            guests: inner
                .guests
                .values()
                .map(|guest| inner.guest_view(guest, now_ms))
                .collect(),
        })
    }

    /// One guest's part of [`Self::room_view`].
    pub async fn guest_view(&self, code: &str, guest_id: &str) -> Option<PartyGuestView> {
        let inner = self.inner.lock().await;
        let guest = inner
            .guests
            .get(guest_id)
            .filter(|_| inner.matches_code(code))?;
        Some(inner.guest_view(guest, Utc::now().timestamp_millis()))
    }

    /// Guest joins or refreshes their room snapshot.
    pub async fn guest_room_snapshot(
        &self,
        code: &str,
        guest_id: &str,
        guest_name: Option<&str>,
        remote_ip: Option<&str>,
    ) -> Result<PartyGuestRoomSnapshot, PartyError> {
        let player = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.matches_code(code) {
            return Err(PartyError::new(
                PartyErrorCode::RoomNotFound,
                "This party room is closed or the code is invalid",
            ));
        }
        inner.check_guest_fits(guest_id)?;
        let prev_guests_len = inner.guests.len();
        let prev_name = inner.guests.get(guest_id).map(|g| g.name.clone());
        let synced = inner.sync_requests_with_player(&player, now_ms);
        inner.ensure_guest(guest_id, guest_name, remote_ip, now_ms);
        let guest_changed = inner.guests.len() != prev_guests_len
            || inner.guests.get(guest_id).map(|g| g.name.as_str()) != prev_name.as_deref();
        if synced || guest_changed {
            inner.updated_at_ms = now_ms;
            self.publish_locked(&inner);
        }
        inner
            .guest_room_snapshot(&player, Some(guest_id), remote_ip, now_ms)
            .ok_or_else(|| {
                PartyError::new(
                    PartyErrorCode::RoomNotFound,
                    "This party room is closed or the code is invalid",
                )
            })
    }

    /// Read-only guest room snapshot for SSE broadcasts (does not create new guest entries).
    pub async fn guest_room_snapshot_for_stream(
        &self,
        code: &str,
        guest_id: Option<&str>,
        remote_ip: Option<&str>,
    ) -> Option<PartyGuestRoomSnapshot> {
        let player = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.matches_code(code) {
            return None;
        }
        inner.sync_requests_with_player(&player, now_ms);
        inner.guest_room_snapshot(&player, guest_id, remote_ip, now_ms)
    }

    /// A guest can ask only for what is playing here. Never use guest input as a lookup key.
    pub async fn guest_lyrics(
        &self,
        code: &str,
        guest_id: &str,
        remote_ip: Option<&str>,
    ) -> Result<TrackLyrics, PartyError> {
        let check = async || {
            let inner = self.inner.lock().await;
            if !inner.matches_code(code) || !inner.guests.contains_key(guest_id) {
                return Err(PartyError::new(
                    PartyErrorCode::RoomNotFound,
                    "Join the party first",
                ));
            }
            if inner.is_guest_blocked(guest_id, remote_ip) {
                return Err(PartyError::new(
                    PartyErrorCode::GuestBlocked,
                    "Guest blocked",
                ));
            }
            Ok(())
        };
        check().await?;
        let _turn = self.lyrics_turn.lock().await;
        check().await?;
        let Some(track) = self.adapter.player_snapshot().await.track else {
            return Ok(TrackLyrics::empty(""));
        };
        let mut lyrics =
            self.adapter.lyrics(track).await.map_err(|_| {
                PartyError::new(PartyErrorCode::CommandFailed, "Could not load lyrics")
            })?;
        check().await?;
        // Line times are enough on phones. A syllable-by-syllable answer can exceed a relay frame.
        for line in &mut lyrics.lines {
            line.syllables.clear();
        }
        Ok(lyrics)
    }

    /// Guest searches tracks via the host's Spotify session (or demo catalog).
    pub async fn guest_search(
        &self,
        code: &str,
        guest_id: &str,
        remote_ip: Option<&str>,
        query: &str,
        limit: usize,
    ) -> Result<Vec<SearchTrackItem>, PartyError> {
        let now_ms = Utc::now().timestamp_millis();
        {
            let mut inner = self.inner.lock().await;
            if !inner.matches_code(code) {
                return Err(PartyError::new(
                    PartyErrorCode::RoomNotFound,
                    "This party room is closed or the code is invalid",
                ));
            }
            if inner.is_guest_blocked(guest_id, remote_ip) {
                return Err(PartyError::new(
                    PartyErrorCode::GuestBlocked,
                    "You have been removed from this party room by the host",
                ));
            }
            inner.check_guest_fits(guest_id)?;
            let guest = inner.ensure_guest(guest_id, None, remote_ip, now_ms);
            let searches = &mut guest.search_timestamps_ms;
            if take_from_minute(searches, SEARCH_RATE_MAX_REQUESTS, now_ms).is_err() {
                return Err(PartyError::rate_limited(
                    "Too many searches right now — wait a few seconds and try again",
                    5,
                ));
            }
        }

        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        if trimmed.len() > 200 {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "Search query is too long",
            ));
        }

        self.adapter
            .search_tracks(trimmed.to_string(), limit.clamp(1, 20))
            .await
            .map_err(PartyError::from_player_error)
    }

    /// A guest pauses, skips or seeks, if the host lets guests do that. `seen_uri` is the song they
    /// had on screen: when two press Next together, only one song is skipped.
    pub async fn guest_control(
        &self,
        code: &str,
        guest_id: &str,
        remote_ip: Option<&str>,
        command: PlayerCommand,
        seen_uri: Option<&str>,
    ) -> Result<(), PartyError> {
        let check = |inner: &PartyInner| {
            if !inner.matches_code(code) || !inner.guests.contains_key(guest_id) {
                return Err(PartyError::new(
                    PartyErrorCode::RoomNotFound,
                    "Join the party first",
                ));
            }
            if inner.is_guest_blocked(guest_id, remote_ip) {
                return Err(PartyError::new(
                    PartyErrorCode::GuestBlocked,
                    "You have been removed from this party room by the host",
                ));
            }
            if inner.jam.is_some() || !inner.settings.guests_control {
                return Err(PartyError::new(
                    PartyErrorCode::NotAllowed,
                    "The host keeps the controls to themselves",
                ));
            }
            if inner.status != PartyStatus::Open {
                return Err(PartyError::new(
                    PartyErrorCode::RoomPaused,
                    "The host paused the party",
                ));
            }
            Ok(())
        };
        {
            let now_ms = Utc::now().timestamp_millis();
            let mut inner = self.inner.lock().await;
            check(&inner)?;
            let guest = inner.ensure_guest(guest_id, None, remote_ip, now_ms);
            let controls = &mut guest.control_timestamps_ms;
            take_from_minute(controls, CONTROL_RATE_MAX_REQUESTS, now_ms).map_err(|wait| {
                let message = format!("That was a lot at once. Try again in {wait} s.");
                PartyError::rate_limited(message, wait)
            })?;
        }

        let _turn = self.jam_turn.lock().await;
        let is_about_the_song = matches!(
            command,
            PlayerCommand::Next | PlayerCommand::Previous | PlayerCommand::Seek(_)
        );
        let playing = self.adapter.player_snapshot().await.track.map(|t| t.uri);
        let now_ms = Utc::now().timestamp_millis();
        {
            let mut inner = self.inner.lock().await;
            // The host may have thought otherwise while this guest waited for the others.
            check(&inner)?;
            // A relay cuts the long address of a local file.
            let is_over = |seen: &str| !playing.as_deref().is_some_and(|uri| uri.starts_with(seen));
            if is_about_the_song && seen_uri.is_some_and(is_over) {
                return Ok(());
            }
            if inner.skipped.as_ref().map(|(skipped, _)| skipped) != playing.as_ref() {
                inner.skipped = None;
            }
            if command == PlayerCommand::Next
                && let Some(uri) = playing
            {
                let was_skipped = inner.skipped.as_ref().is_some_and(|(skipped, at_ms)| {
                    *skipped == uri && now_ms.saturating_sub(*at_ms) < SKIP_SETTLES_AFTER_MS
                });
                if was_skipped {
                    return Ok(());
                }
                inner.skipped = Some((uri, now_ms));
            }
        }
        // After a step back, the same song may be skipped again.
        let is_back = command == PlayerCommand::Previous;
        let command = self.adapter.command(command);
        let done = match tokio::time::timeout(COMMAND_TIMEOUT, command).await {
            Ok(done) => done.map_err(PartyError::from_player_error),
            Err(_) => Err(PartyError::new(
                PartyErrorCode::CommandFailed,
                "Spotify didn’t answer. Try again.",
            )),
        };
        if is_back || done.is_err() {
            self.inner.lock().await.skipped = None;
        }
        done
    }

    /// Guest adds a track (by Spotify URI or URL) to the host's Spotify queue.
    pub async fn guest_queue_track(
        &self,
        code: &str,
        guest_id: &str,
        guest_name: Option<&str>,
        remote_ip: Option<&str>,
        raw_track: &str,
        hint: GuestTrackMetadataHint,
    ) -> Result<GuestQueueResponse, PartyError> {
        if self.is_jam() {
            let by = jam::By::Guest(guest_id);
            let queued = self.jam_queue_track(code, by, raw_track, hint, false);
            let (entry, you) = queued.await?;
            return Ok(GuestQueueResponse {
                ok: true,
                entry,
                you,
            });
        }
        let canonical_uri = parse_spotify_track_uri(raw_track).ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::InvalidInput,
                "Enter a valid Spotify track link or spotify:track: URI",
            )
        })?;

        let player_before = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();

        let (device_id, resolved_guest_name) = {
            let mut inner = self.inner.lock().await;
            if !inner.matches_code(code) {
                return Err(PartyError::new(
                    PartyErrorCode::RoomNotFound,
                    "This party room is closed or the code is invalid",
                ));
            }
            if inner.status == PartyStatus::Paused {
                return Err(PartyError::new(
                    PartyErrorCode::RoomPaused,
                    "The host has paused new song requests",
                ));
            }
            if inner.is_guest_blocked(guest_id, remote_ip) {
                return Err(PartyError::new(
                    PartyErrorCode::GuestBlocked,
                    "You have been removed from this party room by the host",
                ));
            }

            inner.check_guest_fits(guest_id)?;
            inner.sync_requests_with_player(&player_before, now_ms);

            if inner.settings.require_name {
                let supplied = guest_name.and_then(sanitize_guest_name);
                let has_existing_custom = inner
                    .guests
                    .get(guest_id)
                    .is_some_and(|g| !g.name.is_empty() && !g.name.starts_with("Guest "));
                if supplied.is_none() && !has_existing_custom {
                    return Err(PartyError::new(
                        PartyErrorCode::NameRequired,
                        "Enter your name before adding songs",
                    ));
                }
            }

            let cooldown_rem = inner.cooldown_remaining_secs(guest_id, now_ms);
            if cooldown_rem > 0 {
                return Err(PartyError::rate_limited(
                    format!("Slow down — you can add another song in {cooldown_rem}s"),
                    cooldown_rem,
                ));
            }

            let active_count = inner.pending_count_for_guest(guest_id);
            if active_count >= inner.settings.max_tracks_per_guest {
                return Err(PartyError::new(
                    PartyErrorCode::GuestQueueLimit,
                    format!(
                        "You already have {} {} in the queue (limit: {}). Wait for one to play!",
                        active_count,
                        if active_count == 1 { "song" } else { "songs" },
                        inner.settings.max_tracks_per_guest
                    ),
                ));
            }

            if !inner.settings.allow_duplicates {
                let playing_same = player_before
                    .track
                    .as_ref()
                    .is_some_and(|t| t.uri == canonical_uri);
                let pending_same = inner.requests.iter().any(|e| {
                    e.track_uri == canonical_uri
                        && matches!(
                            e.status,
                            PartyRequestStatus::Pending | PartyRequestStatus::Playing
                        )
                });
                if playing_same || pending_same {
                    return Err(PartyError::new(
                        PartyErrorCode::DuplicateTrack,
                        "That song is already playing or up next in the party queue",
                    ));
                }
            }

            let guest_name = inner
                .ensure_guest(guest_id, guest_name, remote_ip, now_ms)
                .name
                .clone();
            (inner.settings.device_id.clone(), guest_name)
        };

        let mut entry = self.describe_track(canonical_uri.clone(), hint).await;
        // Queue onto the host's Spotify device (or DemoPlayer).
        let (queued_uri, _player_after) = self
            .adapter
            .add_to_queue(canonical_uri, device_id)
            .await
            .map_err(PartyError::from_player_error)?;
        entry.track_uri = queued_uri;
        entry.guest_id = guest_id.to_string();
        entry.guest_name = resolved_guest_name;

        let queued_now = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        // Re-check room is still active after the async Spotify call.
        if !inner.matches_code(code) {
            return Err(PartyError::new(
                PartyErrorCode::RoomNotFound,
                "This party room was closed",
            ));
        }

        entry.id = inner.next_entry_id;
        entry.queued_at_ms = queued_now;
        inner.next_entry_id = inner.next_entry_id.saturating_add(1);
        let mut item = PublicPartyRequestItem::from(&entry);
        item.is_mine = true;
        inner.requests.push_back(entry);
        while inner.requests.len() > MAX_QUEUE_LOG_ENTRIES {
            inner.requests.pop_front();
        }

        let guest = inner.ensure_guest(guest_id, guest_name, remote_ip, queued_now);
        guest.queued_total = guest.queued_total.saturating_add(1);
        guest.last_queued_at_ms = Some(queued_now);
        inner.updated_at_ms = queued_now;

        let you = inner.guest_self_status(guest_id, remote_ip, queued_now);
        self.publish_locked(&inner);

        Ok(GuestQueueResponse {
            ok: true,
            entry: item,
            you,
        })
    }

    /// A queue entry for a track, named by Spotify if possible and by whoever wants it if not.
    /// Who that is and when it was added is left open.
    async fn describe_track(
        &self,
        track_uri: String,
        hint: GuestTrackMetadataHint,
    ) -> PartyQueueEntry {
        let looked_up = self
            .adapter
            .lookup_track(track_uri.clone())
            .await
            .ok()
            .flatten();
        let track_name = looked_up
            .as_ref()
            .map(|t| t.name.clone())
            .or_else(|| non_empty_trimmed(hint.name))
            .unwrap_or_else(|| track_uri.clone());
        let artist_name = looked_up
            .as_ref()
            .map(|t| t.all_artists.clone())
            .filter(|s| !s.is_empty())
            .or_else(|| non_empty_trimmed(hint.artist_name))
            .unwrap_or_else(|| "Spotify".to_string());
        let album_name = looked_up
            .as_ref()
            .and_then(|t| t.album_name.clone())
            .or_else(|| non_empty_trimmed(hint.album_name));
        let cover_url = looked_up
            .as_ref()
            .and_then(|t| t.cover_url.clone())
            .or_else(|| non_empty_trimmed(hint.cover_url));
        let duration_ms = looked_up
            .as_ref()
            .and_then(|t| t.duration_ms)
            .or(hint.duration_ms);
        let spotify_url = looked_up
            .as_ref()
            .map(|t| t.spotify_url.clone())
            .unwrap_or_else(|| spotify_track_web_url(&track_uri));

        PartyQueueEntry {
            id: 0,
            track_uri,
            track_name,
            artist_name,
            album_name,
            cover_url,
            duration_ms,
            spotify_url,
            guest_id: String::new(),
            guest_name: String::new(),
            queued_at_ms: 0,
            status: PartyRequestStatus::Pending,
        }
    }
}

fn non_empty_trimmed(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn sanitize_guest_name(raw: &str) -> Option<String> {
    let collapsed: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.is_empty() {
        return None;
    }
    let truncated: String = collapsed.chars().take(MAX_GUEST_NAME_LEN).collect();
    Some(truncated)
}

fn sanitize_room_name(raw: Option<String>) -> Option<String> {
    let raw = raw?;
    let collapsed: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.is_empty() {
        None
    } else {
        Some(collapsed.chars().take(MAX_ROOM_NAME_LEN).collect())
    }
}

fn host_name_of(url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    Some(host.trim_end_matches('.').to_ascii_lowercase())
}

/// Counts one more, unless there were `limit` of them in the last minute. Then it says after how
/// many seconds there is room again.
fn take_from_minute(
    timestamps_ms: &mut VecDeque<i64>,
    limit: usize,
    now_ms: i64,
) -> Result<(), u64> {
    while timestamps_ms
        .front()
        .is_some_and(|at_ms| now_ms.saturating_sub(*at_ms) > 60_000)
    {
        timestamps_ms.pop_front();
    }
    if timestamps_ms.len() >= limit
        && let Some(oldest) = timestamps_ms.front()
    {
        let wait_ms = 60_000 - now_ms.saturating_sub(*oldest);
        return Err(wait_ms.unsigned_abs().div_ceil(1_000).max(1));
    }
    timestamps_ms.push_back(now_ms);
    Ok(())
}

fn apply_start_settings(settings: &mut PartySettings, req: StartPartyRequest) {
    if let Some(room_name) = req.room_name {
        settings.room_name = sanitize_room_name(Some(room_name));
    }
    if let Some(limit) = req.max_tracks_per_guest {
        settings.max_tracks_per_guest = limit.clamp(MIN_MAX_TRACKS_PER_GUEST, MAX_MAX_TRACKS_PER_GUEST);
    }
    if let Some(cooldown) = req.cooldown_secs {
        settings.cooldown_secs = cooldown.min(MAX_COOLDOWN_SECS);
    }
    if let Some(allow_duplicates) = req.allow_duplicates {
        settings.allow_duplicates = allow_duplicates;
    }
    if let Some(require_name) = req.require_name {
        settings.require_name = require_name;
    }
    if let Some(guests_control) = req.guests_control {
        settings.guests_control = guests_control;
    }
    if let Some(device_id) = req.device_id {
        settings.device_id = non_empty_trimmed(Some(device_id));
    }
    if let Some(guests_via) = req.guests_via {
        settings.guests_via = guests_via;
    }
}

fn apply_update_settings(settings: &mut PartySettings, req: UpdatePartySettingsRequest) {
    if let Some(room_name) = req.room_name {
        settings.room_name = sanitize_room_name(room_name);
    }
    if let Some(limit) = req.max_tracks_per_guest {
        settings.max_tracks_per_guest = limit.clamp(MIN_MAX_TRACKS_PER_GUEST, MAX_MAX_TRACKS_PER_GUEST);
    }
    if let Some(cooldown) = req.cooldown_secs {
        settings.cooldown_secs = cooldown.min(MAX_COOLDOWN_SECS);
    }
    if let Some(allow_duplicates) = req.allow_duplicates {
        settings.allow_duplicates = allow_duplicates;
    }
    if let Some(require_name) = req.require_name {
        settings.require_name = require_name;
    }
    if let Some(guests_control) = req.guests_control {
        settings.guests_control = guests_control;
    }
    if let Some(device_id) = req.device_id {
        settings.device_id = non_empty_trimmed(device_id);
    }
    if let Some(guests_via) = req.guests_via {
        settings.guests_via = guests_via;
    }
}

pub fn normalize_room_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

fn base64url_value(b: u8) -> usize {
    match b {
        b'A'..=b'Z' => (b - b'A') as usize,
        b'a'..=b'z' => (b - b'a' + 26) as usize,
        b'0'..=b'9' => (b - b'0' + 52) as usize,
        b'-' => 62,
        _ => 63,
    }
}

/// Whether `text` is a room code exactly as [`generate_room_code`] writes it.
pub fn is_room_code(text: &str) -> bool {
    text.len() == ROOM_CODE_LEN && text.bytes().all(|b| ROOM_CODE_ALPHABET.contains(&b))
}

/// Generates an unambiguous 8-character room code (40 bits of OS CSPRNG entropy, zero modulo bias).
pub fn generate_room_code() -> String {
    let token = CsrfToken::new_random();
    let bytes = token.secret().as_bytes();
    let mut code = String::with_capacity(ROOM_CODE_LEN);
    for &b in bytes.iter().take(ROOM_CODE_LEN) {
        let idx = base64url_value(b) & 31;
        code.push(ROOM_CODE_ALPHABET[idx] as char);
    }
    code
}

/// Generates a random guest identifier (`g_<16 base64url chars>`).
pub fn generate_guest_id() -> String {
    let token = CsrfToken::new_random();
    let suffix: String = token
        .secret()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(16)
        .collect();
    format!("g_{suffix}")
}

fn is_loopback_ip(raw: &str) -> bool {
    raw.trim()
        .parse::<IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::{NamedUri, PlayerTrack};

    struct MockAdapter {
        snapshot: Mutex<PlayerSnapshot>,
        queued: Mutex<Vec<(String, Option<String>)>>,
        catalog: Vec<SearchTrackItem>,
    }

    impl MockAdapter {
        fn new() -> Self {
            let track_1 = SearchTrackItem {
                uri: "spotify:track:1111111111111111111111".to_string(),
                name: "Midnight City".to_string(),
                artists: vec![NamedUri {
                    uri: "spotify:artist:m83".to_string(),
                    name: "M83".to_string(),
                }],
                all_artists: "M83".to_string(),
                album_name: Some("Hurry Up, We're Dreaming".to_string()),
                cover_url: Some("https://example.com/1.jpg".to_string()),
                duration_ms: Some(243_000),
                explicit: Some(false),
                spotify_url: "https://open.spotify.com/track/1111111111111111111111".to_string(),
            };
            let track_2 = SearchTrackItem {
                uri: "spotify:track:2222222222222222222222".to_string(),
                name: "Digital Love".to_string(),
                artists: vec![NamedUri {
                    uri: "spotify:artist:dp".to_string(),
                    name: "Daft Punk".to_string(),
                }],
                all_artists: "Daft Punk".to_string(),
                album_name: Some("Discovery".to_string()),
                cover_url: Some("https://example.com/2.jpg".to_string()),
                duration_ms: Some(298_000),
                explicit: Some(false),
                spotify_url: "https://open.spotify.com/track/2222222222222222222222".to_string(),
            };
            let track_3 = SearchTrackItem {
                uri: "spotify:track:3333333333333333333333".to_string(),
                name: "Instant Crush".to_string(),
                artists: vec![NamedUri {
                    uri: "spotify:artist:dp".to_string(),
                    name: "Daft Punk".to_string(),
                }],
                all_artists: "Daft Punk".to_string(),
                album_name: Some("Random Access Memories".to_string()),
                cover_url: Some("https://example.com/3.jpg".to_string()),
                duration_ms: Some(337_000),
                explicit: Some(false),
                spotify_url: "https://open.spotify.com/track/3333333333333333333333".to_string(),
            };

            Self {
                snapshot: Mutex::new(PlayerSnapshot {
                    connected: true,
                    is_playing: true,
                    track: Some(PlayerTrack {
                        uri: "spotify:track:0000000000000000000000".to_string(),
                        name: "Opening Track".to_string(),
                        artists: vec![],
                        all_artists: "Host Artist".to_string(),
                        album: None,
                        cover_url: None,
                        duration_ms: 200_000,
                        item_type: "track".to_string(),
                        spotify_url: "https://open.spotify.com/track/0000000000000000000000"
                            .to_string(),
                    }),
                    ..PlayerSnapshot::default()
                }),
                queued: Mutex::new(Vec::new()),
                catalog: vec![track_1, track_2, track_3],
            }
        }

        async fn set_current_track(&self, uri: &str) {
            let mut snap = self.snapshot.lock().await;
            if let Some(track) = snap.track.as_mut() {
                track.uri = uri.to_string();
            }
        }
    }

    impl PartyPlayerAdapter for MockAdapter {
        fn add_to_queue(
            &self,
            track_uri: String,
            device_id: Option<String>,
        ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>> {
            Box::pin(async move {
                self.queued.lock().await.push((track_uri.clone(), device_id));
                let snap = self.snapshot.lock().await.clone();
                Ok((track_uri, snap))
            })
        }

        fn search_tracks(
            &self,
            query: String,
            limit: usize,
        ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>> {
            Box::pin(async move {
                let q = query.to_lowercase();
                let res = self
                    .catalog
                    .iter()
                    .filter(|t| {
                        t.name.to_lowercase().contains(&q)
                            || t.all_artists.to_lowercase().contains(&q)
                    })
                    .take(limit)
                    .cloned()
                    .collect();
                Ok(res)
            })
        }

        fn lookup_track(
            &self,
            track_uri: String,
        ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>> {
            Box::pin(async move {
                Ok(self.catalog.iter().find(|t| t.uri == track_uri).cloned())
            })
        }

        fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
            Box::pin(async move { self.snapshot.lock().await.clone() })
        }
    }

    #[tokio::test]
    async fn room_lifecycle_start_pause_resume_regenerate_stop() {
        let adapter = Arc::new(MockAdapter::new());
        let mgr = PartyManager::new(adapter, PartyNetworkInfo::default());

        assert!(!mgr.host_state().await.active);
        assert!(mgr.guard_snapshot().active_code.is_none());

        let started = mgr
            .start(
                StartPartyRequest {
                    room_name: Some("Friday Vinyl".to_string()),
                    max_tracks_per_guest: Some(2),
                    cooldown_secs: Some(0),
                    guests_via: Some(GuestsVia::OwnAddress),
                    ..Default::default()
                },
                Some("Alex".to_string()),
            )
            .await
            .expect("start party");
        assert!(started.active);
        assert_eq!(started.status, PartyStatus::Open);
        let code1 = started.code.clone().expect("room code");
        assert_eq!(code1.len(), ROOM_CODE_LEN);

        // Pause blocks queuing but keeps room visible
        let paused = mgr.pause().await.expect("pause");
        assert_eq!(paused.status, PartyStatus::Paused);
        let err = mgr
            .guest_queue_track(
                &code1,
                "g_1",
                Some("Sam"),
                None,
                "spotify:track:1111111111111111111111",
                GuestTrackMetadataHint::default(),
            )
            .await
            .unwrap_err();
        assert_eq!(err.code, PartyErrorCode::RoomPaused);

        // Resume restores queuing
        let resumed = mgr.resume().await.expect("resume");
        assert_eq!(resumed.status, PartyStatus::Open);

        // Regenerate invalidates old code immediately
        let regen = mgr.regenerate_code().await.expect("regenerate");
        let code2 = regen.code.clone().expect("new code");
        assert_ne!(code1, code2);
        let err = mgr
            .guest_room_snapshot(&code1, "g_1", None, None)
            .await
            .unwrap_err();
        assert_eq!(err.code, PartyErrorCode::RoomNotFound);
        assert!(mgr.guest_room_snapshot(&code2, "g_1", None, None).await.is_ok());

        // Stop closes room & clears guard cache
        let stopped = mgr.stop().await;
        assert!(!stopped.active);
        assert_eq!(stopped.status, PartyStatus::Inactive);
        assert!(mgr.guard_snapshot().active_code.is_none());
    }

    #[tokio::test]
    async fn enforces_per_guest_cap_duplicates_cooldown_and_block() {
        let adapter = Arc::new(MockAdapter::new());
        let adapter_dyn: Arc<dyn PartyPlayerAdapter> = adapter.clone();
        let mgr = PartyManager::new(adapter_dyn, PartyNetworkInfo::default());
        let started = mgr
            .start(
                StartPartyRequest {
                    max_tracks_per_guest: Some(2),
                    cooldown_secs: Some(0),
                    allow_duplicates: Some(false),
                    ..Default::default()
                },
                None,
            )
            .await
            .expect("start");
        let code = started.code.unwrap();

        // Guest 1 queues track 1 via Spotify share URL
        let q1 = mgr
            .guest_queue_track(
                &code,
                "g_alice",
                Some("Alice"),
                Some("192.168.1.50"),
                "https://open.spotify.com/track/1111111111111111111111?si=demo",
                GuestTrackMetadataHint::default(),
            )
            .await
            .expect("queue track 1");
        assert_eq!(q1.entry.track_name, "Midnight City");
        assert_eq!(q1.you.active_queued, 1);

        // Duplicate rejected
        let dup = mgr
            .guest_queue_track(
                &code,
                "g_bob",
                Some("Bob"),
                Some("192.168.1.51"),
                "spotify:track:1111111111111111111111",
                GuestTrackMetadataHint::default(),
            )
            .await
            .unwrap_err();
        assert_eq!(dup.code, PartyErrorCode::DuplicateTrack);

        // Guest 1 queues track 2 -> reaches cap of 2
        let q2 = mgr
            .guest_queue_track(
                &code,
                "g_alice",
                Some("Alice"),
                Some("192.168.1.50"),
                "spotify:track:2222222222222222222222",
                GuestTrackMetadataHint::default(),
            )
            .await
            .expect("queue track 2");
        assert_eq!(q2.you.active_queued, 2);

        // Guest 1's 3rd track hits GuestQueueLimit
        let cap_err = mgr
            .guest_queue_track(
                &code,
                "g_alice",
                Some("Alice"),
                Some("192.168.1.50"),
                "spotify:track:3333333333333333333333",
                GuestTrackMetadataHint::default(),
            )
            .await
            .unwrap_err();
        assert_eq!(cap_err.code, PartyErrorCode::GuestQueueLimit);

        // Enable cooldown -> Guest 2 gets rate-limited on rapid second queue
        mgr.update_settings(UpdatePartySettingsRequest {
            cooldown_secs: Some(30),
            ..Default::default()
        })
        .await
        .expect("set cooldown");
        mgr.guest_queue_track(
            &code,
            "g_bob",
            Some("Bob"),
            Some("192.168.1.51"),
            "spotify:track:3333333333333333333333",
            GuestTrackMetadataHint::default(),
        )
        .await
        .expect("bob queues track 3");

        let rl = mgr
            .guest_queue_track(
                &code,
                "g_bob",
                Some("Bob"),
                Some("192.168.1.51"),
                "spotify:track:4444444444444444444444",
                GuestTrackMetadataHint::default(),
            )
            .await
            .unwrap_err();
        assert_eq!(rl.code, PartyErrorCode::RateLimited);
        assert!(rl.retry_after_secs.unwrap_or(0) >= 1);

        // Host blocks Alice -> blocked both by guest_id AND by her non-loopback IP
        mgr.block_guest("g_alice").await.expect("block alice");
        let blk1 = mgr
            .guest_search(&code, "g_alice", Some("192.168.1.50"), "daft", 5)
            .await
            .unwrap_err();
        assert_eq!(blk1.code, PartyErrorCode::GuestBlocked);
        let blk2 = mgr
            .guest_search(&code, "g_alice_incognito", Some("192.168.1.50"), "daft", 5)
            .await
            .unwrap_err();
        assert_eq!(blk2.code, PartyErrorCode::GuestBlocked);

        // Host unblocks Alice -> can search again
        mgr.unblock_guest("g_alice").await.expect("unblock alice");
        let results = mgr
            .guest_search(&code, "g_alice", Some("192.168.1.50"), "daft", 5)
            .await
            .expect("search after unblock");
        assert_eq!(results.len(), 2);

        // Without the block, others at her address are welcome again too
        assert!(
            mgr.guest_search(&code, "g_alice_incognito", Some("192.168.1.50"), "daft", 5)
                .await
                .is_ok()
        );

        // Now somebody else is there, so only she has to go
        mgr.block_guest("g_alice").await.expect("block alice again");
        for (guest, is_blocked) in [("g_alice", true), ("g_alice_incognito", false)] {
            let search = mgr.guest_search(&code, guest, Some("192.168.1.50"), "daft", 5);
            assert_eq!(search.await.is_err(), is_blocked, "{guest}");
        }

        // Playing track updates status via sync
        adapter
            .set_current_track("spotify:track:3333333333333333333333")
            .await;
        let _ = mgr.host_state().await;
    }

    #[tokio::test]
    async fn a_party_has_room_for_a_limited_number_of_guests() {
        let adapter = Arc::new(MockAdapter::new());
        let mgr = PartyManager::new(adapter, PartyNetworkInfo::default());
        let started = mgr.start(StartPartyRequest::default(), None).await.unwrap();
        let code = started.code.unwrap();
        let join = async |guest: String| mgr.guest_room_snapshot(&code, &guest, None, None).await;
        for i in 0..MAX_GUESTS {
            join(format!("g_{i}")).await.unwrap();
        }
        let refused = join("g_late".to_string()).await.unwrap_err();
        assert_eq!(refused.code, PartyErrorCode::RoomFull);
        assert!(join("g_0".to_string()).await.is_ok(), "who is in stays in");

        let view = mgr.room_view(&code).await.unwrap();
        assert_eq!(view.guests.len(), MAX_GUESTS);
        assert!(view.room.you.is_none());
    }

    #[test]
    fn only_null_clears_a_setting() {
        let parse = |json| serde_json::from_str::<UpdatePartySettingsRequest>(json).unwrap();
        assert_eq!(parse("{}").room_name, None);
        assert_eq!(parse(r#"{"room_name":null}"#).room_name, Some(None));
        let set = parse(r#"{"room_name":"Friday"}"#).room_name;
        assert_eq!(set, Some(Some("Friday".to_string())));
    }

    #[test]
    fn a_page_from_before_guests_via_gets_no_relay_it_did_not_want() {
        for json in [r#"{"use_relay":false}"#, r#"{"public_url":"https://a.example"}"#] {
            assert!(serde_json::from_str::<StartPartyRequest>(json).is_err(), "{json}");
            assert!(
                serde_json::from_str::<UpdatePartySettingsRequest>(json).is_err(),
                "{json}"
            );
        }
    }

    #[tokio::test]
    async fn guests_are_sent_to_the_own_address_only_when_the_host_wants_that() {
        let mgr = PartyManager::new(Arc::new(MockAdapter::new()), PartyNetworkInfo::default());
        let own = || Some("https://Jukebox.example.com:8443/".to_string());
        mgr.set_addresses(Some("https://relay.example".to_string()), own())
            .await;
        let state = mgr.start(StartPartyRequest::default(), None).await.unwrap();
        assert_eq!(state.own_address, own());
        assert!(mgr.code_for_relay().await.is_some(), "the relay is the default");
        assert_eq!(mgr.guard_snapshot().own_address_host, None);

        let via = async |guests_via| {
            let request = UpdatePartySettingsRequest {
                guests_via: Some(guests_via),
                ..Default::default()
            };
            mgr.update_settings(request).await.unwrap()
        };
        via(GuestsVia::OwnAddress).await;
        assert_eq!(mgr.code_for_relay().await, None);
        assert_eq!(
            mgr.guard_snapshot().own_address_host.as_deref(),
            Some("jukebox.example.com")
        );

        // Without an address the relay does not step in: the host has turned it down.
        mgr.set_addresses(Some("https://relay.example".to_string()), None)
            .await;
        assert_eq!(mgr.code_for_relay().await, None);
        assert_eq!(mgr.guard_snapshot().own_address_host, None);

        via(GuestsVia::Local).await;
        assert_eq!(mgr.code_for_relay().await, None);
    }

    #[test]
    fn a_container_does_not_offer_its_own_address() {
        let everywhere = IpAddr::V4(Ipv4Addr::UNSPECIFIED);
        let inside = PartyNetworkInfo::from_bind(RunsAs::Container, everywhere, 8787, Vec::new());
        assert_eq!((inside.lan_ip, inside.suggested_lan_url), (None, None));

        let fixed = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5));
        let outside = PartyNetworkInfo::from_bind(RunsAs::Program, fixed, 8787, Vec::new());
        assert_eq!(
            outside.suggested_lan_url.as_deref(),
            Some("http://192.168.1.5:8787")
        );
    }
}
