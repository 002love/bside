//! A guest of a Jam who comes with a bside of their own instead of a browser.
//!
//! It uses the same addresses as the guest page, so it can do no more than anybody with the link.
//! The relay learns the name and the address of the picture on Spotify, what is added to the queue
//! and how well the music is followed.

use std::time::Duration;

use axum::http::{StatusCode, header};
use chrono::Utc;
use reqwest::redirect::Policy;
use reqwest::{RequestBuilder, Response};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::json;
use url::Url;

use super::GUEST_PATH;
use super::clock::RelayClock;
use super::rooms::new_guest_id;
use super::server::GUEST_COOKIE;
use super::wire::{self, GuestAction, MAX_HOST_MESSAGE_BYTES, Request, Wish, You};
use crate::jam::clock::{Sample, offset_ms};
use crate::jam::{
    JamAnswer, JamFace, JamLook, JamProtocol, JamTrack, LookStatus, RoomNow, RoomQueueItem,
    RoomSong,
};
use crate::party::jam::{HOST_PERSON, JamAct, JamPerson};
use crate::party::{
    GuestTrackMetadataHint, PartyError, PartyErrorCode, PartyRequestStatus, is_room_code,
    normalize_room_code,
};
use crate::spotify::PlayerContext;
use crate::web::relay::client::relay_base_url;
use crate::web::relay::read_capped;

/// A little more than the relay waits for the host.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
/// Somebody waits for it to decide whether they join.
const LOOK_TIMEOUT: Duration = Duration::from_secs(4);
/// The relay sends something at least every 20 seconds.
const SILENCE_LIMIT: Duration = Duration::from_secs(45);
const MAX_ANSWER_BYTES: usize = 64 * 1024;

/// Where a Jam is: the link people send each other.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoomLink {
    pub relay_url: String,
    code: String,
}

impl RoomLink {
    /// Reads a link as it comes out of a messenger.
    pub fn parse(raw: &str) -> Option<Self> {
        let mut url = Url::parse(raw.trim()).ok()?;
        url.set_query(None);
        url.set_fragment(None);
        let path = url.path().trim_end_matches('/').to_string();
        let (before, code) = path.rsplit_once('/')?;
        let base = before.strip_suffix(GUEST_PATH)?;
        let code = normalize_room_code(code);
        url.set_path(base);
        Some(Self {
            relay_url: relay_base_url(url.as_str())?,
            code: Some(code).filter(|code| is_room_code(code))?,
        })
    }

    pub fn url(&self) -> String {
        format!("{}{GUEST_PATH}/{}", self.relay_url, self.code)
    }
}

/// Why something did not work.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Trouble {
    /// The host ended the Jam, or there never was one.
    Over,
    Removed,
    /// The relay does not know us anymore.
    NotJoined,
    /// Worth another try. Says what to tell people, and how long to wait at least.
    Later(String, Option<Duration>),
}

pub enum RoomEvent {
    Room(Box<RoomNow>),
    You(JamAnswer),
    HostAway,
    Over,
}

pub struct RoomClient {
    http: reqwest::Client,
    link: RoomLink,
    /// Tells the relay that we are still the same. Nobody else gets to see it.
    guest_id: String,
}

#[derive(Deserialize)]
struct WithYou {
    #[serde(default)]
    you: Option<You>,
    #[serde(default)]
    added: Option<usize>,
    #[serde(default)]
    total: Option<usize>,
}

#[derive(Deserialize)]
struct Refusal {
    #[serde(default)]
    code: String,
    #[serde(default)]
    error: String,
    #[serde(default)]
    retry_after_secs: Option<u64>,
}

