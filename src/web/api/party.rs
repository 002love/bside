use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{ConnectInfo, FromRequestParts, Path, Query, State};
use axum::http::header::{COOKIE, HeaderMap, HeaderValue, RETRY_AFTER, SET_COOKIE};
use axum::http::request::Parts;
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::stream::{self, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use super::SSE_KEEP_ALIVE_SECS;
use super::query::run_db;
use super::stream::{Events, answer, now_and_changes};
use crate::db::Database;
use crate::party::{
    GuestQueueResponse, GuestTrackMetadataHint, GuestsVia, PartyError, PartyErrorCode,
    PartyGuestRoomSnapshot, PartyHostState, StartPartyRequest, UpdatePartySettingsRequest,
    generate_guest_id,
};
use crate::spotify::SearchTrackItem;
use crate::web::error::{ApiError, party_error_response};
use crate::web::relay::party::Control;
use crate::web::router::AppState;

/// `app_settings` key of the way guests come in. The other room settings are for one evening, but
/// whoever turned the relay down once must not be back on it after an update of bside.
const GUESTS_VIA_KEY: &str = "party_guests_via";

const GUEST_COOKIE_NAME: &str = "bside_party_guest";
const GUEST_HEADER_NAME: &str = "x-party-guest-id";

/// Extracts the caller's remote IP when available (`ConnectInfo` or reverse-proxy headers),
/// returning `None` cleanly in unit tests using `tower::ServiceExt::oneshot`.
pub(in crate::web) struct MaybeRemoteIp(pub Option<String>);

impl<S: Send + Sync> FromRequestParts<S> for MaybeRemoteIp {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        if let Some(ConnectInfo(addr)) = parts.extensions.get::<ConnectInfo<SocketAddr>>() {
            let ip = addr.ip();
            if !ip.is_loopback() {
                return Ok(Self(Some(ip.to_string())));
            }
        }
        if let Some(forwarded) = parts
            .headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(Self(Some(forwarded.to_string())));
        }
        if let Some(real_ip) = parts
            .headers
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(Self(Some(real_ip.to_string())));
        }
        if let Some(ConnectInfo(addr)) = parts.extensions.get::<ConnectInfo<SocketAddr>>() {
            return Ok(Self(Some(addr.ip().to_string())));
        }
        Ok(Self(None))
    }
}

