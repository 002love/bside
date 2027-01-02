use std::fmt;

use bytes::Bytes;
use chrono::Utc;
use http::header::{ACCEPT, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, HeaderValue};
use http::{Method, Request};
use librespot_core::{
    Error as LibrespotError,
    dealer::protocol::TransferOptions,
    error::ErrorKind,
    session::Session,
    spclient::{CLIENT_TOKEN, TransferRequest},
};
use librespot_protocol::{
    connect::{Cluster, DeviceInfo, SetVolumeCommand},
    devices::DeviceType,
    player::{PlayerState, ProvidedTrack, Restrictions},
};
use protobuf::Message;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::crossfade::{MAX_CROSSFADE_MS, full_duration_ms, planned_end_ms, skipped_intro_ms};
use super::dj::{
    DJ_UNAVAILABLE_MESSAGE, DjNow, dj_now, dj_uri, fetch_session_url, jump_json, request_json,
    start_request_json,
};
use super::models::{
    NamedUri, SPOTIFY_VOICE_CLIP_PREFIX, classify_context_type, is_spotify_dj_context,
    normalize_context_uri,
};
use super::own_observer::read_cluster;
use super::realtime::percent_encode_path_segment;
use super::service::ServiceError;
use super::social_connect::send_session_command;
use crate::library::model::LIKED_SONGS_URI;

/// Where Spotify keeps its picture of the DJ. Covers are elsewhere.
const DJ_PICTURES: &str = "https://lexicon-assets.spotifycdn.com/";
const DJ_NARRATOR: &str = "DJ X";
const CLIP_TITLE: &str = "Up next";
/// A player only knows it while it mixes.
const MIX_SIGNAL: &str = "mix-state";
pub const MAX_SPOTIFY_VOLUME: u32 = 65_535;
const MAX_QUEUE_NEXT_ITEMS: usize = 20;
/// The whole queue goes to the player with every change of it.
pub const MAX_QUEUED_AT_ONCE: usize = 100;
/// How long after the expected end of a song the news of the next one may take.
const NEWS_MS: i64 = 2_000;

/// What the player that bside brings along calls itself in Spotify's list of devices.
const SOLOIST_BRAND: &str = "Soloist";

/// The player option that Smart Shuffle is, and its value when it is on.
pub(crate) const CONTEXT_ENHANCEMENT: &str = "context_enhancement";
pub(crate) const WITH_PICKS: &str = "RECOMMENDATION";
/// Where the player says that a song came from.
const SMART_SHUFFLE_PROVIDER: &str = "enhanced_recommendation";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RepeatMode {
    #[default]
    Off,
    Context,
    Track,
}

impl RepeatMode {
    #[allow(dead_code)]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Context => "context",
            Self::Track => "track",
        }
    }
}

impl fmt::Display for RepeatMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// What the shuffle button can be set to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ShuffleMode {
    #[default]
    Off,
    On,
    /// Songs from Spotify that go with the playlist come in between.
    Smart,
}

impl ShuffleMode {
    pub fn new(is_on: bool, is_smart: bool) -> Self {
        match (is_on, is_smart) {
            (false, _) => Self::Off,
            (true, false) => Self::On,
            (true, true) => Self::Smart,
        }
    }

