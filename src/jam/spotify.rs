//! Native Spotify Jam (`social-connect/v2`) state management, event handling, and
//! mapping into bside's unified [`JamState`] / [`JamLook`] representations.

use std::sync::Mutex as StdMutex;

use serde_json::{Value, json};

use super::follow::Sync;
use super::{
    JamConnection, JamEnd, JamFace, JamLook, JamPersonView, JamProtocol, JamRole, JamSong,
    JamState, JamTrack, LookStatus,
};
use crate::party::{PartyError, PartyErrorCode};
use crate::spotify::social_connect::{
    SocialConnectMember, SocialConnectReason, SocialConnectSession, SocialConnectUpdate,
    is_inactive_background_session,
};
use crate::spotify::{PlayerSnapshot, RepeatMode, ServiceError};

/// An active native Spotify Jam tracked by bside.
#[derive(Debug, Clone)]
pub struct ActiveSpotifyJam {
    pub session: SocialConnectSession,
    /// `true` when bside explicitly started or joined this session, vs auto-detected externally.
    pub started_by_bside: bool,
    /// Local Connect device ID we started or joined with, if known.
    pub local_device_id: Option<String>,
}

/// Outcome of applying a live Dealer update or fetched session snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionUpdateEffect {
    /// Nothing changed.
    Unchanged,
    /// Active Spotify Jam state was adopted or updated (clear any previous `ended` flag).
    Updated,
    /// Active Spotify Jam ended; caller should record the given [`JamEnd`] reason.
    Ended(JamEnd),
}

/// Thread-safe holder for the current native Spotify Jam session (never held across `.await`).
#[derive(Default)]
pub struct SpotifyJam {
    active: StdMutex<Option<ActiveSpotifyJam>>,
}

impl SpotifyJam {
    pub fn active(&self) -> Option<ActiveSpotifyJam> {
        self.active
            .lock()
            .unwrap_or_else(|broken| broken.into_inner())
            .clone()
    }

    pub fn is_active(&self) -> bool {
        self.active
            .lock()
            .unwrap_or_else(|broken| broken.into_inner())
            .is_some()
    }

    /// Returns `true` if the currently active Spotify Jam matches `token_or_session_id`.
    pub fn matches_token_or_id(&self, token_or_session_id: &str) -> bool {
        let target = token_or_session_id.trim();
        if target.is_empty() {
            return false;
        }
        let guard = self
            .active
            .lock()
            .unwrap_or_else(|broken| broken.into_inner());
        guard.as_ref().is_some_and(|active| {
            active.session.session_id == target
                || active.session.join_token().as_deref() == Some(target)
        })
    }

    pub fn set_active(
        &self,
        mut session: SocialConnectSession,
        started_by_bside: bool,
        local_device_id: Option<String>,
    ) {
        session.normalize();
        let mut guard = self
            .active
            .lock()
            .unwrap_or_else(|broken| broken.into_inner());
        let preserved_device = local_device_id.or_else(|| {
            guard
                .as_ref()
                .filter(|prev| prev.session.session_id == session.session_id)
                .and_then(|prev| prev.local_device_id.clone())
        });
        *guard = Some(ActiveSpotifyJam {
            session,
            started_by_bside,
            local_device_id: preserved_device,
        });
    }

    pub fn take(&self) -> Option<ActiveSpotifyJam> {
        self.active
            .lock()
            .unwrap_or_else(|broken| broken.into_inner())
            .take()
    }

    pub fn clear(&self) -> bool {
        self.take().is_some()
    }

    pub fn set_queue_only_optimistic(&self, queue_only: bool) -> bool {
        let mut guard = self
            .active
            .lock()
            .unwrap_or_else(|broken| broken.into_inner());
        if let Some(active) = guard.as_mut()
            && active.session.queue_only_mode != queue_only
        {
            active.session.queue_only_mode = queue_only;
            return true;
        }
        false
    }

    pub fn remove_member_optimistic(&self, member_id: &str) -> bool {
        let mut guard = self
            .active
            .lock()
            .unwrap_or_else(|broken| broken.into_inner());
        if let Some(active) = guard.as_mut() {
            let before = active.session.session_members.len();
            active
                .session
                .session_members
                .retain(|m| m.id.trim() != member_id.trim());
            return active.session.session_members.len() != before;
        }
        false
    }

