//! The Jam page's API, and the way the ordinary player buttons mean the whole room during a Jam.

use std::convert::Infallible;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::body::{Body, Bytes, to_bytes};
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
use super::query::run_db;
use super::stream::{Events, answer};
use crate::db::Database;
use crate::jam::spotify::service_error_to_party_error;
use crate::jam::{
    Effect, JAM_PROTOCOL_SETTINGS_KEY, JamLook, JamManager, JamProtocol, JamState,
};
use crate::listen_along::StopListenAlongRequest;
use crate::party::jam::JamAct;
use crate::party::{GuestTrackMetadataHint, PartyError, PartyErrorCode};
use crate::spotify::social_connect::{parse_spotify_jam_link, resolve_spotify_jam_token};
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

/// Loads the persisted default Jam protocol from SQLite `app_settings` (defaults to `Bside`).
#[allow(dead_code)]
pub(in crate::web) fn load_jam_protocol(db_path: &Path) -> JamProtocol {
    Database::open(db_path)
        .map(|db| load_jam_protocol_from_db(&db))
        .unwrap_or(JamProtocol::Bside)
}

pub(in crate::web) fn load_jam_protocol_from_db(db: &Database) -> JamProtocol {
    db.get_setting_json::<JamProtocol>(JAM_PROTOCOL_SETTINGS_KEY)
        .ok()
        .flatten()
        .unwrap_or(JamProtocol::Bside)
}

async fn save_jam_protocol(state: &AppState, protocol: JamProtocol) -> Result<(), Failure> {
    run_db(Arc::clone(&state.db_path), move |db| {
        db.set_setting_json(JAM_PROTOCOL_SETTINGS_KEY, &protocol)
    })
    .await
}

async fn current(state: &AppState) -> JamState {
    let mut jam = state.jam.state().await;
    let can_start_bside = state.embeds.jam_relay_server().is_some();
    let can_start_spotify =
        !state.embeds.is_demo_mode() && state.player.has_spotify_session().await;
    jam.can_start_bside = can_start_bside;
    jam.can_start_spotify = can_start_spotify;
    jam.can_start = match jam.preferred_protocol {
        JamProtocol::Bside => can_start_bside,
        JamProtocol::Spotify => can_start_spotify,
    };
    jam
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
    session: watch::Receiver<u64>,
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
            changed = self.session.changed() => changed.is_ok(),
        }
    }
}

