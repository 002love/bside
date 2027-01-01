//! Native Spotify Jam (`social-connect/v2` + v3 fallbacks) protocol client,
//! tolerant dual-case state models, Dealer push decoder, and safe Jam link resolver.

use std::time::Duration;

use bytes::Bytes;
use http::header::{ACCEPT, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, HeaderName, RETRY_AFTER};
use http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use librespot_core::{
    dealer::protocol::{Message as DealerMessage, PayloadValue},
    session::Session,
    spclient::CLIENT_TOKEN,
};
use protobuf::Message as ProtoMessage;
use rand::RngCore;
use serde::de::{self, Deserializer, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use super::realtime::percent_encode_path_segment;
use super::service::ServiceError;

/// Dealer URI prefix for native Spotify Jam updates.
///
/// IMPORTANT: Spotify pushes `social-connect/v2/*` WITHOUT the `hm://` prefix.
/// `librespot_core::dealer` treats `hm://...` and schemeless paths as separate trie roots.
pub const SOCIAL_CONNECT_DEALER_URI: &str = "social-connect/v2";

/// Spotify context URI prefix for native Jam queues.
pub const SPOTIFY_JAM_CONTEXT_PREFIX: &str = "spotify:list:jam-list:";

const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const DEFAULT_PAUSE: Duration = Duration::from_secs(30);
const SHORTLINK_TIMEOUT: Duration = Duration::from_secs(10);
const SHORTLINK_MAX_REDIRECTS: usize = 5;
const SHORTLINK_MAX_BODY_BYTES: usize = 512 * 1024;
const ALLOWED_SHORTLINK_HOSTS: &[&str] = &["spotify.link", "spotify.app.link", "open.spotify.com"];

const HEADER_SPOTIFY_CONNECTION_ID: HeaderName = HeaderName::from_static("spotify-connection-id");
const HEADER_X_SPOTIFY_CONNECTION_ID: HeaderName =
    HeaderName::from_static("x-spotify-connection-id");

fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: Deserializer<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

fn deserialize_opt_i64<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: Deserializer<'de>,
{
    struct OptI64Visitor;

    impl<'de> Visitor<'de> for OptI64Visitor {
        type Value = Option<i64>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("an optional integer or numeric string")
        }

        fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_i64<E: de::Error>(self, value: i64) -> Result<Self::Value, E> {
            Ok(Some(value))
        }

        fn visit_u64<E: de::Error>(self, value: u64) -> Result<Self::Value, E> {
            i64::try_from(value)
                .map(Some)
                .map_err(|_| E::custom("timestamp out of i64 range"))
        }

        fn visit_str<E: de::Error>(self, value: &str) -> Result<Self::Value, E> {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            trimmed
                .parse::<i64>()
                .map(Some)
                .map_err(|_| E::custom(format!("invalid integer string: {trimmed}")))
        }

        fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
            deserializer.deserialize_any(self)
        }
    }

    deserializer.deserialize_option(OptI64Visitor)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SocialConnectSessionType {
    #[default]
    Unknown,
    InPerson,
    Remote,
    RemoteV2,
}

impl SocialConnectSessionType {
    pub fn is_in_person(self) -> bool {
        matches!(self, Self::InPerson)
    }

    pub fn is_remote(self) -> bool {
        matches!(self, Self::Remote | Self::RemoteV2)
    }
}

impl<'de> Deserialize<'de> for SocialConnectSessionType {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct SessionTypeVisitor;

        impl<'de> Visitor<'de> for SessionTypeVisitor {
            type Value = SocialConnectSessionType;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a social-connect session type string or integer")
            }

            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(SocialConnectSessionType::Unknown)
            }

            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(SocialConnectSessionType::Unknown)
            }

            fn visit_i64<E: de::Error>(self, value: i64) -> Result<Self::Value, E> {
                Ok(match value {
                    3 => SocialConnectSessionType::InPerson,
                    4 => SocialConnectSessionType::Remote,
                    5 => SocialConnectSessionType::RemoteV2,
                    _ => SocialConnectSessionType::Unknown,
                })
            }

            fn visit_u64<E: de::Error>(self, value: u64) -> Result<Self::Value, E> {
                Ok(match value {
                    3 => SocialConnectSessionType::InPerson,
                    4 => SocialConnectSessionType::Remote,
                    5 => SocialConnectSessionType::RemoteV2,
                    _ => SocialConnectSessionType::Unknown,
                })
            }

            fn visit_str<E: de::Error>(self, value: &str) -> Result<Self::Value, E> {
                let normalized: String = value
                    .trim()
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric())
                    .map(|c| c.to_ascii_uppercase())
                    .collect();
                Ok(match normalized.as_str() {
                    "INPERSON" | "3" => SocialConnectSessionType::InPerson,
                    "REMOTE" | "4" => SocialConnectSessionType::Remote,
                    "REMOTEV2" | "5" => SocialConnectSessionType::RemoteV2,
                    _ => SocialConnectSessionType::Unknown,
                })
            }
        }

        deserializer.deserialize_any(SessionTypeVisitor)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SocialConnectReason {
    UnknownUpdateType,
    NewSession,
    UserJoined,
    UserLeft,
    SessionDeleted,
    YouLeft,
    YouWereKicked,
    YouJoined,
    ParticipantPromotedToHost,
    DiscoverabilityChanged,
    UserKicked,
    QueueOnlyModeChanged,
    SessionMemberPauseChanged,
    YouWereRemovedUnsupportedContent,
    #[default]
    #[serde(other)]
    Unknown,
}

impl SocialConnectReason {
    /// True when the update indicates the current user is no longer in this Jam.
    pub fn is_session_ended(self) -> bool {
        matches!(
            self,
            Self::SessionDeleted
                | Self::YouLeft
                | Self::YouWereKicked
                | Self::YouWereRemovedUnsupportedContent
        )
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialConnectHostDeviceInfo {
    #[serde(default, alias = "deviceId", alias = "id")]
    pub device_id: Option<String>,
    #[serde(default, alias = "deviceName", alias = "name")]
    pub device_name: Option<String>,
    #[serde(default, alias = "deviceType", alias = "type")]
    pub device_type: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialConnectMember {
    #[serde(default, alias = "playbackControl")]
    pub playback_control: Option<String>,
    #[serde(
        default,
        alias = "joined_timestamp",
        alias = "joinedTimestamp",
        deserialize_with = "deserialize_opt_i64"
    )]
    pub timestamp: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub id: String,
    #[serde(
        default,
        alias = "userName",
        deserialize_with = "deserialize_null_default"
    )]
    pub username: String,
    #[serde(
        default,
        alias = "displayName",
        alias = "name",
        deserialize_with = "deserialize_null_default"
    )]
    pub display_name: String,
    #[serde(default, alias = "imageUrl")]
    pub image_url: Option<String>,
    #[serde(default, alias = "largeImageUrl")]
    pub large_image_url: Option<String>,
    #[serde(
        default,
        alias = "isCurrentUser",
        deserialize_with = "deserialize_null_default"
    )]
    pub is_current_user: bool,
    #[serde(
        default,
        alias = "isListening",
        deserialize_with = "deserialize_null_default"
    )]
    pub is_listening: bool,
    #[serde(
        default,
        alias = "isControlling",
        deserialize_with = "deserialize_null_default"
    )]
    pub is_controlling: bool,
    #[serde(
        default,
        alias = "isOwner",
        alias = "isSessionOwner",
        alias = "is_session_owner",
        deserialize_with = "deserialize_null_default"
    )]
    pub is_owner: bool,
}

