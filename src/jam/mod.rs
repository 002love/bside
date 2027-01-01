//! A Jam: friends, each with their own bside and their own Spotify, hear the same song at the same
//! time and share one queue.
//!
//! One of them starts it and sends the others a link. Their bside is the host: its Spotify leads,
//! and its queue is the one everyone shares, see [`crate::party::jam`]. The others follow what the
//! host's bside tells them through a relay, each with a [`follow::Follower`] of their own.
//!
//! What goes through the relay are track ids, positions, names, the addresses of profile pictures
//! and queue entries. Never music, and never anything that opens somebody's Spotify.

pub mod app_queue;
pub mod clock;
pub mod follow;
#[cfg(test)]
pub(crate) mod sim;
pub mod spotify;

use std::sync::{Arc, Mutex as StdMutex, MutexGuard};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{Mutex, Notify, broadcast, watch};
use tokio::task::JoinHandle;

use self::app_queue::AppQueue;
use self::follow::{Command, Failed, Follower, Next, Own, Song, Sync, Target, Wish};
use self::spotify::{
    ActiveSpotifyJam, SessionUpdateEffect, SpotifyJam, build_session_command,
    map_session_to_jam_look, service_error_to_party_error,
};
use crate::listen_along::{
    ListenAlongError, ListenAlongErrorCode, ListenAlongPlayCommand, ListenAlongPlayerAdapter,
};
use crate::party::jam::{By, HOST_PERSON, JamAct, JamPerson};
use crate::party::{
    GuestTrackMetadataHint, PartyError, PartyErrorCode, PartyManager, PartyRelayState,
    sanitize_guest_name,
};
use crate::soloist::SoloistManager;
use crate::spotify::social_connect::{
    self, SocialConnectEvent, SocialConnectSession, SocialConnectUpdate, is_spotify_jam_context,
};
use crate::spotify::{
    NamedUri, PlayRequest, PlayerContext, PlayerErrorCode, PlayerQueueItem, PlayerSnapshot,
    QueueMove, QueueTarget, RepeatMode, SearchTrackItem, ServiceError, ShuffleMode, TrackSource,
};
use crate::web::PlayerHub;
use crate::web::relay::party::member::{RoomClient, RoomEvent, RoomLink, Trouble};

/// `app_settings` key storing the user's preferred Jam protocol (`bside` or `spotify`).
pub const JAM_PROTOCOL_SETTINGS_KEY: &str = "jam_protocol";

/// Minimum interval between fallback `get_current_session` checks triggered by a `jam-list` context.
const SPOTIFY_CONTEXT_RESYNC_COOLDOWN: Duration = Duration::from_secs(10);

/// Which Jam protocol is active or preferred when starting a Jam.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JamProtocol {
    #[default]
    Bside,
    Spotify,
}

/// How often members tell that they are still there.
const REPORT_EVERY: Duration = Duration::from_secs(20);
const REPORT_GAP: Duration = Duration::from_secs(2);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(8);
const WISH_TIMEOUT: Duration = Duration::from_secs(5);
/// Whoever presses pause does not want to wait for a relay that is gone.
const PAUSE_TIMEOUT: Duration = Duration::from_secs(3);
const CLOCK_TIMEOUT: Duration = Duration::from_secs(10);
const GOODBYE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_BACKOFF: Duration = Duration::from_secs(20);
const MAX_SEARCH_RESULTS: usize = 12;
/// Less than this is not worth telling anybody again.
const DRIFT_STEP_MS: i64 = 100;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct JamTrack {
    pub uri: String,
    pub name: String,
    pub artist_name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artists: Vec<NamedUri>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_uri: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
}

/// A song somebody added (legacy `requests` view).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoomSong {
    pub id: u64,
    pub is_playing: bool,
    pub added_by: String,
    pub track: JamTrack,
}

/// One upcoming item in the room's full queue (manually queued OR upcoming from host context).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoomQueueItem {
    pub id: Option<u64>,
    pub is_queued: bool,
    pub added_by: Option<String>,
    pub queue_id: Option<String>,
    pub context_uid: Option<String>,
    pub is_pick: bool,
    pub track: JamTrack,
}

/// The room as the relay shows it. Times are the relay's.
#[derive(Debug, Clone, PartialEq)]
pub struct RoomNow {
    pub is_jam: bool,
    pub name: String,
    pub everyone_controls: bool,
    pub people: Vec<JamPerson>,
    pub is_playing: bool,
    pub is_normal_speed: bool,
    pub position_ms: i64,
    pub at_ms: i64,
    pub context: Option<PlayerContext>,
    pub shuffle: bool,
    pub smart_shuffle: bool,
    pub can_smart_shuffle: bool,
    pub repeat_mode: RepeatMode,
    pub track: Option<JamTrack>,
    pub next: Option<JamTrack>,
    pub playing_added_by: Option<String>,
    pub queue: Vec<RoomQueueItem>,
    pub songs: Vec<RoomSong>,
}

/// What there is behind a link, for somebody who has not joined yet. All but the status is empty
/// unless the Jam is open; of a party there is also the name.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct JamLook {
    pub status: LookStatus,
    #[serde(default)]
    pub protocol: JamProtocol,
    pub name: String,
    /// Who listens, the host first.
    pub people: Vec<JamFace>,
    pub track: Option<JamTrack>,
    pub is_playing: bool,
    pub position_ms: i64,
    /// When the song was there, by the clock of this computer.
    pub position_timestamp_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LookStatus {
    Open,
    Over,
    /// The link is good, but for a party, where nobody listens along.
    Party,
    /// Nobody was asked, or did not answer.
    #[default]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct JamFace {
    pub name: String,
    pub image_url: Option<String>,
    pub is_host: bool,
}

/// What the room says about us.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct JamAnswer {
    /// `None` if the room does not know that we listen, which only happens at a party.
    pub person: Option<u32>,
    pub is_removed: bool,
    pub song_ids: Vec<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JamRole {
    #[default]
    None,
    Host,
    Member,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JamConnection {
    #[default]
    Off,
    Connecting,
    Online,
    Reconnecting,
    /// The host's bside is not there right now.
    HostAway,
    /// There is no room. bside keeps trying.
    Unavailable,
}

/// How the last Jam somebody joined was over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JamEnd {
    Over,
    Removed,
}

/// What our own player does because of a command for the room.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    Music,
    Silence,
    QueuedAll { added: usize, total: usize },
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct JamPersonView {
    /// `None` for those who only opened the page.
    pub id: Option<u32>,
    pub name: String,
    /// Their picture on Spotify, if they have one and their bside tells.
    pub image_url: Option<String>,
    pub sync: Option<Sync>,
    pub is_host: bool,
    pub is_you: bool,
    /// With this the host can remove them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guest_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct JamSong {
    pub id: Option<u64>,
    #[serde(flatten)]
    pub track: JamTrack,
    pub is_queued: bool,
    pub added_by: Option<String>,
    pub is_mine: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_uid: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_pick: bool,
}

/// All there is to show.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct JamState {
    pub role: JamRole,
    /// Active Jam protocol, or `None` when not in a Jam.
    pub protocol: Option<JamProtocol>,
    /// Persisted default protocol used when starting a Jam.
    pub preferred_protocol: JamProtocol,
    /// Whether a bside Jam can be started right now (relay configured).
    pub can_start_bside: bool,
    /// Whether a native Spotify Jam can be started right now.
    pub can_start_spotify: bool,
    /// Whether the currently preferred Jam protocol can start.
    pub can_start: bool,
    pub connection: JamConnection,
    /// What is wrong with the connection.
    pub message: Option<String>,
    pub ended: Option<JamEnd>,
    pub link: Option<String>,
    pub name: String,
    pub everyone_controls: bool,
    /// Whether you may pause, skip and change the queue.
    pub can_control: bool,
    /// Whether you hear a Spotify Jam from the speaker of the host. Then even a pause is theirs.
    pub shared_speaker: bool,
    pub people: Vec<JamPersonView>,
    pub track: Option<JamTrack>,
    /// Who wanted to hear it, if it comes from the queue.
    pub added_by: Option<String>,
    pub is_playing: bool,
    pub position_ms: i64,
    /// When the song was there, by the clock of this computer.
    pub position_timestamp_ms: i64,
    pub context: Option<PlayerContext>,
    pub shuffle: bool,
    pub smart_shuffle: bool,
    pub can_smart_shuffle: bool,
    pub repeat_mode: RepeatMode,
    pub queue: Vec<JamSong>,
    pub sync: Sync,
    /// Whether you stepped out with a pause, so that whatever you play next brings you back.
    pub on_a_break: bool,
    pub drift_ms: Option<i64>,
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn no_jam() -> PartyError {
    PartyError::new(PartyErrorCode::RoomNotActive, "You are not in a Jam")
}

/// Says it so that nobody looks for the mistake in their own Spotify.
fn from_the_room(err: PartyError) -> PartyError {
    let message = match err.code {
        PartyErrorCode::NoActiveDevice => "Spotify is closed on the host's side.",
        PartyErrorCode::Offline | PartyErrorCode::Unauthenticated => err.message.as_str(),
        _ => return err,
    };
    PartyError::new(PartyErrorCode::CommandFailed, message)
}

