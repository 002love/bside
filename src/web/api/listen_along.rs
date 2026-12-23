use std::convert::Infallible;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::{self, Stream, StreamExt};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;

use super::SSE_KEEP_ALIVE_SECS;
use super::auth::has_cached_credentials;
use crate::listen_along::{
    ListenAlongState, ResyncListenAlongRequest, StartListenAlongRequest, StopListenAlongRequest,
    UpdateListenAlongSettingsRequest, normalize_target_user_uri,
};
use crate::party::{PartyError, PartyErrorCode};
use crate::web::error::{ApiError, listen_along_error_response, party_error_response};
use crate::web::player_hub::live_friend_to_observation;
use crate::web::router::AppState;

fn listen_along_to_sse_event(state: &ListenAlongState) -> Event {
    let data = serde_json::to_string(state).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("listen_along").data(data)
}

pub(in crate::web) async fn api_listen_along_state(State(state): State<AppState>) -> Json<ListenAlongState> {
    Json(state.listen_along.state().await)
}

pub(in crate::web) async fn api_listen_along_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = std::result::Result<Event, Infallible>>> {
    let rx = state.listen_along.subscribe();
    let initial = state.listen_along.state().await;

    let initial_stream = stream::once(async move {
        Ok::<Event, Infallible>(listen_along_to_sse_event(&initial))
    });

    let updates_stream = BroadcastStream::new(rx).filter_map(|item| async move {
        match item {
            Ok(la_state) => Some(Ok::<Event, Infallible>(listen_along_to_sse_event(
                &la_state,
            ))),
            Err(BroadcastStreamRecvError::Lagged(_)) => None,
        }
    });

    Sse::new(initial_stream.chain(updates_stream)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}

pub(in crate::web) async fn api_listen_along_start(
    State(state): State<AppState>,
    Json(req): Json<StartListenAlongRequest>,
) -> Result<Json<ListenAlongState>, (StatusCode, Json<ApiError>)> {
    // Two things cannot decide what our Spotify plays.
    if state.jam.is_on() {
        let message = "You are in a Jam. Leave it before you listen along.";
        let error = PartyError::new(PartyErrorCode::Busy, message);
        return Err(party_error_response(error));
    }
    let live_snap = state.live.snapshot().await;
    let offline = state.live.is_offline() || state.player.is_offline();
    let cache_dir = (*state.cache_dir).clone();
    let has_creds = tokio::task::spawn_blocking(move || has_cached_credentials(&cache_dir))
        .await
        .unwrap_or(false);
    let authenticated = has_creds
        || (live_snap.connected && live_snap.status == "live")
        || state.player.snapshot().await.connected;

    let own_user_uri = state
        .account_profile
        .read()
        .await
        .as_ref()
        .map(|p| p.user_uri.clone())
        .or_else(|| live_snap.account_uri.clone());

    let current_target = normalize_target_user_uri(&req.user_uri)
        .ok()
        .and_then(|normalized| {
            live_snap
                .friends
                .iter()
                .find(|f| f.user_uri.eq_ignore_ascii_case(&normalized))
                .map(live_friend_to_observation)
        });

    let la_state = state
        .listen_along
        .start(
            req,
            own_user_uri.as_deref(),
            current_target,
            offline,
            authenticated,
        )
        .await
        .map_err(listen_along_error_response)?;

    Ok(Json(la_state))
}

pub(in crate::web) async fn api_listen_along_stop(
    State(state): State<AppState>,
    body: Option<Json<StopListenAlongRequest>>,
) -> Json<ListenAlongState> {
    let req = body.map(|Json(v)| v).unwrap_or_default();
    Json(state.listen_along.stop(req).await)
}

pub(in crate::web) async fn api_listen_along_resync(
    State(state): State<AppState>,
    body: Option<Json<ResyncListenAlongRequest>>,
) -> Result<Json<ListenAlongState>, (StatusCode, Json<ApiError>)> {
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let current_la = state.listen_along.state().await;
    let live_snap = state.live.snapshot().await;
    let current_target = current_la.target.as_ref().and_then(|t| {
        live_snap
            .friends
            .iter()
            .find(|f| f.user_uri.eq_ignore_ascii_case(&t.user_uri))
            .map(live_friend_to_observation)
    });

    let la_state = state
        .listen_along
        .resync(req, current_target)
        .await
        .map_err(listen_along_error_response)?;
    Ok(Json(la_state))
}

pub(in crate::web) async fn api_listen_along_settings(
    State(state): State<AppState>,
    Json(req): Json<UpdateListenAlongSettingsRequest>,
) -> Result<Json<ListenAlongState>, (StatusCode, Json<ApiError>)> {
    let la_state = state
        .listen_along
        .update_settings(req)
        .await
        .map_err(listen_along_error_response)?;
    Ok(Json(la_state))
}