    pub fn is_on(self) -> bool {
        self != Self::Off
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerDevice {
    pub id: String,
    pub name: String,
    pub device_type: String,
    pub is_active: bool,
    pub is_private_session: bool,
    #[serde(default)]
    pub is_social_connect: bool,
    pub is_restricted: bool,
    pub is_offline: bool,
    pub volume_percent: u8,
    pub volume_raw: u32,
    pub supports_volume: bool,
    pub volume_steps: i32,
    /// The player that bside brings along, on this machine or another one.
    #[serde(skip)]
    pub is_soloist: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerTrack {
    pub uri: String,
    pub name: String,
    pub artists: Vec<NamedUri>,
    pub all_artists: String,
    pub album: Option<NamedUri>,
    pub cover_url: Option<String>,
    pub duration_ms: i64,
    pub item_type: String,
    pub spotify_url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerContext {
    pub uri: String,
    pub name: Option<String>,
    pub context_type: String,
    pub image_url: Option<String>,
}

impl PlayerContext {
    pub fn liked_songs() -> Self {
        Self {
            uri: LIKED_SONGS_URI.to_string(),
            name: Some("Liked Songs".to_string()),
            context_type: "liked_songs".to_string(),
            image_url: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerQueueItem {
    pub uri: String,
    pub name: String,
    pub artist_name: String,
    /// The artists with their addresses, as far as they are known.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artists: Vec<NamedUri>,
    pub album_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_uri: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
    pub item_type: String,
    /// Somebody explicitly added this occurrence, regardless of its position or whether it has an id.
    #[serde(default)]
    pub is_queued: bool,
    /// Its place in the queue, to move it or take it out again. Only for what somebody put there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_id: Option<String>,
    /// The original playlist row, for skipping to a particular copy without making it removable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_uid: Option<String>,
    /// Position in the active preview, so a pick can name a particular copy of a song.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order_index: Option<usize>,
    /// Smart Shuffle put it in between, it is not in the playlist.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_pick: bool,
}

/// How Spotify got to a track.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum TrackSource {
    /// From a playlist, an album or a search, by itself or because somebody picked it.
    #[default]
    Context,
    /// Somebody put it into the queue.
    Queue,
    /// Spotify's own idea of what goes with the last songs.
    Autoplay,
    /// The same, but in the middle of a playlist: Smart Shuffle.
    SmartShuffle,
    /// It belongs to the playlist, but waits in the queue: bside put it there to go on in an order
    /// that is not the one of the playlist.
    Handed,
}

/// A song that comes later, and how it got there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NextSong {
    pub uri: String,
    pub source: TrackSource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerRestrictions {
    pub can_pause: bool,
    pub can_resume: bool,
    pub can_seek: bool,
    pub can_skip_next: bool,
    pub can_skip_prev: bool,
    pub can_toggle_shuffle: bool,
    /// Spotify has songs that go with what plays. Only for playlists and Liked Songs.
    #[serde(default)]
    pub can_smart_shuffle: bool,
    pub can_toggle_repeat_context: bool,
    pub can_toggle_repeat_track: bool,
    pub can_add_to_queue: bool,
    pub can_transfer: bool,
    /// The DJ can switch to a different vibe right now (`jump` signal).
    #[serde(default)]
    pub can_dj_jump: bool,
}

impl Default for PlayerRestrictions {
    fn default() -> Self {
        Self {
            can_pause: true,
            can_resume: true,
            can_seek: true,
            can_skip_next: true,
            can_skip_prev: true,
            can_toggle_shuffle: true,
            can_smart_shuffle: false,
            can_toggle_repeat_context: true,
            can_toggle_repeat_track: true,
            can_add_to_queue: true,
            can_transfer: true,
            can_dj_jump: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlayerSnapshot {
    pub connected: bool,
    pub updated_at_ms: i64,
    pub active_device_id: Option<String>,
    pub devices: Vec<PlayerDevice>,
    pub is_playing: bool,
    pub is_paused: bool,
    pub is_buffering: bool,
    pub playback_speed: f64,
    pub position_ms: i64,
    pub position_timestamp_ms: i64,
    pub duration_ms: i64,
    /// Where Spotify goes on to the next song, if we expect that before the end.
    pub plays_until_ms: Option<i64>,
    /// How much of its beginning a planned mix left out.
    #[serde(skip)]
    pub skipped_intro_ms: i64,
    pub shuffle: bool,
    /// Only together with `shuffle`.
    #[serde(default)]
    pub smart_shuffle: bool,
    pub repeat_mode: RepeatMode,
    pub track: Option<PlayerTrack>,
    #[serde(skip)]
    pub source: TrackSource,
    /// What comes next as far as Spotify says, for whoever keeps an order of their own.
    #[serde(skip)]
    pub next: Vec<NextSong>,
    /// The last song from the playlist itself that was on before this one.
    #[serde(skip)]
    pub came_from: Option<String>,
    /// What the player calls the row of the playlist that is on.
    #[serde(skip)]
    pub row_uid: Option<String>,
    /// Also distinguishes two consecutive queue entries for the same recording.
    #[serde(skip)]
    pub track_instance: String,
    /// Another one for everything that is started. It stays while a player goes on by itself.
    #[serde(skip)]
    pub session: String,
    pub context: Option<PlayerContext>,
    /// Only while the DJ is on.
    #[serde(skip)]
    pub dj: Option<DjNow>,
    pub queue_next: Vec<PlayerQueueItem>,
    /// Number of manually added songs. They can be interleaved with context songs.
    pub queued: usize,
    pub restrictions: PlayerRestrictions,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_quality: Option<crate::soloist::quality::StreamInfo>,
}

impl Default for PlayerSnapshot {
    fn default() -> Self {
        Self {
            connected: false,
            updated_at_ms: 0,
            active_device_id: None,
            devices: Vec::new(),
            is_playing: false,
            is_paused: false,
            is_buffering: false,
            playback_speed: 1.0,
            position_ms: 0,
            position_timestamp_ms: 0,
            duration_ms: 0,
            plays_until_ms: None,
            skipped_intro_ms: 0,
            shuffle: false,
            smart_shuffle: false,
            repeat_mode: RepeatMode::Off,
            track: None,
            source: TrackSource::default(),
            next: Vec::new(),
            came_from: None,
            row_uid: None,
            track_instance: String::new(),
            session: String::new(),
            context: None,
            dj: None,
            queue_next: Vec::new(),
            queued: 0,
            restrictions: PlayerRestrictions::default(),
            audio_quality: None,
        }
    }
}

/// Maximum drift (in ms) between interpolated playback position and a new snapshot before
/// an SSE update is emitted. Small enough to keep lyric highlighting tight, large enough
/// to absorb Spotify Connect heartbeat clock jitter.
pub(crate) const POSITION_DRIFT_TOLERANCE_MS: i64 = 150;

pub(crate) fn same_playback_position(
    is_advancing: bool,
    playback_speed: f64,
    pos_a: i64,
    anchor_a: i64,
    pos_b: i64,
    anchor_b: i64,
) -> bool {
    if !is_advancing {
        return pos_a == pos_b;
    }
    if anchor_a <= 0 && anchor_b <= 0 {
        return pos_a == pos_b;
    }
    if anchor_a <= 0 || anchor_b <= 0 {
        return false;
    }
    if pos_a == pos_b && anchor_a == anchor_b {
        return true;
    }
    let speed = if playback_speed > 0.0 && playback_speed.is_finite() {
        playback_speed
    } else {
        1.0
    };
    let elapsed = anchor_b.saturating_sub(anchor_a);
    let expected = pos_a.saturating_add((elapsed as f64 * speed).round() as i64);
    pos_b.saturating_sub(expected).abs() <= POSITION_DRIFT_TOLERANCE_MS
}

impl PlayerSnapshot {
    /// Whether `self` and `other` represent the same client-visible playback state, ignoring
    /// heartbeat `updated_at_ms` bumps and normal playback progression along the same timeline.
    pub fn same_state(&self, other: &Self) -> bool {
        if self.connected != other.connected
            || self.active_device_id != other.active_device_id
            || self.devices != other.devices
            || self.is_playing != other.is_playing
            || self.is_paused != other.is_paused
            || self.is_buffering != other.is_buffering
            || self.playback_speed != other.playback_speed
            || self.duration_ms != other.duration_ms
            || self.plays_until_ms != other.plays_until_ms
            || self.shuffle != other.shuffle
            || self.smart_shuffle != other.smart_shuffle
            || self.repeat_mode != other.repeat_mode
            || self.track != other.track
            || self.context != other.context
            || self.queue_next != other.queue_next
            || self.queued != other.queued
            || self.restrictions != other.restrictions
            || self.audio_quality != other.audio_quality
        {
            return false;
        }
        let is_advancing = self.is_playing && !self.is_paused && !self.is_buffering;
        let anchor_a = if self.position_timestamp_ms > 0 {
            self.position_timestamp_ms
        } else {
            self.updated_at_ms
        };
        let anchor_b = if other.position_timestamp_ms > 0 {
            other.position_timestamp_ms
        } else {
            other.updated_at_ms
        };
        same_playback_position(
            is_advancing,
            self.playback_speed,
            self.position_ms,
            anchor_a,
            other.position_ms,
            anchor_b,
        )
    }

    /// The songs somebody put into the queue, in order.
    pub fn queued(&self) -> impl Iterator<Item = &PlayerQueueItem> + Clone {
        self.queue_next.iter().filter(|item| item.is_queued)
    }

    /// The queued songs that can be moved or taken out.
    pub fn queued_songs(&self) -> Vec<QueuedSong> {
        self.queued()
            .filter_map(|item| Some((item.queue_id.clone()?, item.uri.clone())))
            .collect()
    }

    pub fn estimated_position_ms(&self, now_ms: i64) -> i64 {
        let base = self.position_ms.max(0);
        let pos = if self.is_playing
            && !self.is_paused
            && !self.is_buffering
            && self.position_timestamp_ms > 0
        {
            let elapsed = (now_ms - self.position_timestamp_ms).max(0) as f64;
            let speed = if self.playback_speed > 0.0 && self.playback_speed.is_finite() {
                self.playback_speed
            } else {
                1.0
            };
            base.saturating_add((elapsed * speed) as i64)
        } else {
            base
        };

        if self.duration_ms > 0 {
            pos.clamp(0, self.duration_ms)
        } else {
            pos.max(0)
        }
    }

    /// Whether `position_ms`, which the built-in player says at `now_ms`, is without the beginning
    /// that a mix left out. It counts from 0 when the song comes in, and does not always correct
    /// that before the speed changes. Spotify knows the place from the start.
    pub fn forgets_the_intro(&self, position_ms: i64, now_ms: i64) -> bool {
        let behind_ms = self.estimated_position_ms(now_ms) - position_ms;
        let tolerance_ms = NEWS_MS.min(self.skipped_intro_ms / 2);
        (behind_ms - self.skipped_intro_ms).abs() < tolerance_ms
    }

    /// What to ask `device_id` for so that this goes on there, if the device forgot about it.
    pub fn going_on(&self, device_id: &str, now_ms: i64) -> Option<PlayRequest> {
        let track = self.track.as_ref()?;
        let context = self.context.as_ref();
        let is_dj =
            context.is_some_and(|it| is_spotify_dj_context(Some(&it.uri), Some(&it.context_type)));
        // A song from the queue is in no playlist, so there is no place to go on from. Spotify only
        // finds one of Smart Shuffle again while that is on.
        let is_in_it = self.source == TrackSource::Context
            || self.source == TrackSource::SmartShuffle && self.smart_shuffle;
        let context = context.filter(|_| is_dj || is_in_it);
        Some(PlayRequest {
            // The DJ always starts with something new.
            track_uri: (!is_dj).then(|| track.uri.clone()),
            position_ms: (!is_dj).then(|| self.estimated_position_ms(now_ms)),
            context_uri: context.map(|it| it.uri.clone()),
            device_id: Some(device_id.to_string()),
            ..PlayRequest::default()
        })
    }

    /// The place where the song ends, for whoever shows how far it is. If it plays on past the
    /// place we expected, it is the full length after all.
    pub fn end_ms(&self, now_ms: i64) -> i64 {
        let position_ms = self.estimated_position_ms(now_ms);
        self.plays_until_ms
            .filter(|until_ms| position_ms <= until_ms + NEWS_MS)
            .unwrap_or(self.duration_ms)
    }

    /// From here on, Spotify may go on to the next song by itself, whatever we know of the
    /// crossfade.
    pub fn goes_on_from_ms(&self) -> Option<i64> {
        let crossfade_ms = self.duration_ms - MAX_CROSSFADE_MS;
        let expected_ms = self.plays_until_ms.map_or(crossfade_ms, |ms| ms - NEWS_MS);
        (self.duration_ms > 0).then_some(crossfade_ms.min(expected_ms).max(0))
    }

    pub fn resolve_target_device_id(&self, requested: Option<&str>) -> Option<String> {
        self.resolve_target_device_id_preferring(requested, None)
    }

    pub fn resolve_target_device_id_preferring(
        &self,
        requested: Option<&str>,
        preferred: Option<&str>,
    ) -> Option<String> {
        if let Some(req) = requested.map(str::trim).filter(|s| !s.is_empty()) {
            return Some(req.to_string());
        }
        if let Some(active) = self
            .active_device_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(active.to_string());
        }
        if let Some(pref) = preferred.map(str::trim).filter(|s| !s.is_empty())
            && let Some(device) = self
                .devices
                .iter()
                .find(|d| d.id == pref && !d.is_offline && !d.is_restricted)
        {
            return Some(device.id.clone());
        }
        if let Some(device) = self
            .devices
            .iter()
            .find(|d| !d.is_offline && !d.is_restricted && !d.is_social_connect)
        {
            return Some(device.id.clone());
        }
        if let Some(device) = self
            .devices
            .iter()
            .find(|d| !d.is_offline && !d.is_social_connect)
        {
            return Some(device.id.clone());
        }
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlayerErrorCode {
    NoActiveDevice,
    Unauthenticated,
    Offline,
    InvalidInput,
    /// The player does not do this in the state it is in.
    Refused,
    CommandFailed,
}

impl PlayerErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NoActiveDevice => "no_active_device",
            Self::Unauthenticated => "unauthenticated",
            Self::Offline => "offline",
            Self::InvalidInput => "invalid_input",
            Self::Refused => "refused",
            Self::CommandFailed => "command_failed",
        }
    }
}

impl fmt::Display for PlayerErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerError {
    pub code: PlayerErrorCode,
    pub message: String,
}

impl PlayerError {
    pub fn new(code: PlayerErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn no_active_device(message: impl Into<String>) -> Self {
        Self::new(PlayerErrorCode::NoActiveDevice, message)
    }

    pub fn unauthenticated(message: impl Into<String>) -> Self {
        Self::new(PlayerErrorCode::Unauthenticated, message)
    }

    pub fn offline(message: impl Into<String>) -> Self {
        Self::new(PlayerErrorCode::Offline, message)
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(PlayerErrorCode::InvalidInput, message)
    }

    pub fn command_failed(message: impl Into<String>) -> Self {
        Self::new(PlayerErrorCode::CommandFailed, message)
    }
}

impl fmt::Display for PlayerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for PlayerError {}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueueTarget {
    pub index: usize,
    pub uri: String,
    #[serde(default)]
    pub uid: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayRequest {
    /// Jump within the active session, leaving its context and remaining queue intact.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_item: Option<QueueTarget>,
    #[serde(default)]
    pub track_uri: Option<String>,
    #[serde(default)]
    pub context_uri: Option<String>,
    #[serde(default)]
    pub position_ms: Option<i64>,
    #[serde(default)]
    pub skip_to_uri: Option<String>,
    /// The row of the playlist itself. Spotify can play another edition of a song, and then the
    /// address that is on is not in the playlist.
    #[serde(skip)]
    pub skip_to_uid: Option<String>,
    #[serde(default)]
    pub skip_to_index: Option<u32>,
    #[serde(default)]
    pub initially_paused: Option<bool>,
    #[serde(default)]
    pub device_id: Option<String>,
    /// The songs of the playlist in the order they are to play in. Empty for the one it has.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
}

impl PlayRequest {
    /// The song to play, if it was picked from what the DJ plays.
    pub fn song_of_dj(&self) -> Option<&str> {
        is_spotify_dj_context(self.context_uri.as_deref(), None)
            .then_some(self.skip_to_uri.as_deref()?.trim())
            .filter(|uri| !uri.is_empty())
    }
}

#[allow(dead_code)]
pub type PlayOptionsInput = PlayRequest;

pub fn percent_to_spotify_volume(percent: u8) -> u32 {
    if percent == 0 {
        return 0;
    }
    if percent >= 100 {
        return MAX_SPOTIFY_VOLUME;
    }
    ((percent as f64 / 100.0) * MAX_SPOTIFY_VOLUME as f64).round() as u32
}

pub fn spotify_volume_to_percent(raw: u32) -> u8 {
    let clamped = raw.min(MAX_SPOTIFY_VOLUME);
    ((clamped as f64 / MAX_SPOTIFY_VOLUME as f64) * 100.0)
        .round()
        .clamp(0.0, 100.0) as u8
}

fn device_type_to_str(device_type: DeviceType) -> &'static str {
    match device_type {
        DeviceType::COMPUTER => "computer",
        DeviceType::SMARTPHONE => "smartphone",
        DeviceType::SPEAKER => "speaker",
        DeviceType::TV => "tv",
        DeviceType::TABLET => "tablet",
        DeviceType::CAST_AUDIO => "cast_audio",
        DeviceType::CAST_VIDEO => "cast_video",
        DeviceType::AVR => "avr",
        DeviceType::STB => "stb",
        DeviceType::AUDIO_DONGLE => "audio_dongle",
        DeviceType::GAME_CONSOLE => "game_console",
        DeviceType::AUTOMOBILE => "automobile",
        DeviceType::SMARTWATCH => "smartwatch",
        DeviceType::CHROMEBOOK => "chromebook",
        DeviceType::CAR_THING => "car_thing",
        DeviceType::HOME_THING => "home_thing",
        DeviceType::OBSERVER => "observer",
        DeviceType::UNKNOWN | DeviceType::UNKNOWN_SPOTIFY => "unknown",
    }
}

fn normalize_spotify_image_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(id) = trimmed.strip_prefix("spotify:image:") {
        if id.is_empty() {
            None
        } else {
            Some(format!("https://i.scdn.co/image/{id}"))
        }
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Some(trimmed.to_string())
    } else if trimmed.len() >= 16 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("https://i.scdn.co/image/{trimmed}"))
    } else {
        None
    }
}

fn spotify_uri_to_web_url(uri: &str) -> String {
    let trimmed = uri.trim();
    let mut parts = trimmed.split(':');
    if let (Some("spotify"), Some(kind), Some(id)) = (parts.next(), parts.next(), parts.next())
        && !kind.is_empty()
        && !id.is_empty()
    {
        return format!("https://open.spotify.com/{kind}/{id}");
    }
    "https://open.spotify.com".to_string()
}

fn is_valid_playable_track_uri(uri: &str) -> bool {
    !uri.is_empty()
        && !uri.starts_with("spotify:ad:")
        && !uri.starts_with("spotify:delimiter")
}

fn extract_artists(track: &ProvidedTrack) -> Vec<NamedUri> {
    let meta = &track.metadata;
    let mut artists: Vec<NamedUri> = Vec::new();
    let primary_artist_name = meta
        .get("artist_name")
        .map(String::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let primary_artist_uri = if !track.artist_uri.trim().is_empty() {
        track.artist_uri.trim()
    } else {
        meta.get("artist_uri")
            .map(String::as_str)
            .map(str::trim)
            .unwrap_or_default()
    };
    if !primary_artist_name.is_empty() || !primary_artist_uri.is_empty() {
        artists.push(NamedUri {
            uri: primary_artist_uri.to_string(),
            name: primary_artist_name.to_string(),
        });
    }
    for idx in 1..=10 {
        let name_key = format!("artist_name:{idx}");
        let uri_key = format!("artist_uri:{idx}");
        let extra_name = meta
            .get(&name_key)
            .map(String::as_str)
            .map(str::trim)
            .unwrap_or_default();
        let extra_uri = meta
            .get(&uri_key)
            .map(String::as_str)
            .map(str::trim)
            .unwrap_or_default();
        if extra_name.is_empty() && extra_uri.is_empty() {
            break;
        }
        artists.push(NamedUri {
            uri: extra_uri.to_string(),
            name: extra_name.to_string(),
        });
    }
    artists
}

fn format_all_artists(artists: &[NamedUri]) -> String {
    artists
        .iter()
        .map(|a| a.name.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ")
}

/// The cover of a song. What the DJ says has none, only Spotify's picture of the DJ. The song it
/// announces comes with that picture too, until its own cover is known.
pub(super) fn cover_url_of(track: &ProvidedTrack) -> Option<String> {
    [
        "image_xlarge_url",
        "image_large_url",
        "image_url",
        "image_small_url",
    ]
    .into_iter()
    .find_map(|key| {
        track
            .metadata
            .get(key)
            .and_then(|v| normalize_spotify_image_url(v))
    })
    .filter(|url| {
        !track.uri.trim().starts_with(SPOTIFY_VOICE_CLIP_PREFIX) && !url.starts_with(DJ_PICTURES)
    })
}

fn parse_device(map_id: &str, info: &DeviceInfo, active_device_id: Option<&str>) -> PlayerDevice {
    let id = if !info.device_id.trim().is_empty() && active_device_id != Some(map_id.trim()) {
        info.device_id.trim().to_string()
    } else {
        map_id.trim().to_string()
    };
    let name = if info.name.trim().is_empty() {
        id.clone()
    } else {
        info.name.trim().to_string()
    };
    let device_type = device_type_to_str(info.device_type.enum_value_or(DeviceType::UNKNOWN))
        .to_string();
    let caps = info.capabilities.as_ref();
    let is_restricted = !info.can_play
        || !info.disallow_playback_reasons.is_empty()
        || caps.is_some_and(|c| !c.is_controllable);
    // A malformed raw reading is not a request for maximum gain.
    let valid_volume = info.volume <= MAX_SPOTIFY_VOLUME;
    let volume_raw = if valid_volume { info.volume } else { 0 };
    let volume_percent = spotify_volume_to_percent(volume_raw);
    let supports_volume = valid_volume && !caps.is_some_and(|c| c.disable_volume);
    let volume_steps = caps.map(|c| c.volume_steps).unwrap_or(0);
    let is_active = active_device_id.is_some_and(|active| active == id);

    PlayerDevice {
        id,
        name,
        device_type,
        is_active,
        is_private_session: info.is_private_session,
        is_social_connect: info.is_social_connect,
        is_restricted,
        is_offline: info.is_offline,
        volume_percent,
        volume_raw,
        supports_volume,
        volume_steps,
        is_soloist: info.brand.trim() == SOLOIST_BRAND,
    }
}

fn parse_restrictions(restrictions: Option<&Restrictions>) -> PlayerRestrictions {
    let Some(r) = restrictions else {
        return PlayerRestrictions::default();
    };
    PlayerRestrictions {
        can_pause: r.disallow_pausing_reasons.is_empty(),
        can_resume: r.disallow_resuming_reasons.is_empty(),
        can_seek: r.disallow_seeking_reasons.is_empty(),
        can_skip_next: r.disallow_skipping_next_reasons.is_empty(),
        can_skip_prev: r.disallow_skipping_prev_reasons.is_empty(),
        can_toggle_shuffle: r.disallow_toggling_shuffle_reasons.is_empty(),
        // Spotify only says so when asked about the playlist.
        can_smart_shuffle: false,
        can_toggle_repeat_context: r.disallow_toggling_repeat_context_reasons.is_empty(),
        can_toggle_repeat_track: r.disallow_toggling_repeat_track_reasons.is_empty(),
        can_add_to_queue: r.disallow_add_to_queue_reasons.is_empty(),
        can_transfer: r.disallow_transferring_playback_reasons.is_empty(),
        can_dj_jump: false,
    }
}

fn parse_current_track(track: &ProvidedTrack, state_duration_ms: i64) -> Option<PlayerTrack> {
    let track_uri = track.uri.trim();
    if !is_valid_playable_track_uri(track_uri) {
        return None;
    }

    let meta = &track.metadata;
    let name = meta
        .get("title")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(track_uri)
        .to_string();

    let artists = extract_artists(track);
    let all_artists = format_all_artists(&artists);

    let album_name = meta
        .get("album_title")
        .map(String::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let album_uri = album_uri_of(track);
    let album = if !album_name.is_empty() || !album_uri.is_empty() {
        Some(NamedUri {
            uri: album_uri.to_string(),
            name: album_name.to_string(),
        })
    } else {
        None
    };

    let cover_url = cover_url_of(track);
    let duration_ms = if state_duration_ms > 0 {
        state_duration_ms
    } else {
        meta.get("duration")
            .and_then(|s| s.trim().parse::<i64>().ok())
            .filter(|&d| d > 0)
            .unwrap_or(0)
    };
    let item_type = if track_uri.starts_with("spotify:episode:") {
        "episode".to_string()
    } else {
        "track".to_string()
    };
    let spotify_url = spotify_uri_to_web_url(track_uri);

    Some(PlayerTrack {
        uri: track_uri.to_string(),
        name,
        artists,
        all_artists,
        album,
        cover_url,
        duration_ms,
        item_type,
        spotify_url,
    })
}

/// Empty if it is not known.
fn album_uri_of(track: &ProvidedTrack) -> &str {
    let in_metadata = || track.metadata.get("album_uri").map_or("", |uri| uri.trim());
    match track.album_uri.trim() {
        "" => in_metadata(),
        uri => uri,
    }
}

fn track_source(track: &ProvidedTrack) -> TrackSource {
    let is_flagged = |key: &str| track.metadata.get(key).is_some_and(|value| value == "true");
    match track.provider.as_str() {
        "queue" => TrackSource::Queue,
        "context" if is_flagged("is_queued") => TrackSource::Handed,
        _ if is_flagged("is_queued") => TrackSource::Queue,
        "autoplay" => TrackSource::Autoplay,
        _ if is_flagged("autoplay.is_autoplay") => TrackSource::Autoplay,
        _ if track.metadata.get("provider").is_some_and(|it| it == SMART_SHUFFLE_PROVIDER) => {
            TrackSource::SmartShuffle
        }
        _ => TrackSource::Context,
    }
}

fn parse_queue_item(track: &ProvidedTrack) -> Option<PlayerQueueItem> {
    let uri = track.uri.trim();
    if !is_valid_playable_track_uri(uri) {
        return None;
    }

    let meta = &track.metadata;
    let name = meta
        .get("title")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let artists = extract_artists(track);
    let mut artist_name = format_all_artists(&artists);
    let name = match name {
        Some(name) => name.to_string(),
        // Only the clip that comes first has its name already.
        None if uri.starts_with(SPOTIFY_VOICE_CLIP_PREFIX) => {
            artist_name = DJ_NARRATOR.to_string();
            CLIP_TITLE.to_string()
        }
        None => uri.to_string(),
    };
    let album_name = meta
        .get("album_title")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let cover_url = cover_url_of(track);
    let duration_ms = meta
        .get("duration")
        .and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|&d| d > 0);
    let item_type = if uri.starts_with("spotify:episode:") {
        "episode".to_string()
    } else {
        "track".to_string()
    };

    let some = |text: &str| Some(text.to_string()).filter(|text| !text.is_empty());
    let source = track_source(track);
    Some(PlayerQueueItem {
        uri: uri.to_string(),
        name,
        artist_name,
        artists,
        album_name,
        album_uri: some(album_uri_of(track)),
        cover_url,
        duration_ms,
        item_type,
        is_queued: source == TrackSource::Queue,
        queue_id: some(track.uid.trim()).filter(|_| source == TrackSource::Queue),
        context_uid: some(track.uid.trim()).filter(|_| source != TrackSource::Queue),
        order_index: None,
        is_pick: source == TrackSource::SmartShuffle,
    })
}

/// Whether a playlist is the one that Liked Songs are played as, such as for Smart Shuffle.
pub(super) fn is_made_of_liked_songs(state: &PlayerState) -> bool {
    let says = |key: &str, value: &str| {
        let said = state.context_metadata.get(key);
        said.is_some_and(|it| it.trim().eq_ignore_ascii_case(value))
    };
    // Its name depends on the language.
    says("format_list_type", "liked-songs")
        || says("context_description", "liked songs")
        || says("title", "liked songs")
}

/// What the DJ calls itself in its clips. That depends on the voice.
fn narrators(state: &PlayerState) -> Vec<String> {
    let voice = state.context_metadata.get("dj.voice_id").map(|voice| format!("DJ {}", voice.trim()));
    let is_clip = |track: &&ProvidedTrack| track.uri.starts_with(SPOTIFY_VOICE_CLIP_PREFIX);
    let clips = state.track.iter().chain(&state.next_tracks).filter(is_clip);
    let names = clips.filter_map(|clip| Some(clip.metadata.get("artist_name")?.trim().to_string()));
    [DJ_NARRATOR.to_string()].into_iter().chain(voice).chain(names).collect()
}

/// A song can carry the narrator's name alongside the song's artist URI, and for a moment the
/// title of the clip that announces it. Conversely, a real artist can arrive without a URI until
/// metadata loads.
fn forget_narrator(
    narrators: &[String],
    uri: &str,
    title: &mut String,
    artists: &mut Vec<NamedUri>,
    names: &mut String,
) {
    let is_narrator = |artist: &NamedUri| {
        narrators.iter().any(|narrator| artist.name.eq_ignore_ascii_case(narrator))
    };
    if uri.starts_with(SPOTIFY_VOICE_CLIP_PREFIX) || !artists.iter().any(is_narrator) {
        return;
    }
    if title == CLIP_TITLE {
        *title = uri.to_string();
    }
    artists.retain(|artist| !is_narrator(artist));
    *names = format_all_artists(artists);
}

fn cluster_output(cluster: &Cluster, self_id: &str) -> Option<String> {
    let raw = cluster.active_device_id.trim();
    if raw.is_empty() || (!self_id.is_empty() && raw == self_id) {
        // A controller may receive the Jam's player state with a single
        // virtual speaker but no local active output. Never infer this
        // from an ordinary remembered song or an ambiguous device list.
        let in_jam = super::social_connect::is_spotify_jam_context(
            cluster
                .player_state
                .as_ref()
                .map(|state| state.context_uri.as_str()),
        );
        let mut social = cluster
            .device
            .iter()
            .filter(|(_, d)| d.is_social_connect && !d.is_offline);
        match (in_jam, social.next(), social.next()) {
            (true, Some((key, device)), None) => Some(if device.device_id.trim().is_empty() {
                key.trim().to_owned()
            } else {
                device.device_id.trim().to_owned()
            }),
            _ => None,
        }
    } else {
        Some(raw.to_string())
    }
}

pub fn cluster_to_player_snapshot(
    cluster: &Cluster,
    self_device_id: &str,
    now_ms: i64,
) -> PlayerSnapshot {
    let self_id = self_device_id.trim();
    let active_device_id = cluster_output(cluster, self_id);

    let mut devices: Vec<PlayerDevice> = cluster
        .device
        .iter()
        .filter(|(map_id, info)| {
            let id_trimmed = info.device_id.trim();
            let is_self = !self_id.is_empty()
                && (map_id.trim() == self_id || id_trimmed == self_id);
            let is_observer = info.device_type.enum_value() == Ok(DeviceType::OBSERVER);
            let is_hidden = info.capabilities.as_ref().is_some_and(|c| c.hidden);
            let active_speaker = info.is_social_connect
                && active_device_id
                    .as_deref()
                    .is_some_and(|id| id == map_id.trim() || id == id_trimmed);
            !is_self && !is_observer && (!is_hidden || active_speaker)
        })
        .map(|(map_id, info)| parse_device(map_id, info, active_device_id.as_deref()))
        .collect();

    devices.sort_by(|a, b| {
        b.is_active
            .cmp(&a.is_active)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });

    let Some(player_state) = cluster.player_state.as_ref() else {
        return PlayerSnapshot {
            connected: true,
            updated_at_ms: now_ms,
            active_device_id,
            devices,
            ..PlayerSnapshot::default()
        };
    };

    // Spotify remembers the last song after its device is gone, and that it was playing.
    let is_on_a_device = active_device_id.is_some();
    let is_playing = player_state.is_playing && !player_state.is_paused && is_on_a_device;
    let is_paused = player_state.is_paused || (player_state.is_playing && !is_on_a_device);
    let has_positive_speed =
        player_state.playback_speed > 0.0 && player_state.playback_speed.is_finite();
    // Spotify Connect often leaves `is_buffering` set while paused or even after playback
    // starts advancing (`playback_speed > 0`). Only treat playback as buffering when it is
    // actively trying to play and stalled at zero speed.
    let is_buffering = player_state.is_buffering && is_playing && !has_positive_speed;
    let playback_speed = if has_positive_speed {
        player_state.playback_speed
    } else {
        1.0
    };
    let position_ms = player_state.position_as_of_timestamp.max(0);
    let position_timestamp_ms = player_state.timestamp;
    let next_track = player_state
        .next_tracks
        .iter()
        .find(|track| is_valid_playable_track_uri(track.uri.trim()));
    let announced_ms = player_state.duration.max(0);
    let (duration_ms, plays_until_ms, skipped_intro_ms) = match player_state.track.as_ref() {
        Some(track) => (
            full_duration_ms(track, announced_ms),
            planned_end_ms(track, next_track, announced_ms),
            skipped_intro_ms(track, position_ms),
        ),
        None => (announced_ms, None, 0),
    };

    let (shuffle, smart_shuffle, repeat_mode) = match player_state.options.as_ref() {
        Some(opts) => {
            let mode = if opts.repeating_track {
                RepeatMode::Track
            } else if opts.repeating_context {
                RepeatMode::Context
            } else {
                RepeatMode::Off
            };
            let is_smart = opts.modes.get(CONTEXT_ENHANCEMENT).is_some_and(|it| it == WITH_PICKS)
                || player_state.context_metadata.get("enhanced_context").is_some_and(|it| it == "true");
            (opts.shuffling_context, opts.shuffling_context && is_smart, mode)
        }
        None => (false, false, RepeatMode::Off),
    };

    let mut track = player_state
        .track
        .as_ref()
        .and_then(|t| parse_current_track(t, duration_ms));

    let raw_ctx = player_state.context_uri.trim();
    let context = if !raw_ctx.is_empty() {
        let ctx_uri = normalize_context_uri(raw_ctx);
        let ctx_meta_title = player_state
            .context_metadata
            .get("context_description")
            .or_else(|| player_state.context_metadata.get("title"))
            .map(String::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let is_all_of_them = ctx_uri.eq_ignore_ascii_case("spotify:collection")
            || ctx_uri.ends_with(":collection")
            || ctx_uri.ends_with(":collection:tracks");
        let is_called_so = is_made_of_liked_songs(player_state);
        // Such as the liked songs of one artist.
        let is_a_part = !is_all_of_them && ctx_uri.contains(":collection:");
        let is_liked_songs = is_all_of_them || is_called_so || is_a_part;
        let is_dj = is_spotify_dj_context(Some(&ctx_uri), None);

        if is_liked_songs {
            // Players have several addresses for it, and its page has one.
            let mut liked_songs = PlayerContext::liked_songs();
            if is_a_part {
                liked_songs.uri = ctx_uri;
            }
            Some(liked_songs)
        } else if is_dj {
            Some(PlayerContext {
                uri: ctx_uri,
                name: Some("DJ".to_string()),
                context_type: "dj".to_string(),
                image_url: None,
            })
        } else {
            let is_album_ctx = track
                .as_ref()
                .and_then(|t| t.album.as_ref())
                .is_some_and(|a| a.uri == ctx_uri);
            let name = if is_album_ctx {
                track
                    .as_ref()
                    .and_then(|t| t.album.as_ref())
                    .map(|a| a.name.clone())
                    .filter(|s| !s.is_empty())
                    .or_else(|| ctx_meta_title.map(str::to_string))
            } else if let Some(artist) = track
                .as_ref()
                .and_then(|t| t.artists.iter().find(|a| a.uri == ctx_uri))
                && !artist.name.is_empty()
            {
                Some(artist.name.clone())
            } else if track.as_ref().is_some_and(|t| t.uri == ctx_uri) {
                track.as_ref().map(|t| t.name.clone())
            } else {
                ctx_meta_title.map(str::to_string)
            };

            let context_type =
                classify_context_type(&ctx_uri, name.as_deref().unwrap_or("")).to_string();
            let image_url = player_state
                .context_metadata
                .get("image_url")
                .and_then(|v| normalize_spotify_image_url(v))
                .or_else(|| {
                    if is_album_ctx {
                        track.as_ref().and_then(|t| t.cover_url.clone())
                    } else {
                        None
                    }
                });

            Some(PlayerContext {
                uri: ctx_uri,
                name,
                context_type,
                image_url,
            })
        }
    } else {
        None
    };

    let mut queue_next: Vec<PlayerQueueItem> = player_state
        .next_tracks
        .iter()
        .filter_map(parse_queue_item)
        .take(MAX_QUEUE_NEXT_ITEMS)
        .collect();

    let playable = player_state
        .next_tracks
        .iter()
        .filter(|track| is_valid_playable_track_uri(track.uri.trim()));
    let queued = queue_next.iter().filter(|item| item.is_queued).count();
    let next = playable
        .map(|track| NextSong {
            uri: track.uri.trim().to_string(),
            source: track_source(track),
        })
        .collect();
    let came_from = player_state.prev_tracks.iter().rfind(|track| is_row(track));
    let came_from = came_from.map(|track| track.uri.trim().to_string());
    let source = player_state
        .track
        .as_ref()
        .map_or(TrackSource::Context, track_source);
    let row = player_state.track.as_ref().filter(|track| is_row(track) && !track.uid.is_empty());
    let row_uid = row.map(|track| track.uid.clone());
    let track_instance = player_state.track.as_ref()
        .filter(|track| !track.uid.is_empty())
        .map_or_else(|| player_state.playback_id.clone(), |track| track.uid.clone());

    let mut restrictions = parse_restrictions(player_state.restrictions.as_ref());
    let dj = context
        .as_ref()
        .filter(|context| context.context_type == "dj")
        .map(|_| dj_now(player_state));
    if let Some(dj) = &dj {
        restrictions.can_dj_jump = dj.can_jump;
        // Players turn it down, but Spotify does not say so before one tries.
        restrictions.can_toggle_shuffle = false;
        let narrators = narrators(player_state);
        for it in &mut queue_next {
            forget_narrator(&narrators, &it.uri, &mut it.name, &mut it.artists, &mut it.artist_name);
        }
        if let Some(it) = &mut track {
            forget_narrator(&narrators, &it.uri, &mut it.name, &mut it.artists, &mut it.all_artists);
        }
    }

    PlayerSnapshot {
        connected: true,
        updated_at_ms: now_ms,
        active_device_id,
        devices,
        is_playing,
        is_paused,
        is_buffering,
        playback_speed,
        position_ms,
        position_timestamp_ms,
        duration_ms,
        plays_until_ms,
        skipped_intro_ms,
        shuffle,
        smart_shuffle,
        repeat_mode,
        track,
        source,
        next,
        came_from,
        row_uid,
        track_instance,
        session: player_state.session_id.clone(),
        context,
        dj,
        queue_next,
        queued,
        restrictions,
        audio_quality: None,
    }
}

fn validate_spotify_uri<'a>(value: &'a str, field_name: &str) -> Result<&'a str, PlayerError> {
    let trimmed = value.trim();
    if !trimmed.starts_with("spotify:") {
        return Err(PlayerError::invalid_input(format!(
            "{field_name} must be a valid spotify: URI"
        )));
    }
    Ok(trimmed)
}

/// `context_url` is where the player gets the songs, if that is not the context itself.
pub fn build_play_command_json(
    req: &PlayRequest,
    context_url: Option<&str>,
    now_ms: i64,
) -> Result<Value, PlayerError> {
    let context_uri = req
        .context_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let track_uri = req
        .track_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let skip_to_uri = req
        .skip_to_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(ctx) = context_uri {
        validate_spotify_uri(ctx, "context_uri")?;
    }
    if let Some(track) = track_uri {
        validate_spotify_uri(track, "track_uri")?;
    }
    if let Some(skip) = skip_to_uri {
        validate_spotify_uri(skip, "skip_to_uri")?;
    }

    if context_uri.is_none() && track_uri.is_none() {
        return Ok(build_simple_command_json("resume", now_ms));
    }

    let mut options = Map::new();
    let context = if let Some(ctx) = context_uri {
        if let Some(uri) = skip_to_uri.or(track_uri) {
            let mut song = json!({ "track_uri": uri });
            if let Some(uid) = &req.skip_to_uid {
                song["track_uid"] = uid.as_str().into();
            }
            options.insert("skip_to".to_string(), song);
        } else if let Some(idx) = req.skip_to_index {
            options.insert("skip_to".to_string(), json!({ "track_index": idx }));
        }
        json!({
            "uri": ctx,
            "url": context_url.map_or_else(|| format!("context://{ctx}"), str::to_string),
            "metadata": {}
        })
    } else {
        let track = track_uri.expect("checked track_uri is Some when context_uri is None");
        options.insert("skip_to".to_string(), json!({ "track_uri": track }));
        json!({
            "uri": track,
            "url": format!("context://{track}"),
            "pages": [{ "tracks": [{ "uri": track }] }],
            "metadata": {}
        })
    };

    if let Some(pos_ms) = req.position_ms {
        let seek_to = pos_ms.clamp(0, u32::MAX as i64) as u32;
        options.insert("seek_to".to_string(), json!(seek_to));
    }
    if let Some(initially_paused) = req.initially_paused {
        options.insert("initially_paused".to_string(), json!(initially_paused));
    }

    Ok(json!({
        "command": {
            "endpoint": "play",
            "context": context,
            "play_origin": {
                "feature_identifier": "harmony",
                "feature_version": "4.0.0"
            },
            "play_options": {
                "operation": "replace",
                "trigger": "immediately",
                "reason": "interactive"
            },
            "options": Value::Object(options),
            "logging_params": {
                "command_initiated_time": now_ms
            }
        }
    }))
}

pub fn build_simple_command_json(endpoint: &str, now_ms: i64) -> Value {
    json!({
        "command": {
            "endpoint": endpoint,
            "logging_params": {
                "command_initiated_time": now_ms
            }
        }
    })
}

pub fn build_seek_command_json(position_ms: u32, now_ms: i64) -> Value {
    json!({
        "command": {
            "endpoint": "seek_to",
            "value": position_ms,
            "position": position_ms,
            "logging_params": {
                "command_initiated_time": now_ms
            }
        }
    })
}

pub fn build_shuffle_command_json(mode: ShuffleMode, was_smart: bool, now_ms: i64) -> Value {
    let logging = json!({ "command_initiated_time": now_ms });
    // Older devices only know this one.
    if mode != ShuffleMode::Smart && !was_smart {
        return json!({
            "command": {
                "endpoint": "set_shuffling_context",
                "value": mode.is_on(),
                "logging_params": logging,
            }
        });
    }
    let picks = if mode == ShuffleMode::Smart { WITH_PICKS } else { "NONE" };
    json!({
        "command": {
            "endpoint": "set_options",
            "shuffling_context": mode.is_on(),
            "modes": { CONTEXT_ENHANCEMENT: picks },
            "logging_params": logging,
        }
    })
}

pub fn build_repeat_command_json(mode: RepeatMode, now_ms: i64) -> Value {
    let (repeating_context, repeating_track) = match mode {
        RepeatMode::Off => (false, false),
        RepeatMode::Context => (true, false),
        RepeatMode::Track => (false, true),
    };
    json!({
        "command": {
            "endpoint": "set_options",
            "repeating_context": repeating_context,
            "repeating_track": repeating_track,
            "logging_params": {
                "command_initiated_time": now_ms
            }
        }
    })
}

pub fn build_add_to_queue_command_json(track_uri: &str, now_ms: i64) -> Value {
    json!({
        "command": {
            "endpoint": "add_to_queue",
            "track": {
                "uri": track_uri,
                "provider": "queue"
            },
            "logging_params": {
                "command_initiated_time": now_ms
            }
        }
    })
}

/// A song in the queue: its place there and its address.
pub type QueuedSong = (String, String);

/// The player is told its whole queue. Without the revision it would not know which one is meant.
fn build_set_queue_command_json(state: &PlayerState, next: Vec<Value>, now_ms: i64) -> Value {
    let prev: Vec<Value> = state.prev_tracks.iter().map(queue_track_json).collect();
    json!({
        "command": {
            "endpoint": "set_queue",
            "next_tracks": next,
            "prev_tracks": prev,
            "queue_revision": state.queue_revision,
            "logging_params": {
                "command_initiated_time": now_ms
            }
        }
    })
}

fn queue_track_json(track: &ProvidedTrack) -> Value {
    json!({
        "uri": track.uri,
        "uid": track.uid,
        "provider": track.provider,
        "metadata": track.metadata,
    })
}

fn is_among(track: &ProvidedTrack, songs: &[QueuedSong]) -> bool {
    track_source(track) == TrackSource::Queue
        && songs
            .iter()
            .any(|(id, uri)| *id == track.uid.trim() && *uri == track.uri)
}

/// Goes to a song that is in the queue or was already played, and leaves everything around it as it
/// is. The player only knows which one is meant by its place. `None` if the song is in neither.
fn build_go_to_json(state: &PlayerState, track_uri: &str, now_ms: i64) -> Option<Value> {
    let is_it = |track: &&ProvidedTrack| track.uri == track_uri && !track.uid.is_empty();
    let ahead = state
        .next_tracks
        .iter()
        .find(is_it)
        .map(|track| ("skip_next", track));
    let (endpoint, track) = ahead.or_else(|| {
        state
            .prev_tracks
            .iter()
            .rfind(is_it)
            .map(|track| ("skip_prev", track))
    })?;
    Some(skip_to_track_json(endpoint, track, now_ms))
}

fn skip_to_track_json(endpoint: &str, track: &ProvidedTrack, now_ms: i64) -> Value {
    json!({
        "command": {
            "endpoint": endpoint,
            "track": queue_track_json(track),
            "logging_params": { "command_initiated_time": now_ms }
        }
    })
}

fn queue_skip_json(state: &PlayerState, target: &QueueTarget, now_ms: i64) -> Option<Value> {
    let track = state.next_tracks.iter()
        .filter(|t| is_valid_playable_track_uri(t.uri.trim()))
        .nth(target.index)?;
    if track.uri.trim() != target.uri || target.uid.as_deref().is_some_and(|id| id != track.uid.trim()) {
        return None;
    }
    if target.index == 0 && track.uid.is_empty() {
        return Some(build_simple_command_json("skip_next", now_ms));
    }
    Some(skip_to_track_json("skip_next", track, now_ms))
}

pub async fn skip_to_queue_item(
    session: &Session,
    goal: impl Into<Goal>,
    target: &QueueTarget,
    check: impl Fn() -> Result<(), PlayerError>,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let changed = || PlayerError::command_failed("The queue changed. Choose the song again.");
    let cluster = read_cluster(session).await
        .map_err(|err| map_librespot_error("Failed to read the queue", err))?;
    let state = cluster
        .player_state
        .as_ref()
        .filter(|_| {
            cluster_output(&cluster, session.device_id()).as_deref() == Some(goal.device_id.trim())
        })
        .ok_or_else(changed)?;
    let payload = queue_skip_json(state, target, Utc::now().timestamp_millis()).ok_or_else(changed)?;
    check()?;
    send_connect_command(session, &goal, &payload).await?;
    if state.is_paused {
        check()?;
        resume(session, &goal).await?;
    }
    Ok(())
}

/// The queue with a song before everything else in it.
fn build_queue_first_json(state: &PlayerState, track_uri: &str, now_ms: i64) -> Value {
    let next = std::iter::once(queued_song_json(track_uri))
        .chain(state.next_tracks.iter().map(queue_track_json))
        .collect();
    build_set_queue_command_json(state, next, now_ms)
}

fn queued_song_json(track_uri: &str) -> Value {
    json!({ "uri": track_uri, "provider": "queue", "metadata": { "is_queued": "true" } })
}

/// Move one occurrence before another, without changing where either came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueueMove {
    pub queue_id: Option<String>,
    pub track_uri: String,
    pub from_index: usize,
    pub before_queue_id: Option<String>,
    pub before_track_uri: Option<String>,
    pub to_index: usize,
}

/// What is to change in the queue.
#[derive(Debug, Clone, Copy, Default)]
pub struct QueueChange<'a> {
    pub unwanted: &'a [QueuedSong],
    /// Drops every song that somebody put into the queue.
    pub clear: bool,
    /// The queued songs in the order they are to have.
    pub order: &'a [QueuedSong],
    /// A move by position in playback order, including context tracks.
    pub move_item: Option<&'a QueueMove>,
    pub new: &'a [String],
    /// A playlist plays in an order that it does not have, and what somebody puts into the queue
    /// comes before the songs that bside handed over for that.
    pub keeps_order: bool,
}

impl QueueMove {
    /// Match the same playable occurrences in the UI snapshot and the fresh Connect queue.
    /// A queued copy and a playlist copy of the same recording are distinct.
    pub(crate) fn positions<'a>(
        &self,
        tracks: impl Iterator<Item = (&'a str, Option<&'a str>)> + Clone,
    ) -> Option<(usize, usize)> {
        let find = |uri: &str, id: Option<&str>, hint: usize| {
            tracks.clone().enumerate()
                .filter(|(_, (u, q))| *u == uri && *q == id)
                .min_by_key(|(i, _)| i.abs_diff(hint))
                .map(|(i, _)| i)
        };
        if self.track_uri.starts_with(SPOTIFY_VOICE_CLIP_PREFIX) {
            return None;
        }
        let from = find(&self.track_uri, self.queue_id.as_deref(), self.from_index)?;
        let to = match &self.before_track_uri {
            Some(uri) => find(uri, self.before_queue_id.as_deref(), self.to_index)?,
            None => self.to_index.min(tracks.count()),
        };
        (to != from && to != from + 1).then_some((from, to))
    }
}

/// An id-only reorder changes just the manual slots, even in a mixed queue.
pub(crate) fn sort_manual<T: Clone>(tracks: &mut [T], rank: impl Fn(&T) -> Option<usize>) {
    let (slots, mut entries): (Vec<_>, Vec<_>) = tracks.iter().enumerate()
        .filter_map(|(i, track)| Some((i, (rank(track)?, track.clone()))))
        .unzip();
    entries.sort_by_key(|(rank, _)| *rank);
    for (i, (_, track)) in slots.into_iter().zip(entries) {
        tracks[i] = track;
    }
}

/// The queue after the `change`, with the new songs behind those that somebody put there before.
/// `None` if that is what it is already.
fn build_queue_change_json(
    state: &PlayerState,
    change: QueueChange<'_>,
    now_ms: i64,
) -> Option<Value> {
    let QueueChange { unwanted, clear, order, move_item, new, keeps_order } = change;
    let manual = |track: &ProvidedTrack| {
        is_valid_playable_track_uri(track.uri.trim()) && track_source(track) == TrackSource::Queue
    };
    let mut left: Vec<&ProvidedTrack> = state
        .next_tracks
        .iter()
        .filter(|track| !(clear && manual(track)) && !is_among(track, unwanted))
        .collect();
    if !order.is_empty() {
        sort_manual(&mut left, |track| manual(track).then(|| {
            order.iter().position(|(id, uri)| *id == track.uid && *uri == track.uri)
                .unwrap_or(order.len())
        }));
    }
    if let Some(mv) = move_item {
        // Reorder only playable slots. Delimiters, ads and the original track payloads survive.
        let playable: Vec<_> = left.iter().enumerate()
            .filter_map(|(i, track)| is_valid_playable_track_uri(track.uri.trim()).then_some(i))
            .collect();
        let tracks = playable.iter().map(|&i| {
            let t = left[i];
            (t.uri.trim(), (manual(t) && !t.uid.trim().is_empty()).then_some(t.uid.trim()))
        });
        if let Some((from, to)) = mv.positions(tracks) {
            let leading = playable.iter().take_while(|&&i| manual(left[i])).count();
            if !keeps_order || (from < leading && to <= leading) {
                let dest = if to > from { to - 1 } else { to };
                let slots = &playable[from.min(dest)..=from.max(dest)];
                if dest < from {
                    for pair in slots.windows(2).rev() {
                        left.swap(pair[0], pair[1]);
                    }
                } else {
                    for pair in slots.windows(2) {
                        left.swap(pair[0], pair[1]);
                    }
                }
            }
        }
    }
    if new.is_empty() && left.iter().copied().eq(&state.next_tracks) {
        return None;
    }
    let queued = left.iter().rposition(|track| manual(track)).map_or(0, |i| i + 1);
    let mut next: Vec<Value> = left.into_iter().map(queue_track_json).collect();
    let new = new.iter().map(|uri| queued_song_json(uri));
    next.splice(queued..queued, new);
    Some(build_set_queue_command_json(state, next, now_ms))
}

/// What goes into the queue while a playlist plays in an order that it does not have.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HandOver {
    /// The next songs, the first one first.
    pub ahead: Vec<String>,
    /// The ones before, for the button that goes back. `None` leaves them as they are.
    pub before: Option<Vec<String>>,
    /// `ahead` is all that is left, so what the playlist would go on with must not follow.
    pub is_the_end: bool,
    /// This one is about to be taken out of the playlist, so the player must not go by it.
    pub leaves: Option<String>,
}

/// A song that stands in the playlist itself. Those from the queue get a number from the player.
fn is_row(track: &ProvidedTrack) -> bool {
    track_source(track) == TrackSource::Context && !track.uid.starts_with('q')
}

/// The song by which a player knows its place in the playlist while one from the queue is on.
fn anchor<'a>(state: &'a PlayerState, over: &HandOver) -> Option<&'a ProvidedTrack> {
    let before = state.prev_tracks.iter().rev();
    // Any other one from there will do, if that one goes or must not follow.
    let is_ahead_fine = over.is_the_end || over.leaves.is_some();
    let after = state.next_tracks.iter().filter(|_| is_ahead_fine);
    let mut rows = before.chain(after).filter(|track| is_row(track));
    rows.find(|track| Some(&track.uri) != over.leaves.as_ref())
}