/// What a member knows. Never held across an await.
struct Room {
    follower: Follower,
    /// `None` until our Spotify told what it has queued. That was there before the Jam.
    app_queue: Option<AppQueue>,
    /// Songs we queued in the Spotify app, for the queue of everyone.
    to_share: Vec<PlayerQueueItem>,
    now: Option<RoomNow>,
    /// What to add to our time to get the relay's.
    offset_ms: Option<i64>,
    you: JamAnswer,
    connection: JamConnection,
    message: Option<String>,
}

impl Room {
    /// Tells the follower what the room hears, in our time.
    fn aim(&mut self) {
        let (Some(now), Some(offset_ms)) = (&self.now, self.offset_ms) else {
            return;
        };
        let song = |track: &JamTrack| Song {
            uri: track.uri.clone(),
            name: track.name.clone(),
            duration_ms: track.duration_ms.unwrap_or(0),
        };
        let can_follow = now.is_normal_speed
            && now.track.as_ref().is_some_and(|track| {
                track.uri.starts_with("spotify:track:") || track.uri.starts_with("spotify:episode:")
            });
        let target = Target {
            song: now.track.as_ref().map(song),
            can_follow,
            is_playing: now.is_playing,
            position_ms: now.position_ms,
            at_ms: now.at_ms - offset_ms,
            next: now.next.as_ref().map(song),
            may_control: now.everyone_controls,
        };
        self.follower.set_target(Some(target), now_ms());
    }

    /// Takes in what our own Spotify says.
    fn observe(&mut self, snapshot: &PlayerSnapshot) {
        let now = now_ms();
        self.follower.observe(own(snapshot), now);
        if !snapshot.connected || snapshot.track.is_none() {
            return;
        }
        let is_first = self.app_queue.is_none();
        let app_queue = self.app_queue.get_or_insert_default();
        let has_left = self.follower.is_apart(now) && !self.follower.is_on_a_break();
        let is_ours_alone = is_first || has_left;
        for track in app_queue.news(snapshot.queued(), now) {
            app_queue.know(&track.uri, now);
            if !is_ours_alone && track.item_type == "track" {
                self.to_share.push(track.clone());
            }
        }
    }
}

/// A Jam of somebody else that we are in.
struct Membership {
    client: RoomClient,
    name: String,
    image_url: Option<String>,
    room: StdMutex<Room>,
    /// The room or our own Spotify did something.
    news: Notify,
    /// Something we did in our own Spotify may be for everyone.
    pass_on: Notify,
    report: Notify,
}

impl Membership {
    fn room(&self) -> MutexGuard<'_, Room> {
        self.room.lock().unwrap_or_else(|broken| broken.into_inner())
    }

    fn room_plays(&self) -> bool {
        self.room().now.as_ref().is_some_and(|now| now.is_playing)
    }

    fn may_control(&self) -> bool {
        let room = self.room();
        room.now.as_ref().is_none_or(|now| now.everyone_controls)
    }

    fn observe(&self, snapshot: &PlayerSnapshot) {
        self.room().observe(snapshot);
        self.news.notify_one();
        self.pass_on.notify_one();
    }

    /// After the relay forgot about us.
    async fn join_again(&self) -> Result<JamAnswer, PartyError> {
        let image_url = self.image_url.as_deref();
        self.client.join(&self.name, image_url).await
    }

    fn come_back(&self) {
        self.room().follower.rejoin();
        self.news.notify_one();
    }
}

struct Joined {
    membership: Arc<Membership>,
    task: JoinHandle<()>,
}

/// Finds the picture of something that came without one: a track by its address, or a person by
/// their name.
pub type FindPicture = Arc<dyn Fn(&str) -> Option<String> + Send + std::marker::Sync>;

/// The Jam this bside is in, as host or as a member.
pub struct JamManager {
    find_cover: Option<FindPicture>,
    find_face: Option<FindPicture>,
    party: Arc<PartyManager>,
    player: Arc<dyn ListenAlongPlayerAdapter>,
    player_hub: StdMutex<Option<Arc<PlayerHub>>>,
    joined: Mutex<Option<Joined>>,
    /// The same as in `joined`, for those who cannot wait.
    membership: StdMutex<Option<Arc<Membership>>>,
    spotify: Arc<SpotifyJam>,
    preferred_protocol: StdMutex<JamProtocol>,
    ended: StdMutex<Option<JamEnd>>,
    changes: watch::Sender<u64>,
}

impl JamManager {
    pub fn new(party: Arc<PartyManager>, player: Arc<dyn ListenAlongPlayerAdapter>) -> Self {
        Self {
            find_cover: None,
            find_face: None,
            party,
            player,
            player_hub: StdMutex::default(),
            joined: Mutex::default(),
            membership: StdMutex::default(),
            spotify: Arc::default(),
            preferred_protocol: StdMutex::new(JamProtocol::Bside),
            ended: StdMutex::default(),
            changes: watch::Sender::new(0),
        }
    }

    /// Attaches the live [`PlayerHub`] used for native Spotify Jam (`social-connect/v2`).
    pub fn attach_player_hub(&self, hub: Arc<PlayerHub>) {
        hub.attach_spotify_jam(self.spotify.clone());
        let guard = self.player_hub.lock();
        *guard.unwrap_or_else(|broken| broken.into_inner()) = Some(hub);
    }

    fn player_hub(&self) -> Option<Arc<PlayerHub>> {
        let guard = self.player_hub.lock();
        guard.unwrap_or_else(|broken| broken.into_inner()).clone()
    }

    pub fn preferred_protocol(&self) -> JamProtocol {
        *self
            .preferred_protocol
            .lock()
            .unwrap_or_else(|broken| broken.into_inner())
    }

    pub fn set_preferred_protocol(&self, protocol: JamProtocol) {
        let changed = {
            let mut guard = self
                .preferred_protocol
                .lock()
                .unwrap_or_else(|broken| broken.into_inner());
            if *guard != protocol {
                *guard = protocol;
                true
            } else {
                false
            }
        };
        if changed {
            self.changed();
        }
    }

    /// Relays only pass on pictures from Spotify, and the demo has its own. Nobody else can go by
    /// names, because everyone chooses theirs.
    pub fn with_pictures(mut self, covers: FindPicture, faces: FindPicture) -> Self {
        self.find_cover = Some(covers);
        self.find_face = Some(faces);
        self
    }

    fn add_cover(&self, track: &mut JamTrack) {
        if let (None, Some(find)) = (&track.cover_url, &self.find_cover) {
            track.cover_url = find(&track.uri);
        }
    }

    fn add_face(&self, name: &str, image_url: &mut Option<String>) {
        if let (None, Some(find)) = (&image_url, &self.find_face) {
            *image_url = find(name);
        }
    }

    /// Changes with everything a member sees. What a host sees also changes with their party and
    /// their player.
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    pub fn party(&self) -> &Arc<PartyManager> {
        &self.party
    }

    fn changed(&self) {
        self.changes.send_modify(|count| *count += 1);
    }

    fn member(&self) -> Option<Arc<Membership>> {
        let guard = self.membership.lock();
        guard.unwrap_or_else(|broken| broken.into_inner()).clone()
    }

    fn set_member(&self, membership: Option<Arc<Membership>>) {
        let guard = self.membership.lock();
        *guard.unwrap_or_else(|broken| broken.into_inner()) = membership;
    }

    fn set_ended(&self, ended: Option<JamEnd>) {
        let guard = self.ended.lock();
        *guard.unwrap_or_else(|broken| broken.into_inner()) = ended;
    }

    pub fn is_member(&self) -> bool {
        self.member().is_some()
    }

    /// Being a member can also mean we stepped away to play something of our own.
    pub(crate) fn listening_together(&self) -> bool {
        self.member().map_or_else(
            || self.party.is_jam() || self.is_spotify_jam(),
            |member| !member.room().follower.is_apart(now_ms()),
        )
    }

    pub fn is_bside_jam(&self) -> bool {
        self.is_member() || self.party.is_jam()
    }

    pub fn is_spotify_jam(&self) -> bool {
        self.spotify.is_active()
    }

    pub fn is_on(&self) -> bool {
        self.is_bside_jam() || self.is_spotify_jam()
    }

    pub fn active_protocol(&self) -> Option<JamProtocol> {
        if self.is_bside_jam() {
            Some(JamProtocol::Bside)
        } else if self.is_spotify_jam() {
            Some(JamProtocol::Spotify)
        } else {
            None
        }
    }

    pub fn is_same_bside_member(&self, link: &RoomLink) -> bool {
        self.member()
            .is_some_and(|member| member.client.link() == link)
    }

    pub fn is_same_spotify_jam(&self, token_or_id: &str) -> bool {
        self.spotify.matches_token_or_id(token_or_id)
    }