    /// Applies a live `social-connect/v2/session_update` Dealer push.
    ///
    /// When `bside_active` is `true`, an external Spotify Jam update will never clobber the
    /// active bside Jam.
    pub fn apply_session_update(
        &self,
        mut update: SocialConnectUpdate,
        bside_active: bool,
    ) -> SessionUpdateEffect {
        update.normalize();

        if update.reason.is_session_ended() {
            let mut guard = self
                .active
                .lock()
                .unwrap_or_else(|broken| broken.into_inner());
            let Some(current) = guard.as_ref() else {
                return SessionUpdateEffect::Unchanged;
            };
            let matches_current = update
                .session
                .as_ref()
                .map(|s| s.session_id.trim())
                .filter(|id| !id.is_empty())
                .is_none_or(|id| id == current.session.session_id);
            if !matches_current {
                return SessionUpdateEffect::Unchanged;
            }
            *guard = None;
            let ended = match update.reason {
                SocialConnectReason::YouWereKicked => JamEnd::Removed,
                _ => JamEnd::Over,
            };
            return SessionUpdateEffect::Ended(ended);
        }

        let Some(session) = update.session else {
            return SessionUpdateEffect::Unchanged;
        };

        self.apply_candidate_session(session, bside_active)
    }

    /// Applies the result of `get_current_session(...)` (used on startup and reconnect).
    pub fn apply_fetched_session(
        &self,
        fetched: Option<SocialConnectSession>,
        bside_active: bool,
    ) -> SessionUpdateEffect {
        match fetched {
            Some(mut session) => {
                session.normalize();
                self.apply_candidate_session(session, bside_active)
            }
            None => {
                let mut guard = self
                    .active
                    .lock()
                    .unwrap_or_else(|broken| broken.into_inner());
                if guard.take().is_some() {
                    SessionUpdateEffect::Ended(JamEnd::Over)
                } else {
                    SessionUpdateEffect::Unchanged
                }
            }
        }
    }

    fn apply_candidate_session(
        &self,
        session: SocialConnectSession,
        bside_active: bool,
    ) -> SessionUpdateEffect {
        if bside_active {
            return SessionUpdateEffect::Unchanged;
        }

        let mut guard = self
            .active
            .lock()
            .unwrap_or_else(|broken| broken.into_inner());

        let same_session = guard
            .as_ref()
            .is_some_and(|prev| prev.session.session_id == session.session_id);
        let started_by_bside = guard
            .as_ref()
            .is_some_and(|prev| same_session && prev.started_by_bside);

        if is_inactive_background_session(&session, started_by_bside) {
            if same_session && (session.is_active == Some(false) || !started_by_bside) {
                *guard = None;
                return SessionUpdateEffect::Ended(JamEnd::Over);
            }
            return SessionUpdateEffect::Unchanged;
        }

        let local_device_id = guard
            .as_ref()
            .filter(|_| same_session)
            .and_then(|prev| prev.local_device_id.clone());

        *guard = Some(ActiveSpotifyJam {
            session,
            started_by_bside,
            local_device_id,
        });
        SessionUpdateEffect::Updated
    }
}

/// Human-friendly room title for a native Spotify Jam.
pub fn session_display_name(session: &SocialConnectSession) -> String {
    if let Some(host) = session.host_member() {
        let name = host.effective_display_name().trim();
        if !name.is_empty() {
            return format!("{name}'s Jam");
        }
    }
    "Spotify Jam".to_string()
}

/// Orders members with the session host first while preserving relative order for others.
fn ordered_members(session: &SocialConnectSession) -> Vec<&SocialConnectMember> {
    let mut hosts = Vec::new();
    let mut guests = Vec::new();
    for member in &session.session_members {
        if session.is_member_owner(member) {
            hosts.push(member);
        } else {
            guests.push(member);
        }
    }
    hosts.extend(guests);
    hosts
}