fn sanitize_guest_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if (4..=64).contains(&trimmed.len())
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    for value in headers.get_all(COOKIE) {
        let Ok(raw) = value.to_str() else {
            continue;
        };
        for pair in raw.split(';') {
            let Some((k, v)) = pair.trim().split_once('=') else {
                continue;
            };
            if k.trim() == name {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

/// Resolves the guest's ID from `X-Party-Guest-Id` or the `bside_party_guest` cookie,
/// minting a fresh ID (and returning `needs_cookie = true`) if neither is present.
fn resolve_guest_id(headers: &HeaderMap) -> (String, bool) {
    if let Some(header_id) = headers
        .get(GUEST_HEADER_NAME)
        .and_then(|v| v.to_str().ok())
        .and_then(sanitize_guest_id)
    {
        let has_cookie = extract_cookie(headers, GUEST_COOKIE_NAME)
            .and_then(|v| sanitize_guest_id(&v))
            .is_some();
        return (header_id, !has_cookie);
    }
    if let Some(cookie_id) = extract_cookie(headers, GUEST_COOKIE_NAME)
        .and_then(|v| sanitize_guest_id(&v))
    {
        return (cookie_id, false);
    }
    (generate_guest_id(), true)
}

fn attach_guest_cookie(mut response: Response, guest_id: &str, needs_cookie: bool) -> Response {
    if needs_cookie
        && let Ok(val) = HeaderValue::from_str(&format!(
            "{GUEST_COOKIE_NAME}={guest_id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400"
        ))
    {
        response.headers_mut().append(SET_COOKIE, val);
    }
    response
}

fn party_error_with_retry(err: crate::party::PartyError) -> Response {
    let retry_after = err.retry_after_secs;
    let mut response = party_error_response(err).into_response();
    if let Some(secs) = retry_after
        && let Ok(val) = HeaderValue::from_str(&secs.to_string())
    {
        response.headers_mut().insert(RETRY_AFTER, val);
    }
    response
}

fn host_state_to_sse_event(state: &PartyHostState) -> Event {
    let data = serde_json::to_string(state).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("party").data(data)
}

fn guest_room_to_sse_event(snapshot: &PartyGuestRoomSnapshot) -> Event {
    let data = serde_json::to_string(snapshot).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("party_room").data(data)
}

fn guest_closed_sse_event() -> Event {
    Event::default()
        .event("party_closed")
        .data(r#"{"closed":true}"#)
}

pub(super) async fn resolve_host_display_name(state: &AppState) -> Option<String> {
    if let Some(profile) = state.account_profile.read().await.as_ref() {
        let name = profile.display_name.trim();
        if !name.is_empty() {
            return Some(name.to_string());
        }
        let username = profile.username.trim();
        if !username.is_empty() {
            return Some(username.to_string());
        }
    }
    let live = state.live.snapshot().await;
    live.account_profile
        .map(|p| {
            if !p.display_name.trim().is_empty() {
                p.display_name
            } else {
                p.username
            }
        })
        .or(live.account)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// The owner's picture on Spotify.
pub(super) async fn resolve_host_image_url(state: &AppState) -> Option<String> {
    let profile = state.account_profile.read().await.clone();
    if let Some(url) = profile.and_then(|profile| profile.image_url) {
        return Some(url);
    }
    let live = state.live.snapshot().await;
    live.account_profile.and_then(|profile| profile.image_url)
}

// --- Host endpoints (strictly protected by local_request_guard) ------------------------------

/// The saved way, or the default if nobody has chosen yet. A choice that cannot be read may have been
/// one against the relay, so it does not become the relay.
#[allow(dead_code)]
pub(in crate::web) fn load_guests_via(db_path: &std::path::Path) -> GuestsVia {
    match Database::open(db_path) {
        Ok(db) => load_guests_via_from_db(&db),
        Err(_) => GuestsVia::Local,
    }
}

pub(in crate::web) fn load_guests_via_from_db(db: &Database) -> GuestsVia {
    let saved = db.get_setting_json::<serde_json::Value>(GUESTS_VIA_KEY);
    match saved {
        Ok(None) => GuestsVia::default(),
        Ok(Some(value)) => serde_json::from_value(value).unwrap_or(GuestsVia::Local),
        Err(_) => GuestsVia::Local,
    }
}

async fn save_guests_via(
    state: &AppState,
    guests_via: Option<GuestsVia>,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let Some(guests_via) = guests_via else {
        return Ok(());
    };
    run_db(Arc::clone(&state.db_path), move |db| {
        db.set_setting_json(GUESTS_VIA_KEY, &guests_via)
    })
    .await
}

pub(in crate::web) async fn api_party_state(State(state): State<AppState>) -> Json<PartyHostState> {
    Json(state.party.host_state().await)
}

pub(super) async fn host_events(state: &AppState) -> Events {
    let changes = state.party.subscribe_host();
    let now = host_state_to_sse_event(&state.party.host_state().await);
    now_and_changes(now, changes, host_state_to_sse_event)
}

pub(in crate::web) async fn api_party_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    answer(host_events(&state).await)
}

pub(in crate::web) async fn api_party_start(
    State(state): State<AppState>,
    body: Option<Json<StartPartyRequest>>,
) -> Result<Json<PartyHostState>, (StatusCode, Json<ApiError>)> {
    let req = body.map(|Json(v)| v).unwrap_or_default();
    save_guests_via(&state, req.guests_via).await?;
    let host_name = resolve_host_display_name(&state).await;
    let party_state = state
        .party
        .start(req, host_name)
        .await
        .map_err(party_error_response)?;
    Ok(Json(party_state))
}

pub(in crate::web) async fn api_party_stop(State(state): State<AppState>) -> Json<PartyHostState> {
    Json(state.party.stop().await)
}

pub(in crate::web) async fn api_party_pause(
    State(state): State<AppState>,
) -> Result<Json<PartyHostState>, (StatusCode, Json<ApiError>)> {
    state
        .party
        .pause()
        .await
        .map(Json)
        .map_err(party_error_response)
}

pub(in crate::web) async fn api_party_resume(
    State(state): State<AppState>,
) -> Result<Json<PartyHostState>, (StatusCode, Json<ApiError>)> {
    state
        .party
        .resume()
        .await
        .map(Json)
        .map_err(party_error_response)
}

pub(in crate::web) async fn api_party_regenerate(
    State(state): State<AppState>,
) -> Result<Json<PartyHostState>, (StatusCode, Json<ApiError>)> {
    state
        .party
        .regenerate_code()
        .await
        .map(Json)
        .map_err(party_error_response)
}

pub(in crate::web) async fn api_party_settings(
    State(state): State<AppState>,
    Json(req): Json<UpdatePartySettingsRequest>,
) -> Result<Json<PartyHostState>, (StatusCode, Json<ApiError>)> {
    save_guests_via(&state, req.guests_via).await?;
    state
        .party
        .update_settings(req)
        .await
        .map(Json)
        .map_err(party_error_response)
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct GuestModerationBody {
    guest_id: String,
}

pub(in crate::web) async fn api_party_block_guest(
    State(state): State<AppState>,
    Json(body): Json<GuestModerationBody>,
) -> Result<Json<PartyHostState>, (StatusCode, Json<ApiError>)> {
    state
        .party
        .block_guest(&body.guest_id)
        .await
        .map(Json)
        .map_err(party_error_response)
}

pub(in crate::web) async fn api_party_unblock_guest(
    State(state): State<AppState>,
    Json(body): Json<GuestModerationBody>,
) -> Result<Json<PartyHostState>, (StatusCode, Json<ApiError>)> {
    state
        .party
        .unblock_guest(&body.guest_id)
        .await
        .map(Json)
        .map_err(party_error_response)
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct DismissRequestBody {
    id: u64,
}

pub(in crate::web) async fn api_party_dismiss_request(
    State(state): State<AppState>,
    Json(body): Json<DismissRequestBody>,
) -> Result<Json<PartyHostState>, (StatusCode, Json<ApiError>)> {
    state
        .party
        .dismiss_request(body.id)
        .await
        .map(Json)
        .map_err(party_error_response)
}

// --- Guest endpoints (room code gated) -------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct GuestRoomQuery {
    name: Option<String>,
}

pub(in crate::web) async fn api_party_guest_room(
    State(state): State<AppState>,
    Path(code): Path<String>,
    Query(query): Query<GuestRoomQuery>,
    headers: HeaderMap,
    MaybeRemoteIp(remote_ip): MaybeRemoteIp,
) -> Response {
    let (guest_id, needs_cookie) = resolve_guest_id(&headers);
    match state
        .party
        .guest_room_snapshot(
            &code,
            &guest_id,
            query.name.as_deref(),
            remote_ip.as_deref(),
        )
        .await
    {
        Ok(snapshot) => attach_guest_cookie(Json(snapshot).into_response(), &guest_id, needs_cookie),
        Err(err) => party_error_with_retry(err),
    }
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct GuestJoinBody {
    #[serde(default)]
    name: Option<String>,
}

pub(in crate::web) async fn api_party_guest_join(
    State(state): State<AppState>,
    Path(code): Path<String>,
    headers: HeaderMap,
    MaybeRemoteIp(remote_ip): MaybeRemoteIp,
    body: Option<Json<GuestJoinBody>>,
) -> Response {
    let (guest_id, needs_cookie) = resolve_guest_id(&headers);
    let name = body.and_then(|Json(b)| b.name);
    match state
        .party
        .guest_room_snapshot(&code, &guest_id, name.as_deref(), remote_ip.as_deref())
        .await
    {
        Ok(snapshot) => attach_guest_cookie(Json(snapshot).into_response(), &guest_id, needs_cookie),
        Err(err) => party_error_with_retry(err),
    }
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct GuestSearchQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
struct GuestSearchResponse {
    query: String,
    items: Vec<SearchTrackItem>,
}

pub(in crate::web) async fn api_party_guest_lyrics(
    State(state): State<AppState>,
    Path(code): Path<String>,
    headers: HeaderMap,
    MaybeRemoteIp(remote_ip): MaybeRemoteIp,
) -> Response {
    let (guest, _) = resolve_guest_id(&headers);
    match state.party.guest_lyrics(&code, &guest, remote_ip.as_deref()).await {
        Ok(lyrics) => (
            [(axum::http::header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({ "lyrics": lyrics, "now_ms": chrono::Utc::now().timestamp_millis() })),
        ).into_response(),
        Err(err) => party_error_with_retry(err),
    }
}

pub(in crate::web) async fn api_party_guest_search(
    State(state): State<AppState>,
    Path(code): Path<String>,
    Query(query): Query<GuestSearchQuery>,
    headers: HeaderMap,
    MaybeRemoteIp(remote_ip): MaybeRemoteIp,
) -> Response {
    let (guest_id, needs_cookie) = resolve_guest_id(&headers);
    let limit = query.limit.unwrap_or(10).clamp(1, 20);
    match state
        .party
        .guest_search(&code, &guest_id, remote_ip.as_deref(), &query.q, limit)
        .await
    {
        Ok(items) => {
            let resp = Json(GuestSearchResponse {
                query: query.q,
                items,
            })
            .into_response();
            attach_guest_cookie(resp, &guest_id, needs_cookie)
        }
        Err(err) => party_error_with_retry(err),
    }
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct GuestQueueBody {
    track_uri: String,
    #[serde(default)]
    guest_name: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    artist_name: Option<String>,
    #[serde(default)]
    album_name: Option<String>,
    #[serde(default)]
    cover_url: Option<String>,
    #[serde(default)]
    duration_ms: Option<i64>,
}

pub(in crate::web) async fn api_party_guest_queue(
    State(state): State<AppState>,
    Path(code): Path<String>,
    headers: HeaderMap,
    MaybeRemoteIp(remote_ip): MaybeRemoteIp,
    Json(body): Json<GuestQueueBody>,
) -> Response {
    let (guest_id, needs_cookie) = resolve_guest_id(&headers);
    let hint = GuestTrackMetadataHint {
        name: body.name,
        artist_name: body.artist_name,
        album_name: body.album_name,
        cover_url: body.cover_url,
        duration_ms: body.duration_ms,
    };
    match state
        .party
        .guest_queue_track(
            &code,
            &guest_id,
            body.guest_name.as_deref(),
            remote_ip.as_deref(),
            &body.track_uri,
            hint,
        )
        .await
    {
        Ok(res) => {
            let resp: Response = Json::<GuestQueueResponse>(res).into_response();
            attach_guest_cookie(resp, &guest_id, needs_cookie)
        }
        Err(err) => party_error_with_retry(err),
    }
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct GuestControlBody {
    what: Control,
    #[serde(default)]
    position_ms: i64,
    #[serde(default)]
    track_uri: Option<String>,
}

pub(in crate::web) async fn api_party_guest_control(
    State(state): State<AppState>,
    Path(code): Path<String>,
    headers: HeaderMap,
    MaybeRemoteIp(remote_ip): MaybeRemoteIp,
    Json(body): Json<GuestControlBody>,
) -> Response {
    let (guest_id, _) = resolve_guest_id(&headers);
    let Some(command) = body.what.command(body.position_ms.max(0)) else {
        return party_error_with_retry(PartyError::new(
            PartyErrorCode::InvalidInput,
            "This bside does not know how to do that",
        ));
    };
    let (seen, address) = (body.track_uri.as_deref(), remote_ip.as_deref());
    let party = &state.party;
    match party
        .guest_control(&code, &guest_id, address, command, seen)
        .await
    {
        Ok(()) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(err) => party_error_with_retry(err),
    }
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct GuestStreamQuery {
    guest_id: Option<String>,
}

pub(in crate::web) async fn api_party_guest_stream(
    State(state): State<AppState>,
    Path(code): Path<String>,
    Query(query): Query<GuestStreamQuery>,
    headers: HeaderMap,
    MaybeRemoteIp(remote_ip): MaybeRemoteIp,
) -> Sse<impl Stream<Item = std::result::Result<Event, Infallible>>> {
    let guest_id = query
        .guest_id
        .as_deref()
        .and_then(sanitize_guest_id)
        .or_else(|| {
            headers
                .get(GUEST_HEADER_NAME)
                .and_then(|v| v.to_str().ok())
                .and_then(sanitize_guest_id)
        })
        .or_else(|| extract_cookie(&headers, GUEST_COOKIE_NAME).and_then(|v| sanitize_guest_id(&v)));

    let party_rx = state.party.subscribe_guest_updates();
    let player_rx = state.player.subscribe();

    let party = state.party.clone();
    let initial_snapshot = party
        .guest_room_snapshot_for_stream(&code, guest_id.as_deref(), remote_ip.as_deref())
        .await;

    let (initial_event, initial_last, initial_closed) = match initial_snapshot {
        Some(snap) => (guest_room_to_sse_event(&snap), Some(snap), false),
        None => (guest_closed_sse_event(), None, true),
    };
    let initial_stream = stream::once(async move { Ok::<Event, Infallible>(initial_event) });

    let updates_stream = party_guest_update_stream(
        party,
        code,
        guest_id,
        remote_ip,
        party_rx,
        player_rx,
        initial_last,
        initial_closed,
    );

    Sse::new(initial_stream.chain(updates_stream)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}

#[allow(clippy::too_many_arguments)]
fn party_guest_update_stream(
    party: Arc<crate::party::PartyManager>,
    code: String,
    guest_id: Option<String>,
    remote_ip: Option<String>,
    party_rx: broadcast::Receiver<i64>,
    player_rx: broadcast::Receiver<crate::spotify::PlayerSnapshot>,
    initial_last: Option<PartyGuestRoomSnapshot>,
    initial_closed: bool,
) -> impl Stream<Item = std::result::Result<Event, Infallible>> {
    stream::unfold(
        (
            party,
            code,
            guest_id,
            remote_ip,
            party_rx,
            player_rx,
            initial_last,
            initial_closed,
        ),
        |(party, code, guest_id, remote_ip, mut party_rx, mut player_rx, mut last, closed)| async move {
            if closed {
                return None;
            }
            loop {
                // Any party or player change (a lagged receiver counts as one) re-checks the room
                // snapshot and emits only when guest-visible state actually changed.
                let res = tokio::select! {
                    res = party_rx.recv() => res.map(|_| ()),
                    res = player_rx.recv() => res.map(|_| ()),
                };
                if let Err(broadcast::error::RecvError::Closed) = res {
                    return None;
                }
                let snapshot = party
                    .guest_room_snapshot_for_stream(
                        &code,
                        guest_id.as_deref(),
                        remote_ip.as_deref(),
                    )
                    .await;
                match snapshot {
                    Some(snap) => {
                        if last.as_ref().is_some_and(|prev| prev.same_state(&snap)) {
                            continue;
                        }
                        let ev = guest_room_to_sse_event(&snap);
                        last = Some(snap);
                        return Some((
                            Ok::<Event, Infallible>(ev),
                            (
                                party, code, guest_id, remote_ip, party_rx, player_rx, last, false,
                            ),
                        ));
                    }
                    None => {
                        return Some((
                            Ok::<Event, Infallible>(guest_closed_sse_event()),
                            (
                                party, code, guest_id, remote_ip, party_rx, player_rx, None, true,
                            ),
                        ));
                    }
                }
            }
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::party::{PartyManager, PartyNetworkInfo, StartPartyRequest};
    use crate::spotify::{PlayerDevice, PlayerSnapshot, PlayerTrack};
    use crate::web::player_hub::{HubPartyAdapter, PlayerHub};

    #[tokio::test]
    async fn party_guest_stream_deduplicates_unchanged_player_heartbeats() {
        let player = Arc::new(PlayerHub::new(true));
        let party = Arc::new(PartyManager::new(
            Arc::new(HubPartyAdapter::new(Arc::clone(&player))),
            PartyNetworkInfo::default(),
        ));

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
                volume_percent: 50,
                volume_raw: 32_767,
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
            duration_ms: 180_000,
            track: Some(PlayerTrack {
                uri: "spotify:track:aaa".to_string(),
                name: "Track A".to_string(),
                ..PlayerTrack::default()
            }),
            ..PlayerSnapshot::default()
        };
        player.publish(base.clone()).await;

        let started = party
            .start(StartPartyRequest::default(), Some("Host".to_string()))
            .await
            .unwrap();
        let code = started.code.expect("party code");

        let party_rx = party.subscribe_guest_updates();
        let player_rx = player.subscribe();
        let initial = party
            .guest_room_snapshot_for_stream(&code, None, None)
            .await
            .expect("room snapshot");
        let mut updates = Box::pin(party_guest_update_stream(
            Arc::clone(&party),
            code.clone(),
            None,
            None,
            party_rx,
            player_rx,
            Some(initial),
            false,
        ));

        // Host volume change and heartbeat bump updated_at_ms but don't change guest room state.
        let mut vol_only = base.clone();
        vol_only.updated_at_ms += 10_000;
        vol_only.devices[0].volume_percent = 85;
        player.publish(vol_only).await;
        assert!(
            tokio::time::timeout(Duration::from_millis(80), updates.next())
                .await
                .is_err(),
            "unchanged guest room snapshot must not re-emit"
        );

        // Real track change MUST emit.
        let mut next_track = base.clone();
        next_track.updated_at_ms += 15_000;
        next_track.track.as_mut().unwrap().uri = "spotify:track:bbb".to_string();
        next_track.track.as_mut().unwrap().name = "Track B".to_string();
        player.publish(next_track).await;
        assert!(
            tokio::time::timeout(Duration::from_millis(200), updates.next())
                .await
                .is_ok(),
            "track change must emit a guest party_room update"
        );
    }

    #[tokio::test]
    async fn party_guest_stream_emits_on_position_timestamp_zero_to_nonzero() {
        use std::sync::Arc;
        use std::time::Duration;

        use futures_util::StreamExt;

        use crate::party::{PartyManager, PartyNetworkInfo, StartPartyRequest};
        use crate::spotify::player::{PlayerDevice, PlayerSnapshot, PlayerTrack};
        use crate::web::player_hub::{HubPartyAdapter, PlayerHub};

        let player = Arc::new(PlayerHub::new(true));
        let party = Arc::new(PartyManager::new(
            Arc::new(HubPartyAdapter::new(Arc::clone(&player))),
            PartyNetworkInfo::default(),
        ));

        let unanchored = PlayerSnapshot {
            connected: true,
            updated_at_ms: 1_700_000_010_000,
            active_device_id: Some("dev-1".to_string()),
            devices: vec![PlayerDevice {
                id: "dev-1".to_string(),
                name: "Desk".to_string(),
                device_type: "computer".to_string(),
                is_active: true,
                is_private_session: false,
                is_social_connect: false,
                is_restricted: false,
                is_offline: false,
                volume_percent: 50,
                volume_raw: 32_767,
                supports_volume: true,
                volume_steps: 64,
                is_soloist: false,
            }],
            is_playing: true,
            is_paused: false,
            is_buffering: false,
            playback_speed: 1.0,
            position_ms: 10_000,
            position_timestamp_ms: 0,
            duration_ms: 180_000,
            track: Some(PlayerTrack {
                uri: "spotify:track:aaa".to_string(),
                name: "Track A".to_string(),
                ..PlayerTrack::default()
            }),
            ..PlayerSnapshot::default()
        };
        player.publish(unanchored.clone()).await;

        let started = party
            .start(StartPartyRequest::default(), Some("Host".to_string()))
            .await
            .unwrap();
        let code = started.code.expect("party code");

        let party_rx = party.subscribe_guest_updates();
        let player_rx = player.subscribe();
        let initial = party
            .guest_room_snapshot_for_stream(&code, None, None)
            .await
            .expect("room snapshot");
        let mut updates = Box::pin(party_guest_update_stream(
            Arc::clone(&party),
            code.clone(),
            None,
            None,
            party_rx,
            player_rx,
            Some(initial.clone()),
            false,
        ));

        // Transitioning position_timestamp_ms from 0 -> >0 along the exact same timeline must NOT
        // be suppressed (otherwise guestPositionMs stays frozen at position_ms).
        let mut anchored = unanchored.clone();
        anchored.updated_at_ms = 1_700_000_020_000;
        anchored.position_ms = 20_000;
        anchored.position_timestamp_ms = 1_700_000_020_000;
        player.publish(anchored).await;

        let next_snap = party
            .guest_room_snapshot_for_stream(&code, None, None)
            .await
            .expect("anchored room snapshot");
        assert!(
            !initial.same_state(&next_snap),
            "0 -> >0 position_timestamp_ms transition must not compare equal"
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(200), updates.next())
                .await
                .is_ok(),
            "0 -> >0 position_timestamp_ms transition must emit a guest party_room update"
        );
    }
}