    /// Applies a live `social-connect/v2` session update to native Spotify Jam state.
    pub fn apply_social_connect_update(&self, update: SocialConnectUpdate) {
        let effect = self
            .spotify
            .apply_session_update(update, self.is_bside_jam());
        self.finish_spotify_effect(effect);
    }

    fn finish_spotify_effect(&self, effect: SessionUpdateEffect) {
        match effect {
            SessionUpdateEffect::Unchanged => {}
            SessionUpdateEffect::Updated => {
                if let Some(hub) = self.player_hub() {
                    hub.refresh_player.notify_one();
                }
                self.set_ended(None);
                self.changed();
            }
            SessionUpdateEffect::Ended(end) => {
                if let Some(hub) = self.player_hub() {
                    hub.refresh_player.notify_one();
                }
                self.set_ended(Some(end));
                self.changed();
            }
        }
    }

    /// Polls `social-connect/v2/sessions/current` to adopt or reconcile an external Spotify Jam.
    pub async fn sync_current_spotify_session(&self) {
        if self.is_bside_jam() {
            return;
        }
        let Some(hub) = self.player_hub() else {
            return;
        };
        // Do not start a reconciliation midway through a join or leave.
        let membership = self.joined.lock().await;
        let session_generation = hub.subscribe_session();
        let Some(session) = hub.active_session().await else {
            return;
        };
        let revision = self.spotify.revision();
        let local_device_id = match self.spotify.active().and_then(|a| a.local_device_id) {
            Some(id) => Some(id),
            None => hub.local_device_id().await,
        };
        drop(membership);
        match social_connect::get_current_session(&session, local_device_id.as_deref()).await {
            Ok(fetched) => {
                let _joined = self.joined.lock().await;
                if session_generation.has_changed().unwrap_or(true) {
                    return;
                }
                let effect =
                    self.spotify
                        .apply_fetched_session(fetched, self.is_bside_jam(), revision);
                self.finish_spotify_effect(effect);
            }
            Err(err) => {
                log::debug!("Could not check current Spotify Jam session: {err}");
            }
        }
    }

    // --- Coming and going ---