/// Maps a native Spotify Jam session + live [`PlayerSnapshot`] into bside's unified [`JamState`].
pub fn map_session_to_jam_state(
    session: &SocialConnectSession,
    player: &PlayerSnapshot,
    preferred_protocol: JamProtocol,
) -> JamState {
    let role = if session.is_session_owner {
        JamRole::Host
    } else {
        JamRole::Member
    };

    let everyone_controls = !session.queue_only_mode;
    let can_control = session.is_session_owner || !session.queue_only_mode;

    let members = ordered_members(session);
    let any_marked_you = members.iter().any(|m| m.is_current_user);

    let people: Vec<JamPersonView> = members
        .into_iter()
        .enumerate()
        .map(|(index, member)| {
            let is_host = session.is_member_owner(member);
            let is_you = member.is_current_user
                || (!any_marked_you && session.is_session_owner && is_host);
            let name = {
                let raw = member.effective_display_name().trim();
                if raw.is_empty() {
                    "Listener".to_string()
                } else {
                    raw.to_string()
                }
            };
            let guest_id = (!is_host && !member.id.trim().is_empty())
                .then(|| member.id.trim().to_string());
            JamPersonView {
                id: Some((index + 1) as u32),
                name,
                image_url: member.best_image_url().map(str::to_string),
                sync: member.is_listening.then_some(Sync::InSync),
                is_host,
                is_you,
                guest_id,
            }
        })
        .collect();

    let is_playing = player.is_playing && !player.is_paused;
    let sync = if player.active_device_id.is_none() {
        Sync::NoDevice
    } else if player.is_paused || (player.track.is_some() && !player.is_playing) {
        Sync::Paused
    } else {
        Sync::InSync
    };

    let track = player.track.as_ref().map(|track| JamTrack {
        uri: track.uri.clone(),
        name: track.name.clone(),
        artist_name: track.all_artists.clone(),
        artists: track.artists.clone(),
        album_name: track.album.as_ref().map(|a| a.name.clone()),
        album_uri: track
            .album
            .as_ref()
            .map(|a| a.uri.clone())
            .filter(|u| !u.is_empty()),
        cover_url: track.cover_url.clone(),
        duration_ms: Some(track.duration_ms).filter(|ms| *ms > 0),
    });

    let queue = player
        .queue_next
        .iter()
        .map(|item| JamSong {
            id: None,
            track: JamTrack {
                uri: item.uri.clone(),
                name: item.name.clone(),
                artist_name: item.artist_name.clone(),
                artists: item.artists.clone(),
                album_name: item.album_name.clone(),
                album_uri: item.album_uri.clone(),
                cover_url: item.cover_url.clone(),
                duration_ms: item.duration_ms,
            },
            is_queued: item.is_queued,
            added_by: None,
            is_mine: false,
            queue_id: item.queue_id.clone(),
            context_uid: item.context_uid.clone(),
            is_pick: item.is_pick,
        })
        .collect();

    JamState {
        role,
        protocol: Some(JamProtocol::Spotify),
        preferred_protocol,
        can_start_bside: false,
        can_start_spotify: true,
        can_start: true,
        connection: JamConnection::Online,
        message: None,
        ended: None,
        link: session.share_url(),
        name: session_display_name(session),
        everyone_controls,
        can_control,
        people,
        track,
        added_by: None,
        is_playing,
        position_ms: player.position_ms,
        position_timestamp_ms: player.position_timestamp_ms,
        context: player.context.clone(),
        shuffle: player.shuffle,
        smart_shuffle: player.smart_shuffle,
        can_smart_shuffle: player.restrictions.can_smart_shuffle,
        repeat_mode: player.repeat_mode,
        queue,
        sync,
        on_a_break: false,
        drift_ms: None,
    }
}

/// Maps `get_session_info` metadata into a [`JamLook`] preview for `JamDoor`.
pub fn map_session_to_jam_look(session: &SocialConnectSession) -> JamLook {
    let people = ordered_members(session)
        .into_iter()
        .map(|member| {
            let name = {
                let raw = member.effective_display_name().trim();
                if raw.is_empty() {
                    "Listener".to_string()
                } else {
                    raw.to_string()
                }
            };
            JamFace {
                name,
                image_url: member.best_image_url().map(str::to_string),
                is_host: session.is_member_owner(member),
            }
        })
        .collect();

    JamLook {
        status: LookStatus::Open,
        protocol: JamProtocol::Spotify,
        name: session_display_name(session),
        people,
        track: None,
        is_playing: false,
        position_ms: 0,
        position_timestamp_ms: 0,
    }
}

