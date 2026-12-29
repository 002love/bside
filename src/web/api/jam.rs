//! The Jam page's API, and the way the ordinary player buttons mean the whole room during a Jam.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::body::{Body, to_bytes};
use axum::extract::{Query, Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::stream::{self, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};

use super::party::{resolve_host_display_name, resolve_host_image_url};
use super::stream::{Events, answer};
use crate::jam::{Effect, JamLook, JamManager, JamState};
use crate::listen_along::StopListenAlongRequest;
use crate::party::jam::JamAct;
use crate::party::{GuestTrackMetadataHint, PartyError, PartyErrorCode};
use crate::spotify::{PlayerSnapshot, QueueMove, QueueTarget, SearchTrackItem};
use crate::web::error::{ApiError, party_error_response};
use crate::web::player_hub::PlayerHub;
use crate::web::relay::party::member::RoomLink;
use crate::web::router::AppState;

type Failure = (StatusCode, Json<ApiError>);
type Answer = Result<Json<JamState>, Failure>;

/// As much as everywhere else: the order of a long playlist can be told as well.
const MAX_COMMAND_BYTES: usize = 2 * 1024 * 1024;
/// How long a button waits for our own Spotify to do what the room does.
const EFFECT_TIMEOUT: Duration = Duration::from_secs(4);

async fn current(state: &AppState) -> JamState {
    let jam = state.jam.state().await;
    JamState {
        can_start: state.embeds.jam_relay_server().is_some(),
        ..jam
    }
}

async fn done(state: &AppState, result: Result<(), PartyError>) -> Answer {
    result.map_err(party_error_response)?;
    Ok(Json(current(state).await))
}

pub(in crate::web) async fn api_jam_state(State(state): State<AppState>) -> Json<JamState> {
    Json(current(&state).await)
}

/// Everything that can change what the page shows.
struct Changes {
    jam: watch::Receiver<u64>,
    party: broadcast::Receiver<i64>,
    player: broadcast::Receiver<PlayerSnapshot>,
}

impl Changes {
    /// Returns `false` once nothing can change anymore. A receiver that missed something counts
    /// as a change.
    async fn next(&mut self) -> bool {
        use broadcast::error::RecvError::Closed;
        tokio::select! {
            changed = self.jam.changed() => changed.is_ok(),
            changed = self.party.recv() => !matches!(changed, Err(Closed)),
            changed = self.player.recv() => !matches!(changed, Err(Closed)),
        }
    }
}

pub(super) fn events(state: &AppState) -> Events {
    let changes = Changes {
        jam: state.jam.subscribe(),
        party: state.party.subscribe_guest_updates(),
        player: state.player.subscribe(),
    };
    let shown: Option<JamState> = None;
    stream::unfold(
        (state.clone(), changes, shown),
        |(state, mut changes, shown)| async move {
            let mut now = current(&state).await;
            while shown.as_ref() == Some(&now) {
                if !changes.next().await {
                    return None;
                }
                now = current(&state).await;
            }
            let data = serde_json::to_string(&now).unwrap_or_else(|_| "{}".to_string());
            let event = Event::default().event("jam").data(data);
            Some((Ok(event), (state, changes, Some(now))))
        },
    )
    .boxed()
}

pub(in crate::web) async fn api_jam_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    answer(events(&state))
}

pub(in crate::web) async fn api_jam_start(State(state): State<AppState>) -> Answer {
    if state.embeds.jam_relay_server().is_none() {
        let error = PartyError::new(PartyErrorCode::Offline, "There is no relay to use");
        return Err(party_error_response(error));
    }
    let host_name = resolve_host_display_name(&state).await;
    let image_url = resolve_host_image_url(&state).await;
    let started = state.jam.start(host_name, image_url).await;
    if started.is_ok() {
        stop_listening_along(&state).await;
    }
    done(&state, started).await
}

/// Two things cannot decide what our Spotify plays.
async fn stop_listening_along(state: &AppState) {
    let request = StopListenAlongRequest::default();
    state.listen_along.stop(request).await;
}

#[derive(Deserialize)]
pub(in crate::web) struct JoinBody {
    link: String,
    #[serde(default)]
    name: Option<String>,
}

fn invalid(message: &str) -> Failure {
    party_error_response(PartyError::new(PartyErrorCode::InvalidInput, message))
}

fn read_link(link: &str) -> Result<RoomLink, Failure> {
    RoomLink::parse(link)
        .ok_or_else(|| invalid("This is not a link to a Jam. It looks like https://…/p/ABCD2345."))
}

/// Whether a Jam goes through the relay this bside uses itself.
fn is_own_relay(state: &AppState, link: &RoomLink) -> bool {
    state.embeds.jam_relay_server().as_ref() == Some(&link.relay_url)
}