    pub async fn start(
        &self,
        host_name: Option<String>,
        host_image_url: Option<String>,
    ) -> Result<(), PartyError> {
        let joined = self.joined.lock().await;
        if joined.is_some() || self.is_spotify_jam() || self.party.is_jam() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "You are in a Jam already. Leave it first.",
            ));
        }
        self.party.start_jam(host_name, host_image_url).await?;
        self.set_ended(None);
        self.changed();
        Ok(())
    }

    /// Starts a native Spotify Jam on the active Connect device (auto-activating Soloist if
    /// available and no device is currently active).
    pub async fn start_spotify(
        &self,
        fallback_soloist: Option<&Arc<SoloistManager>>,
    ) -> Result<(), PartyError> {
        let _joined = self.joined.lock().await;
        if self.is_on() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "You are in a Jam already. Leave it first.",
            ));
        }
        if self.party.host_state().await.active && !self.party.is_jam() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "A party is on. End it before you start a Jam.",
            ));
        }
        let hub = self.player_hub().ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::Unauthenticated,
                "Connect your Spotify account to start a Spotify Jam.",
            )
        })?;
        let session = hub.active_session().await.ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::Unauthenticated,
                "Connect your Spotify account to start a Spotify Jam.",
            )
        })?;
        let device_id = hub
            .ensure_active_device_id(fallback_soloist)
            .await
            .map_err(PartyError::from_player_error)?;
        let sc_session = social_connect::start_session(&session, &device_id)
            .await
            .map_err(service_error_to_party_error)?;
        self.spotify.set_active(sc_session, true, Some(device_id));
        self.finish_spotify_effect(SessionUpdateEffect::Updated);
        Ok(())
    }

    /// Looks who is in the Jam behind a link and what plays there. Only its relay notices.
    pub async fn look(&self, link: RoomLink) -> JamLook {
        let Ok(client) = RoomClient::new(link) else {
            return JamLook::default();
        };
        let mut look = client.look().await;
        look.protocol = JamProtocol::Bside;
        look.track
            .iter_mut()
            .for_each(|track| self.add_cover(track));
        for JamFace {
            name, image_url, ..
        } in &mut look.people
        {
            self.add_face(name, image_url);
        }
        look
    }

    /// Previews a native Spotify Jam behind a Spotify invite link or URI.
    pub async fn look_spotify(&self, link: &str) -> Result<JamLook, PartyError> {
        let hub = self.player_hub().ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::Unauthenticated,
                "Connect your Spotify account to preview Spotify Jams.",
            )
        })?;
        let session = hub.active_session().await.ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::Unauthenticated,
                "Connect your Spotify account to preview Spotify Jams.",
            )
        })?;
        let token = match social_connect::resolve_spotify_jam_token(link).await {
            Ok(token) => token,
            Err(ServiceError::NotFound) => {
                return Ok(JamLook {
                    status: LookStatus::Over,
                    protocol: JamProtocol::Spotify,
                    ..Default::default()
                });
            }
            Err(_) => {
                return Ok(JamLook {
                    status: LookStatus::Unknown,
                    protocol: JamProtocol::Spotify,
                    ..Default::default()
                });
            }
        };
        match social_connect::get_session_info(&session, &token).await {
            Ok(info) => Ok(map_session_to_jam_look(&info)),
            Err(ServiceError::NotFound) => Ok(JamLook {
                status: LookStatus::Over,
                protocol: JamProtocol::Spotify,
                ..Default::default()
            }),
            Err(_) => Ok(JamLook {
                status: LookStatus::Unknown,
                protocol: JamProtocol::Spotify,
                ..Default::default()
            }),
        }
    }

    /// Joins the Jam behind a link. From then on, our Spotify plays what the room hears.
    pub async fn join(
        self: &Arc<Self>,
        link: RoomLink,
        name: &str,
        image_url: Option<String>,
    ) -> Result<(), PartyError> {
        let mut joined = self.joined.lock().await;
        if self.party.is_jam() || self.is_spotify_jam() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "You are in a Jam already. Leave it before you join another one.",
            ));
        }
        if let Some(joined) = joined.as_ref()
            && *joined.membership.client.link() == link
        {
            return Ok(());
        }
        let name = sanitize_guest_name(name).unwrap_or_else(|| "Friend".to_string());
        let client = RoomClient::new(link)?;
        let you = client.join(&name, image_url.as_deref()).await?;
        if you.person.is_none() {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "This link is for a party, not for a Jam. Open it in a browser to add songs.",
            ));
        }
        if let Some(before) = joined.take() {
            self.part_from(before);
        }
        let mut room = Room {
            follower: Follower::default(),
            app_queue: None,
            to_share: Vec::new(),
            now: None,
            offset_ms: None,
            you,
            connection: JamConnection::Connecting,
            message: None,
        };
        room.observe(&self.party.player_snapshot().await);
        let membership = Arc::new(Membership {
            client,
            name,
            image_url,
            room: StdMutex::new(room),
            news: Notify::new(),
            pass_on: Notify::new(),
            report: Notify::new(),
        });
        self.set_member(Some(Arc::clone(&membership)));
        self.set_ended(None);
        let manager = Arc::clone(self);
        let member = Arc::clone(&membership);
        let task = tokio::spawn(async move {
            let end = tokio::select! {
                end = manager.stay(&member) => end,
                () = manager.play_along(&member) => return,
                () = manager.pass_on(&member) => return,
                () = report(&member) => return,
            };
            manager.set_ended(Some(end));
            manager.set_member(None);
            // Not through `leave`, which would stop this very task.
            let mut joined = manager.joined.lock().await;
            if joined.as_ref().is_some_and(|j| Arc::ptr_eq(&j.membership, &member)) {
                *joined = None;
            }
            manager.changed();
        });
        *joined = Some(Joined { membership, task });
        self.changed();
        Ok(())
    }

    /// Joins a native Spotify Jam using a resolved `join_session_token`.
    pub async fn join_spotify(
        &self,
        token: &str,
        shared_speaker: bool,
        fallback_soloist: Option<&Arc<SoloistManager>>,
    ) -> Result<(), PartyError> {
        let _joined = self.joined.lock().await;
        if self.spotify.matches_token_or_id(token) {
            return Ok(());
        }
        if self.is_on() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "You are in a Jam already. Leave it before you join another one.",
            ));
        }
        if self.party.host_state().await.active && !self.party.is_jam() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "A party is on. End it before you join a Jam.",
            ));
        }
        let hub = self.player_hub().ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::Unauthenticated,
                "Connect your Spotify account to join a Spotify Jam.",
            )
        })?;
        let session = hub.active_session().await.ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::Unauthenticated,
                "Connect your Spotify account to join a Spotify Jam.",
            )
        })?;
        let device_id = if shared_speaker {
            // The observer is already registered. A controller needs no local output.
            session.device_id().to_owned()
        } else {
            hub.ensure_active_device_id(fallback_soloist)
                .await
                .map_err(PartyError::from_player_error)?
        };
        let mut sc_session =
            social_connect::join_session(&session, token, &device_id, !shared_speaker)
                .await
                .map_err(service_error_to_party_error)?;
        sc_session.is_listening = Some(!shared_speaker);
        self.spotify.set_active(sc_session, true, Some(device_id));
        self.finish_spotify_effect(SessionUpdateEffect::Updated);
        Ok(())
    }

    /// Leaves the Jam, or ends it for everyone if it is ours. An error means that we are still in
    /// it, because Spotify did not let us go.
    pub async fn leave(&self) -> Result<(), PartyError> {
        let mut membership = self.joined.lock().await;
        if let Some(active) = self.spotify.take()
            && let Some(hub) = self.player_hub()
            && let Some(session) = hub.active_session().await
        {
            // Also if whoever asked is gone before Spotify answers.
            hub.refresh_player.notify_one();
            let device_id = match &active.local_device_id {
                Some(id) => Some(id.clone()),
                None => hub.local_device_id().await,
            };
            let SocialConnectSession { session_id, is_session_owner, .. } = active.session.clone();
            // In a task of its own, which goes on then as well. Or the Jam would be over here, but
            // not for Spotify.
            let goodbye = tokio::spawn(async move {
                let device_id = device_id.as_deref();
                if is_session_owner {
                    social_connect::end_session(&session, &session_id, device_id).await
                } else {
                    social_connect::leave_session(&session, &session_id, device_id).await
                }
            });
            let said = goodbye.await.unwrap_or_else(|err| Err(ServiceError::NoAnswer(err.to_string())));
            hub.refresh_player.notify_one();
            if let Err(err) = said {
                log::warn!("Could not leave or end the Spotify Jam: {err}");
                self.spotify.put_back(active);
                self.changed();
                return Err(service_error_to_party_error(err));
            }
        }
        if let Some(joined) = membership.take() {
            self.part_from(joined);
        }
        let theirs = self.party.songs_of_guests().await;
        self.party.stop_jam().await;
        if !theirs.is_empty() {
            let player = self.party.player_snapshot().await;
            self.spotify.leave_songs(theirs, &player);
        }
        self.set_ended(None);
        self.changed();
        Ok(())
    }

    fn part_from(&self, joined: Joined) {
        joined.task.abort();
        self.set_member(None);
        tokio::spawn(async move {
            // If this gets lost, the host notices after a minute that we are silent.
            let goodbye = joined.membership.client.act(JamAct::Leave);
            let _ = tokio::time::timeout(GOODBYE_TIMEOUT, goodbye).await;
        });
    }

    // --- In the room ---

    /// What our own Spotify says, but not what we only assume after a command.
    pub fn on_player_update(&self, snapshot: &PlayerSnapshot) {
        if let Some(member) = self.member() {
            member.observe(snapshot);
        }
    }

    /// Follows the room again after stepping out.
    pub async fn rejoin(&self) -> Result<(), PartyError> {
        if let Some(active) = self.spotify.active() {
            if let Some(hub) = self.player_hub().filter(|_| active.is_own_listener()) {
                hub.resume(None).await.map_err(PartyError::from_player_error)?;
                self.changed();
            }
            return Ok(());
        }
        let member = self.member().ok_or_else(no_jam)?;
        member.come_back();
        self.changed();
        Ok(())
    }

    pub async fn act(&self, act: JamAct) -> Result<(), PartyError> {
        if let Some(member) = self.member() {
            let you = member.client.act(act).await;
            self.heard_about_us(&member, you.map_err(from_the_room)?);
            return Ok(());
        }
        if let Some(active) = self.spotify.active() {
            return self.spotify_act(&active, act).await;
        }
        let code = self.party.jam_code().await.ok_or_else(no_jam)?;
        self.party.jam_act(&code, By::Host, act).await
    }

    pub async fn queue(
        &self,
        track_uri: &str,
        hint: GuestTrackMetadataHint,
        play_now: bool,
    ) -> Result<(), PartyError> {
        if let Some(member) = self.member() {
            let you = member.client.queue(track_uri, hint, play_now).await;
            self.heard_about_us(&member, you.map_err(from_the_room)?);
            return Ok(());
        }
        if let Some(active) = self.spotify.active() {
            return self.spotify_queue(&active, track_uri, play_now).await;
        }
        let code = self.party.jam_code().await.ok_or_else(no_jam)?;
        self.party
            .jam_queue_track(&code, By::Host, track_uri, hint, play_now)
            .await
            .map(|_| ())
    }

    pub async fn queue_all(&self, uri: &str) -> Result<(usize, usize), PartyError> {
        if let Some(member) = self.member() {
            let (you, added, total) = member
                .client
                .queue_all(uri)
                .await
                .map_err(from_the_room)?;
            self.heard_about_us(&member, you);
            return Ok((added, total));
        }
        let code = self.party.jam_code().await.ok_or_else(no_jam)?;
        self.party.jam_queue_all(&code, By::Host, uri).await
    }

    /// Looks for songs with our own Spotify, so the relay does not learn what we look for.
    pub async fn search(&self, query: &str) -> Result<Vec<SearchTrackItem>, PartyError> {
        self.party.search_tracks(query, MAX_SEARCH_RESULTS).await
    }

    pub async fn set_everyone_controls(&self, everyone: bool) -> Result<(), PartyError> {
        if let Some(active) = self.spotify.active() {
            if !active.session.is_session_owner {
                return Err(PartyError::new(
                    PartyErrorCode::NotAllowed,
                    "Only the host can change Jam controls.",
                ));
            }
            let hub = self.player_hub().ok_or_else(|| {
                PartyError::new(
                    PartyErrorCode::Unauthenticated,
                    "Connect your Spotify account to update Jam settings.",
                )
            })?;
            let session = hub.active_session().await.ok_or_else(|| {
                PartyError::new(
                    PartyErrorCode::Unauthenticated,
                    "Connect your Spotify account to update Jam settings.",
                )
            })?;
            social_connect::set_queue_only_mode(&session, !everyone)
                .await
                .map_err(service_error_to_party_error)?;
            self.spotify
                .set_queue_only_optimistic(&active.session.session_id, !everyone);
            self.changed();
            return Ok(());
        }
        self.party.set_everyone_controls(everyone).await
    }

    pub async fn remove(&self, guest_id: &str) -> Result<(), PartyError> {
        if let Some(active) = self.spotify.active() {
            if !active.session.is_session_owner {
                return Err(PartyError::new(
                    PartyErrorCode::NotAllowed,
                    "Only the host can remove people from the Jam.",
                ));
            }
            let hub = self.player_hub().ok_or_else(|| {
                PartyError::new(
                    PartyErrorCode::Unauthenticated,
                    "Connect your Spotify account to manage Jam participants.",
                )
            })?;
            let session = hub.active_session().await.ok_or_else(|| {
                PartyError::new(
                    PartyErrorCode::Unauthenticated,
                    "Connect your Spotify account to manage Jam participants.",
                )
            })?;
            let dev_id = active.local_device_id.or(hub.local_device_id().await);
            social_connect::kick_member(
                &session,
                &active.session.session_id,
                guest_id,
                dev_id.as_deref(),
            )
            .await
            .map_err(service_error_to_party_error)?;
            if self
                .spotify
                .remove_member_optimistic(&active.session.session_id, guest_id)
            {
                self.changed();
            }
            return Ok(());
        }
        match self.party.is_jam() {
            true => self.party.block_guest(guest_id).await.map(|_| ()),
            false => Err(no_jam()),
        }
    }

    async fn spotify_queue(
        &self,
        active: &ActiveSpotifyJam,
        track_uri: &str,
        play_now: bool,
    ) -> Result<(), PartyError> {
        let uri = track_uri.trim();
        if uri.is_empty() {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "track_uri must not be empty",
            ));
        }
        let hub = self.player_hub().ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::Unauthenticated,
                "Connect your Spotify account to queue songs.",
            )
        })?;
        let target = hub.queue_target().await;
        let res = if play_now {
            if !active.can_control() {
                return Err(PartyError::new(
                    PartyErrorCode::NotAllowed,
                    "Only the host can change what is playing right now.",
                ));
            }
            hub.play_now(uri).await.map(|_| ())
        } else {
            hub.add_to_queue(uri, None).await.map(|_| ())
        };
        match res {
            Ok(()) => Ok(()),
            Err(err)
                if !play_now
                    && !active.session.is_session_owner
                    && matches!(
                        err.code,
                        PlayerErrorCode::NoActiveDevice | PlayerErrorCode::Refused
                    ) =>
            {
                let session = hub
                    .active_session()
                    .await
                    .ok_or_else(|| PartyError::from_player_error(err))?;
                if target != hub.queue_target().await
                    || !self.spotify.active().is_some_and(|now| {
                        now.session.session_id == active.session.session_id
                            && now.shared_speaker() == active.shared_speaker()
                    })
                {
                    return Err(PartyError::new(
                        PartyErrorCode::CommandFailed,
                        "The Jam changed. Try again.",
                    ));
                }
                let cmd = crate::spotify::player::build_add_to_queue_command_json(uri, now_ms());
                social_connect::send_session_command(
                    &session,
                    &active.session.session_id,
                    session.device_id(),
                    cmd,
                )
                .await
                .map_err(service_error_to_party_error)
            }
            Err(err) => Err(PartyError::from_player_error(err)),
        }
    }

    async fn spotify_act(&self, active: &ActiveSpotifyJam, act: JamAct) -> Result<(), PartyError> {
        let hub = self.player_hub().ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::Unauthenticated,
                "Connect your Spotify account to control playback.",
            )
        })?;
        if !active.can_control() && !matches!(act, JamAct::Listening(_) | JamAct::Leave) {
            return Err(PartyError::new(
                PartyErrorCode::NotAllowed,
                "Only the host can control playback in this Jam.",
            ));
        }
        match act {
            JamAct::Pause => hub.pause(None).await.map(|_| ()),
            JamAct::Resume => hub.resume(None).await.map(|_| ()),
            JamAct::Next => hub.next(None).await.map(|_| ()),
            JamAct::Previous => hub.previous(None).await.map(|_| ()),
            JamAct::Seek(pos) => hub.seek(pos, None).await.map(|_| ()),
            JamAct::Shuffle { enabled, smart } => hub
                .set_shuffle(ShuffleMode::new(enabled, smart), None)
                .await
                .map(|_| ()),
            JamAct::Repeat(mode) => hub.set_repeat(mode, None).await.map(|_| ()),
            JamAct::PlayQueueItem(target) => hub
                .play(PlayRequest {
                    queue_item: Some(target),
                    ..Default::default()
                })
                .await
                .map(|_| ()),
            JamAct::PlayContext {
                context_uri,
                skip_to_uri,
                skip_to_index,
                position_ms,
            } => hub
                .play(PlayRequest {
                    context_uri: Some(context_uri),
                    skip_to_uri,
                    skip_to_index,
                    position_ms,
                    initially_paused: Some(false),
                    ..Default::default()
                })
                .await
                .map(|_| ()),
            JamAct::MoveItem(mv) => hub.move_queue_item(mv).await.map(|_| ()),
            JamAct::Move { .. } => {
                return Err(PartyError::new(
                    PartyErrorCode::InvalidInput,
                    "Provide from_index and to_index with track_uri.",
                ));
            }
            JamAct::Remove {
                queue_id,
                track_uri,
                ..
            } => {
                let uri = track_uri
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let qid = queue_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let (resolved_qid, resolved_uri) = match (qid, uri) {
                    (Some(q), Some(u)) => (q.to_string(), u.to_string()),
                    (None, Some(u)) => {
                        let snap = hub.snapshot().await;
                        let found = snap
                            .queued()
                            .find(|item| item.uri == u)
                            .and_then(|item| item.queue_id.clone());
                        match found {
                            Some(q) => (q, u.to_string()),
                            None => {
                                return Err(PartyError::new(
                                    PartyErrorCode::InvalidInput,
                                    "Could not find that queued track.",
                                ));
                            }
                        }
                    }
                    _ => {
                        return Err(PartyError::new(
                            PartyErrorCode::InvalidInput,
                            "queue_id and track_uri are required to remove a song.",
                        ));
                    }
                };
                hub.remove_from_queue(&resolved_qid, &resolved_uri)
                    .await
                    .map(|_| ())
            }
            JamAct::ClearQueue => hub.clear_queue().await.map(|_| ()),
            JamAct::QueueAll { .. } => {
                return Err(PartyError::new(
                    PartyErrorCode::InvalidInput,
                    "Use /api/player/queue/all to queue an album or playlist.",
                ));
            }
            JamAct::Listening(_) | JamAct::Leave => return Ok(()),
        }
        .map_err(PartyError::from_player_error)
    }

    /// Takes over a command for our own player, if it means the whole room now. `Err` says why
    /// it cannot be done in a Jam.
    pub async fn take_command(
        &self,
        name: &str,
        body: &Value,
    ) -> Option<Result<Effect, PartyError>> {
        let member = self.member();
        let is_member = member.is_some();
        if !is_member && !self.party.is_jam() {
            if let Some(active) = self.spotify.active()
                && !active.session.is_session_owner
            {
                // Without this right a timer could not pause the host's speaker in the end.
                // Better to say so now than to let it run out without any effect.
                let is_own = !active.shared_speaker()
                    && match name {
                        "sleep-timer" => true,
                        // Without a device of one's own this would go to the whole room.
                        "pause" | "resume" | "toggle" => {
                            let player = self.player_hub()?.snapshot().await;
                            player.active_device_id.is_some()
                        }
                        _ => false,
                    };
                if !active.can_control()
                    && !is_own
                    && !matches!(name, "queue" | "queue/all" | "volume" | "transfer")
                {
                    return Some(Err(PartyError::new(
                        PartyErrorCode::NotAllowed,
                        "Only the host can control playback in this Jam.",
                    )));
                }
                if active.shared_speaker() && name == "transfer" {
                    return Some(Err(PartyError::new(
                        PartyErrorCode::NotAllowed,
                        "Leave the shared speaker before switching playback devices.",
                    )));
                }
                let hub = self.player_hub()?;
                let snap = hub.snapshot().await;
                if snap.active_device_id.is_none() {
                    let effective_name = match name {
                        "toggle" if active.shared_speaker() => {
                            return Some(Err(PartyError::new(
                                PartyErrorCode::NoActiveDevice,
                                "Waiting for the host’s speaker to report playback.",
                            )));
                        }
                        "toggle" if snap.is_playing && !snap.is_paused => "pause",
                        "toggle" => "resume",
                        other => other,
                    };
                    if let Some(cmd) = build_session_command(effective_name, body, now_ms()) {
                        let Some(session) = hub.active_session().await else {
                            return Some(Err(PartyError::new(
                                PartyErrorCode::Unauthenticated,
                                "Connect your Spotify account to control playback.",
                            )));
                        };
                        let res = social_connect::send_session_command(
                            &session,
                            &active.session.session_id,
                            session.device_id(),
                            cmd,
                        )
                        .await
                        .map(|()| Effect::Other)
                        .map_err(service_error_to_party_error);
                        return Some(res);
                    }
                }
            }
            return None;
        }
        let has_queue_item = body["queue_item"].is_object();
        let has_context = body["context_uri"]
            .as_str()
            .is_some_and(|uri| !uri.trim().is_empty());
        let track_uri = body["track_uri"]
            .as_str()
            .map(str::trim)
            .filter(|uri| !uri.is_empty());
        let name = match name {
            "toggle" if self.is_heard().await => "pause",
            "toggle" => "resume",
            "play" if !has_queue_item && !has_context && track_uri.is_none() => "resume",
            name => name,
        };
        if let Some(member) = member {
            let (is_apart, is_on_a_break) = {
                let room = member.room();
                let follower = &room.follower;
                (follower.is_apart(now_ms()), follower.is_on_a_break())
            };
            match name {
                "pause" => return self.pause_as_member(&member).await,
                // After a break, play leads back to the others.
                "resume" if is_on_a_break || !is_apart => {
                    return Some(self.resume_as_member(&member).await);
                }
                // Whoever uses the controls of everyone wants to hear what they do.
                "next" | "previous" | "seek" | "play"
                    if is_on_a_break && member.may_control() =>
                {
                    member.come_back();
                }
                // Queue & room-control actions while on a break still go to the Jam instead of
                // falling through to the guest's local player.
                "queue"
                | "queue/all"
                | "queue/move"
                | "queue/remove"
                | "queue/clear"
                | "shuffle"
                | "repeat"
                | "play"
                | "next"
                | "previous"
                | "seek"
                    if is_on_a_break => {}
                // Whoever left (not just paused on a break) has a player of their own.
                _ if is_apart => return None,
                _ => {}
            }
        }
        let has_explicit_device = body["device_id"]
            .as_str()
            .is_some_and(|id| !id.trim().is_empty());
        let has_order = body["order"].as_array().is_some_and(|a| !a.is_empty());
        let act = match name {
            "pause" => JamAct::Pause,
            "resume" => JamAct::Resume,
            "next" => JamAct::Next,
            "previous" => JamAct::Previous,
            "seek" => JamAct::Seek(body["position_ms"].as_i64().unwrap_or(0)),
            "queue" => {
                let hint = GuestTrackMetadataHint::default();
                let queued = self.queue(track_uri.unwrap_or_default(), hint, false);
                return Some(queued.await.map(|()| Effect::Other));
            }
            "queue/all" => {
                let uri = body["uri"].as_str().unwrap_or_default();
                let queued = self.queue_all(uri).await;
                return Some(queued.map(|(added, total)| Effect::QueuedAll { added, total }));
            }
            "queue/clear" => JamAct::ClearQueue,
            "queue/remove" => JamAct::Remove {
                id: body["id"].as_u64(),
                queue_id: body["queue_id"].as_str().map(str::to_string),
                track_uri: track_uri.map(str::to_string),
            },
            "queue/move" => match parse_move_command(body) {
                Ok(act) => act,
                Err(err) => return Some(Err(err)),
            },
            "shuffle" => {
                if !is_member && has_explicit_device {
                    return None;
                }
                JamAct::Shuffle {
                    enabled: body["enabled"].as_bool().unwrap_or(false),
                    smart: body["smart"].as_bool().unwrap_or(false),
                }
            }
            "repeat" => {
                if !is_member && has_explicit_device {
                    return None;
                }
                let Ok(mode) = serde_json::from_value::<RepeatMode>(body["mode"].clone()) else {
                    return Some(Err(PartyError::new(
                        PartyErrorCode::InvalidInput,
                        "Invalid repeat mode",
                    )));
                };
                JamAct::Repeat(mode)
            }
            "play" => {
                // Let the host's own player handle Smart Order or explicit device targeting.
                if !is_member && (has_order || has_explicit_device) {
                    return None;
                }
                if has_queue_item {
                    let Ok(target) =
                        serde_json::from_value::<QueueTarget>(body["queue_item"].clone())
                    else {
                        return Some(Err(PartyError::new(
                            PartyErrorCode::InvalidInput,
                            "Invalid queue_item target",
                        )));
                    };
                    JamAct::PlayQueueItem(target)
                } else if has_context {
                    let context_uri = body["context_uri"]
                        .as_str()
                        .unwrap_or_default()
                        .trim()
                        .to_string();
                    let skip_to_uri = body["skip_to_uri"]
                        .as_str()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    let skip_to_index = body["skip_to_index"]
                        .as_u64()
                        .and_then(|i| u32::try_from(i).ok());
                    let position_ms = body["position_ms"].as_i64();
                    JamAct::PlayContext {
                        context_uri,
                        skip_to_uri,
                        skip_to_index,
                        position_ms,
                    }
                } else if let Some(uri) = track_uri {
                    let hint = GuestTrackMetadataHint::default();
                    let queued = self.queue(uri, hint, true).await;
                    return Some(queued.map(|()| Effect::Other));
                } else {
                    JamAct::Resume
                }
            }
            // Volume, speakers, and Smart Order are everyone's own.
            _ => return None,
        };
        let effect = match act {
            JamAct::Pause => Effect::Silence,
            JamAct::Resume => Effect::Music,
            _ => Effect::Other,
        };
        Some(self.act(act).await.map(|()| effect))
    }

    /// Stops the music for everyone, or only here if it is not theirs or nobody hears us.
    async fn pause_as_member(&self, member: &Membership) -> Option<Result<Effect, PartyError>> {
        let is_for_everyone = {
            let room = member.room();
            room.connection == JamConnection::Online && !room.follower.is_apart(now_ms())
        };
        if !is_for_everyone || !member.may_control() {
            return None;
        }
        let pause = member.client.act(JamAct::Pause);
        match tokio::time::timeout(PAUSE_TIMEOUT, pause).await {
            Ok(Ok(you)) => {
                self.heard_about_us(member, you);
                Some(Ok(Effect::Silence))
            }
            // Then at least it is quiet here.
            _ => None,
        }
    }

    /// Hears the room again, and makes it go on if it is paused.
    async fn resume_as_member(&self, member: &Membership) -> Result<Effect, PartyError> {
        member.come_back();
        self.changed();
        if !member.room_plays() {
            let you = member.client.act(JamAct::Resume).await;
            self.heard_about_us(member, you.map_err(from_the_room)?);
        }
        Ok(Effect::Music)
    }

    /// Whether there is music here that goes on.
    async fn is_heard(&self) -> bool {
        let own = self.party.player_snapshot().await;
        // Our Spotify takes a moment to stop after the room did.
        let goes_on = self
            .member()
            .is_none_or(|member| member.room_plays() || member.room().follower.is_apart(now_ms()));
        own.is_playing && !own.is_paused && goes_on
    }

    fn heard_about_us(&self, member: &Membership, you: Option<JamAnswer>) {
        if let Some(you) = you {
            member.room().you = you;
            self.changed();
        }
    }

    // --- What a member's bside does all the time ---

    /// Stays connected until the Jam is over.
    async fn stay(&self, member: &Membership) -> JamEnd {
        let clock = member.client.clock();
        let mut offsets = clock.offsets();
        let mut jumps = clock.jumps();
        let mut failures: u32 = 0;
        // Without the time of the relay, nobody knows where in the song the room is.
        let _ = tokio::time::timeout(CLOCK_TIMEOUT, offsets.changed()).await;
        member.room().offset_ms = clock.offset_ms();
        loop {
            let trouble = match member.client.watch().await {
                Err(trouble) => trouble,
                Ok(mut events) => {
                    let connected_at = Instant::now();
                    let trouble = loop {
                        tokio::select! {
                            event = events.next() => match event {
                                None => break Trouble::Later("The connection was lost.".into(), None),
                                Some(RoomEvent::Over) => break Trouble::Over,
                                Some(event) => {
                                    if let Some(end) = self.heard(member, event) {
                                        return end;
                                    }
                                }
                            },
                            Ok(()) = offsets.changed() => {
                                let mut room = member.room();
                                room.offset_ms = clock.offset_ms();
                                room.aim();
                                drop(room);
                                member.news.notify_one();
                            }
                            // The connection does not survive that, but nobody tells us.
                            Ok(()) = jumps.changed() => {
                                break Trouble::Later("The connection was lost.".into(), None);
                            }
                        }
                    };
                    if connected_at.elapsed() > MAX_BACKOFF {
                        failures = 0;
                    }
                    trouble
                }
            };
            let trouble = match trouble {
                Trouble::NotJoined => match member.join_again().await {
                    Ok(you) => {
                        self.heard_about_us(member, Some(you));
                        failures += 1;
                        if failures < 5 {
                            continue;
                        }
                        Trouble::Later("The relay does not let us in.".into(), None)
                    }
                    Err(err) => Trouble::from(err),
                },
                trouble => trouble,
            };
            match trouble {
                Trouble::Over => return JamEnd::Over,
                Trouble::Removed => return JamEnd::Removed,
                Trouble::NotJoined => {}
                Trouble::Later(message, wait) => {
                    {
                        let mut room = member.room();
                        room.connection = JamConnection::Reconnecting;
                        room.message = Some(message);
                    }
                    self.changed();
                    let backoff = Duration::from_millis(500) * 2u32.pow(failures.min(6));
                    failures += 1;
                    tokio::time::sleep(wait.unwrap_or(backoff.min(MAX_BACKOFF))).await;
                }
            }
        }
    }

    fn heard(&self, member: &Membership, event: RoomEvent) -> Option<JamEnd> {
        let mut room = member.room();
        match event {
            RoomEvent::Room(now) if !now.is_jam => return Some(JamEnd::Over),
            RoomEvent::Room(now) => {
                room.connection = JamConnection::Online;
                room.message = None;
                room.now = Some(*now);
                room.aim();
            }
            RoomEvent::You(you) if you.is_removed => return Some(JamEnd::Removed),
            RoomEvent::You(you) => room.you = you,
            RoomEvent::HostAway => {
                room.connection = JamConnection::HostAway;
                room.message = None;
            }
            RoomEvent::Over => return Some(JamEnd::Over),
        }
        drop(room);
        member.news.notify_one();
        self.changed();
        None
    }

    /// Lets our own Spotify do what the room does.
    async fn play_along(&self, member: &Membership) {
        let mut shown: Option<(Sync, Option<i64>)> = None;
        loop {
            let (next, (sync, drift_ms)) = {
                let mut room = member.room();
                let now = now_ms();
                let next = room.follower.next(now);
                (next, room.follower.status(now))
            };
            member.pass_on.notify_one();
            let is_same = shown.is_some_and(|(shown, _)| shown == sync);
            if !is_same {
                member.report.notify_one();
            }
            let shown_ms = shown.and_then(|(_, drift_ms)| drift_ms);
            let has_moved = match (shown_ms, drift_ms) {
                (Some(shown), Some(now)) => (shown - now).abs() >= DRIFT_STEP_MS,
                (shown, now) => shown.is_some() != now.is_some(),
            };
            if !is_same || has_moved {
                shown = Some((sync, drift_ms));
                self.changed();
            }
            match next {
                Next::Do(command) => {
                    let done = tokio::time::timeout(COMMAND_TIMEOUT, self.command(command)).await;
                    let done = done.unwrap_or(Err(Failed::Other));
                    member.room().follower.done(done, now_ms());
                }
                Next::At(at_ms) => {
                    let wait = Duration::from_millis((at_ms - now_ms()).max(1) as u64);
                    tokio::select! {
                        () = tokio::time::sleep(wait) => {}
                        () = member.news.notified() => {}
                    }
                }
            }
        }
    }

    /// Tells the room what we did in our own Spotify, as far as it is for everyone.
    async fn pass_on(&self, member: &Membership) {
        loop {
            let (wish, songs) = {
                let mut room = member.room();
                // A song can wait for the host to come back. Nobody wants to skip that late.
                let songs = match room.connection {
                    JamConnection::Online => std::mem::take(&mut room.to_share),
                    _ => Vec::new(),
                };
                (room.follower.take_wish(), songs)
            };
            if wish.is_none() && songs.is_empty() {
                member.pass_on.notified().await;
                continue;
            }
            if let Some(wish) = wish {
                let act = async {
                    let act = match wish {
                        Wish::Resume => JamAct::Resume,
                        Wish::Next => JamAct::Next,
                        Wish::Seek(position_ms) => JamAct::Seek(position_ms),
                        Wish::Play(song) => {
                            let hint = GuestTrackMetadataHint {
                                name: Some(song.name),
                                duration_ms: Some(song.duration_ms).filter(|ms| *ms > 0),
                                ..Default::default()
                            };
                            return member.client.queue(&song.uri, hint, true).await;
                        }
                    };
                    member.client.act(act).await
                };
                match tokio::time::timeout(WISH_TIMEOUT, act).await {
                    Ok(Ok(you)) => self.heard_about_us(member, you),
                    _ => {
                        member.room().follower.refused();
                        member.news.notify_one();
                    }
                }
            }
            for song in songs {
                let hint = GuestTrackMetadataHint {
                    name: Some(song.name),
                    artist_name: Some(song.artist_name),
                    album_name: song.album_name,
                    cover_url: song.cover_url,
                    duration_ms: song.duration_ms,
                };
                // Most likely it is in the queue already.
                if let Ok(you) = member.client.queue(&song.uri, hint, false).await {
                    self.heard_about_us(member, you);
                }
            }
        }
    }

    async fn command(&self, command: Command) -> Result<(), Failed> {
        let result = match command {
            Command::Play { uri, position_ms } => {
                let command = ListenAlongPlayCommand {
                    track_uri: uri,
                    context_uri: None,
                    position_ms,
                    device_id: None,
                };
                self.player.play(command).await
            }
            Command::Resume => self.player.resume(None).await,
            Command::Pause => self.player.pause(None).await,
            Command::Seek { position_ms } => self.player.seek(position_ms, None).await,
        };
        result.map(|_| ()).map_err(|err: ListenAlongError| match err.code {
            ListenAlongErrorCode::NoActiveDevice => Failed::NoDevice,
            ListenAlongErrorCode::InvalidInput => Failed::NoSuchSong,
            _ => Failed::Other,
        })
    }

    /// Does what is due until `shutdown`: for a Jam of ours the queue, for one of somebody else
    /// what our own Spotify says.
    pub async fn look_after(
        self: Arc<Self>,
        mut player: broadcast::Receiver<PlayerSnapshot>,
        mut confirmed: broadcast::Receiver<PlayerSnapshot>,
        mut shutdown: watch::Receiver<bool>,
    ) {
        let mut parties = self.party.subscribe_guest_updates();
        let queue = async {
            loop {
                let wait = self.party.run_jam().await.unwrap_or(Duration::MAX);
                tokio::select! {
                    _ = parties.recv() => {}
                    _ = player.recv() => {}
                    () = tokio::time::sleep(wait) => {}
                }
            }
        };
        let own_player = async {
            loop {
                match confirmed.recv().await {
                    Ok(snapshot) => self.on_player_update(&snapshot),
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => std::future::pending().await,
                }
            }
        };
        let spotify_watcher = async {
            let Some(hub) = self.player_hub() else {
                std::future::pending::<()>().await;
                return;
            };
            self.watch_spotify_jam(hub).await;
        };
        tokio::select! {
            _ = shutdown.wait_for(|is_over| *is_over) => {}
            () = queue => {}
            () = own_player => {}
            () = spotify_watcher => {}
        }
        // A Jam of ours is ended by the connection to the relay.
        if let Some(joined) = self.joined.lock().await.take() {
            self.part_from(joined);
        }
    }

    /// Watches `social-connect/v2` Dealer pushes, Spotify session reconnects, and `jam-list`
    /// contexts so external Spotify Jams are discovered and kept in sync automatically.
    async fn watch_spotify_jam(&self, hub: Arc<PlayerHub>) {
        // A slow REST request must not block Dealer pushes. Coalesce bursts of
        // invalidations and retry missed updates even when playback is paused.
        let refresh = Notify::new();
        let reconcile = async {
            loop {
                self.sync_current_spotify_session().await;
                tokio::select! {
                    _ = refresh.notified() => {}
                    // Spotify says when a Jam begins. In one, a lost push matters more.
                    _ = tokio::time::sleep(Duration::from_secs(
                        if self.is_spotify_jam() { 30 } else { 300 },
                    )) => {}
                }
            }
        };
        tokio::select! {
            _ = reconcile => {}
            _ = self.receive_spotify_events(&hub, &refresh) => {}
            () = self.keep_queue_tidy(&hub) => {}
        }
    }

    /// Without a player that is on, the songs of a Jam that is over wait until there is one.
    async fn keep_queue_tidy(&self, hub: &PlayerHub) {
        let mut news = hub.subscribe_confirmed();
        let mut changes = self.subscribe();
        loop {
            hub.tidy_up_after_jam().await;
            let due = async {
                match hub.tidy_up_due_in() {
                    Some(wait) => tokio::time::sleep(wait).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = due => {}
                Ok(()) = changes.changed() => {}
                heard = news.recv() => {
                    if matches!(heard, Err(broadcast::error::RecvError::Closed)) {
                        return std::future::pending().await;
                    }
                }
            }
        }
    }

    async fn receive_spotify_events(&self, hub: &PlayerHub, refresh: &Notify) {
        let mut social_rx = hub.subscribe_social_connect();
        let mut session_rx = hub.subscribe_session();
        let mut player_rx = hub.subscribe();
        let mut last_context_resync: Option<Instant> = None;

        loop {
            tokio::select! {
                event = social_rx.recv() => {
                    match event {
                        Ok(SocialConnectEvent::SessionUpdate(update)) => {
                            let _joined = self.joined.lock().await;
                            if update.session.as_ref().is_none_or(|s| s.session_id.is_empty()) {
                                // An unscoped event may belong to a Jam we just left.
                                refresh.notify_one();
                                continue;
                            }
                            use social_connect::SocialConnectReason::{
                                NewSession, SessionMemberPauseChanged, YouJoined,
                            };
                            let incomplete = matches!(
                                update.reason,
                                NewSession | YouJoined | SessionMemberPauseChanged
                            ) || update.session.as_ref().is_none_or(|s| s.queue_only_mode.is_none() || s.is_listening.is_none());
                            self.apply_social_connect_update(*update);
                            if incomplete {
                                refresh.notify_one();
                            }
                        }
                        Ok(SocialConnectEvent::Reconnected)
                        | Err(broadcast::error::RecvError::Lagged(_)) => {
                            refresh.notify_one();
                        }
                        Ok(
                            SocialConnectEvent::BroadcastStatusUpdate(_)
                            | SocialConnectEvent::DevicesExposure(_)
                            | SocialConnectEvent::Unknown { .. },
                        ) => {}
                        Err(broadcast::error::RecvError::Closed) => {
                            return;
                        }
                    }
                }
                changed = session_rx.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    if hub.has_spotify_session().await {
                        refresh.notify_one();
                        self.changed();
                    } else if self.spotify.clear() {
                        self.set_ended(None);
                        self.changed();
                    } else {
                        self.changed();
                    }
                }
                snap = player_rx.recv() => {
                    if let Ok(snapshot) = snap
                        && !self.is_on()
                        && is_spotify_jam_context(
                            snapshot.context.as_ref().map(|c| c.uri.as_str()),
                        )
                        && last_context_resync
                            .is_none_or(|at| at.elapsed() >= SPOTIFY_CONTEXT_RESYNC_COOLDOWN)
                    {
                        last_context_resync = Some(Instant::now());
                        refresh.notify_one();
                    }
                }
            }
        }
    }

    // --- What there is to see ---

    /// `can_start*` flags are left for those who know the relay and demo mode.
    pub async fn state(&self) -> JamState {
        let preferred_protocol = self.preferred_protocol();
        let state = match self.member() {
            Some(member) => Some(member_state(&member, preferred_protocol)),
            None => match self.host_state(preferred_protocol).await {
                Some(host) => Some(host),
                None => self.spotify_state(preferred_protocol).await,
            },
        };
        if let Some(mut state) = state {
            let queue = state.queue.iter_mut().map(|song| &mut song.track);
            for track in state.track.iter_mut().chain(queue) {
                self.add_cover(track);
            }
            for person in &mut state.people {
                self.add_face(&person.name, &mut person.image_url);
            }
            return state;
        }
        let ended = self.ended.lock();
        JamState {
            protocol: None,
            preferred_protocol,
            ended: *ended.unwrap_or_else(|broken| broken.into_inner()),
            ..Default::default()
        }
    }

    async fn spotify_state(&self, preferred_protocol: JamProtocol) -> Option<JamState> {
        let active = self.spotify.active()?;
        let player = match self.player_hub() {
            Some(hub) => hub.snapshot().await,
            None => self.party.player_snapshot().await,
        };
        Some(active.state(&player, preferred_protocol))
    }

    async fn host_state(&self, preferred_protocol: JamProtocol) -> Option<JamState> {
        let hosting = self.party.jam_hosting().await?;
        let room = hosting.room;
        let jam = room.jam?;
        let mut people: Vec<JamPersonView> = jam
            .people
            .into_iter()
            .map(|person| JamPersonView {
                id: Some(person.id),
                is_host: person.id == HOST_PERSON,
                is_you: person.id == HOST_PERSON,
                guest_id: hosting
                    .guests
                    .iter()
                    .find(|guest| guest.person == Some(person.id))
                    .map(|guest| guest.guest_id.clone()),
                name: person.name,
                image_url: person.image_url,
                sync: Some(person.sync),
            })
            .collect();
        let only_watching = hosting.guests.into_iter().filter(|g| g.person.is_none());
        people.extend(only_watching.map(|guest| JamPersonView {
            id: None,
            name: guest.name,
            image_url: None,
            sync: None,
            is_host: false,
            is_you: false,
            guest_id: Some(guest.guest_id),
        }));
        let sync = people.first().and_then(|host| host.sync).unwrap_or_default();
        let player = room.player;
        Some(JamState {
            role: JamRole::Host,
            protocol: Some(JamProtocol::Bside),
            preferred_protocol,
            can_start_bside: true,
            can_start_spotify: false,
            can_start: true,
            connection: match hosting.relay.state {
                // The connection was not told yet.
                PartyRelayState::Off | PartyRelayState::Connecting => JamConnection::Connecting,
                PartyRelayState::Online => JamConnection::Online,
                PartyRelayState::Reconnecting => JamConnection::Reconnecting,
                PartyRelayState::Unavailable => JamConnection::Unavailable,
            },
            message: hosting.relay.message,
            ended: None,
            link: hosting.relay.url,
            name: room.room_name,
            everyone_controls: jam.everyone_controls,
            can_control: true,
            shared_speaker: false,
            people,
            added_by: jam.playing_added_by,
            track: player.track.map(|track| JamTrack {
                uri: track.uri,
                name: track.name,
                artist_name: track.all_artists,
                artists: track.artists,
                album_name: track.album.as_ref().map(|a| a.name.clone()),
                album_uri: track.album.map(|a| a.uri).filter(|u| !u.is_empty()),
                cover_url: track.cover_url,
                duration_ms: Some(track.duration_ms).filter(|ms| *ms > 0),
            }),
            is_playing: player.is_playing && !player.is_paused,
            position_ms: player.position_ms,
            position_timestamp_ms: player.position_timestamp_ms,
            context: player.context,
            shuffle: player.shuffle,
            smart_shuffle: player.smart_shuffle,
            can_smart_shuffle: player.can_smart_shuffle,
            repeat_mode: player.repeat_mode,
            queue: jam
                .queue
                .into_iter()
                .map(|entry| JamSong {
                    id: entry.id,
                    track: JamTrack {
                        uri: entry.item.uri,
                        name: entry.item.name,
                        artist_name: entry.item.artist_name,
                        artists: entry.item.artists,
                        album_name: entry.item.album_name,
                        album_uri: entry.item.album_uri,
                        cover_url: entry.item.cover_url,
                        duration_ms: entry.item.duration_ms,
                    },
                    is_queued: entry.item.is_queued,
                    added_by: entry.added_by,
                    is_mine: entry.is_mine,
                    queue_id: entry.item.queue_id,
                    context_uid: entry.item.context_uid,
                    is_pick: entry.item.is_pick,
                })
                .collect(),
            sync,
            on_a_break: false,
            drift_ms: None,
        })
    }
}