/// Translates a `social-connect` [`ServiceError`] into a [`PartyError`] for HTTP responses.
pub fn service_error_to_party_error(err: ServiceError) -> PartyError {
    match err {
        ServiceError::NotFound => PartyError::new(
            PartyErrorCode::RoomNotFound,
            "This Spotify Jam could not be found or has already ended.",
        ),
        ServiceError::NotAllowed => PartyError::new(
            PartyErrorCode::NotAllowed,
            "Spotify did not allow this Jam action.",
        ),
        ServiceError::Busy(pause) => {
            let secs = pause.as_secs().max(1);
            PartyError::rate_limited(
                format!("Spotify rate-limited Jam requests. Try again in {secs} seconds."),
                secs,
            )
        }
        ServiceError::Outdated => PartyError::new(
            PartyErrorCode::CommandFailed,
            "Spotify changed how Jam requests work. Check for a newer version of bside.",
        ),
        ServiceError::Refused(status) => PartyError::new(
            PartyErrorCode::CommandFailed,
            format!("Spotify refused the Jam request ({status})."),
        ),
        ServiceError::NoAnswer(reason) => PartyError::new(
            PartyErrorCode::Offline,
            format!("Spotify did not answer: {reason}"),
        ),
        ServiceError::Unreadable(reason) => PartyError::new(PartyErrorCode::InvalidInput, reason),
    }
}