#[derive(Deserialize)]
pub(in crate::web) struct LookBody {
    link: String,
}

/// Who is in the Jam behind a link and what plays there, for the question whether to join.
///
/// Any website can open that question with a link of its own, and nobody has said yes to anything
/// at that point. So this never calls a server that this bside does not use anyway.
pub(in crate::web) async fn api_jam_look(
    State(state): State<AppState>,
    Json(body): Json<LookBody>,
) -> Result<Json<JamLook>, Failure> {
    let link = read_link(&body.link)?;
    Ok(Json(match is_own_relay(&state, &link) {
        true => state.jam.look(link).await,
        false => JamLook::default(),
    }))
}

pub(in crate::web) async fn api_jam_join(
    State(state): State<AppState>,
    Json(body): Json<JoinBody>,
) -> Answer {
    let link = read_link(&body.link)?;
    // Anybody can use a public demo, and it should not call addresses for them.
    if state.embeds.is_demo_mode() && !is_own_relay(&state, &link) {
        return Err(invalid("The demo can only join Jams of its own."));
    }
    let own_name = resolve_host_display_name(&state).await;
    let name = body.name.filter(|name| !name.trim().is_empty());
    let name = name.or(own_name).unwrap_or_default();
    let image_url = resolve_host_image_url(&state).await;
    let joined = state.jam.join(link, &name, image_url).await;
    if joined.is_ok() {
        stop_listening_along(&state).await;
    }
    done(&state, joined).await
}

pub(in crate::web) async fn api_jam_leave(State(state): State<AppState>) -> Json<JamState> {
    state.jam.leave().await;
    Json(current(&state).await)
}

pub(in crate::web) async fn api_jam_rejoin(State(state): State<AppState>) -> Answer {
    let result = state.jam.rejoin();
    done(&state, result).await
}

#[derive(Deserialize)]
pub(in crate::web) struct SettingsBody {
    everyone_controls: bool,
}

pub(in crate::web) async fn api_jam_settings(
    State(state): State<AppState>,
    Json(body): Json<SettingsBody>,
) -> Answer {
    let result = state.jam.set_everyone_controls(body.everyone_controls);
    done(&state, result.await).await
}

#[derive(Deserialize)]
pub(in crate::web) struct RemovePersonBody {
    guest_id: String,
}

pub(in crate::web) async fn api_jam_remove_person(
    State(state): State<AppState>,
    Json(body): Json<RemovePersonBody>,
) -> Answer {
    let result = state.jam.remove(&body.guest_id).await;
    done(&state, result).await
}

#[derive(Deserialize)]
pub(in crate::web) struct AddSongBody {
    track_uri: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    artist_name: Option<String>,
    #[serde(default)]
    cover_url: Option<String>,
    #[serde(default)]
    duration_ms: Option<i64>,
    #[serde(default)]
    play_now: bool,
}

pub(in crate::web) async fn api_jam_queue(
    State(state): State<AppState>,
    Json(body): Json<AddSongBody>,
) -> Answer {
    let hint = GuestTrackMetadataHint {
        name: body.name,
        artist_name: body.artist_name,
        album_name: None,
        cover_url: body.cover_url,
        duration_ms: body.duration_ms,
    };
    let result = state.jam.queue(&body.track_uri, hint, body.play_now).await;
    done(&state, result).await
}

#[derive(Deserialize)]
pub(in crate::web) struct PlayQueueItemBody {
    index: usize,
    uri: String,
    #[serde(default)]
    uid: Option<String>,
}

pub(in crate::web) async fn api_jam_play_queue_item(
    State(state): State<AppState>,
    Json(body): Json<PlayQueueItemBody>,
) -> Answer {
    let target = QueueTarget {
        index: body.index,
        uri: body.uri,
        uid: body.uid,
    };
    let result = state.jam.act(JamAct::PlayQueueItem(target)).await;
    done(&state, result).await
}

#[derive(Deserialize)]
pub(in crate::web) struct MoveSongBody {
    /// Legacy attribution ID move.
    #[serde(default)]
    id: Option<u64>,
    /// Legacy target attribution ID (`None` = end of queued section).
    #[serde(default)]
    before: Option<u64>,
    /// Full-queue move (supports both manually queued and upcoming context items).
    #[serde(default)]
    queue_id: Option<String>,
    #[serde(default)]
    track_uri: Option<String>,
    #[serde(default)]
    from_index: Option<usize>,
    #[serde(default)]
    before_queue_id: Option<String>,
    #[serde(default)]
    before_track_uri: Option<String>,
    #[serde(default)]
    to_index: Option<usize>,
}