/// The queue with `over` in it, behind what somebody put there and in front of the rest. Songs
/// that were handed over before go, unless they are right.
fn build_hand_over_json(state: &PlayerState, over: &HandOver, now_ms: i64) -> Value {
    // While a song from the queue is on, the player knows its place in the playlist by the last
    // song from there. Without one it begins the playlist again, in the middle of the song.
    let is_in_place = state.track.as_ref().is_some_and(is_row);
    let anchor = anchor(state, over).filter(|_| !is_in_place);
    let is_the_end = over.is_the_end && (is_in_place || anchor.is_some());
    // Without a number from the playlist, a player does not look for its place there.
    let handed = |uri: &String| json!({ "uri": uri, "provider": "context", "metadata": {} });
    let of = |source: TrackSource| {
        state.next_tracks.iter().filter(move |track| track_source(track) == source)
    };
    let mut next: Vec<Value> = of(TrackSource::Queue).map(queue_track_json).collect();
    let mut kept = of(TrackSource::Handed);
    let mut is_same = true;
    next.extend(over.ahead.iter().map(|uri| {
        let before = kept.next().filter(|track| is_same && track.uri == *uri);
        is_same = before.is_some();
        // Its transition is planned already.
        before.map_or_else(|| handed(uri), queue_track_json)
    }));
    let rest = state.next_tracks.iter().filter(|track| match track_source(track) {
        TrackSource::Queue | TrackSource::Handed => false,
        TrackSource::Context => !is_the_end,
        _ => true,
    });
    next.extend(rest.map(queue_track_json));
    let mut payload = build_set_queue_command_json(state, next, now_ms);
    if let Some(before) = &over.before {
        let mut songs: Vec<Value> = before.iter().map(handed).collect();
        if let Some(anchor) = anchor {
            match before.iter().rposition(|uri| *uri == anchor.uri) {
                Some(place) => songs[place] = queue_track_json(anchor),
                None => songs.insert(0, queue_track_json(anchor)),
            }
        }
        payload["command"]["prev_tracks"] = songs.into();
    }
    payload
}