fn member_state(member: &Membership, preferred_protocol: JamProtocol) -> JamState {
    let mut room = member.room();
    let (sync, drift_ms) = room.follower.status(now_ms());
    let mut state = JamState {
        role: JamRole::Member,
        protocol: Some(JamProtocol::Bside),
        preferred_protocol,
        can_start_bside: true,
        can_start_spotify: false,
        can_start: true,
        connection: room.connection,
        message: room.message.clone(),
        link: Some(member.client.link().url()),
        sync,
        on_a_break: room.follower.is_on_a_break(),
        drift_ms,
        ..Default::default()
    };
    let Some(now) = &room.now else { return state };
    state.name = now.name.clone();
    state.everyone_controls = now.everyone_controls;
    state.can_control = now.everyone_controls;
    state.added_by = now.playing_added_by.clone();
    state.track = now.track.clone();
    state.is_playing = now.is_playing;
    state.position_ms = now.position_ms;
    state.position_timestamp_ms = now.at_ms - room.offset_ms.unwrap_or(0);
    state.context = now.context.clone();
    state.shuffle = now.shuffle;
    state.smart_shuffle = now.smart_shuffle;
    state.can_smart_shuffle = now.can_smart_shuffle;
    state.repeat_mode = now.repeat_mode;
    let people = now.people.iter().map(|person| {
        let is_you = Some(person.id) == room.you.person;
        JamPersonView {
            id: Some(person.id),
            name: person.name.clone(),
            // We know ourselves better than the host does.
            image_url: match is_you {
                true => member.image_url.clone(),
                false => person.image_url.clone(),
            },
            sync: Some(if is_you { sync } else { person.sync }),
            is_host: person.id == HOST_PERSON,
            is_you,
            guest_id: None,
        }
    });
    state.people = people.collect();
    state.queue = now
        .queue
        .iter()
        .map(|entry| JamSong {
            id: entry.id,
            track: entry.track.clone(),
            is_queued: entry.is_queued,
            added_by: entry.added_by.clone(),
            is_mine: entry
                .id
                .is_some_and(|id| room.you.song_ids.contains(&id)),
            queue_id: entry.queue_id.clone(),
            context_uid: entry.context_uid.clone(),
            is_pick: entry.is_pick,
        })
        .collect();
    state
}