/// Builds a Connect player command payload suitable for `social_connect::send_session_command`.
pub fn build_session_command(name: &str, body: &Value, now_ms: i64) -> Option<Value> {
    let logging = json!({ "command_initiated_time": now_ms });
    match name {
        "pause" => Some(json!({
            "command": {
                "endpoint": "pause",
                "logging_params": logging,
            }
        })),
        "resume" => Some(json!({
            "command": {
                "endpoint": "resume",
                "logging_params": logging,
            }
        })),
        "next" => Some(json!({
            "command": {
                "endpoint": "skip_next",
                "logging_params": logging,
            }
        })),
        "previous" => Some(json!({
            "command": {
                "endpoint": "skip_prev",
                "logging_params": logging,
            }
        })),
        "seek" => {
            let pos = body["position_ms"].as_i64().unwrap_or(0).max(0);
            Some(json!({
                "command": {
                    "endpoint": "seek_to",
                    "value": pos,
                    "logging_params": logging,
                }
            }))
        }
        "queue" => {
            let uri = body["track_uri"].as_str()?.trim();
            if uri.is_empty() {
                return None;
            }
            Some(crate::spotify::player::build_add_to_queue_command_json(
                uri, now_ms,
            ))
        }
        "shuffle" => {
            let enabled = body["enabled"].as_bool().unwrap_or(false);
            Some(json!({
                "command": {
                    "endpoint": "set_shuffling_context",
                    "value": enabled,
                    "logging_params": logging,
                }
            }))
        }
        "repeat" => {
            let mode: RepeatMode = serde_json::from_value(body["mode"].clone()).ok()?;
            let (repeating_context, repeating_track) = match mode {
                RepeatMode::Off => (false, false),
                RepeatMode::Context => (true, false),
                RepeatMode::Track => (true, true),
            };
            Some(json!({
                "command": {
                    "endpoint": "set_options",
                    "repeating_context": repeating_context,
                    "repeating_track": repeating_track,
                    "logging_params": logging,
                }
            }))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::social_connect::SocialConnectSessionType;
    use crate::spotify::{NamedUri, PlayerContext, PlayerQueueItem, PlayerTrack};

    fn sample_member(
        id: &str,
        name: &str,
        is_owner: bool,
        is_current_user: bool,
        is_listening: bool,
    ) -> SocialConnectMember {
        SocialConnectMember {
            timestamp: Some(1_735_000_000_000),
            id: id.to_string(),
            username: name.to_lowercase(),
            display_name: name.to_string(),
            image_url: Some(format!("https://i.scdn.co/image/{id}")),
            large_image_url: None,
            is_current_user,
            is_listening,
            is_controlling: is_owner,
            is_owner,
        }
    }

    fn sample_session(is_owner: bool, queue_only_mode: bool) -> SocialConnectSession {
        let mut session = SocialConnectSession {
            timestamp: Some(1_735_000_000_000),
            session_id: "sess-abc".to_string(),
            join_session_token: Some("tok_xyz".to_string()),
            join_session_uri: Some("spotify:socialsession:tok_xyz".to_string()),
            join_session_url: Some("hm://social-connect/v2/sessions/join/tok_xyz".to_string()),
            session_owner_id: "u-host".to_string(),
            // Deliberately put guest first to verify host-first ordering.
            session_members: vec![
                sample_member("u-guest", "Bob", false, !is_owner, true),
                sample_member("u-host", "Alice", false, is_owner, true),
                sample_member("u-quiet", "Cara", false, false, false),
            ],
            is_session_owner: is_owner,
            is_active: Some(true),
            is_discoverable: true,
            is_listening: true,
            is_controlling: !queue_only_mode,
            queue_only_mode,
            initial_session_type: SocialConnectSessionType::Remote,
            host_active_device_id: Some("dev-1".to_string()),
            host_device_info: None,
            volume_control_enabled: Some(false),
        };
        session.normalize();
        session
    }

    fn sample_player(playing: bool) -> PlayerSnapshot {
        PlayerSnapshot {
            connected: true,
            active_device_id: Some("dev-1".to_string()),
            is_playing: playing,
            is_paused: !playing,
            position_ms: 42_000,
            position_timestamp_ms: 1_735_000_050_000,
            duration_ms: 210_000,
            shuffle: true,
            smart_shuffle: false,
            repeat_mode: RepeatMode::Context,
            context: Some(PlayerContext {
                uri: "spotify:list:jam-list:sess-abc".to_string(),
                name: Some("Jam".to_string()),
                context_type: "playlist".to_string(),
                image_url: None,
            }),
            track: Some(PlayerTrack {
                uri: "spotify:track:111".to_string(),
                name: "Midnight City".to_string(),
                artists: vec![NamedUri {
                    name: "M83".to_string(),
                    uri: "spotify:artist:m83".to_string(),
                }],
                all_artists: "M83".to_string(),
                album: Some(NamedUri {
                    name: "Hurry Up, We're Dreaming".to_string(),
                    uri: "spotify:album:alb1".to_string(),
                }),
                cover_url: Some("https://i.scdn.co/image/cover1".to_string()),
                duration_ms: 243_000,
                item_type: "track".to_string(),
                spotify_url: "https://open.spotify.com/track/111".to_string(),
            }),
            queue_next: vec![PlayerQueueItem {
                uri: "spotify:track:222".to_string(),
                name: "Wait".to_string(),
                artist_name: "M83".to_string(),
                is_queued: true,
                queue_id: Some("q-222".to_string()),
                duration_ms: Some(343_000),
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn maps_host_session_and_player_to_jam_state() {
        let session = sample_session(true, false);
        let player = sample_player(true);

        let state = map_session_to_jam_state(&session, &player, JamProtocol::Spotify);
        assert_eq!(state.role, JamRole::Host);
        assert_eq!(state.protocol, Some(JamProtocol::Spotify));
        assert_eq!(state.preferred_protocol, JamProtocol::Spotify);
        assert_eq!(state.connection, JamConnection::Online);
        assert_eq!(
            state.link.as_deref(),
            Some("https://open.spotify.com/socialsession/tok_xyz")
        );
        assert_eq!(state.name, "Alice's Jam");
        assert!(state.everyone_controls);
        assert!(state.can_control);
        assert!(state.is_playing);
        assert_eq!(state.sync, Sync::InSync);
        assert!(!state.on_a_break);
        assert_eq!(state.drift_ms, None);

        // Host must be ordered first, with guest_id set only for non-host members.
        assert_eq!(state.people.len(), 3);
        assert_eq!(state.people[0].name, "Alice");
        assert!(state.people[0].is_host);
        assert!(state.people[0].is_you);
        assert_eq!(state.people[0].guest_id, None);
        assert_eq!(state.people[0].sync, Some(Sync::InSync));

        assert_eq!(state.people[1].name, "Bob");
        assert!(!state.people[1].is_host);
        assert!(!state.people[1].is_you);
        assert_eq!(state.people[1].guest_id.as_deref(), Some("u-guest"));
        assert_eq!(state.people[1].sync, Some(Sync::InSync));

        assert_eq!(state.people[2].name, "Cara");
        assert_eq!(state.people[2].sync, None);
        assert_eq!(state.people[2].guest_id.as_deref(), Some("u-quiet"));

        // Track and queue mirrored from live PlayerSnapshot.
        assert_eq!(state.track.as_ref().unwrap().name, "Midnight City");
        assert_eq!(state.queue.len(), 1);
        assert_eq!(state.queue[0].track.uri, "spotify:track:222");
        assert!(state.queue[0].is_queued);
        assert_eq!(state.queue[0].queue_id.as_deref(), Some("q-222"));
    }

    #[test]
    fn maps_member_queue_only_mode_and_paused_or_no_device_sync() {
        let session = sample_session(false, true);
        let paused_player = sample_player(false);

        let state = map_session_to_jam_state(&session, &paused_player, JamProtocol::Bside);
        assert_eq!(state.role, JamRole::Member);
        assert_eq!(state.protocol, Some(JamProtocol::Spotify));
        assert_eq!(state.preferred_protocol, JamProtocol::Bside);
        assert!(!state.everyone_controls);
        assert!(!state.can_control);
        assert!(!state.is_playing);
        assert_eq!(state.sync, Sync::Paused);
        assert!(state.people[0].is_host);
        assert!(!state.people[0].is_you);
        assert!(state.people[1].is_you);

        let mut no_device = paused_player;
        no_device.active_device_id = None;
        let state_no_dev = map_session_to_jam_state(&session, &no_device, JamProtocol::Bside);
        assert_eq!(state_no_dev.sync, Sync::NoDevice);
    }

    #[test]
    fn host_always_has_can_control_even_in_queue_only_mode() {
        let session = sample_session(true, true);
        let state = map_session_to_jam_state(&session, &sample_player(true), JamProtocol::Spotify);
        assert!(!state.everyone_controls);
        assert!(state.can_control);
    }

    #[test]
    fn member_cannot_control_in_queue_only_mode_even_when_is_controlling_is_true() {
        let mut session = sample_session(false, true);
        session.is_controlling = true;
        let state = map_session_to_jam_state(&session, &sample_player(true), JamProtocol::Spotify);
        assert!(!state.everyone_controls);
        assert!(!state.can_control);
    }

    #[test]
    fn maps_session_to_jam_look_with_host_first() {
        let session = sample_session(false, false);
        let look = map_session_to_jam_look(&session);
        assert_eq!(look.status, LookStatus::Open);
        assert_eq!(look.protocol, JamProtocol::Spotify);
        assert_eq!(look.name, "Alice's Jam");
        assert_eq!(look.people.len(), 3);
        assert_eq!(look.people[0].name, "Alice");
        assert!(look.people[0].is_host);
        assert_eq!(look.people[1].name, "Bob");
        assert!(!look.people[1].is_host);
    }

    #[test]
    fn inactive_background_session_does_not_hijack_idle_state() {
        let holder = SpotifyJam::default();
        let bg = SocialConnectSession {
            session_id: "bg-solo".to_string(),
            session_owner_id: "u-host".to_string(),
            session_members: vec![sample_member("u-host", "Alice", true, true, true)],
            is_session_owner: true,
            is_active: Some(true),
            is_discoverable: false,
            initial_session_type: SocialConnectSessionType::InPerson,
            ..Default::default()
        };

        let effect = holder.apply_fetched_session(Some(bg.clone()), false);
        assert_eq!(effect, SessionUpdateEffect::Unchanged);
        assert!(!holder.is_active());

        let update = SocialConnectUpdate {
            session: Some(bg),
            reason: SocialConnectReason::NewSession,
            ..Default::default()
        };
        assert_eq!(
            holder.apply_session_update(update, false),
            SessionUpdateEffect::Unchanged
        );
        assert!(!holder.is_active());
    }

    #[test]
    fn external_spotify_update_does_not_clobber_active_bside_jam() {
        let holder = SpotifyJam::default();
        let update = SocialConnectUpdate {
            session: Some(sample_session(false, false)),
            reason: SocialConnectReason::YouJoined,
            ..Default::default()
        };
        assert_eq!(
            holder.apply_session_update(update.clone(), true),
            SessionUpdateEffect::Unchanged
        );
        assert!(!holder.is_active());

        // Once bside Jam is not active, the external Spotify Jam is adopted.
        assert_eq!(
            holder.apply_session_update(update, false),
            SessionUpdateEffect::Updated
        );
        assert!(holder.is_active());
    }

    #[test]
    fn session_ended_reasons_clear_state_and_report_removed_or_over() {
        let holder = SpotifyJam::default();
        holder.set_active(sample_session(false, false), true, Some("dev-1".to_string()));
        assert!(holder.is_active());

        let kicked = SocialConnectUpdate {
            session: Some(sample_session(false, false)),
            reason: SocialConnectReason::YouWereKicked,
            ..Default::default()
        };
        assert_eq!(
            holder.apply_session_update(kicked, false),
            SessionUpdateEffect::Ended(JamEnd::Removed)
        );
        assert!(!holder.is_active());

        holder.set_active(sample_session(false, false), true, None);
        let deleted = SocialConnectUpdate {
            session: Some(sample_session(false, false)),
            reason: SocialConnectReason::SessionDeleted,
            ..Default::default()
        };
        assert_eq!(
            holder.apply_session_update(deleted, false),
            SessionUpdateEffect::Ended(JamEnd::Over)
        );
        assert!(!holder.is_active());
    }
}