impl SocialConnectMember {
    pub fn effective_display_name(&self) -> &str {
        if !self.display_name.trim().is_empty() {
            self.display_name.trim()
        } else if !self.username.trim().is_empty() {
            self.username.trim()
        } else {
            self.id.trim()
        }
    }

    pub fn best_image_url(&self) -> Option<&str> {
        self.image_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.large_image_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialConnectSession {
    #[serde(default, deserialize_with = "deserialize_opt_i64")]
    pub timestamp: Option<i64>,
    #[serde(
        default,
        alias = "sessionId",
        deserialize_with = "deserialize_null_default"
    )]
    pub session_id: String,
    #[serde(default, alias = "joinSessionToken")]
    pub join_session_token: Option<String>,
    #[serde(default, alias = "joinSessionUri")]
    pub join_session_uri: Option<String>,
    #[serde(default, alias = "joinSessionUrl")]
    pub join_session_url: Option<String>,
    #[serde(
        default,
        alias = "sessionOwnerId",
        deserialize_with = "deserialize_null_default"
    )]
    pub session_owner_id: String,
    #[serde(
        default,
        alias = "sessionMembers",
        alias = "members",
        deserialize_with = "deserialize_null_default"
    )]
    pub session_members: Vec<SocialConnectMember>,
    #[serde(
        default,
        alias = "isSessionOwner",
        deserialize_with = "deserialize_null_default"
    )]
    pub is_session_owner: bool,
    #[serde(default, alias = "isActive", alias = "active")]
    pub is_active: Option<bool>,
    #[serde(
        default,
        alias = "isDiscoverable",
        deserialize_with = "deserialize_null_default"
    )]
    pub is_discoverable: bool,
    #[serde(
        default,
        alias = "isListening",
        deserialize_with = "deserialize_null_default"
    )]
    pub is_listening: Option<bool>,
    #[serde(
        default,
        alias = "isControlling",
        deserialize_with = "deserialize_null_default"
    )]
    pub is_controlling: bool,
    #[serde(
        default,
        alias = "queueOnlyMode",
        deserialize_with = "deserialize_null_default"
    )]
    pub queue_only_mode: Option<bool>,
    #[serde(
        default,
        alias = "initialSessionType",
        alias = "session_type",
        alias = "sessionType",
        deserialize_with = "deserialize_null_default"
    )]
    pub initial_session_type: SocialConnectSessionType,
    #[serde(default, alias = "hostActiveDeviceId")]
    pub host_active_device_id: Option<String>,
    #[serde(default, alias = "hostDeviceInfo")]
    pub host_device_info: Option<SocialConnectHostDeviceInfo>,
    #[serde(default, alias = "volumeControlEnabled")]
    pub volume_control_enabled: Option<bool>,
    /// Whether this account paused for itself, while the others go on.
    #[serde(default, alias = "isPaused")]
    pub is_paused: Option<bool>,
    /// Whether the host paused the music for everyone.
    #[serde(default, alias = "isJamPaused")]
    pub is_jam_paused: Option<bool>,
}

impl SocialConnectSession {
    /// Derives `member.is_owner` from `session_owner_id` when Spotify omits it on members.
    pub fn normalize(&mut self) {
        if let Some(mode) = self
            .session_members
            .iter()
            .find(|m| m.is_current_user)
            .and_then(|me| me.playback_control.as_deref())
        {
            if mode.eq_ignore_ascii_case("control") {
                self.is_listening = Some(false);
            } else if mode.eq_ignore_ascii_case("listen_and_control") {
                self.is_listening = Some(true);
            }
        }
        let owner_id = self.session_owner_id.trim();
        if !owner_id.is_empty() {
            for member in &mut self.session_members {
                if member.id.trim() == owner_id || member.username.trim() == owner_id {
                    member.is_owner = true;
                }
            }
        }
    }

    /// Extracts the clean join token from `join_session_token`, `join_session_uri`,
    /// or `join_session_url` (including internal `hm://social-connect/.../join/<token>` URLs).
    pub fn join_token(&self) -> Option<String> {
        if let Some(raw) = self.join_session_token.as_deref()
            && let Some(token) = sanitize_join_token(raw)
        {
            return Some(token);
        }
        if let Some(uri) = self.join_session_uri.as_deref()
            && let Some(token) = extract_token_from_internal_or_web_str(uri)
        {
            return Some(token);
        }
        if let Some(url) = self.join_session_url.as_deref()
            && let Some(token) = extract_token_from_internal_or_web_str(url)
        {
            return Some(token);
        }
        None
    }

    /// Always constructs a public `https://open.spotify.com/socialsession/<token>` share URL.
    /// Never returns an internal `hm://` URI.
    pub fn share_url(&self) -> Option<String> {
        self.join_token()
            .map(|token| format!("https://open.spotify.com/socialsession/{token}"))
    }

    /// Returns whether `member` is the session owner (explicit flag or matching `session_owner_id`).
    pub fn is_member_owner(&self, member: &SocialConnectMember) -> bool {
        if member.is_owner {
            return true;
        }
        let owner_id = self.session_owner_id.trim();
        !owner_id.is_empty()
            && (member.id.trim() == owner_id || member.username.trim() == owner_id)
    }

    pub fn host_member(&self) -> Option<&SocialConnectMember> {
        self.session_members
            .iter()
            .find(|member| self.is_member_owner(member))
    }

    pub fn is_inactive_background(&self, started_by_bside: bool) -> bool {
        is_inactive_background_session(self, started_by_bside)
    }
}

/// Filters Spotify's inactive solo `IN_PERSON` background session that stays attached to
/// Connect speakers (such as Soloist) even when no real Jam is running.
pub fn is_inactive_background_session(
    session: &SocialConnectSession,
    started_by_bside: bool,
) -> bool {
    if session.session_id.trim().is_empty() {
        return true;
    }
    if session.is_active == Some(false) {
        return true;
    }
    !started_by_bside
        && session.is_session_owner
        && session.session_members.len() <= 1
        && session.initial_session_type == SocialConnectSessionType::InPerson
        && !session.is_discoverable
}

/// Returns `true` if a Spotify context URI belongs to a native Spotify Jam queue.
pub fn is_spotify_jam_context(uri: Option<&str>) -> bool {
    uri.map(str::trim).is_some_and(|u| {
        u.len() > SPOTIFY_JAM_CONTEXT_PREFIX.len()
            && u.get(..SPOTIFY_JAM_CONTEXT_PREFIX.len())
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case(SPOTIFY_JAM_CONTEXT_PREFIX))
    })
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialConnectUpdate {
    #[serde(default)]
    pub session: Option<SocialConnectSession>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub reason: SocialConnectReason,
    #[serde(
        default,
        alias = "updatedMembers",
        alias = "updated_session_members",
        alias = "updatedSessionMembers",
        deserialize_with = "deserialize_null_default"
    )]
    pub updated_members: Vec<SocialConnectMember>,
    #[serde(default, deserialize_with = "deserialize_opt_i64")]
    pub timestamp: Option<i64>,
}

impl SocialConnectUpdate {
    pub fn normalize(&mut self) {
        if let Some(session) = self.session.as_mut() {
            session.normalize();
        }
    }
}

/// Live events emitted from Spotify's Dealer WebSocket on the `social-connect/v2` prefix.
#[derive(Debug, Clone, PartialEq)]
pub enum SocialConnectEvent {
    SessionUpdate(Box<SocialConnectUpdate>),
    BroadcastStatusUpdate(Value),
    DevicesExposure(Value),
    /// Emitted when `OwnSession` establishes a fresh Dealer connection so subscribers can resync.
    Reconnected,
    Unknown {
        uri: String,
        payload: Value,
    },
}