fn map_librespot_error(context: &str, err: LibrespotError) -> PlayerError {
    let code = match err.kind {
        ErrorKind::PermissionDenied => {
            log::info!("{context}: {err}");
            return PlayerError::new(
                PlayerErrorCode::Refused,
                "Spotify does not allow this right now",
            );
        }
        ErrorKind::Unauthenticated => PlayerErrorCode::Unauthenticated,
        ErrorKind::Unavailable | ErrorKind::DeadlineExceeded => PlayerErrorCode::Offline,
        ErrorKind::InvalidArgument | ErrorKind::OutOfRange => PlayerErrorCode::InvalidInput,
        _ => PlayerErrorCode::CommandFailed,
    };
    PlayerError::new(code, format!("{context}: {err}"))
}

fn require_target_device_id(target_device_id: &str) -> Result<&str, PlayerError> {
    let trimmed = target_device_id.trim();
    if trimmed.is_empty() {
        return Err(PlayerError::no_active_device(
            "No target Spotify Connect device available",
        ));
    }
    Ok(trimmed)
}

/// Where a command goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Goal {
    pub device_id: String,
    /// The Spotify Jam of somebody else that the device plays along with. It passes the command on
    /// to the host, and then everyone hears it, like in Spotify's own apps.
    pub jam: Option<String>,
}

impl From<&str> for Goal {
    fn from(device_id: &str) -> Self {
        Self { device_id: device_id.to_string(), jam: None }
    }
}

impl From<&String> for Goal {
    fn from(device_id: &String) -> Self {
        device_id.as_str().into()
    }
}

impl From<&Goal> for Goal {
    fn from(goal: &Goal) -> Self {
        goal.clone()
    }
}

fn no_answer_from_jam(err: ServiceError) -> PlayerError {
    log::warn!("The Spotify Jam did not take a command: {err}");
    match err {
        ServiceError::NotFound => PlayerError::command_failed("This Spotify Jam is over."),
        ServiceError::NotAllowed => PlayerError::new(
            PlayerErrorCode::Refused,
            "Spotify does not let you do this in the Jam.",
        ),
        ServiceError::NoAnswer(_) => PlayerError::offline(err.to_string()),
        _ => PlayerError::command_failed(format!("The Spotify Jam did not take this: {err}")),
    }
}

pub async fn send_connect_command(
    session: &Session,
    goal: impl Into<Goal>,
    payload: &Value,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let target = require_target_device_id(&goal.device_id)?;
    if let Some(jam) = &goal.jam {
        return send_session_command(session, jam, target, payload.clone())
            .await
            .map_err(no_answer_from_jam);
    }
    let from_device_id = session.device_id();

    let base_url = session
        .spclient()
        .base_url()
        .await
        .map_err(|e| map_librespot_error("Failed to resolve spclient access point", e))?;
    let url = format!(
        "{base_url}/connect-state/v1/player/command/from/{from_device_id}/to/{target}"
    );

    let body_vec = serde_json::to_vec(payload)
        .map_err(|e| PlayerError::invalid_input(format!("Failed to serialize command JSON: {e}")))?;
    let body_bytes = Bytes::from(body_vec);

    let token = session
        .login5()
        .auth_token()
        .await
        .map_err(|e| PlayerError::unauthenticated(format!("Failed to obtain auth token: {e}")))?;
    let auth_header = HeaderValue::from_str(&format!("{} {}", token.token_type, token.access_token))
        .map_err(|e| PlayerError::unauthenticated(format!("Invalid auth header: {e}")))?;

    let mut builder = Request::builder()
        .method(Method::POST)
        .uri(&url)
        .header(ACCEPT, HeaderValue::from_static("application/json"))
        .header(CONTENT_TYPE, HeaderValue::from_static("application/json"))
        .header(CONTENT_LENGTH, body_bytes.len())
        .header(AUTHORIZATION, auth_header);

    if let Ok(client_token) = session.spclient().client_token().await
        && let Ok(val) = HeaderValue::from_str(&client_token)
    {
        builder = builder.header(CLIENT_TOKEN, val);
    }

    let request = builder
        .body(body_bytes)
        .map_err(|e| PlayerError::command_failed(format!("Failed to build command request: {e}")))?;

    session
        .http_client()
        .request_body(request)
        .await
        .map(|_| ())
        .map_err(|e| map_librespot_error("Spotify Connect command failed", e))
}

pub async fn send_volume_command(
    session: &Session,
    target_device_id: &str,
    volume_percent: u8,
) -> Result<(), PlayerError> {
    let target = require_target_device_id(target_device_id)?;
    let from_device_id = session.device_id();

    let cmd = SetVolumeCommand {
        volume: percent_to_spotify_volume(volume_percent) as i32,
        ..Default::default()
    };
    let body_vec = cmd.write_to_bytes().map_err(|e| {
        PlayerError::command_failed(format!("Failed to encode SetVolumeCommand protobuf: {e}"))
    })?;
    let body_bytes = Bytes::from(body_vec);

    let base_url = session
        .spclient()
        .base_url()
        .await
        .map_err(|e| map_librespot_error("Failed to resolve spclient access point", e))?;
    let url = format!(
        "{base_url}/connect-state/v1/connect/volume/from/{from_device_id}/to/{target}"
    );

    let token = session
        .login5()
        .auth_token()
        .await
        .map_err(|e| PlayerError::unauthenticated(format!("Failed to obtain auth token: {e}")))?;
    let auth_header = HeaderValue::from_str(&format!("{} {}", token.token_type, token.access_token))
        .map_err(|e| PlayerError::unauthenticated(format!("Invalid auth header: {e}")))?;

    let mut builder = Request::builder()
        .method(Method::PUT)
        .uri(&url)
        .header(
            CONTENT_TYPE,
            HeaderValue::from_static("application/x-protobuf"),
        )
        .header(CONTENT_LENGTH, body_bytes.len())
        .header(AUTHORIZATION, auth_header);

    if let Ok(client_token) = session.spclient().client_token().await
        && let Ok(val) = HeaderValue::from_str(&client_token)
    {
        builder = builder.header(CLIENT_TOKEN, val);
    }

    let request = builder
        .body(body_bytes)
        .map_err(|e| PlayerError::command_failed(format!("Failed to build volume request: {e}")))?;

    session
        .http_client()
        .request_body(request)
        .await
        .map(|_| ())
        .map_err(|e| map_librespot_error("Spotify Connect volume command failed", e))
}

pub async fn send_transfer_command(
    session: &Session,
    target_device_id: &str,
    play: Option<bool>,
) -> Result<(), PlayerError> {
    let target = require_target_device_id(target_device_id)?;
    let transfer_req = play.map(|should_play| TransferRequest {
        transfer_options: TransferOptions {
            restore_paused: Some(if should_play { "resume" } else { "pause" }.to_string()),
            ..Default::default()
        },
    });

    session
        .spclient()
        .transfer(session.device_id(), target, transfer_req.as_ref())
        .await
        .map(|_| ())
        .map_err(|e| map_librespot_error("Spotify Connect transfer failed", e))
}

async fn play_with_context_fallback(
    session: &Session,
    goal: impl Into<Goal>,
    req: &PlayRequest,
    context_url: Option<&str>,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let now_ms = Utc::now().timestamp_millis();
    let payload = build_play_command_json(req, context_url, now_ms)?;
    match send_connect_command(session, &goal, &payload).await {
        Ok(()) => Ok(()),
        Err(err) => {
            let has_context = req
                .context_uri
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty());
            let has_track = req
                .track_uri
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty());
            let can_fallback = has_context
                && has_track
                && matches!(
                    err.code,
                    PlayerErrorCode::CommandFailed
                        | PlayerErrorCode::InvalidInput
                        | PlayerErrorCode::Refused
                );

            if !can_fallback {
                return Err(err);
            }

            let fallback_req = PlayRequest {
                track_uri: req.track_uri.clone(),
                position_ms: req.position_ms,
                initially_paused: req.initially_paused,
                device_id: req.device_id.clone(),
                ..Default::default()
            };
            let fallback_payload =
                build_play_command_json(&fallback_req, None, Utc::now().timestamp_millis())?;
            send_connect_command(session, &goal, &fallback_payload).await
        }
    }
}

pub async fn play(
    session: &Session,
    goal: impl Into<Goal>,
    req: &PlayRequest,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    play_if(session, &goal, req, || Ok(())).await
}

/// Asks `check` right before the command goes out, as finding the DJ takes a while.
pub async fn play_if(
    session: &Session,
    goal: impl Into<Goal>,
    req: &PlayRequest,
    check: impl Fn() -> Result<(), PlayerError>,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let req = PlayRequest {
        context_uri: req
            .context_uri
            .as_deref()
            .map(|uri| playable_context(uri, &session.username())),
        ..req.clone()
    };
    let context_url = match req.context_uri.as_deref() {
        Some(uri) if uri == dj_uri() => {
            Some(fetch_session_url(session).await.map_err(no_dj)?)
        }
        _ => None,
    };
    check()?;
    play_with_context_fallback(session, &goal, &req, context_url.as_deref()).await
}

/// Plays a song and leaves the DJ on, which goes on after it. `false` if the DJ is not on there.
///
/// The DJ has no list one could start in: told to play from a song of its own, it begins a new
/// session with other songs.
pub async fn play_within_dj(
    session: &Session,
    goal: impl Into<Goal>,
    track_uri: &str,
    check: impl Fn() -> Result<(), PlayerError>,
) -> Result<bool, PlayerError> {
    let goal = goal.into();
    let track_uri = validate_spotify_uri(track_uri, "skip_to_uri")?;
    let cluster = read_cluster(session)
        .await
        .map_err(|err| map_librespot_error("Failed to read the queue", err))?;
    check()?;
    if cluster_output(&cluster, session.device_id()).is_some_and(|id| id != goal.device_id.trim())
    {
        return Err(PlayerError::command_failed(
            "The output changed. Try again.",
        ));
    }
    let Some(state) = cluster.player_state.as_ref().filter(|state| {
        cluster_output(&cluster, session.device_id()).as_deref() == Some(goal.device_id.trim())
            && state.track.is_some()
            && is_spotify_dj_context(Some(&state.context_uri), None)
    }) else {
        return Ok(false);
    };
    let now_ms = Utc::now().timestamp_millis();
    if let Some(payload) = build_go_to_json(state, track_uri, now_ms) {
        check()?;
        send_connect_command(session, &goal, &payload).await?;
        return Ok(true);
    }
    // From an answer of earlier: it comes in between, and then the DJ goes on where it was.
    check_queue(state)?;
    let payload = build_queue_first_json(state, track_uri, now_ms);
    check()?;
    send_connect_command(session, &goal, &payload).await?;
    check()?;
    skip_next(session, &goal).await?;
    Ok(true)
}