impl RoomClient {
    pub fn new(link: RoomLink) -> Result<Self, PartyError> {
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .tcp_keepalive(Duration::from_secs(20))
            .user_agent(concat!("bside/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|err| PartyError::new(PartyErrorCode::CommandFailed, err.to_string()))?;
        Ok(Self {
            http,
            link,
            guest_id: new_guest_id(),
        })
    }

    pub fn link(&self) -> &RoomLink {
        &self.link
    }

    pub fn clock(&self) -> RelayClock {
        RelayClock::keep(self.http.clone(), &self.link.relay_url)
    }

    fn with_cookie(&self, request: RequestBuilder) -> RequestBuilder {
        request.header(header::COOKIE, format!("{GUEST_COOKIE}={}", self.guest_id))
    }

    async fn post<T: DeserializeOwned>(&self, path: &str, body: String) -> Result<T, PartyError> {
        let request = self
            .with_cookie(self.http.post(format!("{}/{path}", self.link.url())))
            .header(header::CONTENT_TYPE, "application/json")
            .timeout(REQUEST_TIMEOUT)
            .body(body);
        let response = request.send().await.map_err(|_| unreachable_relay())?;
        if !response.status().is_success() {
            return Err(refusal(response).await);
        }
        let body = read_capped(response, MAX_ANSWER_BYTES).await;
        body.and_then(|body| serde_json::from_slice(&body).ok())
            .ok_or_else(|| nonsense("This address does not answer like a bside relay."))
    }

    /// Looks into the room without entering it.
    pub async fn look(&self) -> JamLook {
        match tokio::time::timeout(LOOK_TIMEOUT, self.ask_to_look()).await {
            Ok(Ok(look)) => look,
            Ok(Err(err)) if err.code == PartyErrorCode::RoomNotFound => JamLook {
                status: LookStatus::Over,
                ..Default::default()
            },
            // Relays from before this answer like that too.
            Ok(Err(_)) | Err(_) => JamLook::default(),
        }
    }

    async fn ask_to_look(&self) -> Result<JamLook, PartyError> {
        let asked_ms = Utc::now().timestamp_millis();
        let request = self.http.get(format!("{}/look", self.link.url()));
        let response = request.send().await.map_err(|_| unreachable_relay())?;
        let answered_ms = Utc::now().timestamp_millis();
        if response.status() != StatusCode::OK {
            return Err(refusal(response).await);
        }
        let body = read_capped(response, MAX_ANSWER_BYTES).await;
        let look = body.and_then(|body| serde_json::from_slice::<wire::Look>(&body).ok());
        let look = look
            .ok_or_else(|| nonsense("This address does not answer like a bside relay."))?
            .checked();
        let clock = Sample {
            asked_ms,
            theirs_ms: look.now_ms,
            answered_ms,
        };
        Ok(look_from(look, offset_ms(&[clock]).unwrap_or(0)))
    }

    /// Enters the room, also again after the relay forgot about us.
    pub async fn join(&self, name: &str, image_url: Option<&str>) -> Result<JamAnswer, PartyError> {
        // The relay would not pass on any other address, so it does not need to hear of it.
        let image_url = wire::spotify_image(image_url.map(str::to_string));
        let body = json!({ "name": name, "listens": true, "image_url": image_url });
        let answer: WithYou = self.post("join", body.to_string()).await?;
        let you = answer
            .you
            .ok_or_else(|| nonsense("This address does not answer like a bside relay."))?;
        Ok(JamAnswer::from(you))
    }

    pub async fn act(&self, act: JamAct) -> Result<Option<JamAnswer>, PartyError> {
        let body = serde_json::to_string(&GuestAction::from(act)).unwrap_or_default();
        let answer: WithYou = self.post("act", body).await?;
        Ok(answer.you.map(JamAnswer::from))
    }

    pub async fn queue_all(
        &self,
        uri: &str,
    ) -> Result<(Option<JamAnswer>, usize, usize), PartyError> {
        let action = GuestAction::QueueAll {
            uri: uri.to_string(),
        };
        let body = serde_json::to_string(&action).unwrap_or_default();
        let answer: WithYou = self.post("act", body).await?;
        Ok((
            answer.you.map(JamAnswer::from),
            answer.added.unwrap_or(0),
            answer.total.unwrap_or(0),
        ))
    }

    pub async fn queue(
        &self,
        track_uri: &str,
        hint: GuestTrackMetadataHint,
        play_now: bool,
    ) -> Result<Option<JamAnswer>, PartyError> {
        let wish = Wish {
            track_uri: track_uri.to_string(),
            guest_name: None,
            name: hint.name,
            artist_name: hint.artist_name,
            cover_url: hint.cover_url,
            duration_ms: hint.duration_ms,
            play_now,
        };
        let body = serde_json::to_string(&wish).unwrap_or_default();
        let answer: WithYou = self.post("queue", body).await?;
        Ok(answer.you.map(JamAnswer::from))
    }

    /// Opens the stream of everything that happens in the room.
    pub async fn watch(&self) -> Result<RoomEvents, Trouble> {
        let request = self.http.get(format!("{}/stream", self.link.url()));
        let request = self.with_cookie(request).send();
        let response = tokio::time::timeout(REQUEST_TIMEOUT, request).await;
        let Ok(Ok(response)) = response else {
            return Err(Trouble::from(unreachable_relay()));
        };
        if response.status() != StatusCode::OK {
            return Err(Trouble::from(refusal(response).await));
        }
        Ok(RoomEvents {
            response,
            text: Vec::new(),
        })
    }
}

pub struct RoomEvents {
    response: Response,
    text: Vec<u8>,
}

impl RoomEvents {
    /// The next event we know, or `None` once the connection is lost. Can be cancelled.
    pub async fn next(&mut self) -> Option<RoomEvent> {
        loop {
            while let Some(end) = self.text.windows(2).position(|pair| pair == b"\n\n") {
                let event: Vec<u8> = self.text.drain(..end + 2).collect();
                if let Some(event) = parse_event(&event[..end]) {
                    return Some(event);
                }
            }
            if self.text.len() > 2 * MAX_HOST_MESSAGE_BYTES {
                return None;
            }
            let chunk = tokio::time::timeout(SILENCE_LIMIT, self.response.chunk());
            self.text.extend_from_slice(&chunk.await.ok()?.ok()??);
        }
    }
}

fn parse_event(event: &[u8]) -> Option<RoomEvent> {
    let text = std::str::from_utf8(event).ok()?;
    let (name, data) = text.strip_prefix("event: ")?.split_once("\ndata: ")?;
    match name {
        "party_room" => {
            let room = serde_json::from_str::<wire::Room>(data).ok()?.checked();
            Some(RoomEvent::Room(Box::new(RoomNow::from(room))))
        }
        "party_you" => {
            let you = serde_json::from_str::<You>(data).ok()?.checked();
            Some(RoomEvent::You(JamAnswer::from(you)))
        }
        "party_away" => Some(RoomEvent::HostAway),
        "party_closed" => Some(RoomEvent::Over),
        _ => None,
    }
}

/// `offset_ms` is what to add to our time to get the relay's.
fn look_from(look: wire::Look, offset_ms: i64) -> JamLook {
    let face = |person: wire::Person| JamFace {
        is_host: person.id == HOST_PERSON,
        name: person.name,
        image_url: person.image_url,
    };
    if !look.is_jam {
        return JamLook {
            status: LookStatus::Party,
            name: look.name,
            ..Default::default()
        };
    }
    JamLook {
        status: LookStatus::Open,
        protocol: JamProtocol::Bside,
        name: look.name,
        people: look.people.into_iter().map(face).collect(),
        track: look.track.map(JamTrack::from),
        is_playing: look.is_playing,
        position_ms: look.position_ms,
        position_timestamp_ms: look.position_timestamp_ms.saturating_sub(offset_ms),
    }
}

fn unreachable_relay() -> PartyError {
    PartyError::new(PartyErrorCode::Offline, "The relay cannot be reached.")
}

fn nonsense(message: &str) -> PartyError {
    PartyError::new(PartyErrorCode::CommandFailed, message)
}

/// Codes the relay has besides those of the host.
const NOT_JOINED: &str = "not_joined";

async fn refusal(response: Response) -> PartyError {
    let status = response.status();
    let body = read_capped(response, MAX_ANSWER_BYTES).await;
    let refusal = body.and_then(|body| serde_json::from_slice::<Refusal>(&body).ok());
    let Some(refusal) = refusal.filter(|refusal| !refusal.code.is_empty()) else {
        return nonsense(&format!("The relay answered with an error ({status})."));
    };
    let code = match refusal.code.as_str() {
        NOT_JOINED => PartyErrorCode::Unauthenticated,
        // Whatever else a relay cannot do right now may work later.
        "host_away" | "host_slow" | "relay_full" => PartyErrorCode::Offline,
        code => serde_json::from_value(code.into()).unwrap_or(PartyErrorCode::CommandFailed),
    };
    PartyError {
        code,
        message: refusal.error.chars().take(200).collect(),
        retry_after_secs: refusal.retry_after_secs,
    }
}

impl From<PartyError> for Trouble {
    fn from(err: PartyError) -> Self {
        match err.code {
            PartyErrorCode::RoomNotFound => Self::Over,
            PartyErrorCode::GuestBlocked => Self::Removed,
            PartyErrorCode::Unauthenticated => Self::NotJoined,
            _ => Self::Later(err.message, err.retry_after_secs.map(Duration::from_secs)),
        }
    }
}

impl From<You> for JamAnswer {
    fn from(you: You) -> Self {
        Self {
            person: you.person,
            is_removed: you.blocked,
            song_ids: you.request_ids,
        }
    }
}

impl From<wire::QueuedTrack> for JamTrack {
    fn from(track: wire::QueuedTrack) -> Self {
        Self {
            uri: track.uri,
            name: track.name,
            artist_name: track.artist_name,
            artists: track.artists,
            album_name: track.album_name,
            album_uri: track.album_uri,
            cover_url: track.cover_url,
            duration_ms: track.duration_ms,
        }
    }
}

impl From<wire::QueuedTrack> for RoomQueueItem {
    fn from(track: wire::QueuedTrack) -> Self {
        Self {
            id: track.id,
            is_queued: track.is_queued,
            added_by: track.added_by,
            queue_id: track.queue_id,
            context_uid: track.context_uid,
            is_pick: track.is_pick,
            track: JamTrack {
                uri: track.uri,
                name: track.name,
                artist_name: track.artist_name,
                artists: track.artists,
                album_name: track.album_name,
                album_uri: track.album_uri,
                cover_url: track.cover_url,
                duration_ms: track.duration_ms,
            },
        }
    }
}

impl From<wire::Track> for JamTrack {
    fn from(track: wire::Track) -> Self {
        Self {
            uri: track.uri,
            name: track.name,
            artist_name: track.all_artists,
            artists: track.artists,
            album_name: track.album_name,
            album_uri: track.album_uri,
            cover_url: track.cover_url,
            duration_ms: Some(track.duration_ms).filter(|ms| *ms > 0),
        }
    }
}

impl From<Request> for RoomSong {
    fn from(song: Request) -> Self {
        Self {
            id: song.id,
            is_playing: song.status == PartyRequestStatus::Playing,
            added_by: song.guest_name,
            track: JamTrack {
                uri: song.track_uri,
                name: song.track_name,
                artist_name: song.artist_name,
                artists: Vec::new(),
                album_name: None,
                album_uri: None,
                cover_url: song.cover_url,
                duration_ms: song.duration_ms,
            },
        }
    }
}

impl From<wire::Room> for RoomNow {
    fn from(room: wire::Room) -> Self {
        let player = room.player;
        let is_jam = room.jam.is_some();
        let (everyone_controls, people, next, playing_added_by, has_full_queue) = match room.jam {
            Some(jam) => (
                jam.everyone_controls,
                jam.people,
                jam.next,
                jam.playing_added_by,
                jam.has_full_queue,
            ),
            None => (false, Vec::new(), None, None, false),
        };
        let person = |person: wire::Person| JamPerson {
            id: person.id,
            name: person.name,
            image_url: person.image_url,
            sync: person.sync,
        };
        let songs: Vec<RoomSong> = room.requests.into_iter().map(RoomSong::from).collect();
        let queue: Vec<RoomQueueItem> = if has_full_queue {
            player
                .queue_next
                .into_iter()
                .map(RoomQueueItem::from)
                .collect()
        } else {
            // Backwards compatibility with older hosts that only populate `requests`.
            songs
                .iter()
                .filter(|song| !song.is_playing)
                .map(|song| RoomQueueItem {
                    id: Some(song.id),
                    is_queued: true,
                    added_by: Some(song.added_by.clone()),
                    queue_id: None,
                    context_uid: None,
                    is_pick: false,
                    track: song.track.clone(),
                })
                .collect()
        };
        Self {
            is_jam,
            name: room.room_name,
            everyone_controls,
            people: people.into_iter().map(person).collect(),
            is_playing: player.is_playing && !player.is_paused,
            is_normal_speed: (player.playback_speed - 1.0).abs() < 0.01,
            position_ms: player.position_ms,
            at_ms: player.position_timestamp_ms,
            context: player.context.map(|ctx| PlayerContext {
                uri: ctx.uri,
                name: ctx.name,
                context_type: ctx.context_type,
                image_url: ctx.image_url,
            }),
            shuffle: player.shuffle,
            smart_shuffle: player.smart_shuffle,
            can_smart_shuffle: player.can_smart_shuffle,
            repeat_mode: player.repeat_mode,
            track: player.track.map(JamTrack::from),
            next: next.map(JamTrack::from),
            playing_added_by: playing_added_by.or_else(|| {
                songs
                    .iter()
                    .find(|song| song.is_playing)
                    .map(|song| song.added_by.clone())
            }),
            queue,
            songs,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_come_with_all_kinds_of_extras() {
        let link = RoomLink::parse(" https://relay.example/p/ABCD2345?utm=x#top\n").unwrap();
        assert_eq!(link.url(), "https://relay.example/p/ABCD2345");
        assert_eq!(link.relay_url, "https://relay.example");
        let nested = RoomLink::parse("https://example.com/bside/p/abcd2345/").unwrap();
        assert_eq!(nested.url(), "https://example.com/bside/p/ABCD2345");
        assert!(RoomLink::parse("http://127.0.0.1:9000/p/ABCD2345").is_some());
        for wrong in [
            "",
            "ABCD2345",
            "http://relay.example/p/ABCD2345",
            "https://user:pass@relay.example/p/ABCD2345",
            "https://relay.example/party/ABCD2345",
            "https://relay.example/p/ABC",
            "https://relay.example/p/ABCD2345/join",
            "file:///p/ABCD2345",
        ] {
            assert_eq!(RoomLink::parse(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn unknown_events_are_skipped() {
        assert!(parse_event(b": still here").is_none());
        assert!(parse_event(b"event: party_dance\ndata: {}").is_none());
        assert!(parse_event(b"event: party_room\ndata: {\"nonsense\":1}").is_none());
        assert!(matches!(
            parse_event(b"event: party_closed\ndata: {}"),
            Some(RoomEvent::Over)
        ));
    }
}