/// Parses a raw `librespot_core` Dealer message from the `social-connect/v2` prefix.
pub fn parse_dealer_message(msg: &DealerMessage) -> Result<SocialConnectEvent, ServiceError> {
    let payload_bytes: &[u8] = match &msg.payload {
        PayloadValue::Empty => &[],
        PayloadValue::Raw(bytes) => bytes.as_slice(),
        PayloadValue::Json(json_str) => json_str.as_bytes(),
    };
    parse_dealer_event(&msg.uri, payload_bytes)
}

/// Parses a `social-connect/v2` Dealer URI + payload bytes into a [`SocialConnectEvent`].
pub fn parse_dealer_event(uri: &str, payload: &[u8]) -> Result<SocialConnectEvent, ServiceError> {
    let trimmed_uri = uri.trim();
    if trimmed_uri.ends_with("/session_update") || trimmed_uri == "social-connect/v2/session_update"
    {
        let mut update = parse_session_update_payload(payload)?;
        update.normalize();
        return Ok(SocialConnectEvent::SessionUpdate(Box::new(update)));
    }

    let json_val = if payload.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice::<Value>(payload).unwrap_or(Value::Null)
    };

    if trimmed_uri.ends_with("/broadcast_status_update") {
        Ok(SocialConnectEvent::BroadcastStatusUpdate(json_val))
    } else if trimmed_uri.ends_with("/devices_exposure") {
        Ok(SocialConnectEvent::DevicesExposure(json_val))
    } else {
        Ok(SocialConnectEvent::Unknown {
            uri: trimmed_uri.to_string(),
            payload: json_val,
        })
    }
}

fn parse_session_update_payload(payload: &[u8]) -> Result<SocialConnectUpdate, ServiceError> {
    if payload.is_empty() {
        return Ok(SocialConnectUpdate::default());
    }
    if let Ok(update) = serde_json::from_slice::<SocialConnectUpdate>(payload) {
        return Ok(update);
    }
    if let Ok(proto_update) =
        librespot_protocol::social_connect_v2::SessionUpdate::parse_from_bytes(payload)
    {
        return Ok(from_proto_session_update(&proto_update));
    }
    Err(ServiceError::Unreadable(
        "failed to parse social-connect session_update payload".to_string(),
    ))
}

fn from_proto_session_update(
    proto: &librespot_protocol::social_connect_v2::SessionUpdate,
) -> SocialConnectUpdate {
    use librespot_protocol::social_connect_v2::SessionUpdateReason as ProtoReason;

    let reason = match proto.reason.enum_value() {
        Ok(ProtoReason::UNKNOWN_UPDATE_TYPE) => SocialConnectReason::UnknownUpdateType,
        Ok(ProtoReason::NEW_SESSION) => SocialConnectReason::NewSession,
        Ok(ProtoReason::USER_JOINED) => SocialConnectReason::UserJoined,
        Ok(ProtoReason::USER_LEFT) => SocialConnectReason::UserLeft,
        Ok(ProtoReason::SESSION_DELETED) => SocialConnectReason::SessionDeleted,
        Ok(ProtoReason::YOU_LEFT) => SocialConnectReason::YouLeft,
        Ok(ProtoReason::YOU_WERE_KICKED) => SocialConnectReason::YouWereKicked,
        Ok(ProtoReason::YOU_JOINED) => SocialConnectReason::YouJoined,
        Ok(ProtoReason::PARTICIPANT_PROMOTED_TO_HOST) => {
            SocialConnectReason::ParticipantPromotedToHost
        }
        Ok(ProtoReason::DISCOVERABILITY_CHANGED) => SocialConnectReason::DiscoverabilityChanged,
        Ok(ProtoReason::USER_KICKED) => SocialConnectReason::UserKicked,
        Err(_) => SocialConnectReason::Unknown,
    };

    let session = proto.session.as_ref().map(from_proto_session);
    let updated_members = proto
        .updated_session_members
        .iter()
        .map(from_proto_member)
        .collect();
    let timestamp = session.as_ref().and_then(|s| s.timestamp);

    SocialConnectUpdate {
        session,
        reason,
        updated_members,
        timestamp,
    }
}

fn from_proto_session(
    proto: &librespot_protocol::social_connect_v2::Session,
) -> SocialConnectSession {
    use librespot_protocol::social_connect_v2::SessionType as ProtoType;

    let initial_session_type = match proto.initial_session_type.enum_value() {
        Ok(ProtoType::IN_PERSON) => SocialConnectSessionType::InPerson,
        Ok(ProtoType::REMOTE) => SocialConnectSessionType::Remote,
        Ok(ProtoType::REMOTE_V2) => SocialConnectSessionType::RemoteV2,
        _ => SocialConnectSessionType::Unknown,
    };

    let mut session = SocialConnectSession {
        timestamp: (proto.timestamp != 0).then_some(proto.timestamp),
        session_id: proto.session_id.clone(),
        join_session_token: non_empty_opt(&proto.join_session_token),
        join_session_uri: non_empty_opt(&proto.join_session_uri),
        join_session_url: non_empty_opt(&proto.join_session_url),
        session_owner_id: proto.session_owner_id.clone(),
        session_members: proto
            .session_members
            .iter()
            .map(from_proto_member)
            .collect(),
        is_session_owner: proto.is_session_owner,
        is_active: None,
        is_discoverable: proto.is_discoverable,
        // Proto3 elides false, including on partial membership pushes.
        is_listening: proto.is_listening.then_some(true),
        is_controlling: proto.is_controlling,
        queue_only_mode: None,
        initial_session_type,
        host_active_device_id: proto
            .host_active_device_id
            .as_deref()
            .and_then(non_empty_opt),
        host_device_info: None,
        volume_control_enabled: None,
        is_paused: None,
        is_jam_paused: None,
    };
    session.normalize();
    session
}

fn from_proto_member(
    proto: &librespot_protocol::social_connect_v2::SessionMember,
) -> SocialConnectMember {
    SocialConnectMember {
        playback_control: None,
        timestamp: (proto.timestamp != 0).then_some(proto.timestamp),
        id: proto.id.clone(),
        username: proto.username.clone(),
        display_name: proto.display_name.clone(),
        image_url: non_empty_opt(&proto.image_url),
        large_image_url: non_empty_opt(&proto.large_image_url),
        is_current_user: false,
        is_listening: proto.is_listening,
        is_controlling: proto.is_controlling,
        is_owner: false,
    }
}