pub(super) fn events(state: &AppState) -> Events {
    let changes = Changes {
        jam: state.jam.subscribe(),
        party: state.party.subscribe_guest_updates(),
        player: state.player.subscribe(),
        session: state.player.subscribe_session(),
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

#[derive(Default, Deserialize)]
pub(in crate::web) struct StartBody {
    #[serde(default)]
    protocol: Option<JamProtocol>,
    #[serde(default)]
    replace_active: bool,
}

pub(in crate::web) async fn api_jam_start(State(state): State<AppState>, body: Bytes) -> Answer {
    let req: StartBody = if body.iter().all(u8::is_ascii_whitespace) {
        StartBody::default()
    } else {
        serde_json::from_slice(&body)
            .map_err(|_| invalid("Invalid JSON body for starting a Jam."))?
    };

    let target = req
        .protocol
        .unwrap_or_else(|| state.jam.preferred_protocol());

    // Validate prerequisites before potentially leaving an active Jam.
    match target {
        JamProtocol::Bside => {
            if state.embeds.jam_relay_server().is_none() {
                let error = PartyError::new(PartyErrorCode::Offline, "There is no relay to use");
                return Err(party_error_response(error));
            }
        }
        JamProtocol::Spotify => {
            if state.embeds.is_demo_mode() {
                return Err(invalid("Spotify Jam is not available in demo mode."));
            }
            if !state.player.has_spotify_session().await {
                let error = PartyError::new(
                    PartyErrorCode::Unauthenticated,
                    "Connect your Spotify account to start a Spotify Jam.",
                );
                return Err(party_error_response(error));
            }
        }
    }

    if state.jam.is_on() {
        if !req.replace_active {
            let error = PartyError::new(
                PartyErrorCode::Busy,
                "You are already in a Jam. Leave it or confirm switching first.",
            );
            return Err(party_error_response(error));
        }
        state.jam.leave().await.map_err(party_error_response)?;
    }

    let started = match target {
        JamProtocol::Bside => {
            let host_name = resolve_host_display_name(&state).await;
            let image_url = resolve_host_image_url(&state).await;
            state.jam.start(host_name, image_url).await
        }
        JamProtocol::Spotify => state.jam.start_spotify(state.soloist.as_ref()).await,
    };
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
    shared_speaker: bool,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    replace_active: bool,
}

fn invalid(message: &str) -> Failure {
    party_error_response(PartyError::new(PartyErrorCode::InvalidInput, message))
}

enum ParsedJamLink {
    Bside(RoomLink),
    Spotify,
}

fn parse_jam_link(link: &str) -> Result<ParsedJamLink, Failure> {
    if let Some(room) = RoomLink::parse(link) {
        return Ok(ParsedJamLink::Bside(room));
    }
    if parse_spotify_jam_link(link).is_some() {
        return Ok(ParsedJamLink::Spotify);
    }
    Err(invalid(
        "This is not a link to a Jam. Paste a bside Jam link or a Spotify Jam link.",
    ))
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
    match parse_jam_link(&body.link)? {
        ParsedJamLink::Bside(link) => Ok(Json(match is_own_relay(&state, &link) {
            true => state.jam.look(link).await,
            false => JamLook {
                protocol: JamProtocol::Bside,
                ..Default::default()
            },
        })),
        ParsedJamLink::Spotify => {
            if state.embeds.is_demo_mode() {
                return Err(invalid("Spotify Jam is not available in demo mode."));
            }
            let look = state
                .jam
                .look_spotify(&body.link)
                .await
                .map_err(party_error_response)?;
            Ok(Json(look))
        }
    }
}

pub(in crate::web) async fn api_jam_join(
    State(state): State<AppState>,
    Json(body): Json<JoinBody>,
) -> Answer {
    match parse_jam_link(&body.link)? {
        ParsedJamLink::Bside(link) => {
            // Anybody can use a public demo, and it should not call addresses for them.
            if state.embeds.is_demo_mode() && !is_own_relay(&state, &link) {
                return Err(invalid("The demo can only join Jams of its own."));
            }
            if state.jam.is_same_bside_member(&link) {
                return Ok(Json(current(&state).await));
            }
            if state.jam.is_on() {
                if !body.replace_active {
                    let error = PartyError::new(
                        PartyErrorCode::Busy,
                        "You are already in a Jam. Leave it or confirm switching first.",
                    );
                    return Err(party_error_response(error));
                }
                state.jam.leave().await.map_err(party_error_response)?;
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
        ParsedJamLink::Spotify => {
            if state.embeds.is_demo_mode() {
                return Err(invalid("Spotify Jam is not available in demo mode."));
            }
            if !state.player.has_spotify_session().await {
                let error = PartyError::new(
                    PartyErrorCode::Unauthenticated,
                    "Connect your Spotify account to join a Spotify Jam.",
                );
                return Err(party_error_response(error));
            }
            let token = resolve_spotify_jam_token(&body.link)
                .await
                .map_err(|err| party_error_response(service_error_to_party_error(err)))?;
            if state.jam.is_same_spotify_jam(&token) {
                return Ok(Json(current(&state).await));
            }
            if state.jam.is_on() {
                if !body.replace_active {
                    let error = PartyError::new(
                        PartyErrorCode::Busy,
                        "You are already in a Jam. Leave it or confirm switching first.",
                    );
                    return Err(party_error_response(error));
                }
                state.jam.leave().await.map_err(party_error_response)?;
            }
            let joined = state
                .jam
                .join_spotify(&token, body.shared_speaker, state.soloist.as_ref())
                .await;
            if joined.is_ok() {
                stop_listening_along(&state).await;
            }
            done(&state, joined).await
        }
    }
}

pub(in crate::web) async fn api_jam_leave(State(state): State<AppState>) -> Answer {
    let result = state.jam.leave().await;
    done(&state, result).await
}

pub(in crate::web) async fn api_jam_rejoin(State(state): State<AppState>) -> Answer {
    let result = state.jam.rejoin().await;
    done(&state, result).await
}

#[derive(Deserialize)]
pub(in crate::web) struct SettingsBody {
    #[serde(default)]
    everyone_controls: Option<bool>,
    #[serde(default)]
    preferred_protocol: Option<JamProtocol>,
}

pub(in crate::web) async fn api_jam_settings(
    State(state): State<AppState>,
    Json(body): Json<SettingsBody>,
) -> Answer {
    if let Some(protocol) = body.preferred_protocol {
        save_jam_protocol(&state, protocol).await?;
        state.jam.set_preferred_protocol(protocol);
    }
    if let Some(everyone_controls) = body.everyone_controls {
        let result = state.jam.set_everyone_controls(everyone_controls).await;
        return done(&state, result).await;
    }
    Ok(Json(current(&state).await))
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

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use super::*;
    use crate::db::Database;
    use crate::jam::{JamManager, JamProtocol, JamRole};
    use crate::listen_along::ListenAlongManager;
    use crate::party::{PartyManager, PartyNetworkInfo};
    use crate::spotify::social_connect::{
        SocialConnectMember, SocialConnectReason, SocialConnectSession, SocialConnectSessionType,
        SocialConnectUpdate,
    };
    use crate::web::embed::{EmbedHub, EmbedSettings};
    use crate::web::player_hub::{HubPartyAdapter, HubPlayerAdapter};
    use crate::web::{LiveHub, PlayerHub, RouterOptions, build_router_with_options};

    fn test_db(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "bside-jam-api-{label}-{}",
            rand::random::<u64>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("history.db")
    }

    fn build_app(
        db_path: &Path,
        relay_url: Option<&str>,
        demo_mode: bool,
    ) -> (axum::Router, Arc<JamManager>, Arc<PlayerHub>) {
        let live = Arc::new(LiveHub::new(15, true));
        let player = Arc::new(PlayerHub::new(true));
        let listen = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
            Arc::clone(&player),
        ))));
        let party = Arc::new(PartyManager::new(
            Arc::new(HubPartyAdapter::new(Arc::clone(&player))),
            PartyNetworkInfo::default(),
        ));
        let jam = Arc::new(JamManager::new(
            Arc::clone(&party),
            Arc::new(HubPlayerAdapter::new(Arc::clone(&player))),
        ));
        let embeds = if demo_mode {
            Arc::new(
                EmbedHub::new(EmbedSettings::default())
                    .with_demo_mode(true)
                    .with_demo_relay(Some(
                        relay_url.unwrap_or("https://demo.relay.example").to_string(),
                    )),
            )
        } else {
            let hub = Arc::new(EmbedHub::load_from_db(db_path));
            if let Some(url) = relay_url {
                hub.set_settings(EmbedSettings {
                    relay_url: Some(url.to_string()),
                    ..Default::default()
                });
            }
            hub
        };
        let app = build_router_with_options(
            db_path.to_path_buf(),
            db_path.parent().unwrap().join("cache"),
            live,
            Arc::clone(&player),
            listen,
            RouterOptions {
                embeds: Some(embeds),
                party: Some(party),
                jam: Some(Arc::clone(&jam)),
                ..Default::default()
            },
        );
        (app, jam, player)
    }

    async fn call_json(
        app: &axum::Router,
        method: &str,
        uri: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder()
            .method(method)
            .uri(uri)
            .header("host", "127.0.0.1:8787")
            .header("origin", "http://127.0.0.1:8787");
        let body = match body {
            Some(v) => {
                builder = builder.header("content-type", "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let res = app.clone().oneshot(builder.body(body).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, json)
    }

    fn external_spotify_update(is_owner: bool, queue_only_mode: bool) -> SocialConnectUpdate {
        SocialConnectUpdate {
            reason: SocialConnectReason::NewSession,
            session: Some(SocialConnectSession {
                session_id: "sp-sess-1".to_string(),
                join_session_token: Some("tok_sp_1".to_string()),
                session_owner_id: "u-host".to_string(),
                session_members: vec![
                    SocialConnectMember {
                        id: "u-host".to_string(),
                        display_name: "Alice".to_string(),
                        is_current_user: is_owner,
                        is_listening: true,
                        is_controlling: true,
                        is_owner: true,
                        ..Default::default()
                    },
                    SocialConnectMember {
                        id: "u-guest".to_string(),
                        display_name: "Bob".to_string(),
                        is_current_user: !is_owner,
                        is_listening: true,
                        is_controlling: !queue_only_mode,
                        is_owner: false,
                        ..Default::default()
                    },
                ],
                is_session_owner: is_owner,
                is_active: Some(true),
                is_discoverable: true,
                is_listening: Some(true),
                is_controlling: !queue_only_mode,
                queue_only_mode: Some(queue_only_mode),
                initial_session_type: SocialConnectSessionType::Remote,
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn a_restricted_guest_can_stop_their_own_player_but_not_the_speaker() {
        let db_path = test_db("jam-sleep");
        let (app, jam, hub) = build_app(&db_path, None, false);
        let timer = json!({ "mode": "duration", "minutes": 30 });
        for (listens_here, expected) in [(true, StatusCode::OK), (false, StatusCode::FORBIDDEN)] {
            let mut update = external_spotify_update(false, true);
            update.session.as_mut().unwrap().is_listening = Some(listens_here);
            jam.apply_social_connect_update(update);
            let path = "/api/player/sleep-timer";
            let (status, body) = call_json(&app, "POST", path, Some(timer.clone())).await;
            assert_eq!(status, expected, "{body}");
            assert_eq!(jam.state().await.shared_speaker, !listens_here);
            hub.publish(crate::spotify::PlayerSnapshot {
                connected: true,
                active_device_id: Some("mine".into()),
                ..Default::default()
            })
            .await;
            for (command, own_only) in [("pause", true), ("resume", true), ("next", false)] {
                let path = format!("/api/player/{command}");
                let (status, body) = call_json(&app, "POST", &path, Some(json!({}))).await;
                let refused = !(listens_here && own_only);
                assert_eq!(status == StatusCode::FORBIDDEN, refused, "{command}: {body}");
            }
        }
    }

    #[tokio::test]
    async fn shared_jam_never_exposes_unrelated_phone_and_tracks_speaker_volume() {
        use crate::spotify::player::cluster_to_player_snapshot;
        use crate::spotify::{PlayerQueueItem, PlayerTrack};
        use librespot_protocol::connect::{Cluster, DeviceInfo};
        let db_path = test_db("jam-speaker");
        let (app, jam, hub) = build_app(&db_path, None, false);
        let mut update = external_spotify_update(false, true);
        let session = update.session.as_mut().unwrap();
        session.is_listening = Some(false);
        session.host_active_device_id = Some("host".into());
        session.volume_control_enabled = Some(false);
        jam.apply_social_connect_update(update.clone());
        let snapshot = |id: &str, level| {
            let mut cluster = Cluster {
                active_device_id: id.into(),
                ..Default::default()
            };
            cluster.device.insert(
                id.into(),
                DeviceInfo {
                    volume: level,
                    ..Default::default()
                },
            );
            let mut snap = cluster_to_player_snapshot(&cluster, "observer", 123);
            snap.track = Some(PlayerTrack {
                uri: format!("spotify:track:{id}"),
                ..Default::default()
            });
            snap.queue_next.push(PlayerQueueItem {
                uri: format!("spotify:track:{id}2"),
                ..Default::default()
            });
            snap.is_playing = true;
            snap
        };
        hub.publish(snapshot("phone", 65535)).await;
        assert!(hub.snapshot().await.devices.is_empty());
        assert!(jam.state().await.track.is_none());
        assert!(jam.state().await.queue.is_empty());
        for command in [
            "pause",
            "toggle",
            "next",
            "queue/clear",
            "queue/move",
            "queue/remove",
        ] {
            let (code, _) = call_json(
                &app,
                "POST",
                &format!("/api/player/{command}"),
                Some(json!({})),
            )
            .await;
            assert_eq!(code, StatusCode::FORBIDDEN, "{command}");
        }
        let mut stale = snapshot("previous-room", 65535);
        stale.devices[0].is_social_connect = true;
        stale
            .devices
            .push(snapshot("host", 32768).devices.remove(0));
        hub.publish(stale).await;
        assert!(hub.snapshot().await.active_device_id.is_none());
        assert!(hub.snapshot().await.track.is_none());
        assert!(!hub.can_control_playback());
        assert!(hub.uses_shared_speaker());
        hub.publish(snapshot("host", 32768)).await;
        let view = hub.snapshot().await;
        assert_eq!(view.devices[0].volume_percent, 50);
        assert!(!view.devices[0].supports_volume);
        assert!(jam.state().await.is_playing);
        assert_eq!(jam.state().await.queue[0].track.uri, "spotify:track:host2");
        update.session.as_mut().unwrap().volume_control_enabled = Some(true);
        jam.apply_social_connect_update(update.clone());
        hub.publish(snapshot("host", 0)).await;
        let view = hub.snapshot().await;
        assert!(view.devices[0].supports_volume);
        assert_eq!(view.devices[0].volume_percent, 0);
        update.session.as_mut().unwrap().is_listening = Some(true);
        jam.apply_social_connect_update(update);
        hub.publish(snapshot("phone", 65535)).await;
        assert_eq!(
            hub.snapshot().await.active_device_id.as_deref(),
            Some("phone")
        );
    }

    #[tokio::test]
    async fn preferred_protocol_persists_in_app_settings_and_drives_can_start() {
        let db_path = test_db("persist-protocol");
        let (app, _jam, _player) = build_app(&db_path, Some("https://relay.example"), false);

        // Default is bside, which can start because a relay is configured; Spotify cannot start
        // because there is no authenticated Spotify session.
        let (status, initial) = call_json(&app, "GET", "/api/jam", None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(initial["role"], "none");
        assert_eq!(initial["protocol"], Value::Null);
        assert_eq!(initial["preferred_protocol"], "bside");
        assert_eq!(initial["can_start_bside"], true);
        assert_eq!(initial["can_start_spotify"], false);
        assert_eq!(initial["can_start"], true);

        // Switch preferred protocol to Spotify while idle (role == none).
        let (status, updated) = call_json(
            &app,
            "POST",
            "/api/jam/settings",
            Some(json!({ "preferred_protocol": "spotify" })),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(updated["preferred_protocol"], "spotify");
        assert_eq!(updated["can_start_bside"], true);
        assert_eq!(updated["can_start_spotify"], false);
        assert_eq!(updated["can_start"], false);

        // Persisted directly in SQLite `app_settings` under key "jam_protocol".
        let db = Database::open(&db_path).unwrap();
        assert_eq!(
            db.get_setting_json::<JamProtocol>(JAM_PROTOCOL_SETTINGS_KEY)
                .unwrap(),
            Some(JamProtocol::Spotify)
        );

        // A freshly built router loads the persisted preferred_protocol automatically.
        let (app2, _jam2, _player2) = build_app(&db_path, Some("https://relay.example"), false);
        let (status, reloaded) = call_json(&app2, "GET", "/api/jam", None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(reloaded["preferred_protocol"], "spotify");
        assert_eq!(reloaded["can_start"], false);

        let _ = std::fs::remove_dir_all(db_path.parent().unwrap());
    }

    #[tokio::test]
    async fn start_accepts_empty_body_and_enforces_mutual_exclusion_until_replace_active() {
        let db_path = test_db("mutual-exclusion");
        let (app, jam, _player) = build_app(&db_path, Some("https://relay.example"), false);

        // Backwards-compatible empty body with no Content-Type header starts a bside Jam.
        let (status, started) = call_json(&app, "POST", "/api/jam/start", None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(started["role"], "host");
        assert_eq!(started["protocol"], "bside");

        // Starting again without replace_active returns 409 Conflict.
        let (status, err) = call_json(&app, "POST", "/api/jam/start", Some(json!({}))).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(err["code"], "busy");

        // Starting with replace_active: true cleanly replaces the active Jam.
        let (status, replaced) = call_json(
            &app,
            "POST",
            "/api/jam/start",
            Some(json!({ "protocol": "bside", "replace_active": true })),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(replaced["role"], "host");
        assert_eq!(replaced["protocol"], "bside");

        // Leave bside Jam and adopt an external Spotify Jam via Dealer update.
        let (status, _) = call_json(&app, "POST", "/api/jam/leave", None).await;
        assert_eq!(status, StatusCode::OK);
        jam.apply_social_connect_update(external_spotify_update(false, true));
        assert!(jam.is_spotify_jam());

        let (status, state) = call_json(&app, "GET", "/api/jam", None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(state["role"], "member");
        assert_eq!(state["protocol"], "spotify");
        assert_eq!(state["everyone_controls"], false);
        assert_eq!(state["can_control"], false);

        // Member cannot toggle everyone_controls on a Spotify Jam.
        let (status, err) = call_json(
            &app,
            "POST",
            "/api/jam/settings",
            Some(json!({ "everyone_controls": true })),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(err["code"], "not_allowed");

        // Starting a bside Jam while Spotify Jam is active returns 409 Conflict unless replace_active.
        let (status, err) = call_json(
            &app,
            "POST",
            "/api/jam/start",
            Some(json!({ "protocol": "bside" })),
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(err["code"], "busy");

        // Joining a bside link while Spotify Jam is active also returns 409 Conflict unless replace_active.
        let (status, err) = call_json(
            &app,
            "POST",
            "/api/jam/join",
            Some(json!({ "link": "https://relay.example/p/ABCD2345" })),
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(err["code"], "busy");

        // With replace_active: true, starting a bside Jam clears the Spotify Jam and starts bside.
        let (status, switched) = call_json(
            &app,
            "POST",
            "/api/jam/start",
            Some(json!({ "protocol": "bside", "replace_active": true })),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(switched["role"], "host");
        assert_eq!(switched["protocol"], "bside");
        assert!(!jam.is_spotify_jam());

        let _ = std::fs::remove_dir_all(db_path.parent().unwrap());
    }

    #[tokio::test]
    async fn spotify_jam_links_rejected_in_demo_mode_and_unauthenticated() {
        let db_demo = test_db("demo-spotify-link");
        let (demo_app, _jam, _player) =
            build_app(&db_demo, Some("https://demo.relay.example"), true);

        let (status, err) = call_json(
            &demo_app,
            "POST",
            "/api/jam/look",
            Some(json!({ "link": "https://open.spotify.com/socialsession/tok123" })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(err["code"], "invalid_input");

        let (status, err) = call_json(
            &demo_app,
            "POST",
            "/api/jam/join",
            Some(json!({ "link": "https://open.spotify.com/socialsession/tok123" })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(err["code"], "invalid_input");

        let (status, err) = call_json(
            &demo_app,
            "POST",
            "/api/jam/start",
            Some(json!({ "protocol": "spotify" })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(err["code"], "invalid_input");

        // Outside demo mode, Spotify Jam look/join/start require an active Spotify session (401).
        let db_live = test_db("unauth-spotify-link");
        let (live_app, jam, _player) = build_app(&db_live, None, false);
        let (status, err) = call_json(
            &live_app,
            "POST",
            "/api/jam/look",
            Some(json!({ "link": "https://open.spotify.com/socialsession/tok123" })),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(err["code"], "unauthenticated");

        let (status, err) = call_json(
            &live_app,
            "POST",
            "/api/jam/join",
            Some(json!({ "link": "spotify:socialsession:tok123" })),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(err["code"], "unauthenticated");

        assert_eq!(jam.state().await.role, JamRole::None);
        let _ = std::fs::remove_dir_all(db_demo.parent().unwrap());
        let _ = std::fs::remove_dir_all(db_live.parent().unwrap());
    }
}