/// Plays `track_uri` right away while keeping the current context and remaining queue intact,
/// falling back to a single-track play if nothing is playing or `set_queue` is disallowed.
pub async fn play_now_preserving_queue(
    session: &Session,
    goal: impl Into<Goal>,
    track_uri: &str,
    check: impl Fn() -> Result<(), PlayerError>,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let track_uri = validate_spotify_uri(track_uri, "track_uri")?;
    let cluster = read_cluster(session)
        .await
        .map_err(|err| map_librespot_error("Failed to read the queue", err))?;
    check()?;
    if cluster_output(&cluster, session.device_id()).is_some_and(|id| id != goal.device_id.trim())
    {
        return Err(PlayerError::command_failed(
            "The output changed. Try again.",
        ));
    }
    if let Some(state) = cluster.player_state.as_ref().filter(|state| {
        cluster_output(&cluster, session.device_id()).as_deref() == Some(goal.device_id.trim())
            && state.track.is_some()
            && check_queue(state).is_ok()
    }) {
        if state.options.as_ref().is_some_and(|o| o.repeating_track) {
            let _ = set_repeat(session, &goal, RepeatMode::Off).await;
        }
        let payload = build_queue_first_json(state, track_uri, Utc::now().timestamp_millis());
        check()?;
        send_connect_command(session, &goal, &payload).await?;
        check()?;
        skip_next(session, &goal).await?;
        if state.is_paused {
            check()?;
            let _ = resume(session, &goal).await;
        }
        return Ok(());
    }
    let request = PlayRequest {
        track_uri: Some(track_uri.to_string()),
        initially_paused: Some(false),
        ..Default::default()
    };
    play(session, &goal, &request).await
}

fn no_dj(err: ServiceError) -> PlayerError {
    match err {
        ServiceError::NotFound | ServiceError::NotAllowed => {
            PlayerError::command_failed(DJ_UNAVAILABLE_MESSAGE)
        }
        ServiceError::NoAnswer(_) => PlayerError::offline(err.to_string()),
        _ => PlayerError::command_failed(err.to_string()),
    }
}

/// Loads the DJ without a sound.
pub(crate) async fn load_dj(
    session: &Session,
    goal: impl Into<Goal>,
    check: impl Fn() -> Result<(), PlayerError>,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let request = PlayRequest {
        context_uri: Some(dj_uri()),
        initially_paused: Some(true),
        ..Default::default()
    };
    play_if(session, &goal, &request, check).await
}

/// Starts the DJ with a request, so that it answers right away instead of greeting first. A player
/// that did not have the DJ loaded a moment ago drops the request, and goes on with the last
/// songs of the DJ. Asks `check` right before the command goes out.
pub(crate) async fn start_dj_with_request(
    session: &Session,
    goal: impl Into<Goal>,
    words: &str,
    check: impl Fn() -> Result<(), PlayerError>,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let request = start_request_json(words, Utc::now().timestamp_millis())
        .map_err(|err| PlayerError::command_failed(err.to_string()))?;
    check()?;
    send_connect_command(session, &goal, &request).await
}

/// Tells the DJ what to play. Only while it listens, or the player turns the request down.
pub async fn tell_dj(session: &Session, goal: impl Into<Goal>, words: &str) -> Result<(), PlayerError> {
    let goal = goal.into();
    let request = request_json(words, Utc::now().timestamp_millis())
        .map_err(|err| PlayerError::command_failed(err.to_string()))?;
    send_connect_command(session, &goal, &request).await
}

/// Tells the DJ to switch to a different vibe (`jump` signal).
pub async fn jump_dj(session: &Session, goal: impl Into<Goal>) -> Result<(), PlayerError> {
    let goal = goal.into();
    let request = jump_json(Utc::now().timestamp_millis());
    send_connect_command(session, &goal, &request).await
}

/// Tells a player that the playlist it has loaded is no longer mixed. It goes on without a break.
pub async fn stop_mixing(session: &Session, target_device_id: &str) -> Result<(), PlayerError> {
    let request = json!({
        "command": {
            "endpoint": "signal",
            "signal_id": MIX_SIGNAL,
            "parameters": "",
            "logging_params": { "command_initiated_time": Utc::now().timestamp_millis() }
        }
    });
    send_connect_command(session, target_device_id, &request).await
}

/// The player as it is, and what is needed to change its queue.
pub struct Queue {
    state: PlayerState,
    device_id: String,
}

/// What is on right now with its queue. `None` if there is nothing.
pub async fn read_queue(session: &Session) -> Result<Option<(PlayerSnapshot, Queue)>, PlayerError> {
    let mut cluster = read_cluster(session)
        .await
        .map_err(|err| map_librespot_error("Failed to read the queue", err))?;
    let now_ms = cluster.server_timestamp_ms;
    let shown = cluster_to_player_snapshot(&cluster, session.device_id(), now_ms);
    let queue = shown.active_device_id.clone().zip(cluster.player_state.take());
    Ok(queue.map(|(device_id, state)| (shown, Queue { state, device_id })))
}

impl Queue {
    /// The song that the button for going back plays.
    pub fn song_before(&self) -> Option<&str> {
        self.state.prev_tracks.last().map(|track| track.uri.as_str())
    }

    pub async fn hand_over(&self, session: &Session, over: &HandOver) -> Result<(), PlayerError> {
        check_queue(&self.state)?;
        if over.leaves.is_some() && anchor(&self.state, over).is_none() {
            return Ok(());
        }
        let payload = build_hand_over_json(&self.state, over, Utc::now().timestamp_millis());
        send_connect_command(session, &self.device_id, &payload).await
    }
}

/// What is on right now, and the time it is at Spotify. Whoever is about to load it once more must
/// not rely on what was last heard: that is old after a sleep, and right after a skip.
pub async fn read_player(session: &Session) -> Result<(PlayerSnapshot, i64), PlayerError> {
    let cluster = read_cluster(session)
        .await
        .map_err(|err| map_librespot_error("Failed to read the player", err))?;
    let now_ms = cluster.server_timestamp_ms;
    Ok((cluster_to_player_snapshot(&cluster, session.device_id(), now_ms), now_ms))
}

/// Loads what plays once more, in the same place, so that the player looks at how its songs belong
/// together now. If it does not want to, the music just goes on.
pub async fn load_again(
    session: &Session,
    target_device_id: &str,
    req: &PlayRequest,
) -> Result<(), PlayerError> {
    let payload = build_play_command_json(req, None, Utc::now().timestamp_millis())?;
    send_connect_command(session, target_device_id, &payload).await
}

/// The player knows Liked Songs by whose they are, the library only as those of the account. The DJ
/// is always the one of the account, whoever was heard with it.
fn playable_context(uri: &str, username: &str) -> String {
    match uri.trim() {
        LIKED_SONGS_URI => {
            format!("spotify:user:{}:collection", percent_encode_path_segment(username))
        }
        other if is_spotify_dj_context(Some(other), None) => dj_uri(),
        other => other.to_string(),
    }
}

pub async fn pause(session: &Session, target_device_id: &str) -> Result<(), PlayerError> {
    let payload = build_simple_command_json("pause", Utc::now().timestamp_millis());
    send_connect_command(session, target_device_id, &payload).await
}

pub async fn resume(session: &Session, goal: impl Into<Goal>) -> Result<(), PlayerError> {
    let goal = goal.into();
    let payload = build_simple_command_json("resume", Utc::now().timestamp_millis());
    send_connect_command(session, &goal, &payload).await
}

pub async fn skip_next(session: &Session, goal: impl Into<Goal>) -> Result<(), PlayerError> {
    let goal = goal.into();
    let payload = build_simple_command_json("skip_next", Utc::now().timestamp_millis());
    send_connect_command(session, &goal, &payload).await
}

pub async fn skip_prev(session: &Session, goal: impl Into<Goal>) -> Result<(), PlayerError> {
    let goal = goal.into();
    let payload = build_simple_command_json("skip_prev", Utc::now().timestamp_millis());
    send_connect_command(session, &goal, &payload).await
}

pub async fn seek(
    session: &Session,
    goal: impl Into<Goal>,
    position_ms: i64,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    if position_ms < 0 {
        return Err(PlayerError::invalid_input(
            "position_ms must be non-negative",
        ));
    }
    let pos = position_ms.min(u32::MAX as i64) as u32;
    let payload = build_seek_command_json(pos, Utc::now().timestamp_millis());
    send_connect_command(session, &goal, &payload).await
}

pub async fn set_volume(
    session: &Session,
    target_device_id: &str,
    volume_percent: u8,
) -> Result<(), PlayerError> {
    if volume_percent > 100 {
        return Err(PlayerError::invalid_input(
            "volume_percent must be between 0 and 100",
        ));
    }
    send_volume_command(session, target_device_id, volume_percent).await
}

/// `was_smart` says that Smart Shuffle is on, which has to be turned off by itself.
pub async fn set_shuffle(
    session: &Session,
    goal: impl Into<Goal>,
    mode: ShuffleMode,
    was_smart: bool,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let payload = build_shuffle_command_json(mode, was_smart, Utc::now().timestamp_millis());
    send_connect_command(session, &goal, &payload).await
}

pub async fn set_repeat(
    session: &Session,
    goal: impl Into<Goal>,
    mode: RepeatMode,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let payload = build_repeat_command_json(mode, Utc::now().timestamp_millis());
    send_connect_command(session, &goal, &payload).await
}

pub async fn add_to_queue(
    session: &Session,
    goal: impl Into<Goal>,
    track_uri: &str,
) -> Result<(), PlayerError> {
    let goal = goal.into();
    let uri = track_uri.trim();
    if !(uri.starts_with("spotify:track:") || uri.starts_with("spotify:episode:")) {
        return Err(PlayerError::invalid_input(
            "track_uri must be a spotify:track: or spotify:episode: URI",
        ));
    }
    let payload = build_add_to_queue_command_json(uri, Utc::now().timestamp_millis());
    send_connect_command(session, &goal, &payload).await
}

fn check_queue(state: &PlayerState) -> Result<(), PlayerError> {
    let is_locked = state
        .restrictions
        .as_ref()
        .is_some_and(|it| !it.disallow_set_queue_reasons.is_empty());
    match is_locked {
        true => Err(PlayerError::new(
            PlayerErrorCode::Refused,
            "Spotify does not let the queue be changed right now",
        )),
        false => Ok(()),
    }
}

/// An empty player has nothing in its queue either.
pub(crate) fn change_empty_queue(change: &QueueChange<'_>) -> Result<bool, PlayerError> {
    if change.new.is_empty() {
        return Ok(false);
    }
    Err(PlayerError::command_failed(
        "Nothing plays right now, so there is no queue yet. Play something first.",
    ))
}

/// Changes the queue of the active device, or of the `jam` it plays along with. Returns `true` if
/// a command was sent to Spotify.
pub async fn change_queue(
    session: &Session,
    jam: Option<String>,
    change: QueueChange<'_>,
    allowed: impl FnOnce(&str) -> bool,
) -> Result<bool, PlayerError> {
    let cluster = read_cluster(session)
        .await
        .map_err(|err| map_librespot_error("Failed to read the queue", err))?;
    let output = cluster_output(&cluster, session.device_id()).unwrap_or_default();
    if !allowed(&output) {
        return Err(PlayerError::command_failed(
            "The queue or Jam changed. Try again.",
        ));
    }
    let state = cluster.player_state.as_ref();
    let Some(state) = state.filter(|state| !output.is_empty() && state.track.is_some()) else {
        return change_empty_queue(&change);
    };
    let Some(payload) = build_queue_change_json(state, change, Utc::now().timestamp_millis())
    else {
        return Ok(false);
    };
    check_queue(state)?;
    let goal = Goal { device_id: output, jam };
    send_connect_command(session, &goal, &payload).await?;
    Ok(true)
}