fn non_empty_opt(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

// ============================================================================
// Safe Spotify Jam link parser & `spotify.link` resolver
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpotifyJamLink {
    Token(String),
    ShortLink(String),
}

/// Parses a user-provided Spotify Jam link or URI.
///
/// Recognizes:
/// - `https://open.spotify.com/[intl-xx/]socialsession/<token>`
/// - `https://open.spotify.com/[intl-xx/]jam/<token>`
/// - `spotify:socialsession:<token>`
/// - `https://spotify.link/...`
/// - `https://spotify.app.link/...`
///
/// Rejects arbitrary strings, bside room codes, and non-Spotify hosts.
pub fn parse_spotify_jam_link(input: &str) -> Option<SpotifyJamLink> {
    let trimmed = input
        .trim()
        .trim_matches(|c| matches!(c, '<' | '>' | '"' | '\''));
    if trimmed.is_empty() {
        return None;
    }

    if let Some(token) = parse_spotify_uri_token(trimmed) {
        return Some(SpotifyJamLink::Token(token));
    }

    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else if starts_with_spotify_host(trimmed) {
        format!("https://{trimmed}")
    } else {
        return None;
    };

    let url = Url::parse(&candidate).ok()?;
    if !matches!(url.scheme(), "https" | "http") {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();

    match host.as_str() {
        "open.spotify.com" => {
            extract_token_from_open_spotify_url(&url).map(SpotifyJamLink::Token)
        }
        "spotify.link" | "spotify.app.link" => {
            let has_path = url
                .path_segments()
                .is_some_and(|mut segs| segs.any(|s| !s.is_empty()));
            if !has_path {
                return None;
            }
            let mut normalized = url;
            let _ = normalized.set_scheme("https");
            Some(SpotifyJamLink::ShortLink(normalized.to_string()))
        }
        _ => None,
    }
}

/// Resolves any recognized Spotify Jam link (including `spotify.link` / `spotify.app.link`
/// short links) into a `join_session_token`.
pub async fn resolve_spotify_jam_token(input: &str) -> Result<String, ServiceError> {
    let parsed = parse_spotify_jam_link(input)
        .ok_or_else(|| ServiceError::Unreadable("Not a valid Spotify Jam link".to_string()))?;

    match parsed {
        SpotifyJamLink::Token(token) => Ok(token),
        SpotifyJamLink::ShortLink(short_url) => resolve_short_link(&short_url).await,
    }
}

async fn resolve_short_link(initial_url: &str) -> Result<String, ServiceError> {
    let mut current = Url::parse(initial_url)
        .map_err(|err| ServiceError::Unreadable(format!("Invalid Spotify link: {err}")))?;
    validate_allowed_shortlink_url(&current)?;

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(SHORTLINK_TIMEOUT)
        .user_agent("Mozilla/5.0 (compatible; bside/1.0)")
        .build()
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;

    for hop in 0..=SHORTLINK_MAX_REDIRECTS {
        validate_allowed_shortlink_url(&current)?;

        let response = client
            .get(current.clone())
            .send()
            .await
            .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;

        let status = response.status();
        if status.is_redirection() {
            let Some(location) = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                return Err(ServiceError::Unreadable(
                    "Spotify short link redirected without a Location header".to_string(),
                ));
            };

            if let Some(token) = parse_spotify_uri_token(location) {
                return Ok(token);
            }
            if let Some(SpotifyJamLink::Token(token)) = parse_spotify_jam_link(location) {
                return Ok(token);
            }

            if hop >= SHORTLINK_MAX_REDIRECTS {
                return Err(ServiceError::Unreadable(
                    "Spotify short link exceeded maximum redirects".to_string(),
                ));
            }

            let next = current.join(location).map_err(|err| {
                ServiceError::Unreadable(format!("Invalid redirect target: {err}"))
            })?;
            validate_allowed_shortlink_url(&next)?;
            if next.host_str().is_some_and(|h| h.eq_ignore_ascii_case("open.spotify.com"))
                && let Some(token) = extract_token_from_open_spotify_url(&next)
            {
                return Ok(token);
            }
            current = next;
            continue;
        }

        if current
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case("open.spotify.com"))
            && let Some(token) = extract_token_from_open_spotify_url(&current)
        {
            return Ok(token);
        }

        if !status.is_success() {
            return Err(ServiceError::Refused(status.as_u16()));
        }

        let body = read_bounded_body(response, SHORTLINK_MAX_BODY_BYTES).await?;
        let text = String::from_utf8_lossy(&body);
        if let Some(token) = extract_token_from_html_body(&text) {
            return Ok(token);
        }

        return Err(ServiceError::Unreadable(
            "Spotify short link did not point to a Jam session".to_string(),
        ));
    }

    Err(ServiceError::Unreadable(
        "Spotify short link exceeded maximum redirects".to_string(),
    ))
}

async fn read_bounded_body(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, ServiceError> {
    let mut out = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?
    {
        let remaining = limit.saturating_sub(out.len());
        if remaining == 0 {
            break;
        }
        out.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        if out.len() >= limit {
            break;
        }
    }
    Ok(out)
}

fn validate_allowed_shortlink_url(url: &Url) -> Result<(), ServiceError> {
    if url.scheme() != "https" {
        return Err(ServiceError::Unreadable(
            "Spotify short link must use HTTPS".to_string(),
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ServiceError::Unreadable(
            "Spotify short link must not contain credentials".to_string(),
        ));
    }
    let host = url
        .host_str()
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !ALLOWED_SHORTLINK_HOSTS.contains(&host.as_str()) {
        return Err(ServiceError::Unreadable(format!(
            "Disallowed Spotify short link host: {host}"
        )));
    }
    Ok(())
}

fn starts_with_spotify_host(input: &str) -> bool {
    let lower = input.to_ascii_lowercase();
    lower.starts_with("open.spotify.com/")
        || lower.starts_with("spotify.link/")
        || lower.starts_with("spotify.app.link/")
}

fn parse_spotify_uri_token(input: &str) -> Option<String> {
    let trimmed = input.trim();
    for prefix in [
        "spotify:socialsession:",
        "spotify://socialsession/",
        "spotify:jam:",
        "spotify://jam/",
    ] {
        if trimmed
            .get(..prefix.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
        {
            let rest = &trimmed[prefix.len()..];
            let token = rest.split(['?', '#', '/']).next().unwrap_or_default();
            return sanitize_join_token(token);
        }
    }
    None
}

fn extract_token_from_open_spotify_url(url: &Url) -> Option<String> {
    let segments: Vec<&str> = url
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect();
    let rest = match segments.first() {
        Some(first) if is_intl_segment(first) => &segments[1..],
        _ => &segments[..],
    };
    if rest.len() == 2
        && (rest[0].eq_ignore_ascii_case("socialsession") || rest[0].eq_ignore_ascii_case("jam"))
    {
        return sanitize_join_token(rest[1]);
    }
    None
}

fn is_intl_segment(segment: &str) -> bool {
    let lower = segment.to_ascii_lowercase();
    lower.starts_with("intl-")
        && lower.len() > 5
        && lower[5..]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn extract_token_from_internal_or_web_str(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(token) = parse_spotify_uri_token(trimmed) {
        return Some(token);
    }
    if let Some(SpotifyJamLink::Token(token)) = parse_spotify_jam_link(trimmed) {
        return Some(token);
    }
    // Internal `hm://social-connect/v2/sessions/join/<token>` (or v3) returned in `join_session_url`.
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("hm://")
        && let Some(idx) = lower.find("/join/")
    {
        let after = &trimmed[idx + "/join/".len()..];
        let token = after.split(['?', '#', '/']).next().unwrap_or_default();
        return sanitize_join_token(token);
    }
    None
}

/// Scans an HTML/JS redirect body (e.g., from Branch.io `spotify.link`) for an embedded
/// Spotify Jam token (`socialsession[/|:]<token>` or `open.spotify.com/.../jam/<token>`).
pub(crate) fn extract_token_from_html_body(body: &str) -> Option<String> {
    let lower = body.to_ascii_lowercase();

    for marker in [
        "socialsession/",
        "socialsession:",
        "socialsession%2f",
        "socialsession%3a",
    ] {
        let mut search_from = 0;
        while let Some(rel) = lower[search_from..].find(marker) {
            let start = search_from + rel + marker.len();
            if let Some(token) = take_token_prefix(&body[start..]) {
                return Some(token);
            }
            search_from = start;
        }
    }

    for marker in [
        "open.spotify.com/",
        "open.spotify.com%2f",
        "spotify://jam/",
        "spotify:jam:",
    ] {
        let mut search_from = 0;
        while let Some(rel) = lower[search_from..].find(marker) {
            let start = search_from + rel;
            if marker.starts_with("spotify") {
                if let Some(token) = take_token_prefix(&body[start + marker.len()..]) {
                    return Some(token);
                }
            } else {
                let candidate = &body[start..];
                let end = candidate
                    .find(|c: char| {
                        c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | ')' | ']' | '}')
                    })
                    .unwrap_or(candidate.len());
                let raw_url = candidate[..end]
                    .replace("%2F", "/")
                    .replace("%2f", "/")
                    .replace("%3F", "?")
                    .replace("%3f", "?");
                if let Some(SpotifyJamLink::Token(token)) = parse_spotify_jam_link(&raw_url) {
                    return Some(token);
                }
            }
            search_from = start + marker.len();
        }
    }

    None
}

fn take_token_prefix(rest: &str) -> Option<String> {
    let end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '~')))
        .unwrap_or(rest.len());
    sanitize_join_token(&rest[..end])
}

