//! Keeps the room of a running party open on the relay.
//!
//! One task owns the connection. It contacts the relay only while there is a party that should be
//! on it, carries out what guests ask for and sends what they get to see. The relay has no say in
//! what else happens here: the only things it can ask for are the actions of
//! [`super::wire::GuestAction`], and they go through the same checks as those of guests who came
//! without a relay.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::http::{StatusCode, header};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use reqwest::redirect::Policy;
use reqwest::{Response, Upgraded};
use serde::Deserialize;
use tokio::sync::{broadcast, watch};
use tokio::task::JoinSet;
use tokio::time::Instant;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::client::generate_key;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};

use crate::party::jam::By;
use crate::party::{PartyError, PartyErrorCode, PartyManager, PartyRelayState, is_room_code};
use crate::web::relay::limits::Limiter;
use crate::web::relay::read_capped;
use crate::web::router::AppState;

use super::clock::RelayClock;
use super::server::UNKNOWN_KEY;
use super::wire::{
    Answer, Ask, FoundTrack, Guest, GuestAction, MAX_FOUND, MAX_GUESTS_PER_STATE,
    MAX_RELAY_MESSAGE_BYTES, Refusal, Room, State, ToHost, ToRelay, You, is_guest_tag,
};
use super::{GUEST_PATH, PARTY_API_PATH, until_true};

/// Everything until the room is open.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
const GOODBYE_TIMEOUT: Duration = Duration::from_secs(2);
/// The relay sends something at least every 25 seconds.
const SILENCE_LIMIT: Duration = Duration::from_secs(70);
/// At most this often the guests get a new state.
const STATE_GAP: Duration = Duration::from_millis(500);
/// Some of what guests see changes without an event, such as a song that counts as playing.
const LOOK_AGAIN_AFTER: Duration = Duration::from_secs(15);

const MAX_BACKOFF: Duration = Duration::from_secs(30);
/// The relay may learn to host parties while this one is on: it updates itself.
const RETRY_UNSUPPORTED_AFTER: Duration = Duration::from_secs(5 * 60);
const RETRY_FULL_AFTER: Duration = Duration::from_secs(60);

/// What this side allows, whatever the relay lets through.
const MAX_WORKING: usize = 16;
const SEARCHES_PER_MINUTE: usize = 240;

const MAX_ERROR_BYTES: usize = 4 * 1024;
const MAX_KEY_CHARS: usize = 200;

type Socket = WebSocketStream<Upgraded>;

/// Runs until `shutdown`.
pub async fn keep_open(state: AppState, shutdown: watch::Receiver<bool>) {
    let http = reqwest::Client::builder()
        .redirect(Policy::none())
        .http1_only()
        .tcp_keepalive(Duration::from_secs(30))
        .user_agent(concat!("bside/", env!("CARGO_PKG_VERSION")))
        .build();
    let http = match http {
        Ok(http) => http,
        Err(err) => return eprintln!("[party] cannot set up the relay client: {err}"),
    };
    let mut wishes = Wishes {
        parties: state.party.subscribe_guest_updates(),
        settings: state.embeds.relay().subscribe_wakes(),
        state: state.clone(),
        shutdown,
        is_over: false,
    };
    let host = Host {
        state,
        http,
        searches: Limiter::new(SEARCHES_PER_MINUTE, Duration::from_secs(60)),
    };
    let mut room: Option<OwnRoom> = None;
    let mut failures = 0;
    while !wishes.is_over {
        host.state.pass_addresses_to_party().await;
        let Some(wanted) = wishes.current().await else {
            room = None;
            wishes.next_change().await;
            continue;
        };
        if room.as_ref().is_none_or(|room| room.place != wanted) {
            room = Some(OwnRoom {
                place: wanted,
                key: None,
                url: None,
            });
            failures = 0;
        }
        let Some(room) = &mut room else { continue };
        let Some(problem) = host.run(room, &mut wishes, &mut failures).await else {
            continue;
        };
        failures += 1;
        if problem.forget_room {
            room.key = None;
            room.url = None;
        }
        let state = match room.url {
            Some(_) => PartyRelayState::Reconnecting,
            None => PartyRelayState::Unavailable,
        };
        host.report(room, state, Some(problem.message)).await;
        let backoff = Duration::from_secs(1) * 2u32.pow(failures.min(6) - 1);
        let wait = problem.retry_after.unwrap_or(backoff.min(MAX_BACKOFF));
        tokio::select! {
            () = wishes.changed_from(room) => {}
            () = tokio::time::sleep(wait) => {}
        }
    }
}

