//! The relay's routes for parties.
//!
//! | Route | Who | What |
//! | --- | --- | --- |
//! | `GET /api/v1/party/host` | the host's bside | opens a room, for as long as the WebSocket lives |
//! | `GET /api/v1/party/clock` | everyone in a Jam | the relay's time |
//! | `GET /p/{code}` | guests | the page |
//! | `GET /p/assets/{file}` | guests | what the page loads |
//! | `GET /p/{code}/look` | everyone with the link | who is in the Jam and what plays, without joining |
//! | `POST /p/{code}/join` | guests | enters the room or changes the name |
//! | `POST /p/{code}/search`, `queue` | guests who joined | finds or adds a track |
//! | `POST /p/{code}/lyrics` | guests who joined | words of the current song |
//! | `POST /p/{code}/act` | people in a Jam, guests the host lets control the music | everything else they can do |
//! | `GET /p/{code}/stream` | guests who joined | the room as an event stream |
//!
//! Names and searches travel in bodies and the guest's id in a cookie, never in an address:
//! proxies tend to log those.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade, close_code};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio::time::MissedTickBehavior;

use crate::party::{PartyError, PartyErrorCode};
use crate::web::error::{ApiError, api_not_found, party_error_response};
use crate::web::guard::{extract_bearer_token, is_cross_site_fetch, is_forwarded_https};
use crate::web::relay::limits::{ClientIp, Limiter};
use crate::web::static_files::GuestPage;

use super::clock::Now;
use super::rooms::{GUEST_ID_CHARS, Parties, Refused, Room, new_guest_id};
use super::wire::{
    Answer, FoundTrack, GuestAction, MAX_GUEST_BODY_BYTES, MAX_HOST_MESSAGE_BYTES, Request, ToHost,
    ToRelay, Wish, You,
};
use super::{GUEST_PATH, PARTY_API_PATH, until_true};

/// Nobody but this page reads it, and the demo on the shared relay's host has another name for its
/// own. The path keeps them out of each other's requests.
pub(super) const GUEST_COOKIE: &str = "bside_relay_guest";
const GUEST_COOKIE_SECS: u32 = 24 * 60 * 60;

/// Cloudflare closes connections after 100 silent seconds.
const PING_EVERY: Duration = Duration::from_secs(25);
const SILENCE_LIMIT: Duration = Duration::from_secs(70);
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
/// Messages a host may send per window, besides answers. More of them wait, which slows the host
/// down.
const HOST_MESSAGES: (usize, Duration) = (100, Duration::from_secs(5));

/// Covers come from Spotify, everything else from here.
const PAGE_POLICY: &str = "default-src 'none'; script-src 'self'; connect-src 'self'; \
    style-src 'self' 'unsafe-inline'; \
    font-src 'self'; \
    img-src 'self' data: blob: https://i.scdn.co https://mosaic.scdn.co; \
    base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

#[derive(Clone)]
struct PartyState {
    parties: Arc<Parties>,
    client_ip: ClientIp,
}

pub fn party_router(parties: Arc<Parties>, client_ip: ClientIp) -> Router {
    let guests = Router::new()
        .route("/assets/{file}", get(asset))
        .route("/{code}", get(page))
        .route("/{code}/", get(page))
        .route("/{code}/look", get(look))
        .route("/{code}/join", post(join))
        .route("/{code}/search", post(search))
        .route("/{code}/lyrics", post(lyrics))
        .route("/{code}/queue", post(queue))
        .route("/{code}/act", post(act))
        .route("/{code}/stream", get(stream))
        .fallback(api_not_found)
        .layer(DefaultBodyLimit::max(MAX_GUEST_BODY_BYTES));
    Router::new()
        .route(&format!("{PARTY_API_PATH}/host"), get(host))
        .route(&format!("{PARTY_API_PATH}/clock"), get(clock))
        .nest(GUEST_PATH, guests)
        .with_state(PartyState { parties, client_ip })
}

// --- For the host's bside ------------------------------------------------------------------------