fn sanitize_join_token(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed == "." || trimmed == ".." {
        return None;
    }
    if trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '~' | '.'))
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

// ============================================================================
// `spclient` HTTP methods for `social-connect/v2` + v3 fallbacks
// ============================================================================

/// Fetches the user's current Spotify Jam session, if any (`404`/`204` -> `Ok(None)`).
pub async fn get_current_session(
    session: &Session,
    local_device_id: Option<&str>,
) -> Result<Option<SocialConnectSession>, ServiceError> {
    let path = format!(
        "/social-connect/v2/sessions/current{}",
        optional_local_device_query(local_device_id)
    );
    match send_social_connect(session, Method::GET, &path, None).await {
        Ok((StatusCode::NO_CONTENT, _)) => Ok(None),
        Ok((_, body)) if body.is_empty() => Ok(None),
        Ok((_, body)) => Ok(Some(parse_session_response(&body)?)),
        Err(ServiceError::NotFound) => Ok(None),
        Err(err) => Err(err),
    }
}

/// Previews metadata for a Spotify Jam session by `join_session_token`.
///
/// If Spotify returns `404` (which can happen when the host previews their own invite link),
/// falls back to `get_current_session` and returns it if its join token matches.
pub async fn get_session_info(
    session: &Session,
    join_session_token: &str,
) -> Result<SocialConnectSession, ServiceError> {
    let token = sanitize_join_token(join_session_token)
        .ok_or_else(|| ServiceError::Unreadable("Invalid Spotify Jam join token".to_string()))?;
    let path = format!(
        "/social-connect/v2/sessions/info/{}",
        percent_encode_path_segment(&token)
    );
    match send_social_connect(session, Method::GET, &path, None).await {
        Ok((_, body)) => parse_session_response(&body),
        Err(ServiceError::NotFound) => {
            if let Ok(Some(current)) = get_current_session(session, None).await
                && current.join_token().as_deref() == Some(token.as_str())
            {
                return Ok(current);
            }
            Err(ServiceError::NotFound)
        }
        Err(err) => Err(err),
    }
}

/// Starts (or activates) a native Spotify Jam hosted on `local_device_id`.
pub async fn start_session(
    session: &Session,
    local_device_id: &str,
) -> Result<SocialConnectSession, ServiceError> {
    let device_id = require_non_empty(local_device_id, "local_device_id")?;
    let path = format!(
        "/social-connect/v2/sessions/current_or_new?activate=true&local_device_id={}&type=REMOTE",
        percent_encode_path_segment(device_id)
    );
    let (_, body) = send_social_connect(session, Method::GET, &path, None).await?;
    parse_session_response(&body)
}

/// Joins an existing Spotify Jam using `join_session_token`.
///
/// Tries v3 (`POST /social-connect/v3/sessions/join`) first and falls back to v2
/// (`POST /social-connect/v2/sessions/join/{token}?...`) if v3 is unavailable.
pub async fn join_session(
    session: &Session,
    join_session_token: &str,
    local_device_id: &str,
    listen_and_control: bool,
) -> Result<SocialConnectSession, ServiceError> {
    let token = sanitize_join_token(join_session_token)
        .ok_or_else(|| ServiceError::Unreadable("Invalid Spotify Jam join token".to_string()))?;
    let device_id = require_non_empty(local_device_id, "local_device_id")?;

    let v3_payload = json!({
        "join_token": token,
        "join_type": "deeplinking",
        "playback_control": if listen_and_control { "LISTEN_AND_CONTROL" } else { "CONTROL" },
        "local_device_id": device_id,
        "join_attempt_id": generate_uuid_v4(),
        "permission_mode": "FULL",
    });
    let v3_bytes = serde_json::to_vec(&v3_payload)
        .map_err(|err| ServiceError::Unreadable(err.to_string()))?;

    let response = match send_social_connect(
        session,
        Method::POST,
        "/social-connect/v3/sessions/join",
        Some(v3_bytes),
    )
    .await
    {
        Ok(ok) => ok,
        Err(err) if should_fallback_version(&err) => {
            let playback_control = if listen_and_control {
                "listen_and_control"
            } else {
                "control"
            };
            let v2_path = format!(
                "/social-connect/v2/sessions/join/{}?playback_control={playback_control}&join_type=deeplinking&local_device_id={}",
                percent_encode_path_segment(&token),
                percent_encode_path_segment(device_id)
            );
            send_social_connect(session, Method::POST, &v2_path, None).await?
        }
        Err(err) => return Err(err),
    };

    if response.0 == StatusCode::NO_CONTENT || response.1.is_empty() {
        return get_current_session(session, Some(device_id))
            .await?
            .ok_or(ServiceError::NotFound);
    }
    parse_session_response(&response.1)
}

/// Leaves a Spotify Jam as a participant. Treats `404` (already left) as `Ok(())`.
pub async fn leave_session(
    session: &Session,
    session_id: &str,
    local_device_id: Option<&str>,
) -> Result<(), ServiceError> {
    let session_id = require_non_empty(session_id, "session_id")?;
    let encoded_id = percent_encode_path_segment(session_id);
    let query = optional_local_device_query(local_device_id);

    let v3_path = format!("/social-connect/v3/sessions/{encoded_id}/leave{query}");
    match send_social_connect(session, Method::POST, &v3_path, None).await {
        Ok(_) => return Ok(()),
        Err(err) if should_fallback_version(&err) => {}
        Err(err) => return Err(err),
    }

    let v2_path = format!("/social-connect/v2/sessions/{encoded_id}/leave{query}");
    match send_social_connect(session, Method::POST, &v2_path, None).await {
        Ok(_) => return Ok(()),
        Err(ServiceError::NotFound) if local_device_id.is_none_or(|d| d.trim().is_empty()) => {
            return Ok(());
        }
        Err(err) if should_fallback_version(&err) => {}
        Err(err) => return Err(err),
    }

    if let Some(device_id) = local_device_id.map(str::trim).filter(|d| !d.is_empty()) {
        let legacy_path = format!(
            "/social-connect/v2/sessions/leave?local_device_id={}",
            percent_encode_path_segment(device_id)
        );
        match send_social_connect(session, Method::POST, &legacy_path, None).await {
            Ok(_) | Err(ServiceError::NotFound) => return Ok(()),
            Err(err) => return Err(err),
        }
    }

    Ok(())
}