pub(in crate::web) async fn api_jam_move_song(
    State(state): State<AppState>,
    Json(body): Json<MoveSongBody>,
) -> Answer {
    let act = match (body.from_index, body.to_index) {
        (Some(from_index), Some(to_index)) => {
            let Some(track_uri) = body
                .track_uri
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
            else {
                return Err(invalid("track_uri must not be empty"));
            };
            JamAct::MoveItem(QueueMove {
                queue_id: body.queue_id,
                track_uri,
                from_index,
                before_queue_id: body.before_queue_id,
                before_track_uri: body.before_track_uri,
                to_index,
            })
        }
        (None, None) => {
            let Some(id) = body.id else {
                return Err(invalid("Provide from_index/to_index with track_uri, or id"));
            };
            JamAct::Move {
                id,
                before: body.before,
            }
        }
        _ => return Err(invalid("from_index and to_index must be provided together")),
    };
    let result = state.jam.act(act).await;
    done(&state, result).await
}

#[derive(Deserialize)]
pub(in crate::web) struct RemoveSongBody {
    #[serde(default)]
    id: Option<u64>,
    #[serde(default)]
    queue_id: Option<String>,
    #[serde(default)]
    track_uri: Option<String>,
}

pub(in crate::web) async fn api_jam_remove_song(
    State(state): State<AppState>,
    Json(body): Json<RemoveSongBody>,
) -> Answer {
    let result = state
        .jam
        .act(JamAct::Remove {
            id: body.id,
            queue_id: body.queue_id,
            track_uri: body.track_uri,
        })
        .await;
    done(&state, result).await
}

pub(in crate::web) async fn api_jam_clear_queue(State(state): State<AppState>) -> Answer {
    let result = state.jam.act(JamAct::ClearQueue).await;
    done(&state, result).await
}

#[derive(Deserialize)]
pub(in crate::web) struct SearchQuery {
    #[serde(default)]
    q: String,
}

#[derive(Serialize)]
pub(in crate::web) struct SearchAnswer {
    items: Vec<SearchTrackItem>,
}

pub(in crate::web) async fn api_jam_search(
    State(state): State<AppState>,
    Query(query): Query<SearchQuery>,
) -> Result<Json<SearchAnswer>, Failure> {
    let items = state.jam.search(&query.q).await;
    let items = items.map_err(party_error_response)?;
    Ok(Json(SearchAnswer { items }))
}

// --- The ordinary player buttons -----------------------------------------------------------------

/// What [`player_commands_for_the_room`] needs.
#[derive(Clone)]
pub(crate) struct JamCommands {
    pub(crate) jam: Arc<JamManager>,
    pub(crate) player: Arc<PlayerHub>,
}

/// During a Jam, `POST /api/player/…` means the room, so every button in the dashboard, the tray
/// and other apps does what people expect of it.
pub(crate) async fn player_commands_for_the_room(
    State(commands): State<JamCommands>,
    request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    let path = path.strip_prefix("/api").unwrap_or(path);
    let command = path.strip_prefix("/player/").map(str::to_string);
    let Some(command) = command.filter(|_| request.method() == Method::POST) else {
        return next.run(request).await;
    };
    if !commands.jam.is_on() {
        return next.run(request).await;
    }
    let (parts, body) = request.into_parts();
    let Ok(body) = to_bytes(body, MAX_COMMAND_BYTES).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let arguments = serde_json::from_slice(&body).unwrap_or(Value::Null);
    match commands.jam.take_command(&command, &arguments).await {
        None => next.run(Request::from_parts(parts, Body::from(body))).await,
        Some(Err(err)) => party_error_response(err).into_response(),
        Some(Ok(effect)) => {
            let player = commands.player_after(effect).await;
            let answer = match effect {
                Effect::QueuedAll { added, total } => json!({
                    "ok": true,
                    "device_id": player.active_device_id.clone().unwrap_or_default(),
                    "player": player,
                    "added": added,
                    "total": total,
                }),
                _ => json!({
                    "ok": true,
                    "device_id": player.active_device_id.clone().unwrap_or_default(),
                    "player": player,
                }),
            };
            Json(answer).into_response()
        }
    }
}

impl JamCommands {
    /// Our own player, as soon as it does what the room was asked for. Without the wait the
    /// button would jump back for a moment.
    async fn player_after(&self, effect: Effect) -> PlayerSnapshot {
        let wants_music = match effect {
            Effect::Silence => false,
            Effect::Music => true,
            Effect::QueuedAll { .. } | Effect::Other => return self.player.snapshot().await,
        };
        let mut changes = self.player.subscribe();
        let effect = async {
            loop {
                let player = self.player.snapshot().await;
                if (player.is_playing && !player.is_paused) == wants_music {
                    return;
                }
                let _ = changes.recv().await;
            }
        };
        let _ = tokio::time::timeout(EFFECT_TIMEOUT, effect).await;
        self.player.snapshot().await
    }
}
