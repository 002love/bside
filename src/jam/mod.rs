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

use std::sync::{Arc, Mutex as StdMutex, MutexGuard};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{Mutex, Notify, broadcast, watch};
use tokio::task::JoinHandle;

use self::app_queue::AppQueue;
use self::follow::{Command, Failed, Follower, Next, Own, Song, Sync, Target, Wish};
use crate::listen_along::{
    ListenAlongError, ListenAlongErrorCode, ListenAlongPlayCommand, ListenAlongPlayerAdapter,
};
use crate::party::jam::{By, HOST_PERSON, JamAct, JamPerson};
use crate::party::{
    GuestTrackMetadataHint, PartyError, PartyErrorCode, PartyManager, PartyRelayState,
    PartyRequestStatus, sanitize_guest_name,
};
use crate::spotify::{PlayerQueueItem, PlayerSnapshot, SearchTrackItem, TrackSource};
use crate::web::relay::party::member::{RoomClient, RoomEvent, RoomLink, Trouble};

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
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
}

/// A song somebody added.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoomSong {
    pub id: u64,
    pub is_playing: bool,
    pub added_by: String,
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
    pub track: Option<JamTrack>,
    pub next: Option<JamTrack>,
    pub songs: Vec<RoomSong>,
}

/// What there is behind a link, for somebody who has not joined yet. All but the status is empty
/// unless the Jam is open; of a party there is also the name.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct JamLook {
    pub status: LookStatus,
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
    pub id: u64,
    #[serde(flatten)]
    pub track: JamTrack,
    pub added_by: String,
    pub is_mine: bool,
}