/// Tells the host now and then how it goes.
async fn report(member: &Membership) {
    loop {
        let sync = member.room().follower.status(now_ms()).0;
        // The room notices by itself when we are gone.
        let _ = member.client.act(JamAct::Listening(sync)).await;
        tokio::time::sleep(REPORT_GAP).await;
        let _ = tokio::time::timeout(REPORT_EVERY, member.report.notified()).await;
    }
}

fn own(snapshot: &PlayerSnapshot) -> Own {
    let has_device = snapshot.active_device_id.is_some()
        || snapshot
            .devices
            .iter()
            .any(|device| !device.is_offline && !device.is_restricted);
    Own {
        has_device,
        device: snapshot.active_device_id.clone(),
        song: snapshot.track.as_ref().map(|track| Song {
            uri: track.uri.clone(),
            name: track.name.clone(),
            duration_ms: track.duration_ms,
        }),
        is_playing: snapshot.is_playing && !snapshot.is_paused,
        is_buffering: snapshot.is_buffering,
        came_by_itself: !matches!(snapshot.source, TrackSource::Context | TrackSource::SmartShuffle),
        next: snapshot.queue_next.first().map(|track| track.uri.clone()),
        position_ms: snapshot.position_ms,
        at_ms: snapshot.position_timestamp_ms,
    }
}