/// Ends a Spotify Jam as the host. Treats `404` (already ended) as `Ok(())`.
pub async fn end_session(
    session: &Session,
    session_id: &str,
    local_device_id: Option<&str>,
) -> Result<(), ServiceError> {
    let session_id = require_non_empty(session_id, "session_id")?;
    let encoded_id = percent_encode_path_segment(session_id);
    let query = optional_local_device_query(local_device_id);

    let v3_path = format!("/social-connect/v3/sessions/{encoded_id}{query}");
    match send_social_connect(session, Method::DELETE, &v3_path, None).await {
        Ok(_) => return Ok(()),
        Err(err) if should_fallback_version(&err) => {}
        Err(err) => return Err(err),
    }

    let v2_path = format!("/social-connect/v2/sessions/{encoded_id}{query}");
    match send_social_connect(session, Method::DELETE, &v2_path, None).await {
        Ok(_) | Err(ServiceError::NotFound) => Ok(()),
        Err(err) => Err(err),
    }
}

/// Removes a participant from a hosted Spotify Jam.
pub async fn kick_member(
    session: &Session,
    session_id: &str,
    member_id: &str,
    local_device_id: Option<&str>,
) -> Result<(), ServiceError> {
    let session_id = require_non_empty(session_id, "session_id")?;
    let member_id = require_non_empty(member_id, "member_id")?;
    let encoded_id = percent_encode_path_segment(session_id);
    let encoded_member = percent_encode_path_segment(member_id);
    let query = optional_local_device_query(local_device_id);

    let v3_path = format!("/social-connect/v3/sessions/{encoded_id}/member/{encoded_member}/kick{query}");
    match send_social_connect(session, Method::POST, &v3_path, None).await {
        Ok(_) => Ok(()),
        Err(err) if should_fallback_version(&err) => {
            let v2_path = format!(
                "/social-connect/v2/sessions/{encoded_id}/member/{encoded_member}/kick{query}"
            );
            send_social_connect(session, Method::POST, &v2_path, None)
                .await
                .map(|_| ())
        }
        Err(err) => Err(err),
    }
}

/// Toggles guest playback control on the current hosted Jam.
///
/// `queue_only = true` -> guests can only add to queue (`enabled`).
/// `queue_only = false` -> everyone can control playback (`disabled`).
pub async fn set_queue_only_mode(session: &Session, queue_only: bool) -> Result<(), ServiceError> {
    let mode = if queue_only { "enabled" } else { "disabled" };
    let path = format!("/social-connect/v2/sessions/current/queue_only_mode/{mode}");
    send_social_connect(session, Method::PUT, &path, None)
        .await
        .map(|_| ())
}

/// Routes a Spotify Connect player command through a Jam session (for guests or shared playback).
///
/// Tries `POST /social-connect/v2/sessions/{id}/commands/from/{from}` and falls back to
/// `POST /connect-state/v1/player/command/from/{from}/to/social-connect-{id}`.
pub async fn send_session_command(
    session: &Session,
    session_id: &str,
    from_device_id: &str,
    command: Value,
) -> Result<(), ServiceError> {
    let session_id = require_non_empty(session_id, "session_id")?;
    let from_device_id = require_non_empty(from_device_id, "from_device_id")?;
    let encoded_id = percent_encode_path_segment(session_id);
    let encoded_from = percent_encode_path_segment(from_device_id);
    let body = serde_json::to_vec(&command)
        .map_err(|err| ServiceError::Unreadable(err.to_string()))?;

    let primary_path = format!("/social-connect/v2/sessions/{encoded_id}/commands/from/{encoded_from}");
    match send_social_connect(session, Method::POST, &primary_path, Some(body.clone())).await {
        Ok(_) => Ok(()),
        Err(err) if should_fallback_version(&err) => {
            let fallback_path = format!(
                "/connect-state/v1/player/command/from/{encoded_from}/to/social-connect-{encoded_id}"
            );
            send_social_connect(session, Method::POST, &fallback_path, Some(body))
                .await
                .map(|_| ())
        }
        Err(err) => Err(err),
    }
}

fn require_non_empty<'a>(value: &'a str, label: &str) -> Result<&'a str, ServiceError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ServiceError::Unreadable(format!("Missing {label}")));
    }
    Ok(trimmed)
}

fn optional_local_device_query(local_device_id: Option<&str>) -> String {
    match local_device_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => format!("?local_device_id={}", percent_encode_path_segment(id)),
        None => String::new(),
    }
}

fn should_fallback_version(err: &ServiceError) -> bool {
    matches!(
        err,
        ServiceError::NotFound
            | ServiceError::Outdated
            | ServiceError::Refused(400 | 404 | 405 | 410 | 415 | 500..=599)
    )
}

fn parse_session_response(body: &[u8]) -> Result<SocialConnectSession, ServiceError> {
    let raw: Value = serde_json::from_slice(body)
        .map_err(|err| ServiceError::Unreadable(format!("Invalid social-connect JSON: {err}")))?;
    let candidate = raw
        .get("session")
        .filter(|inner| inner.is_object())
        .cloned()
        .unwrap_or(raw);
    let mut session: SocialConnectSession = serde_json::from_value(candidate).map_err(|err| {
        ServiceError::Unreadable(format!("Failed to decode social-connect session: {err}"))
    })?;
    session.normalize();
    Ok(session)
}

fn generate_uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15],
    )
}

async fn send_social_connect(
    session: &Session,
    method: Method,
    path: &str,
    json_body: Option<Vec<u8>>,
) -> Result<(StatusCode, Bytes), ServiceError> {
    let base_url = session
        .spclient()
        .base_url()
        .await
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;
    let url = format!("{base_url}{path}");
    tokio::time::timeout(
        REQUEST_TIMEOUT,
        send_social_connect_inner(session, method, &url, json_body),
    )
    .await
    .map_err(|_| ServiceError::NoAnswer("it took too long".to_string()))?
}

async fn send_social_connect_inner(
    session: &Session,
    method: Method,
    url: &str,
    json_body: Option<Vec<u8>>,
) -> Result<(StatusCode, Bytes), ServiceError> {
    let no_answer = |err: librespot_core::Error| ServiceError::NoAnswer(err.to_string());
    let token = session.login5().auth_token().await.map_err(no_answer)?;

    // Intentionally omit `app-platform: WebPlayer` so `social-connect` accepts desktop tokens.
    let mut builder = Request::builder()
        .method(method.clone())
        .uri(url)
        .header(ACCEPT, "application/json")
        .header(
            AUTHORIZATION,
            format!("{} {}", token.token_type, token.access_token),
        );

    if let Ok(client_token) = session.spclient().client_token().await {
        builder = builder.header(CLIENT_TOKEN, client_token);
    }

    let conn_id = session.connection_id();
    if !conn_id.trim().is_empty() {
        builder = builder
            .header(HEADER_SPOTIFY_CONNECTION_ID, conn_id.as_str())
            .header(HEADER_X_SPOTIFY_CONNECTION_ID, conn_id.as_str());
    }

    let body_bytes = match json_body {
        Some(body) => {
            builder = builder
                .header(CONTENT_TYPE, "application/json")
                .header(CONTENT_LENGTH, body.len());
            Bytes::from(body)
        }
        None => {
            if matches!(method, Method::POST | Method::PUT | Method::DELETE) {
                // Google's frontend in front of spclient rejects bodyless POST/PUT with 411.
                builder = builder.header(CONTENT_LENGTH, 0);
            }
            Bytes::new()
        }
    };

    let request = builder
        .body(body_bytes)
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;

    let answer = session
        .http_client()
        .request_fut(request)
        .map_err(no_answer)?
        .await
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;

    let status = answer.status();
    if !status.is_success() {
        let retry_after = answer
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse().ok())
            .map(Duration::from_secs);
        return Err(map_status_error(status, retry_after));
    }

    let collected = answer
        .into_body()
        .collect()
        .await
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;
    Ok((status, collected.to_bytes()))
}

