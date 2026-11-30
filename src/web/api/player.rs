use std::convert::Infallible;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::{self, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;

use super::SSE_KEEP_ALIVE_SECS;
use crate::spotify::{PlayRequest, PlayerDevice, PlayerSnapshot, RepeatMode};
use crate::web::error::{ApiError, player_error_response};
use crate::web::router::AppState;

#[derive(Debug, Serialize)]
pub(in crate::web) struct PlayerDevicesResponse {
    active_device_id: Option<String>,
    devices: Vec<PlayerDevice>,
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct DeviceCommandBody {
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct SeekCommandBody {
    position_ms: i64,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct VolumeCommandBody {
    volume_percent: u16,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct ShuffleCommandBody {
    enabled: bool,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct RepeatCommandBody {
    mode: RepeatMode,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct QueueCommandBody {
    track_uri: String,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct TransferCommandBody {
    device_id: String,
    play: Option<bool>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct PlayerCommandResponse {
    ok: bool,
    device_id: String,
    player: PlayerSnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    volume_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<RepeatMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    track_uri: Option<String>,
}

fn player_snapshot_to_sse_event(snapshot: &PlayerSnapshot) -> Event {
    let data = serde_json::to_string(snapshot).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("player").data(data)
}

pub(in crate::web) async fn api_player_state(State(state): State<AppState>) -> Json<PlayerSnapshot> {
    Json(state.player.snapshot().await)
}

pub(in crate::web) async fn api_player_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = std::result::Result<Event, Infallible>>> {
    let rx = state.player.subscribe();
    let initial = state.player.snapshot().await;

    let initial_stream = stream::once(async move {
        Ok::<Event, Infallible>(player_snapshot_to_sse_event(&initial))
    });

    let updates_stream = BroadcastStream::new(rx).filter_map(|item| async move {
        match item {
            Ok(snapshot) => Some(Ok::<Event, Infallible>(player_snapshot_to_sse_event(
                &snapshot,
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

pub(in crate::web) async fn api_player_devices(State(state): State<AppState>) -> Json<PlayerDevicesResponse> {
    let snap = state.player.snapshot().await;
    Json(PlayerDevicesResponse {
        active_device_id: snap.active_device_id,
        devices: snap.devices,
    })
}

pub(in crate::web) async fn api_player_play(
    State(state): State<AppState>,
    body: Option<Json<PlayRequest>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let (device_id, player) = state.player.play(req).await.map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_pause(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (device_id, player) = state
        .player
        .pause(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: Some("paused"),
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_resume(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (device_id, player) = state
        .player
        .resume(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: Some("resumed"),
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_toggle(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (action, device_id, player) = state
        .player
        .toggle(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: Some(action),
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_next(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (device_id, player) = state
        .player
        .next(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_previous(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (device_id, player) = state
        .player
        .previous(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_seek(
    State(state): State<AppState>,
    Json(body): Json<SeekCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (position_ms, device_id, player) = state
        .player
        .seek(body.position_ms, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: Some(position_ms),
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_volume(
    State(state): State<AppState>,
    Json(body): Json<VolumeCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (volume_percent, device_id, player) = state
        .player
        .set_volume(body.volume_percent, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: Some(volume_percent),
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_shuffle(
    State(state): State<AppState>,
    Json(body): Json<ShuffleCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (enabled, device_id, player) = state
        .player
        .set_shuffle(body.enabled, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: Some(enabled),
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_repeat(
    State(state): State<AppState>,
    Json(body): Json<RepeatCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (mode, device_id, player) = state
        .player
        .set_repeat(body.mode, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: Some(mode),
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_queue(
    State(state): State<AppState>,
    Json(body): Json<QueueCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (track_uri, device_id, player) = state
        .player
        .add_to_queue(&body.track_uri, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: Some(track_uri),
    }))
}

pub(in crate::web) async fn api_player_transfer(
    State(state): State<AppState>,
    Json(body): Json<TransferCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (device_id, player) = state
        .player
        .transfer(&body.device_id, body.play)
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}