async fn host(
    State(state): State<PartyState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    socket: WebSocketUpgrade,
) -> Result<Response, Failure> {
    // Only programs open rooms. A web page could spend the allowance of everyone who visits it.
    if headers.contains_key(header::ORIGIN) {
        return Err(Failure::cross_site());
    }
    let key = match extract_bearer_token(&headers) {
        Some(Ok(key)) => Some(key),
        Some(Err(())) => return Err(Failure::unknown_key()),
        None => None,
    };
    let visitor = state.client_ip.of(peer.ip(), &headers);
    let room = match state.parties.open(key, visitor, Instant::now()) {
        Err(Refused::Unknown) => return Err(Failure::unknown_key()),
        opened => opened?,
    };
    Ok(socket
        .read_buffer_size(8 * 1024)
        .max_message_size(MAX_HOST_MESSAGE_BYTES)
        .max_frame_size(MAX_HOST_MESSAGE_BYTES)
        .on_upgrade(move |socket| serve_host(state.parties, room, socket)))
}

async fn serve_host(parties: Arc<Parties>, room: Arc<Room>, mut socket: WebSocket) {
    let (to_host, mut questions) = mpsc::channel(32);
    let line = room.connect(to_host);
    let mut stopping = parties.stopping();
    let mut ping = tokio::time::interval(PING_EVERY);
    ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut heard_at = Instant::now();
    let pace = Limiter::new(HOST_MESSAGES.0, HOST_MESSAGES.1);

    let welcome = ToHost::Welcome {
        code: room.code().to_string(),
        key: parties.key_of(&room),
        jams: true,
    };
    let mut goodbye = None;
    let mut is_open = send(&mut socket, message(&welcome)).await;
    while is_open {
        tokio::select! {
            question = questions.recv() => match question {
                Some(question) => is_open = send(&mut socket, message(&question)).await,
                // The host has connected again, or the party was ended.
                None => {
                    goodbye = Some((close_code::POLICY, "replaced"));
                    break;
                }
            },
            received = socket.recv() => {
                heard_at = Instant::now();
                match received {
                    Some(Ok(Message::Text(text))) => {
                        let mut was_asked_for = false;
                        // Messages from a newer bside that make no sense here are skipped.
                        match serde_json::from_str(&text) {
                            Ok(ToRelay::State(update)) => {
                                room.update(line, *update, heard_at, parties.now_ms());
                            }
                            Ok(ToRelay::Answer { id, answer }) => {
                                was_asked_for = room.answer(line, id, *answer);
                            }
                            Ok(ToRelay::End) => {
                                parties.close(&room);
                                goodbye = Some((close_code::NORMAL, "over"));
                                break;
                            }
                            Ok(ToRelay::Unknown) | Err(_) => {}
                        }
                        if !was_asked_for
                            && let Err(wait) = pace.take((), heard_at)
                        {
                            tokio::time::sleep(wait).await;
                        }
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => {}
                }
            }
            _ = ping.tick() => {
                is_open = heard_at.elapsed() < SILENCE_LIMIT
                    && send(&mut socket, Message::Ping(Bytes::new())).await;
            }
            () = until_true(&mut stopping) => {
                goodbye = Some((close_code::RESTART, "restarting"));
                break;
            }
        }
    }
    room.disconnect(line, Instant::now());
    if let Some((code, reason)) = goodbye {
        let frame = CloseFrame {
            code,
            reason: reason.into(),
        };
        send(&mut socket, Message::Close(Some(frame))).await;
    }
}

/// What time it is here. Whoever asks can tell how long the answer took.
async fn clock(State(state): State<PartyState>) -> Response {
    let now_ms = state.parties.now_ms();
    fresh(Now { now_ms })
}

fn message(message: &ToHost) -> Message {
    Message::text(serde_json::to_string(message).unwrap_or_default())
}

/// Whether the message went out.
async fn send(socket: &mut WebSocket, message: Message) -> bool {
    let sent = tokio::time::timeout(SEND_TIMEOUT, socket.send(message)).await;
    matches!(sent, Ok(Ok(())))
}

// --- For guests ----------------------------------------------------------------------------------

async fn page() -> Response {
    // The page finds out by itself whether there is such a party.
    let Some(html) = GuestPage::html() else {
        return (StatusCode::SERVICE_UNAVAILABLE, "Web UI assets not built.").into_response();
    };
    let headers = [
        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
        (header::CACHE_CONTROL, "no-store"),
        (header::CONTENT_SECURITY_POLICY, PAGE_POLICY),
        (header::REFERRER_POLICY, "same-origin"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ];
    let mut response = (headers, html).into_response();
    response
        .headers_mut()
        .insert("x-robots-tag", HeaderValue::from_static("noindex"));
    response
}

async fn asset(Path(file): Path<String>) -> Response {
    match GuestPage::asset(&file) {
        Some((content_type, bytes)) => {
            // The name of a file changes with what is in it.
            let headers = [
                (header::CONTENT_TYPE, content_type.as_str()),
                (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ];
            (headers, bytes).into_response()
        }
        None => {
            let headers = [(header::CACHE_CONTROL, "no-store")];
            (StatusCode::NOT_FOUND, headers, "Not found").into_response()
        }
    }
}

/// Who sent a request, and to which party.
struct Visit {
    room: Arc<Room>,
    visitor: IpAddr,
    /// The cookie's value, if there was a valid one.
    guest_id: Option<String>,
}

impl PartyState {
    fn visit(&self, code: &str, peer: SocketAddr, headers: &HeaderMap) -> Result<Visit, Failure> {
        if is_cross_site_fetch(headers) {
            return Err(Failure::cross_site());
        }
        let visitor = self.client_ip.of(peer.ip(), headers);
        let guest_id = guest_cookie(headers);
        let tag = guest_id.as_ref().map(|id| self.parties.tag_of(id));
        let room = self
            .parties
            .find(code, tag.as_deref(), visitor, Instant::now())?;
        Ok(Visit {
            room,
            visitor,
            guest_id,
        })
    }

    /// Lets someone who has joined act.
    async fn act(
        &self,
        code: &str,
        peer: SocketAddr,
        headers: &HeaderMap,
        action: GuestAction,
    ) -> Result<Answer, Failure> {
        let visit = self.visit(code, peer, headers)?;
        let guest = self.known_guest(&visit)?;
        ask(&visit, &guest, action).await
    }

    fn known_guest(&self, visit: &Visit) -> Result<String, Failure> {
        let tag = visit.guest_id.as_ref().map(|id| self.parties.tag_of(id));
        tag.filter(|tag| visit.room.knows(tag))
            .ok_or(Failure::from(Refused::NotJoined))
    }
}

async fn ask(visit: &Visit, guest: &str, action: GuestAction) -> Result<Answer, Failure> {
    let action = action.checked().map_err(Failure::invalid)?;
    let answer = visit.room.ask(guest, visit.visitor, action, Instant::now());
    accepted(answer.await?)
}

/// What the host would not do is as much a failure as what the relay would not pass on.
fn accepted(answer: Answer) -> Result<Answer, Failure> {
    match answer {
        Answer::Refused(refusal) => {
            let code = serde_json::from_value(refusal.code.into());
            Err(Failure::from_host(PartyError {
                code: code.unwrap_or(PartyErrorCode::CommandFailed),
                message: refusal.message,
                retry_after_secs: refusal.retry_after_secs,
            }))
        }
        answer => Ok(answer),
    }
}

/// For a bside that asks its owner whether they want to join. The host does not hear of it.
async fn look(
    State(state): State<PartyState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(code): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    let visit = state.visit(&code, peer, &headers)?;
    let look = state
        .parties
        .look(&visit.room, visit.visitor, Instant::now())?;
    Ok(fresh(look))
}

#[derive(Deserialize)]
struct JoinBody {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    listens: bool,
    #[serde(default)]
    image_url: Option<String>,
}

#[derive(Serialize)]
struct Joined {
    you: You,
}

async fn join(
    State(state): State<PartyState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(code): Path<String>,
    headers: HeaderMap,
    Json(body): Json<JoinBody>,
) -> Result<Response, Failure> {
    let visit = state.visit(&code, peer, &headers)?;
    let guest_id = visit.guest_id.clone().unwrap_or_else(new_guest_id);
    let tag = state.parties.tag_of(&guest_id);
    if !visit.room.knows(&tag) {
        state
            .parties
            .admit(&visit.room, visit.visitor, Instant::now())?;
    }
    let action = GuestAction::Join {
        name: body.name,
        listens: body.listens,
        image_url: body.image_url,
    };
    let Answer::Joined { you } = ask(&visit, &tag, action).await? else {
        return Err(Failure::nonsense());
    };
    visit.room.remember(&tag, you.clone(), Instant::now());

    let secure = match is_forwarded_https(&headers) {
        true => "; Secure",
        false => "",
    };
    let cookie = format!(
        "{GUEST_COOKIE}={guest_id}; Path={GUEST_PATH}/; HttpOnly; SameSite=Lax; \
         Max-Age={GUEST_COOKIE_SECS}{secure}"
    );
    let headers = [(header::SET_COOKIE, cookie)];
    Ok((headers, fresh(Joined { you })).into_response())
}

#[derive(Deserialize)]
struct SearchBody {
    query: String,
}

#[derive(Serialize)]
struct Found {
    items: Vec<FoundTrack>,
}

async fn lyrics(
    State(state): State<PartyState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(code): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    let visit = state.visit(&code, peer, &headers)?;
    let guest = state.known_guest(&visit)?;
    let words = visit.room.words(&guest, visit.visitor, Instant::now());
    match accepted(words.await?)? {
        Answer::Lyrics { lyrics } => Ok(fresh(serde_json::json!({
            "lyrics": lyrics, "now_ms": state.parties.now_ms(),
        }))),
        _ => Err(Failure::nonsense()),
    }
}

async fn search(
    State(state): State<PartyState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(code): Path<String>,
    headers: HeaderMap,
    Json(SearchBody { query }): Json<SearchBody>,
) -> Result<Response, Failure> {
    let action = GuestAction::Search { query };
    match state.act(&code, peer, &headers, action).await? {
        Answer::Found { items } => Ok(fresh(Found { items })),
        _ => Err(Failure::nonsense()),
    }
}

#[derive(Serialize)]
struct Queued {
    entry: Request,
    you: You,
}

async fn queue(
    State(state): State<PartyState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(code): Path<String>,
    headers: HeaderMap,
    Json(wish): Json<Wish>,
) -> Result<Response, Failure> {
    let action = GuestAction::Queue(wish);
    match state.act(&code, peer, &headers, action).await? {
        Answer::Queued { entry, you } => Ok(fresh(Queued { entry, you })),
        _ => Err(Failure::nonsense()),
    }
}

#[derive(Serialize)]
struct Done {
    you: Option<You>,
    #[serde(skip_serializing_if = "Option::is_none")]
    added: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<usize>,
}

async fn act(
    State(state): State<PartyState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(code): Path<String>,
    headers: HeaderMap,
    Json(action): Json<GuestAction>,
) -> Result<Response, Failure> {
    if action.jam_act().is_none() {
        return Err(Failure::invalid("This relay does not know how to do that"));
    }
    match state.act(&code, peer, &headers, action).await? {
        Answer::Done { you, added, total } => Ok(fresh(Done { you, added, total })),
        _ => Err(Failure::nonsense()),
    }
}

async fn stream(
    State(state): State<PartyState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(code): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    let visit = state.visit(&code, peer, &headers)?;
    let guest = state.known_guest(&visit)?;
    let watcher = state.parties.watch(&visit.room, &guest)?;
    let events = futures_util::stream::unfold(watcher, |watcher| watcher.next());
    let headers = [
        (header::CONTENT_TYPE, "text/event-stream"),
        // Without `no-transform` a proxy may collect the events to compress them.
        (header::CACHE_CONTROL, "no-store, no-transform"),
    ];
    let mut response = (headers, Body::from_stream(events)).into_response();
    response
        .headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(response)
}

fn guest_cookie(headers: &HeaderMap) -> Option<String> {
    let pairs = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'));
    pairs
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == GUEST_COOKIE)
        .map(|(_, id)| id.to_string())
        .filter(|id| {
            id.len() == GUEST_ID_CHARS
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
}

fn fresh(body: impl Serialize) -> Response {
    ([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

// --- Errors --------------------------------------------------------------------------------------

/// Tells the host's bside that its room key is worth nothing here.
pub const UNKNOWN_KEY: &str = "unknown_room_key";

struct Failure {
    status: StatusCode,
    code: String,
    error: String,
    retry_after_secs: Option<u64>,
}

impl Failure {
    fn new(status: StatusCode, code: &str, error: &str) -> Self {
        Self {
            status,
            code: code.to_string(),
            error: error.to_string(),
            retry_after_secs: None,
        }
    }

    fn cross_site() -> Self {
        let error = "Cross-origin request rejected";
        Self::new(StatusCode::FORBIDDEN, "forbidden_origin", error)
    }

    fn unknown_key() -> Self {
        let error = "This room key is not from this relay";
        Self::new(StatusCode::UNAUTHORIZED, UNKNOWN_KEY, error)
    }

    fn invalid(error: &'static str) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_input", error)
    }

    fn nonsense() -> Self {
        let error = "The host’s bside gave an answer that makes no sense";
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "command_failed", error)
    }

    fn from_host(err: PartyError) -> Self {
        let (status, Json(body)) = party_error_response(err);
        Self {
            // Cloudflare puts a page of its own in place of a 502.
            status: match status {
                StatusCode::BAD_GATEWAY => StatusCode::INTERNAL_SERVER_ERROR,
                status => status,
            },
            code: body.code.unwrap_or_default(),
            error: body.error,
            retry_after_secs: body.retry_after_secs,
        }
    }
}

impl From<Refused> for Failure {
    fn from(refused: Refused) -> Self {
        let (status, code, error) = match refused {
            Refused::Unknown => (
                StatusCode::NOT_FOUND,
                "room_not_found",
                "The host ended the party or made a new link.",
            ),
            Refused::HostAway => (
                StatusCode::SERVICE_UNAVAILABLE,
                "host_away",
                "The host’s bside is offline right now.",
            ),
            Refused::HostSlow => (
                StatusCode::SERVICE_UNAVAILABLE,
                "host_slow",
                "The host’s bside takes too long to answer. Try again.",
            ),
            Refused::NotJoined => (
                StatusCode::UNAUTHORIZED,
                "not_joined",
                "Join the party first.",
            ),
            Refused::Removed => (
                StatusCode::FORBIDDEN,
                "guest_blocked",
                "The host removed you.",
            ),
            Refused::TooMany(_) => (
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                "Too many requests. Wait a moment and try again.",
            ),
            Refused::RoomFull => (
                StatusCode::SERVICE_UNAVAILABLE,
                "room_full",
                "This party has no room for more guests.",
            ),
            Refused::RelayFull => (
                StatusCode::SERVICE_UNAVAILABLE,
                "relay_full",
                "This relay has no room for more parties right now.",
            ),
        };
        let retry_after_secs = match refused {
            Refused::TooMany(wait) => Some(wait.as_secs() + 1),
            _ => None,
        };
        Self {
            retry_after_secs,
            ..Self::new(status, code, error)
        }
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let body = Json(ApiError {
            error: self.error,
            code: Some(self.code),
            retry_after_secs: self.retry_after_secs,
        });
        let headers = [(header::CACHE_CONTROL, "no-store")];
        let mut response = (self.status, headers, body).into_response();
        if let Some(secs) = self.retry_after_secs {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(secs));
        }
        response
    }
}