/// Which party should be on which relay.
#[derive(Clone, PartialEq)]
struct Place {
    relay_url: String,
    party_code: String,
    is_jam: bool,
}

struct OwnRoom {
    place: Place,
    /// Opens the same room again.
    key: Option<String>,
    /// The link for guests, once the room was open.
    url: Option<String>,
}

/// What the owner wants, and when that changes.
struct Wishes {
    state: AppState,
    parties: broadcast::Receiver<i64>,
    settings: watch::Receiver<()>,
    shutdown: watch::Receiver<bool>,
    /// bside is about to exit, and the party with it.
    is_over: bool,
}

impl Wishes {
    async fn current(&self) -> Option<Place> {
        Some(Place {
            relay_url: self.state.room_relay()?,
            party_code: self.state.party.code_for_relay().await?,
            is_jam: self.state.party.is_jam(),
        })
    }

    async fn next_change(&mut self) {
        tokio::select! {
            () = until_true(&mut self.shutdown) => self.is_over = true,
            _ = self.parties.recv() => {}
            _ = self.settings.changed() => {}
        }
    }

    /// Returns once `room` is not the wanted one anymore.
    async fn changed_from(&mut self, room: &OwnRoom) {
        while !self.is_over && self.current().await.as_ref() == Some(&room.place) {
            self.next_change().await;
        }
    }
}

/// Why there is no connection.
struct Problem {
    message: String,
    retry_after: Option<Duration>,
    /// The relay does not accept the room's key.
    forget_room: bool,
}

impl Problem {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retry_after: None,
            forget_room: false,
        }
    }

    fn after(message: impl Into<String>, retry_after: Duration) -> Self {
        Self {
            retry_after: Some(retry_after),
            ..Self::new(message)
        }
    }

    fn lost() -> Self {
        Self::new("The connection to the relay was lost.")
    }
}

/// What the relay has, as far as we know.
#[derive(Default)]
struct Sent {
    room: Option<Room>,
    guests: HashMap<String, (You, Instant)>,
}

struct Host {
    state: AppState,
    http: reqwest::Client,
    searches: Limiter<()>,
}

impl Host {
    async fn report(&self, room: &OwnRoom, state: PartyRelayState, message: Option<String>) {
        self.state
            .party
            .set_relay_room(&room.place.party_code, state, room.url.clone(), message)
            .await;
    }

    /// Opens the room and serves its guests. Returns `None` when the owner does not want it
    /// anymore.
    async fn run(
        &self,
        room: &mut OwnRoom,
        wishes: &mut Wishes,
        failures: &mut u32,
    ) -> Option<Problem> {
        let opened = tokio::select! {
            () = wishes.changed_from(room) => return None,
            opened = tokio::time::timeout(CONNECT_TIMEOUT, self.open(room)) => opened,
        };
        let (mut socket, code, key) = match opened {
            Ok(Ok(opened)) => opened,
            Ok(Err(problem)) => return Some(problem),
            Err(_) => return Some(Problem::new("The relay takes too long to answer.")),
        };
        *failures = 0;
        room.url = Some(format!("{}{GUEST_PATH}/{code}", room.place.relay_url));
        room.key = Some(key);
        self.report(room, PartyRelayState::Online, None).await;
        self.serve(&mut socket, room, wishes).await
    }