pub async fn transfer(
    session: &Session,
    target_device_id: &str,
    play: Option<bool>,
) -> Result<(), PlayerError> {
    send_transfer_command(session, target_device_id, play).await
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use librespot_protocol::connect::{Capabilities, Cluster, DeviceInfo};
    use librespot_protocol::devices::DeviceType;
    use librespot_protocol::player::{
        ContextPlayerOptions, PlayerState, ProvidedTrack, Restrictions,
    };
    use protobuf::MessageField;

    use super::*;

    fn make_device_info(
        id: &str,
        name: &str,
        device_type: DeviceType,
        volume: u32,
        caps: Capabilities,
    ) -> DeviceInfo {
        DeviceInfo {
            can_play: true,
            volume,
            name: name.to_string(),
            device_id: id.to_string(),
            device_type: device_type.into(),
            capabilities: MessageField::some(caps),
            ..Default::default()
        }
    }

    fn controllable_caps() -> Capabilities {
        Capabilities {
            can_be_player: true,
            is_controllable: true,
            volume_steps: 64,
            ..Default::default()
        }
    }

    fn sample_provided_track(uri: &str, title: &str, artist: &str) -> ProvidedTrack {
        let mut metadata = HashMap::new();
        metadata.insert("title".to_string(), title.to_string());
        metadata.insert("artist_name".to_string(), artist.to_string());
        metadata.insert("artist_name:1".to_string(), "Featured Guest".to_string());
        metadata.insert("artist_uri:1".to_string(), "spotify:artist:guest".to_string());
        metadata.insert("album_title".to_string(), "Test Album".to_string());
        metadata.insert(
            "image_large_url".to_string(),
            "spotify:image:ab67616d0000b273abcdef".to_string(),
        );
        metadata.insert("duration".to_string(), "215000".to_string());

        ProvidedTrack {
            uri: uri.to_string(),
            artist_uri: "spotify:artist:primary".to_string(),
            album_uri: "spotify:album:alb123".to_string(),
            metadata,
            ..Default::default()
        }
    }

    #[test]
    fn liked_songs_play_as_those_of_the_account() {
        assert_eq!(playable_context(LIKED_SONGS_URI, "robin"), "spotify:user:robin:collection");
        assert_eq!(playable_context(LIKED_SONGS_URI, "zoé"), "spotify:user:zo%C3%A9:collection");
        assert_eq!(playable_context("spotify:album:1", "robin"), "spotify:album:1");
    }

    #[test]
    fn everybodys_dj_plays_as_the_one_of_the_account() {
        assert_eq!(playable_context(&dj_uri(), "robin"), dj_uri());
        assert_eq!(playable_context("spotify:user:maya:dj", "robin"), dj_uri());
    }

    #[test]
    fn only_a_jam_context_can_use_an_unambiguous_social_speaker_without_a_local_output() {
        let mut cluster = Cluster {
            player_state: MessageField::some(PlayerState {
                is_playing: true,
                context_uri: "spotify:list:jam-list:session".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let speaker = DeviceInfo {
            is_social_connect: true,
            volume: 32768,
            ..Default::default()
        };
        cluster
            .device
            .insert("social-connect-session".into(), speaker.clone());
        let shown = cluster_to_player_snapshot(&cluster, "observer", 123);
        assert!(shown.is_playing);
        assert_eq!(shown.devices[0].volume_percent, 50);
        cluster.device.insert("other".into(), speaker);
        assert!(
            cluster_to_player_snapshot(&cluster, "observer", 124)
                .active_device_id
                .is_none()
        );
        cluster.device.remove("other");
        cluster
            .player_state
            .mut_or_insert_default()
            .context_uri
            .clear();
        let ordinary = cluster_to_player_snapshot(&cluster, "observer", 125);
        assert!(ordinary.active_device_id.is_none());
        assert!(ordinary.resolve_target_device_id(None).is_none());
    }

    #[test]
    fn invalid_connect_readings_disable_volume_but_zero_is_mute() {
        for (raw, enabled, percent) in [(0, true, 0), (65_535, true, 100), (65_536, false, 0)] {
            let device = parse_device(
                "speaker",
                &DeviceInfo {
                    volume: raw,
                    ..Default::default()
                },
                Some("speaker"),
            );
            assert_eq!(
                (device.supports_volume, device.volume_percent),
                (enabled, percent)
            );
        }
    }

    #[test]
    fn volume_conversion_boundaries_and_roundtrip() {
        assert_eq!(percent_to_spotify_volume(0), 0);
        assert_eq!(percent_to_spotify_volume(50), 32_768);
        assert_eq!(percent_to_spotify_volume(100), 65_535);
        assert_eq!(percent_to_spotify_volume(255), 65_535);

        assert_eq!(spotify_volume_to_percent(0), 0);
        assert_eq!(spotify_volume_to_percent(32_768), 50);
        assert_eq!(spotify_volume_to_percent(65_535), 100);
        assert_eq!(spotify_volume_to_percent(99_999), 100);

        for pct in 0..=100u8 {
            let raw = percent_to_spotify_volume(pct);
            assert_eq!(spotify_volume_to_percent(raw), pct);
        }
    }

    #[test]
    fn cluster_to_player_snapshot_filters_and_sorts_devices() {
        let mut devices = HashMap::new();
        // Self observer device -> filtered out
        devices.insert(
            "self-dev".to_string(),
            make_device_info(
                "self-dev",
                "bside",
                DeviceType::OBSERVER,
                0,
                Capabilities {
                    hidden: true,
                    ..Default::default()
                },
            ),
        );
        // Another hidden device -> filtered out
        devices.insert(
            "hidden-dev".to_string(),
            make_device_info(
                "hidden-dev",
                "Hidden",
                DeviceType::COMPUTER,
                65_535,
                Capabilities {
                    hidden: true,
                    is_controllable: true,
                    ..Default::default()
                },
            ),
        );
        // Another observer -> filtered out
        devices.insert(
            "other-obs".to_string(),
            make_device_info(
                "other-obs",
                "Other Observer",
                DeviceType::OBSERVER,
                0,
                Capabilities::default(),
            ),
        );
        // Regular devices
        devices.insert(
            "dev-z".to_string(),
            make_device_info(
                "dev-z",
                "Zebra Speaker",
                DeviceType::SPEAKER,
                32_768,
                Capabilities {
                    is_controllable: true,
                    disable_volume: true,
                    volume_steps: 16,
                    ..Default::default()
                },
            ),
        );
        let mut restricted_phone = make_device_info(
            "dev-a",
            "Alpha Phone",
            DeviceType::SMARTPHONE,
            65_535,
            Capabilities {
                is_controllable: false,
                ..Default::default()
            },
        );
        restricted_phone.is_private_session = true;
        devices.insert("dev-a".to_string(), restricted_phone);

        devices.insert(
            "dev-m".to_string(),
            make_device_info(
                "dev-m",
                "MacBook Pro",
                DeviceType::COMPUTER,
                65_535,
                controllable_caps(),
            ),
        );

        let cluster = Cluster {
            active_device_id: "dev-m".to_string(),
            device: devices,
            ..Default::default()
        };

        let snap = cluster_to_player_snapshot(&cluster, "self-dev", 1_700_000_000_000);
        assert!(snap.connected);
        assert_eq!(snap.updated_at_ms, 1_700_000_000_000);
        assert_eq!(snap.active_device_id.as_deref(), Some("dev-m"));
        assert_eq!(snap.devices.len(), 3);

        // Active device first, then alphabetical by name
        assert_eq!(snap.devices[0].id, "dev-m");
        assert!(snap.devices[0].is_active);
        assert_eq!(snap.devices[0].device_type, "computer");
        assert_eq!(snap.devices[0].volume_percent, 100);
        assert!(snap.devices[0].supports_volume);
        assert!(!snap.devices[0].is_restricted);
        assert_eq!(snap.devices[0].volume_steps, 64);

        assert_eq!(snap.devices[1].id, "dev-a");
        assert!(!snap.devices[1].is_active);
        assert_eq!(snap.devices[1].device_type, "smartphone");
        assert!(snap.devices[1].is_private_session);
        assert!(snap.devices[1].is_restricted);

        assert_eq!(snap.devices[2].id, "dev-z");
        assert_eq!(snap.devices[2].device_type, "speaker");
        assert_eq!(snap.devices[2].volume_percent, 50);
        assert!(!snap.devices[2].supports_volume);
        assert_eq!(snap.devices[2].volume_steps, 16);
    }

    #[test]
    fn a_voice_clip_without_a_name_does_not_show_its_address() {
        let clip = ProvidedTrack {
            uri: "spotify:media:4WF".to_string(),
            ..Default::default()
        };
        let item = parse_queue_item(&clip).expect("clip");
        assert_eq!((item.name.as_str(), item.artist_name.as_str()), ("Up next", "DJ X"));
    }

    #[test]
    fn cluster_to_player_snapshot_tells_what_somebody_queued() {
        let from = |provider: &str, uri: &str| ProvidedTrack {
            provider: provider.to_string(),
            ..sample_provided_track(uri, uri, "Somebody")
        };
        let mut flagged = from("", "spotify:track:flagged");
        flagged
            .metadata
            .insert("is_queued".to_string(), "true".to_string());
        let playing = |provider: &str| Cluster {
            player_state: MessageField::some(PlayerState {
                is_playing: true,
                track: MessageField::some(from(provider, "spotify:track:now")),
                next_tracks: vec![
                    from("queue", "spotify:track:one"),
                    from("queue", "spotify:delimiter"),
                    flagged.clone(),
                    from("context", "spotify:track:playlist"),
                    from("queue", "spotify:track:odd"),
                ],
                ..Default::default()
            }),
            ..Default::default()
        };
        let snap = cluster_to_player_snapshot(&playing("context"), "self", 1);
        let queued: Vec<&str> = snap.queued().map(|t| t.uri.as_str()).collect();
        assert_eq!(queued, ["spotify:track:one", "spotify:track:flagged", "spotify:track:odd"]);
        assert_eq!(snap.source, TrackSource::Context);
        for (provider, source) in [
            ("queue", TrackSource::Queue),
            ("autoplay", TrackSource::Autoplay),
            ("", TrackSource::Context),
        ] {
            let snap = cluster_to_player_snapshot(&playing(provider), "self", 1);
            assert_eq!(snap.source, source, "{provider}");
        }
    }

    /// `[("queue", "a")]` is a song called `a` that somebody put into the queue.
    fn state_with(songs: &[(&str, &str)]) -> PlayerState {
        let tracks = songs.iter().map(|(provider, name)| ProvidedTrack {
            provider: provider.to_string(),
            uid: format!("id-{name}"),
            ..sample_provided_track(&format!("spotify:track:{name}"), name, "Somebody")
        });
        PlayerState {
            next_tracks: tracks.collect(),
            prev_tracks: vec![sample_provided_track("spotify:track:before", "Before", "Somebody")],
            queue_revision: "123".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn songs_go_into_the_queue_and_out_of_it_and_the_rest_stays() {
        let state = state_with(&[
            ("queue", "a"),
            ("queue", "b"),
            ("context", "c"),
            ("context", "d"),
        ]);
        let song = |name: &str| (format!("id-{name}"), format!("spotify:track:{name}"));
        let after = |unwanted: &[QueuedSong], order: &[QueuedSong], new: &[String]| {
            let change = QueueChange {
                unwanted,
                clear: false,
                order,
                move_item: None,
                new,
                keeps_order: false,
            };
            let command = build_queue_change_json(&state, change, 1)?;
            assert_eq!(command["command"]["endpoint"], "set_queue");
            assert_eq!(command["command"]["queue_revision"], "123");
            assert_eq!(
                command["command"]["prev_tracks"][0]["uri"],
                "spotify:track:before"
            );
            let next = command["command"]["next_tracks"].as_array()?.iter();
            let names = next.map(|track| {
                let name = track["uri"].as_str().unwrap().rsplit(':').next().unwrap();
                format!("{name} {}", track["provider"].as_str().unwrap())
            });
            Some(names.collect::<Vec<_>>())
        };
        assert_eq!(
            after(&[song("a")], &[], &[]).unwrap(),
            ["b queue", "c context", "d context"]
        );
        // Reordering only moves what was queued and leaves the context untouched.
        assert_eq!(
            after(&[], &[song("b"), song("a")], &[]).unwrap(),
            ["b queue", "a queue", "c context", "d context"]
        );
        // Already in the wanted order sends nothing.
        assert!(after(&[], &[song("a"), song("b")], &[]).is_none());
        // New ones come behind those that wait already, and before the playlist.
        let new = ["spotify:track:x", "spotify:track:y"].map(str::to_string);
        assert_eq!(
            after(&[song("b")], &[], &new).unwrap(),
            ["a queue", "x queue", "y queue", "c context", "d context"]
        );
        // The playlist itself is not a queue, and a place that has another song now is not meant.
        assert!(after(&[song("c")], &[], &[]).is_none());
        assert!(after(&[], &[song("d"), song("c")], &[]).is_none());
        let another = ("id-a".to_string(), "spotify:track:b".to_string());
        assert!(after(&[another], &[], &[]).is_none());

        let change = QueueChange { new: &new, ..Default::default() };
        let kept = &build_queue_change_json(&state, change, 1).unwrap()["command"]["next_tracks"];
        assert_eq!(kept[0]["uid"], "id-a");
        assert_eq!(kept[0]["metadata"]["title"], "a");
        assert_eq!(kept[2]["metadata"]["is_queued"], "true");
    }

    #[test]
    fn a_new_song_in_the_queue_comes_before_those_that_were_handed_over() {
        let mut state = state_with(&[("queue", "a"), ("context", "h"), ("context", "c")]);
        state.next_tracks[1].metadata.insert("is_queued".to_string(), "true".to_string());
        let new = ["spotify:track:x".to_string()];
        let after = |keeps_order: bool| {
            let change = QueueChange { new: &new, keeps_order, ..Default::default() };
            let command = build_queue_change_json(&state, change, 1).unwrap();
            let next = command["command"]["next_tracks"].as_array().unwrap().iter();
            let names = next.map(|track| track["uri"].as_str().unwrap().replace("spotify:track:", ""));
            names.collect::<Vec<_>>().join(" ")
        };
        assert_eq!(after(true), "a x h c");
        assert_eq!(after(false), "a x h c");
    }

    #[test]
    fn clearing_the_queue_drops_only_songs_added_by_hand() {
        let mut state = state_with(&[
            ("queue", "a"),
            ("queue", "b"),
            ("context", "h"),
            ("context", "c"),
        ]);
        state.next_tracks[2]
            .metadata
            .insert("is_queued".to_string(), "true".to_string());
        let after = |keeps_order: bool| {
            let change = QueueChange {
                clear: true,
                keeps_order,
                ..Default::default()
            };
            let command = build_queue_change_json(&state, change, 1)?;
            let next = command["command"]["next_tracks"].as_array()?.iter();
            let names = next.map(|track| track["uri"].as_str().unwrap().replace("spotify:track:", ""));
            Some(names.collect::<Vec<_>>().join(" "))
        };
        assert_eq!(after(true).as_deref(), Some("h c"));
        assert_eq!(after(false).as_deref(), Some("h c"));

        // Nothing queued by hand -> sends nothing.
        let empty = state_with(&[("context", "c"), ("context", "d")]);
        assert!(
            build_queue_change_json(&empty, QueueChange { clear: true, ..Default::default() }, 1)
                .is_none()
        );
    }

    #[test]
    fn songs_are_handed_over_behind_the_queue_and_in_front_of_the_playlist() {
        let mut state = state_with(&[
            ("context", "b"),
            ("context", "c"),
            ("queue", "mine"),
            ("context", "d"),
            ("autoplay", "idea"),
        ]);
        let row = sample_provided_track("spotify:track:now", "Now", "Somebody");
        state.track = MessageField::some(ProvidedTrack { provider: "context".to_string(), ..row });
        for handed in &mut state.next_tracks[..2] {
            handed.metadata.insert("is_queued".to_string(), "true".to_string());
        }
        let sent = |over: &HandOver| {
            let command = build_hand_over_json(&state, over, 1)["command"].take();
            assert_eq!((&command["endpoint"], &command["queue_revision"]), (&json!("set_queue"), &json!("123")));
            let words = |key: &str| {
                let songs = command[key].as_array().unwrap().iter().map(|track| {
                    let name = track["uri"].as_str().unwrap().rsplit(':').next().unwrap();
                    format!("{name}{}", if track["uid"].is_null() { "+" } else { "" })
                });
                songs.collect::<Vec<_>>().join(" ")
            };
            (words("next_tracks"), words("prev_tracks"))
        };
        let uris = |names: &[&str]| names.iter().map(|it| format!("spotify:track:{it}")).collect();
        let over = HandOver {
            ahead: uris(&["b", "x", "c"]),
            before: Some(uris(&["a"])),
            is_the_end: false,
            leaves: None,
        };
        // What is right already stays with its transition, and new ones have no number.
        assert_eq!(sent(&over), ("mine b x+ c+ d idea".to_string(), "a+".to_string()));
        let last = HandOver { is_the_end: true, before: None, ..over };
        assert_eq!(sent(&last), ("mine b x+ c+ idea".to_string(), "before".to_string()));
        assert_eq!(sent(&HandOver::default()).0, "mine d idea");
    }

    #[test]
    fn a_player_keeps_its_place_in_the_playlist_while_handed_songs_play() {
        let handed = |name: &str| {
            let mut track = sample_provided_track(&format!("spotify:track:{name}"), name, "Somebody");
            track.provider = "context".to_string();
            track.uid = format!("q-{name}");
            track.metadata.insert("is_queued".to_string(), "true".to_string());
            track
        };
        let mut state = state_with(&[("context", "row")]);
        state.track = MessageField::some(handed("now"));
        let row = ProvidedTrack { uid: "4a18".to_string(), ..state.prev_tracks[0].clone() };
        state.prev_tracks = vec![row, handed("x")];
        let uris = |names: &[&str]| names.iter().map(|it| format!("spotify:track:{it}")).collect();
        let sent = |state: &PlayerState, before: &[&str]| {
            let before = Some(uris(before));
            let over = HandOver { before, is_the_end: true, ..HandOver::default() };
            let command = build_hand_over_json(state, &over, 1)["command"].take();
            let prev = command["prev_tracks"].as_array().unwrap().iter().map(|track| {
                let name = track["uri"].as_str().unwrap().rsplit(':').next().unwrap();
                format!("{name} {}", track["uid"].as_str().unwrap_or("-"))
            });
            let left = command["next_tracks"].as_array().unwrap().len();
            (prev.collect::<Vec<_>>(), left)
        };
        assert_eq!(sent(&state, &["a", "before", "b"]), (["a -", "before 4a18", "b -"].map(str::to_string).to_vec(), 0));
        assert_eq!(sent(&state, &["a", "b"]).0, ["before 4a18", "a -", "b -"]);
        // If that song is about to go, another one from the playlist takes over.
        let leaves = Some("spotify:track:before".to_string());
        let over = HandOver { before: Some(uris(&["a"])), leaves, ..HandOver::default() };
        let command = build_hand_over_json(&state, &over, 1)["command"].take();
        assert_eq!(command["prev_tracks"][0]["uri"], "spotify:track:row");
        assert_eq!(command["prev_tracks"][0]["uid"], state.next_tracks[0].uid);
        let without_more = PlayerState { next_tracks: Vec::new(), ..state.clone() };
        assert!(anchor(&without_more, &over).is_none());
        // Whoever goes back past it has it only in what comes next. At the end that must not follow,
        // so it goes to the others.
        state.prev_tracks.remove(0);
        let row = format!("row {}", state.next_tracks[0].uid);
        assert_eq!(sent(&state, &["a"]), (vec![row, "a -".to_string()], 0));
        let over = HandOver { before: Some(uris(&["a"])), ..HandOver::default() };
        assert!(anchor(&state, &over).is_none(), "before the end it stays where it is");
        // A song of the playlist itself is a place.
        state.track.as_mut().unwrap().uid = "77ae".to_string();
        state.track.as_mut().unwrap().metadata.remove("is_queued");
        assert_eq!(sent(&state, &["a"]), (vec!["a -".to_string()], 0));
    }

    #[test]
    fn the_player_goes_to_a_song_around_the_one_that_plays() {
        let mut state = state_with(&[("context", "two"), ("context", "three"), ("context", "two")]);
        state.prev_tracks = state_with(&[("context", "zero"), ("context", "one")]).next_tracks;
        state.prev_tracks[0].uid = "before".to_string();
        state.next_tracks[2].uid = "later".to_string();
        let go_to = |uri: &str| build_go_to_json(&state, uri, 1).map(|it| it["command"].clone());

        let ahead = go_to("spotify:track:three").expect("in the queue");
        assert_eq!(ahead["endpoint"], "skip_next");
        assert_eq!(ahead["track"]["uid"], state.next_tracks[1].uid);
        // The next one of two.
        let twice = go_to("spotify:track:two").expect("in the queue");
        assert_eq!(twice["track"]["uid"], state.next_tracks[0].uid);
        let back = go_to("spotify:track:zero").expect("already played");
        assert_eq!(
            (&back["endpoint"], &back["track"]["uid"]),
            (&json!("skip_prev"), &json!("before"))
        );
        assert!(go_to("spotify:track:nine").is_none());

        let first = build_queue_first_json(&state, "spotify:track:nine", 1);
        let next = first["command"]["next_tracks"]
            .as_array()
            .expect("a queue")
            .clone();
        assert_eq!(first["command"]["endpoint"], "set_queue");
        assert_eq!(
            (&next[0]["uri"], &next[0]["provider"]),
            (&json!("spotify:track:nine"), &json!("queue"))
        );
        assert_eq!(next.len(), 4);
    }

    #[test]
    fn skipping_to_a_queue_row_targets_the_selected_copy_in_the_current_session() {
        let mut state = state_with(&[("queue", "same"), ("context", "same"), ("context", "last")]);
        state.next_tracks[1].uid = "second".into();
        state.next_tracks.insert(1, ProvidedTrack { uri: "spotify:delimiter".into(), ..Default::default() });
        let mut target = QueueTarget { index: 1, uri: "spotify:track:same".into(), uid: Some("second".into()) };
        let cmd = queue_skip_json(&state, &target, 1).unwrap();
        assert_eq!(cmd["command"]["endpoint"], "skip_next");
        assert_eq!(cmd["command"]["track"], queue_track_json(&state.next_tracks[2]));
        target.index = 0;
        assert!(queue_skip_json(&state, &target, 1).is_none());
        target.uid = None;
        target.index = 2;
        assert!(queue_skip_json(&state, &target, 1).is_none());
    }

    #[test]
    fn reordering_keeps_unknown_queued_songs_at_the_end_and_separates_duplicates() {
        let state = PlayerState {
            next_tracks: vec![
                ProvidedTrack {
                    provider: "queue".to_string(),
                    uid: "q1".to_string(),
                    ..sample_provided_track("spotify:track:same", "Same", "Somebody")
                },
                ProvidedTrack {
                    provider: "queue".to_string(),
                    uid: "q2".to_string(),
                    ..sample_provided_track("spotify:track:same", "Same", "Somebody")
                },
                ProvidedTrack {
                    provider: "queue".to_string(),
                    uid: "q3".to_string(),
                    ..sample_provided_track("spotify:track:fresh", "Fresh", "Somebody")
                },
                ProvidedTrack {
                    provider: "context".to_string(),
                    uid: "c1".to_string(),
                    ..sample_provided_track("spotify:track:ctx", "Ctx", "Somebody")
                },
            ],
            queue_revision: "9".to_string(),
            ..Default::default()
        };
        let order = [
            ("q2".to_string(), "spotify:track:same".to_string()),
            ("q1".to_string(), "spotify:track:same".to_string()),
        ];
        let change = QueueChange { order: &order, ..Default::default() };
        let command = build_queue_change_json(&state, change, 1).unwrap();
        let uids: Vec<&str> = command["command"]["next_tracks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["uid"].as_str().unwrap())
            .collect();
        assert_eq!(uids, ["q2", "q1", "q3", "c1"]);
    }

    #[test]
    fn moving_tracks_preserves_their_source_and_delimiters() {
        let state = state_with(&[
            ("queue", "q1"),
            ("context", "c1"),
            ("context", "c2"),
            ("context", "c3"),
        ]);
        let run = |mv: QueueMove| {
            let change = QueueChange { move_item: Some(&mv), ..Default::default() };
            let cmd = build_queue_change_json(&state, change, 1)?;
            let next = cmd["command"]["next_tracks"].as_array()?;
            Some(
                next.iter()
                    .map(|t| {
                        let name = t["uri"].as_str().unwrap().rsplit(':').next().unwrap();
                        format!("{name} {}", t["provider"].as_str().unwrap())
                    })
                    .collect::<Vec<_>>(),
            )
        };

        // Drag c3 ahead of a manually queued song.
        assert_eq!(
            run(QueueMove {
                queue_id: None,
                track_uri: "spotify:track:c3".to_string(),
                from_index: 3,
                before_queue_id: Some("id-q1".to_string()),
                before_track_uri: Some("spotify:track:q1".to_string()),
                to_index: 0,
            })
            .unwrap(),
            ["c3 context", "q1 queue", "c1 context", "c2 context"]
        );

        // Drag c3 before c2 inside the context list.
        assert_eq!(
            run(QueueMove {
                queue_id: None,
                track_uri: "spotify:track:c3".to_string(),
                from_index: 3,
                before_queue_id: None,
                before_track_uri: Some("spotify:track:c2".to_string()),
                to_index: 2,
            })
            .unwrap(),
            ["q1 queue", "c1 context", "c3 context", "c2 context"]
        );

        // Drag q1 down after c1.
        assert_eq!(
            run(QueueMove {
                queue_id: Some("id-q1".to_string()),
                track_uri: "spotify:track:q1".to_string(),
                from_index: 0,
                before_queue_id: None,
                before_track_uri: Some("spotify:track:c2".to_string()),
                to_index: 2,
            })
            .unwrap(),
            ["c1 context", "q1 queue", "c2 context", "c3 context"]
        );

        // Delimiters between queued and context tracks are never promoted and do not skew indices.
        let mut with_delimiter = state.clone();
        with_delimiter.next_tracks.insert(
            1,
            ProvidedTrack {
                uri: "spotify:delimiter".to_string(),
                provider: "context".to_string(),
                ..Default::default()
            },
        );
        let mv = QueueMove {
            queue_id: None,
            track_uri: "spotify:track:c3".to_string(),
            from_index: 3,
            before_queue_id: None,
            before_track_uri: Some("spotify:track:c2".to_string()),
            to_index: 2,
        };
        let cmd = build_queue_change_json(
            &with_delimiter,
            QueueChange { move_item: Some(&mv), ..Default::default() },
            1,
        )
        .unwrap();
        let next: Vec<String> = cmd["command"]["next_tracks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                let name = t["uri"].as_str().unwrap().rsplit(':').next().unwrap();
                format!("{name} {}", t["provider"].as_str().unwrap())
            })
            .collect();
        assert_eq!(next, ["q1 queue", "delimiter context", "c1 context", "c3 context", "c2 context"]);
        let tracks = &cmd["command"]["next_tracks"];
        assert_eq!(tracks[3], queue_track_json(&state.next_tracks[3]));
        assert_eq!(tracks[2], queue_track_json(&state.next_tracks[1]));
    }

    #[test]
    fn a_song_in_the_queue_knows_its_place_and_where_it_comes_from() {
        let cluster = Cluster {
            player_state: MessageField::some(state_with(&[("queue", "a"), ("context", "b")])),
            ..Default::default()
        };
        let snap = cluster_to_player_snapshot(&cluster, "self", 1);
        let [queued, planned] = &snap.queue_next[..] else {
            panic!("{:?}", snap.queue_next);
        };
        assert_eq!(queued.queue_id.as_deref(), Some("id-a"));
        assert_eq!(planned.queue_id, None);
        assert_eq!(queued.artists[0].name, "Somebody");
        assert!(queued.artists[0].uri.starts_with("spotify:artist:"));
        assert!(queued.album_uri.as_ref().unwrap().starts_with("spotify:album:"));
    }

    #[test]
    fn a_planned_mix_ends_the_song_but_does_not_shorten_it() {
        let mut track = sample_provided_track("spotify:track:now", "Now", "Somebody");
        let mut next = sample_provided_track("spotify:track:next", "Next", "Somebody");
        for (key, value) in [
            ("duration", "200000"),
            ("audio.fade_out_start_time", "188000"),
            ("audio.fade_out_duration", "6000"),
        ] {
            track.metadata.insert(key.to_string(), value.to_string());
        }
        next.metadata
            .insert("audio.fade_overlap".to_string(), "6000".to_string());
        let state = |duration: i64| Cluster {
            player_state: MessageField::some(PlayerState {
                is_playing: true,
                timestamp: 1_000,
                duration,
                track: MessageField::some(track.clone()),
                next_tracks: vec![next.clone()],
                ..Default::default()
            }),
            ..Default::default()
        };

        let mixed = cluster_to_player_snapshot(&state(188_000), "self", 1);
        assert_eq!(mixed.duration_ms, 200_000);
        assert_eq!(mixed.track.as_ref().unwrap().duration_ms, 200_000);
        assert_eq!(mixed.plays_until_ms, Some(188_000));

        let whole = cluster_to_player_snapshot(&state(200_000), "self", 1);
        assert_eq!((whole.duration_ms, whole.plays_until_ms), (200_000, None));
    }

    #[test]
    fn a_song_that_came_in_late_knows_how_much_was_left_out() {
        let mut track = sample_provided_track("spotify:track:now", "Now", "Somebody");
        track
            .metadata
            .insert("audio.fade_in_start_time".to_string(), "9000".to_string());
        let left_out = |position_as_of_timestamp: i64| {
            let cluster = Cluster {
                player_state: MessageField::some(PlayerState {
                    position_as_of_timestamp,
                    track: MessageField::some(track.clone()),
                    ..Default::default()
                }),
                ..Default::default()
            };
            cluster_to_player_snapshot(&cluster, "self", 1).skipped_intro_ms
        };
        assert_eq!(left_out(9_000), 9_000);
        assert_eq!(left_out(0), 0, "somebody picked it");
    }

    #[test]
    fn a_place_without_the_intro_is_told_apart_from_other_places() {
        let snap = PlayerSnapshot {
            position_ms: 12_000,
            skipped_intro_ms: 9_000,
            duration_ms: 200_000,
            ..PlayerSnapshot::default()
        };
        assert!(snap.forgets_the_intro(3_000, 1));
        assert!(snap.forgets_the_intro(3_400, 1));
        assert!(!snap.forgets_the_intro(12_100, 1));
        assert!(!snap.forgets_the_intro(60_000, 1));
        let whole = PlayerSnapshot { skipped_intro_ms: 0, ..snap };
        assert!(!whole.forgets_the_intro(12_000, 1));
    }

    #[test]
    fn smart_shuffle_is_read_with_its_picks() {
        let from = |provider: &str, own: &str, name: &str| {
            let mut track = sample_provided_track(&format!("spotify:track:{name}"), name, "Somebody");
            track.provider = provider.to_string();
            track.metadata.insert("provider".to_string(), own.to_string());
            track
        };
        let state = |is_on: bool, mode: &str| Cluster {
            player_state: MessageField::some(PlayerState {
                track: MessageField::some(from("context", SMART_SHUFFLE_PROVIDER, "now")),
                next_tracks: vec![
                    from("queue", SMART_SHUFFLE_PROVIDER, "queued"),
                    from("context", "context", "own"),
                    from("context", SMART_SHUFFLE_PROVIDER, "pick"),
                ],
                options: MessageField::some(ContextPlayerOptions {
                    shuffling_context: is_on,
                    modes: [(CONTEXT_ENHANCEMENT.to_string(), mode.to_string())].into(),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        let smart = cluster_to_player_snapshot(&state(true, WITH_PICKS), "self", 1);
        assert!(smart.shuffle && smart.smart_shuffle);
        assert_eq!(smart.source, TrackSource::SmartShuffle);
        let picks: Vec<bool> = smart.queue_next.iter().map(|song| song.is_pick).collect();
        assert_eq!(picks, [false, false, true]);
        assert_eq!(smart.queued, 1);

        assert!(!cluster_to_player_snapshot(&state(true, "NONE"), "self", 1).smart_shuffle);
        assert!(!cluster_to_player_snapshot(&state(false, WITH_PICKS), "self", 1).smart_shuffle);
    }

    #[test]
    fn smart_shuffle_is_an_option_of_its_own() {
        let ask = |mode, was_smart| build_shuffle_command_json(mode, was_smart, 5)["command"].take();
        assert_eq!(ask(ShuffleMode::On, false)["endpoint"], "set_shuffling_context");
        assert_eq!(ask(ShuffleMode::On, false)["value"], true);
        assert_eq!(ask(ShuffleMode::Off, false)["value"], false);

        let smart = ask(ShuffleMode::Smart, false);
        assert_eq!(smart["endpoint"], "set_options");
        assert_eq!(smart["shuffling_context"], true);
        assert_eq!(smart["modes"], json!({ "context_enhancement": "RECOMMENDATION" }));

        let off = ask(ShuffleMode::Off, true);
        assert_eq!(off["shuffling_context"], false);
        assert_eq!(off["modes"], json!({ "context_enhancement": "NONE" }));
    }

    #[test]
    fn a_song_ends_where_the_next_one_comes_in() {
        let mut snap = PlayerSnapshot {
            is_playing: true,
            position_timestamp_ms: 1_000_000,
            duration_ms: 200_000,
            ..PlayerSnapshot::default()
        };
        assert_eq!(snap.end_ms(1_100_000), 200_000);
        assert_eq!(snap.goes_on_from_ms(), Some(187_000), "a crossfade we know nothing of");

        snap.plays_until_ms = Some(195_000);
        assert_eq!(snap.end_ms(1_100_000), 195_000);
        assert_eq!(snap.end_ms(1_196_000), 195_000, "the news is on its way");
        assert_eq!(snap.end_ms(1_198_000), 200_000, "it did not end there");
        assert_eq!(snap.goes_on_from_ms(), Some(187_000));

        snap.plays_until_ms = Some(150_000);
        assert_eq!(snap.goes_on_from_ms(), Some(148_000), "a mix long before the end");

        assert_eq!(PlayerSnapshot::default().goes_on_from_ms(), None);
    }

    #[test]
    fn cluster_to_player_snapshot_parses_full_player_state_queue_and_restrictions() {
        let mut next_tracks = Vec::new();
        next_tracks.push(sample_provided_track("spotify:ad:skipme", "Ad", "Sponsor"));
        next_tracks.push(sample_provided_track("spotify:delimiter", "", ""));
        for i in 0..25 {
            next_tracks.push(sample_provided_track(
                &format!("spotify:track:next{i}"),
                &format!("Next Track {i}"),
                "Queue Artist",
            ));
        }

        let mut context_metadata = HashMap::new();
        context_metadata.insert("context_description".to_string(), "Late Night Drive".to_string());
        context_metadata.insert(
            "image_url".to_string(),
            "spotify:image:ctximg123".to_string(),
        );

        let player_state = PlayerState {
            timestamp: 1_700_000_050_000,
            position_as_of_timestamp: 30_000,
            duration: 215_000,
            playback_speed: 0.0, // should default to 1.0
            is_playing: true,
            is_paused: false,
            is_buffering: false,
            context_uri: "spotify:playlist:pl999".to_string(),
            context_metadata,
            track: MessageField::some(sample_provided_track(
                "spotify:track:abc123",
                "Nightcall",
                "Kavinsky",
            )),
            options: MessageField::some(ContextPlayerOptions {
                shuffling_context: true,
                repeating_context: true,
                repeating_track: false,
                ..Default::default()
            }),
            restrictions: MessageField::some(Restrictions {
                disallow_skipping_prev_reasons: vec!["no_prev_track".to_string()],
                disallow_seeking_reasons: vec!["not_supported".to_string()],
                ..Default::default()
            }),
            next_tracks,
            ..Default::default()
        };

        let cluster = Cluster {
            active_device_id: "dev-1".to_string(),
            player_state: MessageField::some(player_state),
            ..Default::default()
        };

        let snap = cluster_to_player_snapshot(&cluster, "self-dev", 1_700_000_060_000);
        assert!(snap.connected);
        assert!(snap.is_playing);
        assert!(!snap.is_paused);
        assert!(!snap.is_buffering);
        assert_eq!(snap.playback_speed, 1.0);
        assert_eq!(snap.position_ms, 30_000);
        assert_eq!(snap.position_timestamp_ms, 1_700_000_050_000);
        assert_eq!(snap.duration_ms, 215_000);
        assert!(snap.shuffle);
        assert_eq!(snap.repeat_mode, RepeatMode::Context);

        let track = snap.track.as_ref().expect("track");
        assert_eq!(track.uri, "spotify:track:abc123");
        assert_eq!(track.name, "Nightcall");
        assert_eq!(track.all_artists, "Kavinsky, Featured Guest");
        assert_eq!(track.artists.len(), 2);
        assert_eq!(
            track.album.as_ref().map(|a| a.name.as_str()),
            Some("Test Album")
        );
        assert_eq!(
            track.cover_url.as_deref(),
            Some("https://i.scdn.co/image/ab67616d0000b273abcdef")
        );
        assert_eq!(track.duration_ms, 215_000);
        assert_eq!(track.item_type, "track");
        assert_eq!(track.spotify_url, "https://open.spotify.com/track/abc123");

        let ctx = snap.context.as_ref().expect("context");
        assert_eq!(ctx.uri, "spotify:playlist:pl999");
        assert_eq!(ctx.name.as_deref(), Some("Late Night Drive"));
        assert_eq!(ctx.context_type, "playlist");
        assert_eq!(
            ctx.image_url.as_deref(),
            Some("https://i.scdn.co/image/ctximg123")
        );

        // Filtered ads/delimiters and capped at 20
        assert_eq!(snap.queue_next.len(), 20);
        assert_eq!(snap.queue_next[0].uri, "spotify:track:next0");
        assert_eq!(snap.queue_next[0].artist_name, "Queue Artist, Featured Guest");
        assert_eq!(snap.queue_next[19].uri, "spotify:track:next19");

        // Restrictions
        assert!(snap.restrictions.can_pause);
        assert!(snap.restrictions.can_resume);
        assert!(!snap.restrictions.can_seek);
        assert!(snap.restrictions.can_skip_next);
        assert!(!snap.restrictions.can_skip_prev);
        assert!(snap.restrictions.can_toggle_shuffle);
        assert!(snap.restrictions.can_add_to_queue);
        assert!(snap.restrictions.can_transfer);
    }

    #[test]
    fn cluster_to_player_snapshot_handles_ads_dj_and_liked_songs() {
        let ad_cluster = Cluster {
            player_state: MessageField::some(PlayerState {
                track: MessageField::some(sample_provided_track("spotify:ad:123", "Ad", "Co")),
                context_uri: "spotify:playlist:37i9dQZF1EYkqdzj48dyYq".to_string(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let snap = cluster_to_player_snapshot(&ad_cluster, "self", 1000);
        assert!(snap.track.is_none());
        let ctx = snap.context.expect("dj context");
        assert_eq!(ctx.context_type, "dj");
        assert_eq!(ctx.name.as_deref(), Some("DJ"));

        let liked_cluster = Cluster {
            player_state: MessageField::some(PlayerState {
                context_uri: "spotify:user:alice:collection".to_string(),
                options: MessageField::some(ContextPlayerOptions {
                    repeating_track: true,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        let liked_snap = cluster_to_player_snapshot(&liked_cluster, "self", 2000);
        assert_eq!(liked_snap.repeat_mode, RepeatMode::Track);
        let lctx = liked_snap.context.expect("liked songs context");
        assert_eq!(lctx.context_type, "liked_songs");
        assert_eq!(lctx.name.as_deref(), Some("Liked Songs"));
        // The page of Liked Songs has one address, however the player calls it.
        assert_eq!(lctx.uri, LIKED_SONGS_URI);

        // The liked songs of one artist are not that page.
        let part = "spotify:user:alice:collection:artist:1";
        let cluster = Cluster {
            player_state: MessageField::some(PlayerState {
                context_uri: part.to_string(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let snap = cluster_to_player_snapshot(&cluster, "self", 1000);
        assert_eq!(snap.context.expect("a part of them").uri, part);
    }

    #[test]
    fn a_player_that_is_gone_does_not_go_on_playing() {
        let cluster = |device: &str| Cluster {
            active_device_id: device.to_string(),
            player_state: MessageField::some(PlayerState {
                is_playing: true,
                track: MessageField::some(sample_provided_track("spotify:track:1", "One", "Ann")),
                ..Default::default()
            }),
            ..Default::default()
        };
        let snap = cluster_to_player_snapshot(&cluster("laptop"), "self", 1_000);
        assert!(snap.is_playing && !snap.is_paused);
        for gone in ["", "self"] {
            let snap = cluster_to_player_snapshot(&cluster(gone), "self", 1_000);
            assert!(!snap.is_playing && snap.is_paused);
            assert_eq!(snap.track.expect("the last song").name, "One");
        }
    }

    #[test]
    fn the_dj_is_not_the_artist_of_the_songs_it_announces_and_has_no_shuffle() {
        let mut announced = sample_provided_track("spotify:track:1", "Tak wyszło", "DJ X");
        announced.artist_uri.clear();
        announced.metadata.remove("artist_name:1");
        announced.metadata.remove("artist_uri:1");
        let cluster = |context: &str| Cluster {
            player_state: MessageField::some(PlayerState {
                context_uri: context.to_string(),
                track: MessageField::some(announced.clone()),
                next_tracks: vec![
                    ProvidedTrack {
                        uri: "spotify:media:4WF".to_string(),
                        ..Default::default()
                    },
                    announced.clone(),
                    sample_provided_track("spotify:track:2", "Two", "Ann"),
                ],
                ..Default::default()
            }),
            ..Default::default()
        };
        let snap = cluster_to_player_snapshot(&cluster(&dj_uri()), "self", 1_000);
        let artists: Vec<&str> = snap.queue_next.iter().map(|it| it.artist_name.as_str()).collect();
        assert_eq!(artists, ["DJ X", "", "Ann, Featured Guest"]);
        assert_eq!(snap.track.expect("the song it announced").all_artists, "");
        assert!(!snap.restrictions.can_toggle_shuffle);

        let snap = cluster_to_player_snapshot(&cluster("spotify:playlist:p"), "self", 1_000);
        assert!(snap.restrictions.can_toggle_shuffle);
    }

    #[test]
    fn a_song_does_not_keep_the_title_and_the_voice_of_its_announcement() {
        let mut clip = sample_provided_track("spotify:media:1", "Up next", "DJ Casey");
        clip.metadata.remove("artist_name:1");
        let mut state = PlayerState {
            context_uri: dj_uri(),
            track: MessageField::some(clip),
            next_tracks: vec![
                sample_provided_track("spotify:track:1", "Up next", "DJ Casey"),
                sample_provided_track("spotify:track:2", "Up next", "DJ Snake"),
            ],
            ..Default::default()
        };
        let read = |state: &PlayerState| {
            let cluster = Cluster {
                player_state: MessageField::some(state.clone()),
                ..Default::default()
            };
            let snap = cluster_to_player_snapshot(&cluster, "self", 1_000);
            snap.queue_next.into_iter().map(|it| (it.name, it.artist_name)).collect::<Vec<_>>()
        };
        let shown = [
            ("spotify:track:1".to_string(), "Featured Guest".to_string()),
            ("Up next".to_string(), "DJ Snake, Featured Guest".to_string()),
        ];
        assert_eq!(read(&state), shown);
        // The clip is over, or has not come yet.
        state.track = MessageField::none();
        state.context_metadata.insert("dj.voice_id".to_string(), "Casey".to_string());
        assert_eq!(read(&state), shown);
    }

    #[test]
    fn dj_song_credits_do_not_depend_on_which_artist_has_a_link() {
        let mut song = sample_provided_track("spotify:track:1", "One", "Ann");
        song.artist_uri.clear();
        let announced = sample_provided_track("spotify:track:2", "Two", "DJ X");
        let cluster = Cluster {
            player_state: MessageField::some(PlayerState {
                context_uri: dj_uri(),
                track: MessageField::some(song),
                next_tracks: vec![announced],
                ..Default::default()
            }),
            ..Default::default()
        };
        let snap = cluster_to_player_snapshot(&cluster, "self", 1_000);
        let track = snap.track.unwrap();
        assert_eq!(track.all_artists, "Ann, Featured Guest");
        assert_eq!(track.artists[0].name, "Ann");
        assert_eq!(snap.queue_next[0].artist_name, "Featured Guest");
        assert_eq!(snap.queue_next[0].artists[0].uri, "spotify:artist:guest");
    }

    #[test]
    fn spotifys_picture_of_the_dj_is_no_cover() {
        let with = |uri: &str, url: &str| {
            let mut track = sample_provided_track(uri, "Up next", "DJ X");
            track.metadata.retain(|key, _| !key.starts_with("image_"));
            track
                .metadata
                .insert("image_url".to_string(), url.to_string());
            cover_url_of(&track)
        };
        let dj = "https://lexicon-assets.spotifycdn.com/Your-DJ-Cover-Art-300.png";
        let cover = "https://i.scdn.co/image/ab67616d0000b273a6c9";
        assert_eq!(with("spotify:media:4WF", dj), None);
        assert_eq!(with("spotify:media:4WF", cover), None);
        // The song that it announces.
        assert_eq!(with("spotify:track:4WF", dj), None);
        assert_eq!(with("spotify:track:4WF", cover).as_deref(), Some(cover));
    }

    #[test]
    fn estimated_position_ms_advances_only_when_playing_and_clamps() {
        let mut snap = PlayerSnapshot {
            is_playing: true,
            is_paused: false,
            is_buffering: false,
            playback_speed: 1.0,
            position_ms: 10_000,
            position_timestamp_ms: 1_000_000,
            duration_ms: 60_000,
            ..PlayerSnapshot::default()
        };
        assert_eq!(snap.estimated_position_ms(1_015_000), 25_000);
        // Clamped to duration_ms
        assert_eq!(snap.estimated_position_ms(1_100_000), 60_000);
        // Earlier timestamp doesn't go backwards
        assert_eq!(snap.estimated_position_ms(999_000), 10_000);

        // 1.5x speed (e.g. podcast)
        snap.playback_speed = 1.5;
        assert_eq!(snap.estimated_position_ms(1_010_000), 25_000);

        // Paused -> stays at position_ms
        snap.is_paused = true;
        assert_eq!(snap.estimated_position_ms(1_020_000), 10_000);

        // Buffering -> stays at position_ms
        snap.is_paused = false;
        snap.is_buffering = true;
        assert_eq!(snap.estimated_position_ms(1_020_000), 10_000);
    }

    #[test]
    fn resolve_target_device_id_priority_order() {
        let mk = |id: &str, offline: bool, restricted: bool| PlayerDevice {
            id: id.to_string(),
            name: id.to_string(),
            device_type: "computer".to_string(),
            is_active: false,
            is_private_session: false,
            is_social_connect: false,
            is_restricted: restricted,
            is_offline: offline,
            volume_percent: 50,
            volume_raw: 32_768,
            supports_volume: true,
            volume_steps: 64,
            is_soloist: false,
        };

        let mut snap = PlayerSnapshot {
            active_device_id: Some("active-dev".to_string()),
            devices: vec![
                mk("offline-dev", true, false),
                mk("restricted-dev", false, true),
                mk("healthy-dev", false, false),
            ],
            ..PlayerSnapshot::default()
        };

        // 1. Explicit requested device wins
        assert_eq!(
            snap.resolve_target_device_id(Some("explicit-dev")).as_deref(),
            Some("explicit-dev")
        );
        // Whitespace-only requested falls through to active
        assert_eq!(
            snap.resolve_target_device_id(Some("   ")).as_deref(),
            Some("active-dev")
        );

        // 2. Active device wins when no request
        assert_eq!(
            snap.resolve_target_device_id(None).as_deref(),
            Some("active-dev")
        );

        // 3. First non-offline, non-restricted device
        snap.active_device_id = None;
        assert_eq!(
            snap.resolve_target_device_id(None).as_deref(),
            Some("healthy-dev")
        );

        // 4. First non-offline device even if restricted
        snap.devices.retain(|d| d.id != "healthy-dev");
        assert_eq!(
            snap.resolve_target_device_id(None).as_deref(),
            Some("restricted-dev")
        );

        // 5. Only offline devices -> None
        snap.devices.retain(|d| d.id != "restricted-dev");
        assert_eq!(snap.resolve_target_device_id(None), None);

        // 6. Preferred built-in device beats alphabetical order when nothing is active,
        //    but never overrides an explicit request or an already-active device.
        let mut with_pref = PlayerSnapshot {
            active_device_id: Some("phone".to_string()),
            devices: vec![
                mk("airpods-iphone", false, false),
                mk("bside-local", false, false),
            ],
            ..PlayerSnapshot::default()
        };
        assert_eq!(
            with_pref
                .resolve_target_device_id_preferring(None, Some("bside-local"))
                .as_deref(),
            Some("phone")
        );
        with_pref.active_device_id = None;
        assert_eq!(
            with_pref
                .resolve_target_device_id_preferring(None, Some("bside-local"))
                .as_deref(),
            Some("bside-local")
        );
        assert_eq!(
            with_pref
                .resolve_target_device_id_preferring(Some("explicit"), Some("bside-local"))
                .as_deref(),
            Some("explicit")
        );
        // Offline preferred device is ignored.
        with_pref.devices[1].is_offline = true;
        assert_eq!(
            with_pref
                .resolve_target_device_id_preferring(None, Some("bside-local"))
                .as_deref(),
            Some("airpods-iphone")
        );
    }

    #[test]
    fn build_play_command_json_variants() {
        // Context + track + position + initially_paused
        let with_ctx = build_play_command_json(
            &PlayRequest {
                track_uri: Some("spotify:track:111".to_string()),
                context_uri: Some("spotify:playlist:222".to_string()),
                position_ms: Some(45_000),
                initially_paused: Some(true),
                skip_to_uid: Some("4a18".to_string()),
                ..Default::default()
            },
            None,
            1_700_000_000_000,
        )
        .unwrap();
        assert_eq!(with_ctx["command"]["endpoint"], "play");
        assert_eq!(with_ctx["command"]["context"]["uri"], "spotify:playlist:222");
        assert_eq!(
            with_ctx["command"]["context"]["url"],
            "context://spotify:playlist:222"
        );
        assert_eq!(
            with_ctx["command"]["options"]["skip_to"],
            json!({ "track_uri": "spotify:track:111", "track_uid": "4a18" })
        );
        assert_eq!(with_ctx["command"]["options"]["seek_to"], 45_000);
        assert_eq!(with_ctx["command"]["options"]["initially_paused"], true);
        assert_eq!(
            with_ctx["command"]["play_origin"]["feature_identifier"],
            "harmony"
        );
        assert_eq!(with_ctx["command"]["play_options"]["operation"], "replace");
        assert_eq!(with_ctx["command"]["play_options"]["trigger"], "immediately");
        assert_eq!(with_ctx["command"]["play_options"]["reason"], "interactive");
        assert_eq!(
            with_ctx["command"]["logging_params"]["command_initiated_time"],
            1_700_000_000_000i64
        );

        // Context + skip_to_index
        let with_idx = build_play_command_json(
            &PlayRequest {
                context_uri: Some("spotify:album:333".to_string()),
                skip_to_index: Some(4),
                ..Default::default()
            },
            None,
            1234,
        )
        .unwrap();
        assert_eq!(with_idx["command"]["options"]["skip_to"]["track_index"], 4);

        // The DJ: the songs come from somewhere else than its playlist
        let dj = build_play_command_json(
            &PlayRequest {
                context_uri: Some(dj_uri()),
                ..Default::default()
            },
            Some("hm://session"),
            1234,
        )
        .unwrap();
        assert_eq!(dj["command"]["context"]["uri"], dj_uri());
        assert_eq!(dj["command"]["context"]["url"], "hm://session");

        // Standalone track (no context)
        let standalone = build_play_command_json(
            &PlayRequest {
                track_uri: Some("spotify:track:999".to_string()),
                position_ms: Some(-50), // clamps to 0
                ..Default::default()
            },
            None,
            5678,
        )
        .unwrap();
        assert_eq!(standalone["command"]["endpoint"], "play");
        assert_eq!(standalone["command"]["context"]["uri"], "spotify:track:999");
        assert_eq!(
            standalone["command"]["context"]["pages"][0]["tracks"][0]["uri"],
            "spotify:track:999"
        );
        assert_eq!(
            standalone["command"]["options"]["skip_to"]["track_uri"],
            "spotify:track:999"
        );
        assert_eq!(standalone["command"]["options"]["seek_to"], 0);

        // Empty request -> resume
        let empty = build_play_command_json(&PlayRequest::default(), None, 9999).unwrap();
        assert_eq!(empty["command"]["endpoint"], "resume");
        assert_eq!(
            empty["command"]["logging_params"]["command_initiated_time"],
            9999
        );

        // Invalid URI rejected
        let err = build_play_command_json(
            &PlayRequest {
                track_uri: Some("https://example.com".to_string()),
                ..Default::default()
            },
            None,
            100,
        )
        .unwrap_err();
        assert_eq!(err.code, PlayerErrorCode::InvalidInput);
    }

    #[test]
    fn cluster_to_player_snapshot_ignores_stale_buffering_when_paused_or_advancing() {
        // Paused with stale is_buffering=true -> never reported as buffering
        let paused_cluster = Cluster {
            active_device_id: "laptop".to_string(),
            player_state: MessageField::some(PlayerState {
                is_playing: true,
                is_paused: true,
                is_buffering: true,
                playback_speed: 0.0,
                ..Default::default()
            }),
            ..Default::default()
        };
        let paused_snap = cluster_to_player_snapshot(&paused_cluster, "self", 1_000);
        assert!(!paused_snap.is_playing);
        assert!(paused_snap.is_paused);
        assert!(!paused_snap.is_buffering);

        // Actively playing at 1x speed with stale is_buffering=true -> not stalled
        let advancing_cluster = Cluster {
            active_device_id: "laptop".to_string(),
            player_state: MessageField::some(PlayerState {
                is_playing: true,
                is_paused: false,
                is_buffering: true,
                playback_speed: 1.0,
                ..Default::default()
            }),
            ..Default::default()
        };
        let advancing_snap = cluster_to_player_snapshot(&advancing_cluster, "self", 2_000);
        assert!(advancing_snap.is_playing);
        assert!(!advancing_snap.is_paused);
        assert!(!advancing_snap.is_buffering);

        // Actively trying to play but stalled at 0 speed -> genuinely buffering
        let stalled_cluster = Cluster {
            active_device_id: "laptop".to_string(),
            player_state: MessageField::some(PlayerState {
                is_playing: true,
                is_paused: false,
                is_buffering: true,
                playback_speed: 0.0,
                ..Default::default()
            }),
            ..Default::default()
        };
        let stalled_snap = cluster_to_player_snapshot(&stalled_cluster, "self", 3_000);
        assert!(stalled_snap.is_playing);
        assert!(!stalled_snap.is_paused);
        assert!(stalled_snap.is_buffering);
    }

    #[test]
    fn no_dj_maps_regional_unavailability() {
        for err in [ServiceError::NotFound, ServiceError::NotAllowed] {
            let mapped = no_dj(err);
            assert_eq!(mapped.code, PlayerErrorCode::CommandFailed);
            assert_eq!(mapped.message, DJ_UNAVAILABLE_MESSAGE);
        }

        let offline = no_dj(ServiceError::NoAnswer("timed out".to_string()));
        assert_eq!(offline.code, PlayerErrorCode::Offline);
    }

    #[test]
    fn player_snapshot_same_state_deduplicates_heartbeats_and_detects_real_changes() {
        let base = PlayerSnapshot {
            connected: true,
            updated_at_ms: 1_700_000_010_000,
            active_device_id: Some("dev-1".to_string()),
            devices: vec![PlayerDevice {
                id: "dev-1".to_string(),
                name: "Laptop".to_string(),
                device_type: "computer".to_string(),
                is_active: true,
                is_private_session: false,
                is_social_connect: false,
                is_restricted: false,
                is_offline: false,
                volume_percent: 60,
                volume_raw: 39_321,
                supports_volume: true,
                volume_steps: 64,
                is_soloist: false,
            }],
            is_playing: true,
            is_paused: false,
            is_buffering: false,
            playback_speed: 1.0,
            position_ms: 10_000,
            position_timestamp_ms: 1_700_000_010_000,
            duration_ms: 200_000,
            track: Some(PlayerTrack {
                uri: "spotify:track:abc".to_string(),
                name: "Song A".to_string(),
                ..PlayerTrack::default()
            }),
            ..PlayerSnapshot::default()
        };

        // Heartbeat with only updated_at_ms changed -> same state
        let mut heartbeat = base.clone();
        heartbeat.updated_at_ms += 15_000;
        assert!(base.same_state(&heartbeat));

        // Normal advancing playback heartbeat with minor clock jitter (40ms) -> same state
        let mut advancing = base.clone();
        advancing.updated_at_ms += 15_000;
        advancing.position_timestamp_ms += 15_000;
        advancing.position_ms += 15_040;
        assert!(base.same_state(&advancing));

        // Seek jump (+5000ms beyond timeline) -> different state
        let mut sought = advancing.clone();
        sought.position_ms += 5_000;
        assert!(!base.same_state(&sought));

        // Volume change -> different state
        let mut volume = base.clone();
        volume.devices[0].volume_percent = 75;
        assert!(!base.same_state(&volume));

        // Pause -> different state
        let mut paused = base.clone();
        paused.is_playing = false;
        paused.is_paused = true;
        assert!(!base.same_state(&paused));

        // Paused heartbeat with updated timestamps -> same state; paused seek -> different state
        let mut paused_heartbeat = paused.clone();
        paused_heartbeat.updated_at_ms += 30_000;
        paused_heartbeat.position_timestamp_ms += 30_000;
        assert!(paused.same_state(&paused_heartbeat));
        let mut paused_seek = paused_heartbeat.clone();
        paused_seek.position_ms += 1_000;
        assert!(!paused.same_state(&paused_seek));

        // Track change -> different state
        let mut next_track = base.clone();
        next_track.track.as_mut().unwrap().uri = "spotify:track:def".to_string();
        assert!(!base.same_state(&next_track));
    }
}