/// All there is to show.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct JamState {
    pub role: JamRole,
    /// Whether there is a relay to start a Jam on.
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
    pub people: Vec<JamPersonView>,
    pub track: Option<JamTrack>,
    /// Who wanted to hear it, if it comes from the queue.
    pub added_by: Option<String>,
    pub is_playing: bool,
    pub position_ms: i64,
    /// When the song was there, by the clock of this computer.
    pub position_timestamp_ms: i64,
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
    joined: Mutex<Option<Joined>>,
    /// The same as in `joined`, for those who cannot wait.
    membership: StdMutex<Option<Arc<Membership>>>,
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
            joined: Mutex::default(),
            membership: StdMutex::default(),
            ended: StdMutex::default(),
            changes: watch::Sender::new(0),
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

    pub fn is_on(&self) -> bool {
        self.is_member() || self.party.is_jam()
    }

    // --- Coming and going ---

    pub async fn start(
        &self,
        host_name: Option<String>,
        host_image_url: Option<String>,
    ) -> Result<(), PartyError> {
        let joined = self.joined.lock().await;
        if joined.is_some() {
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

    /// Looks who is in the Jam behind a link and what plays there. Only its relay notices.
    pub async fn look(&self, link: RoomLink) -> JamLook {
        let Ok(client) = RoomClient::new(link) else {
            return JamLook::default();
        };
        let mut look = client.look().await;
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

    /// Joins the Jam behind a link. From then on, our Spotify plays what the room hears.
    pub async fn join(
        self: &Arc<Self>,
        link: RoomLink,
        name: &str,
        image_url: Option<String>,
    ) -> Result<(), PartyError> {
        let mut joined = self.joined.lock().await;
        if self.party.is_jam() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "You have a Jam of your own. End it before you join another one.",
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

    /// Leaves the Jam, or ends it for everyone if it is ours.
    pub async fn leave(&self) {
        if let Some(joined) = self.joined.lock().await.take() {
            self.part_from(joined);
        }
        self.party.stop_jam().await;
        self.set_ended(None);
        self.changed();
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
    pub fn rejoin(&self) -> Result<(), PartyError> {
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
        let code = self.party.jam_code().await.ok_or_else(no_jam)?;
        self.party
            .jam_queue_track(&code, By::Host, track_uri, hint, play_now)
            .await
            .map(|_| ())
    }

    /// Looks for songs with our own Spotify, so the relay does not learn what we look for.
    pub async fn search(&self, query: &str) -> Result<Vec<SearchTrackItem>, PartyError> {
        self.party.search_tracks(query, MAX_SEARCH_RESULTS).await
    }

    pub async fn set_everyone_controls(&self, everyone: bool) -> Result<(), PartyError> {
        self.party.set_everyone_controls(everyone).await
    }

    pub async fn remove(&self, guest_id: &str) -> Result<(), PartyError> {
        match self.party.is_jam() {
            true => self.party.block_guest(guest_id).await.map(|_| ()),
            false => Err(no_jam()),
        }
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
            return None;
        }
        let track_uri = song_of_command(name, body);
        let name = match name {
            "toggle" if self.is_heard().await => "pause",
            "toggle" => "resume",
            "play" if track_uri.is_none() && !body["context_uri"].is_string() => "resume",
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
                // There is an answer to this below.
                "play" if is_on_a_break && track_uri.is_none() => {}
                // Whoever uses the controls of everyone wants to hear what they do.
                "next" | "previous" | "seek" | "play" if is_on_a_break && member.may_control() => {
                    member.come_back();
                }
                "queue" | "queue/all" if is_on_a_break => {}
                // Whoever left has a player of their own.
                _ if is_apart => return None,
                _ => {}
            }
        }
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
                let error = "In a Jam you can add single songs, not whole albums or playlists.";
                let error = PartyError::new(PartyErrorCode::InvalidInput, error);
                return Some(Err(error));
            }
            // What the host plays, everyone hears anyway.
            _ if !is_member => return None,
            "play" => match track_uri {
                Some(uri) => {
                    let hint = GuestTrackMetadataHint::default();
                    let queued = self.queue(uri, hint, true).await;
                    return Some(queued.map(|()| Effect::Other));
                }
                None => {
                    let error = "In a Jam you can play single songs, not whole playlists.";
                    let error = PartyError::new(PartyErrorCode::InvalidInput, error);
                    return Some(Err(error));
                }
            },
            "shuffle" | "repeat" => {
                let error = "In a Jam only the host can change that.";
                return Some(Err(PartyError::new(PartyErrorCode::NotAllowed, error)));
            }
            // Volume and speakers are everyone's own.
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
        tokio::select! {
            _ = shutdown.wait_for(|is_over| *is_over) => {}
            () = queue => {}
            () = own_player => {}
        }
        // A Jam of ours is ended by the connection to the relay.
        if let Some(joined) = self.joined.lock().await.take() {
            self.part_from(joined);
        }
    }

    // --- What there is to see ---

    /// `can_start` is left for those who know the relay.
    pub async fn state(&self) -> JamState {
        let state = match self.member() {
            Some(member) => Some(member_state(&member)),
            None => self.host_state().await,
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
            ended: *ended.unwrap_or_else(|broken| broken.into_inner()),
            ..Default::default()
        }
    }

    async fn host_state(&self) -> Option<JamState> {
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
        let playing = room
            .requests
            .iter()
            .find(|song| song.status == PartyRequestStatus::Playing);
        let player = room.player;
        Some(JamState {
            role: JamRole::Host,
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
            people,
            added_by: playing.map(|song| song.guest_name.clone()),
            track: player.track.map(|track| JamTrack {
                uri: track.uri,
                name: track.name,
                artist_name: track.all_artists,
                cover_url: track.cover_url,
                duration_ms: Some(track.duration_ms).filter(|ms| *ms > 0),
            }),
            is_playing: player.is_playing && !player.is_paused,
            position_ms: player.position_ms,
            position_timestamp_ms: player.position_timestamp_ms,
            queue: room
                .requests
                .into_iter()
                .filter(|song| song.status == PartyRequestStatus::Pending)
                .map(|song| JamSong {
                    id: song.id,
                    track: JamTrack {
                        uri: song.track_uri,
                        name: song.track_name,
                        artist_name: song.artist_name,
                        cover_url: song.cover_url,
                        duration_ms: song.duration_ms,
                    },
                    added_by: song.guest_name,
                    is_mine: song.is_mine,
                })
                .collect(),
            sync,
            on_a_break: false,
            drift_ms: None,
        })
    }
}

fn member_state(member: &Membership) -> JamState {
    let mut room = member.room();
    let (sync, drift_ms) = room.follower.status(now_ms());
    let mut state = JamState {
        role: JamRole::Member,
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
    let playing = now.songs.iter().find(|song| song.is_playing);
    state.name = now.name.clone();
    state.everyone_controls = now.everyone_controls;
    state.can_control = now.everyone_controls;
    state.added_by = playing.map(|song| song.added_by.clone());
    state.track = now.track.clone();
    state.is_playing = now.is_playing;
    state.position_ms = now.position_ms;
    state.position_timestamp_ms = now.at_ms - room.offset_ms.unwrap_or(0);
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
    let waiting = now.songs.iter().filter(|song| !song.is_playing);
    state.queue = waiting
        .map(|song| JamSong {
            id: song.id,
            track: song.track.clone(),
            added_by: song.added_by.clone(),
            is_mine: room.you.song_ids.contains(&song.id),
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

/// The one song a command is about. One picked from an album or a playlist comes as the place to
/// start in it, but the room only takes the song.
fn song_of_command<'a>(name: &str, body: &'a Value) -> Option<&'a str> {
    let picked = || body["skip_to_uri"].as_str().filter(|_| name == "play");
    body["track_uri"].as_str().or_else(picked)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_song_picked_from_a_playlist_is_a_song() {
        let picked = json!({ "context_uri": "spotify:album:a", "skip_to_uri": "spotify:track:b" });
        assert_eq!(song_of_command("play", &picked), Some("spotify:track:b"));
        assert_eq!(song_of_command("queue", &picked), None);
        let alone = json!({ "track_uri": "spotify:track:a" });
        assert_eq!(song_of_command("play", &alone), Some("spotify:track:a"));
        let whole = json!({ "context_uri": "spotify:album:a" });
        assert_eq!(song_of_command("play", &whole), None);
    }
}