fn parse_move_command(body: &Value) -> Result<JamAct, PartyError> {
    if let (Some(from_index), Some(to_index)) = (
        body["from_index"].as_u64().map(|v| v as usize),
        body["to_index"].as_u64().map(|v| v as usize),
    ) {
        let track_uri = body["track_uri"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                PartyError::new(PartyErrorCode::InvalidInput, "track_uri must not be empty")
            })?
            .to_string();
        return Ok(JamAct::MoveItem(QueueMove {
            queue_id: body["queue_id"]
                .as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            track_uri,
            from_index,
            before_queue_id: body["before_queue_id"]
                .as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            before_track_uri: body["before_track_uri"]
                .as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            to_index,
        }));
    }
    if let Some(id) = body["id"].as_u64() {
        return Ok(JamAct::Move {
            id,
            before: body["before"].as_u64(),
        });
    }
    Err(PartyError::new(
        PartyErrorCode::InvalidInput,
        "Provide from_index/to_index with track_uri, or id",
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parse_move_command_accepts_full_queue_and_legacy_shapes() {
        let full = json!({
            "track_uri": "spotify:track:a",
            "queue_id": "q1",
            "from_index": 0,
            "before_track_uri": "spotify:track:b",
            "to_index": 2
        });
        assert_eq!(
            parse_move_command(&full).unwrap(),
            JamAct::MoveItem(QueueMove {
                queue_id: Some("q1".to_string()),
                track_uri: "spotify:track:a".to_string(),
                from_index: 0,
                before_queue_id: None,
                before_track_uri: Some("spotify:track:b".to_string()),
                to_index: 2,
            })
        );
        let legacy = json!({ "id": 3, "before": 1 });
        assert_eq!(
            parse_move_command(&legacy).unwrap(),
            JamAct::Move {
                id: 3,
                before: Some(1)
            }
        );
    }
}