    async fn open(&self, room: &OwnRoom) -> Result<(Socket, String, String), Problem> {
        let is_jam = room.place.is_jam;
        // reqwest makes the connection, so a system proxy works here like everywhere else.
        let nonce = generate_key();
        let mut request = self
            .http
            .get(format!("{}{PARTY_API_PATH}/host", room.place.relay_url))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(header::SEC_WEBSOCKET_KEY, &nonce);
        if let Some(key) = &room.key {
            request = request.bearer_auth(key);
        }
        let response = request
            .send()
            .await
            .map_err(|_| Problem::new("The relay cannot be reached."))?;
        if response.status() != StatusCode::SWITCHING_PROTOCOLS {
            return Err(refusal(response).await);
        }
        let nonsense = || Problem::new("This address does not answer like a bside relay.");
        let accept = response.headers().get(header::SEC_WEBSOCKET_ACCEPT);
        if accept.is_none_or(|accept| {
            accept.as_bytes() != derive_accept_key(nonce.as_bytes()).as_bytes()
        }) {
            return Err(nonsense());
        }
        let connection = response.upgrade().await.map_err(|_| Problem::lost())?;
        let config = WebSocketConfig::default()
            .read_buffer_size(8 * 1024)
            .max_message_size(Some(MAX_RELAY_MESSAGE_BYTES))
            .max_frame_size(Some(MAX_RELAY_MESSAGE_BYTES));
        let mut socket =
            WebSocketStream::from_raw_socket(connection, Role::Client, Some(config)).await;
        loop {
            match socket.next().await {
                Some(Ok(Message::Text(text))) => {
                    return match serde_json::from_str(&text) {
                        // The code goes into the QR code, so it must be nothing but a code.
                        Ok(ToHost::Welcome { jams: false, .. }) if is_jam => {
                            let _ = send(&mut socket, &ToRelay::End).await;
                            Err(Problem::after(
                                "This relay does not know Jams yet. It needs a newer bside.",
                                RETRY_UNSUPPORTED_AFTER,
                            ))
                        }
                        Ok(ToHost::Welcome { code, key, .. })
                            if is_room_code(&code) && key.len() <= MAX_KEY_CHARS =>
                        {
                            Ok((socket, code, key))
                        }
                        _ => Err(nonsense()),
                    };
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => return Err(Problem::lost()),
            }
        }
    }

    async fn serve(
        &self,
        socket: &mut Socket,
        room: &OwnRoom,
        wishes: &mut Wishes,
    ) -> Option<Problem> {
        let party = &self.state.party;
        let code = &room.place.party_code;
        let mut party_changes = party.subscribe_guest_updates();
        let mut player_changes = self.state.player.subscribe();
        // Others play along only in a Jam. A party does not need the exact time.
        let relay_url = room.place.relay_url.as_str();
        let clock = (room.place.is_jam).then(|| RelayClock::keep(self.http.clone(), relay_url));
        let mut offsets = clock.as_ref().map(RelayClock::offsets);
        let mut look_again = tokio::time::interval(LOOK_AGAIN_AFTER);
        // Tasks of their own: one that waits for the party must get on while we wait for it too.
        let mut working = JoinSet::new();
        let mut sent = Sent::default();
        let mut heard_at = Instant::now();
        let mut is_stale = true;
        let mut send_at = heard_at;
        loop {
            let mut outgoing = None;
            tokio::select! {
                () = wishes.changed_from(room) => {
                    let goodbye = async {
                        let _ = socket.send(message(&ToRelay::End)).await;
                        let _ = socket.close(None).await;
                    };
                    let _ = tokio::time::timeout(GOODBYE_TIMEOUT, goodbye).await;
                    return None;
                }
                received = socket.next() => {
                    heard_at = Instant::now();
                    match received {
                        Some(Ok(Message::Text(text))) => {
                            // Anything else is from a newer relay and does not concern us.
                            if let Ok(ToHost::Ask(ask)) = serde_json::from_str(&text) {
                                match self.has_capacity(&ask, working.len(), heard_at) {
                                    true => drop(working.spawn(answer(Arc::clone(party), code.clone(), ask))),
                                    false => outgoing = Some(busy(ask.id)),
                                }
                            }
                        }
                        Some(Ok(Message::Close(_)) | Err(_)) | None => {
                            return Some(Problem::lost());
                        }
                        Some(Ok(_)) => {}
                    }
                }
                // One that panicked has no answer. The relay does not wait for it forever.
                Some(done) = working.join_next() => outgoing = done.ok(),
                _ = party_changes.recv(), if !is_stale => is_stale = true,
                _ = player_changes.recv(), if !is_stale => is_stale = true,
                Ok(()) = async {
                    match &mut offsets {
                        Some(offsets) => offsets.changed().await,
                        None => std::future::pending().await,
                    }
                } => {
                    // What the relay has was converted with the old one.
                    sent.room = None;
                    is_stale = true;
                }
                _ = look_again.tick() => {
                    if heard_at.elapsed() > SILENCE_LIMIT {
                        return Some(Problem::lost());
                    }
                    is_stale = true;
                }
                () = tokio::time::sleep_until(send_at), if is_stale => {
                    let (states, is_complete) = news(party, code, &mut sent).await;
                    for mut state in states {
                        state.clock_offset_ms = clock.as_ref().and_then(RelayClock::offset_ms);
                        if !send(socket, &ToRelay::State(Box::new(state))).await {
                            return Some(Problem::lost());
                        }
                    }
                    is_stale = !is_complete;
                    send_at = Instant::now() + STATE_GAP;
                }
            }
            if let Some(answer) = outgoing
                && !send(socket, &answer).await
            {
                return Some(Problem::lost());
            }
        }
    }

    /// The relay limits its guests, but it is somebody else's computer.
    fn has_capacity(&self, ask: &Ask, working: usize, now: Instant) -> bool {
        let is_search = matches!(ask.action, GuestAction::Search { .. } | GuestAction::Lyrics);
        working < MAX_WORKING && (!is_search || self.searches.take((), now.into_std()).is_ok())
    }
}

fn message(message: &ToRelay) -> Message {
    Message::text(serde_json::to_string(message).unwrap_or_default())
}

/// Whether the message went out.
async fn send(socket: &mut Socket, content: &ToRelay) -> bool {
    let sent = tokio::time::timeout(SEND_TIMEOUT, socket.send(message(content))).await;
    matches!(sent, Ok(Ok(())))
}

/// What guests do not see yet, and whether that is all.
async fn news(party: &PartyManager, code: &str, sent: &mut Sent) -> (Vec<State>, bool) {
    let Some(view) = party.room_view(code).await else {
        return (Vec::new(), true);
    };
    let now = Instant::now();
    let mut guests = Vec::new();
    for guest in view.guests {
        let tag = guest.status.guest_id.clone();
        // Guests who are here without the relay are none of its business.
        if !is_guest_tag(&tag) {
            continue;
        }
        let you = You::from(guest);
        let is_known = sent
            .guests
            .get(&tag)
            .is_some_and(|(was, at)| was.still_shows(&you, now.duration_since(*at).as_secs()));
        if !is_known {
            sent.guests.insert(tag.clone(), (you.clone(), now));
            guests.push(Guest { guest: tag, you });
        }
    }
    let room = Room::from(view.room);
    let is_known = sent.room.as_ref().is_some_and(|was| was.still_shows(&room));
    let room = (!is_known && !view.is_changing).then_some(room);
    if room.is_some() {
        sent.room.clone_from(&room);
    }

    let sent_at_ms = Utc::now().timestamp_millis();
    let mut states = Vec::new();
    while !guests.is_empty() {
        let rest = guests.split_off(guests.len().min(MAX_GUESTS_PER_STATE));
        states.push(State {
            sent_at_ms,
            clock_offset_ms: None,
            room: None,
            guests: std::mem::replace(&mut guests, rest),
        });
    }
    // Last, so nobody sees a request of theirs as somebody else's.
    if room.is_some() {
        states.push(State {
            sent_at_ms,
            clock_offset_ms: None,
            room,
            guests: Vec::new(),
        });
    }
    (states, !view.is_changing)
}

fn busy(id: u64) -> ToRelay {
    let error = PartyError::rate_limited("The party is busy right now. Try again in a moment.", 3);
    ToRelay::Answer {
        id,
        answer: Box::new(refused(error)),
    }
}

fn refused(error: PartyError) -> Answer {
    Answer::Refused(Refusal {
        code: error.code.as_str().to_string(),
        message: error.message,
        retry_after_secs: error.retry_after_secs,
    })
}

async fn answer(party: Arc<PartyManager>, code: String, ask: Ask) -> ToRelay {
    let answer = act(&party, &code, &ask).await.unwrap_or_else(refused);
    ToRelay::Answer {
        id: ask.id,
        answer: Box::new(answer),
    }
}

/// Does what a guest asked for, if guests may.
pub(super) async fn act(party: &PartyManager, code: &str, ask: &Ask) -> Result<Answer, PartyError> {
    let invalid = |reason: &str| PartyError::new(PartyErrorCode::InvalidInput, reason);
    if !is_guest_tag(&ask.guest) {
        return Err(invalid("This is not a guest"));
    }
    let guest = ask.guest.as_str();
    let address = ask.address.to_string();
    let address = Some(address.as_str());
    let you = async || {
        let view = party.guest_view(code, guest).await;
        view.map(You::from)
            .ok_or_else(|| PartyError::new(PartyErrorCode::RoomNotFound, "This party is over"))
    };
    match ask.action.clone().checked().map_err(invalid)? {
        GuestAction::Join {
            name,
            listens,
            image_url,
        } => {
            party
                .guest_room_snapshot(code, guest, name.as_deref(), address)
                .await?;
            // At a party nobody hears the music without being there.
            if listens && party.is_jam() {
                party.jam_listen(code, guest, image_url).await?;
            }
            Ok(Answer::Joined { you: you().await? })
        }
        GuestAction::Lyrics => {
            let lyrics = party.guest_lyrics(code, guest, address).await?;
            // Leave room for the envelope. An oversized message would disconnect the whole party.
            if serde_json::to_vec(&lyrics).map_or(true, |v| {
                v.len() + 256 > super::wire::MAX_HOST_MESSAGE_BYTES
            }) {
                return Err(invalid("These lyrics are too long to share"));
            }
            Ok(Answer::Lyrics { lyrics })
        }
        GuestAction::Search { query } => {
            let found = party
                .guest_search(code, guest, address, &query, MAX_FOUND)
                .await?;
            Ok(Answer::Found {
                items: found.into_iter().map(FoundTrack::from).collect(),
            })
        }
        GuestAction::Queue(wish) if party.is_jam() => {
            let by = By::Guest(guest);
            let (hint, now) = (wish.hint(), wish.play_now);
            let (entry, _) = party
                .jam_queue_track(code, by, &wish.track_uri, hint, now)
                .await?;
            Ok(Answer::Queued {
                entry: entry.into(),
                you: you().await?,
            })
        }
        GuestAction::Queue(wish) => {
            let queued = party
                .guest_queue_track(
                    code,
                    guest,
                    wish.guest_name.as_deref(),
                    address,
                    &wish.track_uri,
                    wish.hint(),
                )
                .await?;
            Ok(Answer::Queued {
                entry: queued.entry.into(),
                you: you().await?,
            })
        }
        GuestAction::Control {
            what,
            position_ms,
            track_uri,
        } if !party.is_jam() => {
            let command = what.command(position_ms);
            let command = command.ok_or_else(|| invalid("This bside is too old for that"))?;
            party
                .guest_control(code, guest, address, command, track_uri.as_deref())
                .await?;
            Ok(Answer::Done {
                you: you().await.ok(),
                added: None,
                total: None,
            })
        }
        GuestAction::QueueAll { uri } if party.is_jam() => {
            let (added, total) = party
                .jam_queue_all(code, By::Guest(guest), &uri)
                .await?;
            Ok(Answer::Done {
                you: you().await.ok(),
                added: Some(added),
                total: Some(total),
            })
        }
        action => {
            let act = action.jam_act();
            let act = act.ok_or_else(|| invalid("This bside is too old for that"))?;
            party.jam_act(code, By::Guest(guest), act).await?;
            Ok(Answer::Done {
                you: you().await.ok(),
                added: None,
                total: None,
            })
        }
    }
}

/// The part of the relay's error answers that matters here.
#[derive(Deserialize)]
struct Refused {
    code: String,
}

async fn refusal(response: Response) -> Problem {
    let status = response.status();
    let retry_after = response
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok()?.parse().ok())
        .map(|secs: u64| Duration::from_secs(secs.clamp(1, 60 * 60)));
    // A proxy in front of the relay can refuse a request too, so the status alone says little.
    let code = read_capped(response, MAX_ERROR_BYTES)
        .await
        .and_then(|body| serde_json::from_slice::<Refused>(&body).ok())
        .map(|refused| refused.code);
    match (status, code.as_deref()) {
        (_, Some(UNKNOWN_KEY)) => Problem {
            forget_room: true,
            ..Problem::new("The relay does not know this party anymore.")
        },
        (StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED, _) => Problem::after(
            "This relay does not host parties yet.",
            RETRY_UNSUPPORTED_AFTER,
        ),
        (StatusCode::TOO_MANY_REQUESTS, _) => {
            let wait = retry_after.unwrap_or(RETRY_FULL_AFTER);
            let minutes = wait.as_secs().div_ceil(60);
            Problem::after(
                format!(
                    "Too many parties were started from here. bside tries again in {minutes} min."
                ),
                wait,
            )
        }
        (StatusCode::SERVICE_UNAVAILABLE, Some(_)) => Problem::after(
            "The relay has no room for more parties right now.",
            RETRY_FULL_AFTER,
        ),
        _ if status.is_success() || status.is_redirection() => Problem::after(
            "This address does not answer like a bside relay.",
            RETRY_UNSUPPORTED_AFTER,
        ),
        _ => Problem::new(format!("The relay answered with an error ({status}).")),
    }
}