fn map_status_error(status: StatusCode, retry_after: Option<Duration>) -> ServiceError {
    match status {
        StatusCode::TOO_MANY_REQUESTS => ServiceError::Busy(retry_after.unwrap_or(DEFAULT_PAUSE)),
        StatusCode::NOT_FOUND | StatusCode::GONE => ServiceError::NotFound,
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => ServiceError::NotAllowed,
        other => ServiceError::Refused(other.as_u16()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_snake_case_rest_session_and_derives_owner() {
        let json = serde_json::json!({
            "timestamp": 1_735_000_000_000_i64,
            "session_id": "sess-123",
            "join_session_token": "tok_abc123",
            "join_session_uri": "spotify:socialsession:tok_abc123",
            "join_session_url": "hm://social-connect/v2/sessions/join/tok_abc123",
            "session_owner_id": "owner-1",
            "is_session_owner": true,
            "active": true,
            "is_discoverable": true,
            "is_listening": true,
            "is_controlling": true,
            "queue_only_mode": false,
            "initial_session_type": "REMOTE",
            "host_active_device_id": "dev-host-1",
            "host_device_info": {
                "device_id": "dev-host-1",
                "device_name": "MacBook Pro",
                "device_type": "COMPUTER"
            },
            "session_members": [
                {
                    "id": "owner-1",
                    "username": "alice",
                    "display_name": "Alice",
                    "image_url": "https://i.scdn.co/image/alice",
                    "is_current_user": true,
                    "is_listening": true,
                    "is_controlling": true
                },
                {
                    "id": "guest-2",
                    "username": "bob",
                    "display_name": "Bob",
                    "is_listening": true,
                    "is_controlling": false
                }
            ]
        });

        let mut session: SocialConnectSession = serde_json::from_value(json).unwrap();
        session.normalize();

        assert_eq!(session.session_id, "sess-123");
        assert_eq!(session.timestamp, Some(1_735_000_000_000));
        assert_eq!(session.is_active, Some(true));
        assert!(session.is_session_owner);
        assert!(session.is_discoverable);
        assert_eq!(session.queue_only_mode, Some(false));
        assert_eq!(
            session.initial_session_type,
            SocialConnectSessionType::Remote
        );
        assert_eq!(session.host_active_device_id.as_deref(), Some("dev-host-1"));
        assert_eq!(
            session
                .host_device_info
                .as_ref()
                .and_then(|d| d.device_name.as_deref()),
            Some("MacBook Pro")
        );
        assert_eq!(session.session_members.len(), 2);
        assert!(session.session_members[0].is_owner);
        assert!(session.session_members[0].is_current_user);
        assert!(!session.session_members[1].is_owner);
        assert_eq!(
            session.share_url().as_deref(),
            Some("https://open.spotify.com/socialsession/tok_abc123")
        );
    }

    #[test]
    fn parses_camel_case_dealer_update_and_unknown_reason() {
        // Proto3 JSON uses camelCase + stringified int64 timestamps + newer server reason enums.
        let payload = serde_json::json!({
            "timestamp": "1735000001234",
            "reason": "WIFI_BROADCAST_CHANGED",
            "session": {
                "timestamp": "1735000001234",
                "sessionId": "sess-camel-1",
                "joinSessionUri": "spotify:socialsession:camelTok99",
                "joinSessionUrl": "hm://social-connect/v2/sessions/join/camelTok99",
                "sessionOwnerId": "u-host",
                "isSessionOwner": false,
                "isActive": true,
                "isDiscoverable": false,
                "isListening": true,
                "isControlling": true,
                "queueOnlyMode": true,
                "isPaused": true,
                "isJamPaused": false,
                "initialSessionType": "REMOTE_V2",
                "hostActiveDeviceId": "speaker-7",
                "hostDeviceInfo": {
                    "deviceId": "speaker-7",
                    "deviceName": "Living Room",
                    "deviceType": "SPEAKER"
                },
                "sessionMembers": [
                    {
                        "timestamp": "1735000001000",
                        "id": "u-host",
                        "userName": "hostuser",
                        "displayName": "Host",
                        "largeImageUrl": "https://i.scdn.co/image/host",
                        "isListening": true,
                        "isControlling": true
                    }
                ]
            },
            "updatedSessionMembers": [
                {
                    "id": "u-guest",
                    "displayName": "Guest",
                    "isCurrentUser": true
                }
            ]
        })
        .to_string();

        let event = parse_dealer_event("social-connect/v2/session_update", payload.as_bytes())
            .expect("should parse camelCase dealer update");
        match event {
            SocialConnectEvent::SessionUpdate(update) => {
                assert_eq!(update.reason, SocialConnectReason::Unknown);
                assert!(!update.reason.is_session_ended());
                assert_eq!(update.timestamp, Some(1_735_000_001_234));
                assert_eq!(update.updated_members.len(), 1);
                assert!(update.updated_members[0].is_current_user);

                let sess = update.session.expect("session present");
                assert_eq!(sess.session_id, "sess-camel-1");
                assert_eq!(sess.queue_only_mode, Some(true));
                assert_eq!((sess.is_paused, sess.is_jam_paused), (Some(true), Some(false)));
                assert_eq!(
                    sess.initial_session_type,
                    SocialConnectSessionType::RemoteV2
                );
                assert_eq!(sess.host_active_device_id.as_deref(), Some("speaker-7"));
                assert_eq!(
                    sess.host_device_info
                        .as_ref()
                        .and_then(|d| d.device_name.as_deref()),
                    Some("Living Room")
                );
                assert!(sess.session_members[0].is_owner);
                assert_eq!(
                    sess.session_members[0].best_image_url(),
                    Some("https://i.scdn.co/image/host")
                );
                assert_eq!(
                    sess.share_url().as_deref(),
                    Some("https://open.spotify.com/socialsession/camelTok99")
                );
            }
            other => panic!("expected SessionUpdate, got {other:?}"),
        }
    }

    #[test]
    fn known_end_reasons_and_unknown_enum_deserialize_cleanly() {
        let ended: SocialConnectReason = serde_json::from_str("\"SESSION_DELETED\"").unwrap();
        assert_eq!(ended, SocialConnectReason::SessionDeleted);
        assert!(ended.is_session_ended());

        let left: SocialConnectReason = serde_json::from_str("\"YOU_LEFT\"").unwrap();
        assert!(left.is_session_ended());

        let kicked: SocialConnectReason = serde_json::from_str("\"YOU_WERE_KICKED\"").unwrap();
        assert!(kicked.is_session_ended());

        let unplayable: SocialConnectReason =
            serde_json::from_str("\"YOU_WERE_REMOVED_UNSUPPORTED_CONTENT\"").unwrap();
        assert!(unplayable.is_session_ended());

        let paused: SocialConnectReason =
            serde_json::from_str("\"SESSION_MEMBER_PAUSE_CHANGED\"").unwrap();
        assert_eq!(paused, SocialConnectReason::SessionMemberPauseChanged);
        assert!(!paused.is_session_ended());

        let qmode: SocialConnectReason =
            serde_json::from_str("\"QUEUE_ONLY_MODE_CHANGED\"").unwrap();
        assert_eq!(qmode, SocialConnectReason::QueueOnlyModeChanged);
        assert!(!qmode.is_session_ended());

        let unknown: SocialConnectReason =
            serde_json::from_str("\"WIFI_BROADCAST_CHANGED\"").unwrap();
        assert_eq!(unknown, SocialConnectReason::Unknown);
        assert!(!unknown.is_session_ended());
    }

    #[test]
    fn share_url_never_leaks_hm_scheme() {
        let from_hm_only = SocialConnectSession {
            session_id: "s1".to_string(),
            join_session_token: None,
            join_session_uri: None,
            join_session_url: Some(
                "hm://social-connect/v2/sessions/join/secretToken_42?foo=bar".to_string(),
            ),
            ..Default::default()
        };
        let url = from_hm_only
            .share_url()
            .expect("should extract token from hm:// join_session_url");
        assert_eq!(url, "https://open.spotify.com/socialsession/secretToken_42");
        assert!(!url.starts_with("hm://"));

        let from_uri_only = SocialConnectSession {
            session_id: "s2".to_string(),
            join_session_uri: Some("spotify:socialsession:uriTok-99".to_string()),
            join_session_url: Some("hm://social-connect/v2/sessions/join/other".to_string()),
            ..Default::default()
        };
        assert_eq!(
            from_uri_only.share_url().as_deref(),
            Some("https://open.spotify.com/socialsession/uriTok-99")
        );

        let unparseable_hm = SocialConnectSession {
            session_id: "s3".to_string(),
            join_session_url: Some("hm://social-connect/v2/sessions/invalid".to_string()),
            ..Default::default()
        };
        assert_eq!(unparseable_hm.share_url(), None);
    }

    #[test]
    fn parse_spotify_jam_links_and_reject_non_spotify_urls() {
        assert_eq!(
            parse_spotify_jam_link("https://open.spotify.com/socialsession/abcDEF_123?si=xyz"),
            Some(SpotifyJamLink::Token("abcDEF_123".to_string()))
        );
        assert_eq!(
            parse_spotify_jam_link("https://open.spotify.com/intl-ru/socialsession/ruToken99/"),
            Some(SpotifyJamLink::Token("ruToken99".to_string()))
        );
        assert_eq!(
            parse_spotify_jam_link("https://open.spotify.com/intl-pt/jam/jamTok-7?si=123"),
            Some(SpotifyJamLink::Token("jamTok-7".to_string()))
        );
        assert_eq!(
            parse_spotify_jam_link("open.spotify.com/jam/bareHostTok"),
            Some(SpotifyJamLink::Token("bareHostTok".to_string()))
        );
        assert_eq!(
            parse_spotify_jam_link("spotify:socialsession:uriToken_42"),
            Some(SpotifyJamLink::Token("uriToken_42".to_string()))
        );
        assert_eq!(
            parse_spotify_jam_link("https://spotify.link/AbCdEf123"),
            Some(SpotifyJamLink::ShortLink(
                "https://spotify.link/AbCdEf123".to_string()
            ))
        );
        assert_eq!(
            parse_spotify_jam_link("http://spotify.app.link/XyZ987?si=1"),
            Some(SpotifyJamLink::ShortLink(
                "https://spotify.app.link/XyZ987?si=1".to_string()
            ))
        );

        // Must reject non-Spotify URLs, bside links/codes, and other Spotify entity links.
        for rejected in [
            "",
            "ABCD1234",
            "https://bside.example/p/ABCD1234",
            "https://evil.com/socialsession/abc123",
            "https://notspotify.link/abc123",
            "https://spotify.link.evil.com/abc123",
            "https://spotify.link@evil.com/abc123",
            "https://spotify.link/",
            "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
            "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
            "javascript:alert(1)",
            "hm://social-connect/v2/sessions/join/abc",
        ] {
            assert_eq!(
                parse_spotify_jam_link(rejected),
                None,
                "expected link to be rejected: {rejected}"
            );
        }
    }

    #[test]
    fn extract_token_from_branch_html_fallback() {
        let html_js = r#"<html><script>window.location = "https://open.spotify.com/intl-de/socialsession/branchTok_1?si=1";</script></html>"#;
        assert_eq!(
            extract_token_from_html_body(html_js).as_deref(),
            Some("branchTok_1")
        );

        let html_uri = r#"<meta content="spotify:socialsession:metaTok_2" />"#;
        assert_eq!(
            extract_token_from_html_body(html_uri).as_deref(),
            Some("metaTok_2")
        );

        let html_encoded = r#"<a href="https://accounts.spotify.com?continue=https%3A%2F%2Fopen.spotify.com%2Fsocialsession%2FencTok_3">Open</a>"#;
        assert_eq!(
            extract_token_from_html_body(html_encoded).as_deref(),
            Some("encTok_3")
        );

        let html_jam = r#"<a href="https://open.spotify.com/jam/jamHtmlTok_4?si=abc">Join</a>"#;
        assert_eq!(
            extract_token_from_html_body(html_jam).as_deref(),
            Some("jamHtmlTok_4")
        );

        let unrelated = r#"<html><script src="/static/jam/bundle.js"></script></html>"#;
        assert_eq!(extract_token_from_html_body(unrelated), None);
    }

    #[test]
    fn filters_inactive_background_sessions() {
        let solo_member = SocialConnectMember {
            id: "me".to_string(),
            username: "me".to_string(),
            display_name: "Me".to_string(),
            is_owner: true,
            ..Default::default()
        };
        let guest_member = SocialConnectMember {
            id: "friend".to_string(),
            username: "friend".to_string(),
            display_name: "Friend".to_string(),
            ..Default::default()
        };

        // Typical Connect speaker ghost session: solo IN_PERSON, owner, not discoverable.
        let ghost = SocialConnectSession {
            session_id: "ghost-1".to_string(),
            session_owner_id: "me".to_string(),
            is_session_owner: true,
            is_active: None,
            is_discoverable: false,
            initial_session_type: SocialConnectSessionType::InPerson,
            session_members: vec![solo_member.clone()],
            ..Default::default()
        };
        assert!(is_inactive_background_session(&ghost, false));
        // If bside itself explicitly started it this run, do not filter it out.
        assert!(!is_inactive_background_session(&ghost, true));

        // Explicitly marked `active: false` -> always inactive.
        let explicit_inactive = SocialConnectSession {
            is_active: Some(false),
            initial_session_type: SocialConnectSessionType::Remote,
            ..ghost.clone()
        };
        assert!(is_inactive_background_session(&explicit_inactive, true));
        assert!(is_inactive_background_session(&explicit_inactive, false));

        // Solo REMOTE session -> real Jam, not filtered.
        let solo_remote = SocialConnectSession {
            initial_session_type: SocialConnectSessionType::Remote,
            ..ghost.clone()
        };
        assert!(!is_inactive_background_session(&solo_remote, false));

        // Discoverable IN_PERSON session -> real Jam.
        let discoverable_in_person = SocialConnectSession {
            is_discoverable: true,
            ..ghost.clone()
        };
        assert!(!is_inactive_background_session(
            &discoverable_in_person,
            false
        ));

        // IN_PERSON session with >= 2 members -> real Jam.
        let with_guest = SocialConnectSession {
            session_members: vec![solo_member, guest_member],
            ..ghost
        };
        assert!(!is_inactive_background_session(&with_guest, false));
    }

    #[test]
    fn jam_context_detection_works() {
        assert!(is_spotify_jam_context(Some(
            "spotify:list:jam-list:abc123"
        )));
        assert!(!is_spotify_jam_context(Some("spotify:list:jam-list:")));
        assert!(!is_spotify_jam_context(Some("spotify:playlist:123")));
        assert!(!is_spotify_jam_context(None));
    }

    #[tokio::test]
    async fn resolve_direct_token_skips_network() {
        let token = resolve_spotify_jam_token(
            "https://open.spotify.com/intl-fr/socialsession/directTok_88?si=1",
        )
        .await
        .unwrap();
        assert_eq!(token, "directTok_88");

        let err = resolve_spotify_jam_token("https://evil.com/socialsession/bad")
            .await
            .unwrap_err();
        assert!(matches!(err, ServiceError::Unreadable(_)));
    }
}
