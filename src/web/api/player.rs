use std::convert::Infallible;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::stream::{self, Stream, StreamExt};
use serde::{Deserialize, Serialize};

use super::stream::{Events, answer, now_and_changes};
use crate::sleep_timer::{MAX_MINUTES, SleepTimerError, SleepTimerMode, SleepTimerState};
use crate::spotify::player::MAX_QUEUED_AT_ONCE;
use crate::spotify::{
    LyricsQuery, PlayRequest, PlayerDevice, PlayerError, PlayerSnapshot, QueueMove, RepeatMode,
    ShuffleMode, TrackLyrics, TrackMood, fetch_track_mood, track_id_from_uri,
};
use crate::web::error::{ApiError, library_error_response, player_error_response};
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
    /// Smart Shuffle.
    #[serde(default)]
    smart: bool,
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
pub(in crate::web) struct RemoveFromQueueBody {
    queue_id: String,
    track_uri: String,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct MoveInQueueBody {
    #[serde(default)]
    queue_id: Option<String>,
    track_uri: String,
    #[serde(default)]
    from_index: Option<usize>,
    #[serde(default)]
    before_queue_id: Option<String>,
    #[serde(default)]
    before_track_uri: Option<String>,
    #[serde(default)]
    to_index: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct QueueAllBody {
    /// The address of an album, of a playlist or of Liked Songs.
    uri: String,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct QueueAllResponse {
    ok: bool,
    player: PlayerSnapshot,
    added: usize,
    /// How many songs there are to play. More than `added` if there were too many.
    total: usize,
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

#[derive(Debug, Serialize)]
pub(in crate::web) struct ClockResponse {
    now_ms: i64,
}

/// What time it is here. The player says where a song was at a moment of this clock, and the clock
/// of a browser on another computer can be a little off.
pub(in crate::web) async fn api_player_clock() -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(ClockResponse {
            now_ms: chrono::Utc::now().timestamp_millis(),
        }),
    )
}

pub(super) async fn events(state: &AppState) -> Events {
    // Membership and speaker permissions can change without a player event.
    // Read the latest view even after lag, instead of replaying obsolete devices.
    let player = state.player.clone();
    let changes = player.subscribe();
    let jam = state.jam.subscribe();
    stream::unfold(
        (player, changes, jam, None),
        |(player, mut changes, mut jam, last)| async move {
            loop {
                let snap = player.snapshot().await;
                if last.as_ref() != Some(&snap) {
                    let event = player_snapshot_to_sse_event(&snap);
                    return Some((Ok(event), (player, changes, jam, Some(snap))));
                }
                tokio::select! {
                    change = changes.recv() => {
                        if matches!(change, Err(tokio::sync::broadcast::error::RecvError::Closed)) {
                            return None;
                        }
                    }
                    change = jam.changed() => if change.is_err() { return None; },
                }
            }
        },
    )
    .boxed()
}

fn sleep_timer_to_sse_event(state: &SleepTimerState) -> Event {
    let data = serde_json::to_string(state).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("sleep_timer").data(data)
}

pub(super) fn sleep_timer_events(state: &AppState) -> Events {
    let changes = state.sleep_timer.subscribe();
    let now = sleep_timer_to_sse_event(&state.sleep_timer.state());
    now_and_changes(now, changes, sleep_timer_to_sse_event)
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct SetSleepTimerBody {
    mode: SleepTimerMode,
    minutes: Option<u32>,
    duration_ms: Option<i64>,
}

fn sleep_timer_error_response(err: SleepTimerError) -> (StatusCode, Json<ApiError>) {
    let code = match &err {
        SleepTimerError::InvalidDuration(_) => "invalid_input",
        SleepTimerError::NoActiveTrack => "no_active_track",
    };
    (
        StatusCode::BAD_REQUEST,
        Json(ApiError {
            error: err.to_string(),
            code: Some(code.to_string()),
            retry_after_secs: None,
        }),
    )
}

pub(in crate::web) async fn api_player_sleep_timer_state(
    State(state): State<AppState>,
) -> Json<SleepTimerState> {
    Json(state.sleep_timer.state())
}

pub(in crate::web) async fn api_player_sleep_timer_set(
    State(state): State<AppState>,
    Json(body): Json<SetSleepTimerBody>,
) -> Result<Json<SleepTimerState>, (StatusCode, Json<ApiError>)> {
    match body.mode {
        SleepTimerMode::Duration => {
            let duration_ms = match (body.duration_ms, body.minutes) {
                (Some(ms), _) => ms,
                (None, Some(mins)) if (1..=MAX_MINUTES).contains(&mins) => i64::from(mins) * 60_000,
                (None, _) => {
                    return Err(sleep_timer_error_response(SleepTimerError::InvalidDuration(
                        format!(
                            "Sleep timer duration must be between 1 and {MAX_MINUTES} minutes"
                        ),
                    )));
                }
            };
            state
                .sleep_timer
                .set_duration(duration_ms)
                .map(Json)
                .map_err(sleep_timer_error_response)
        }
        SleepTimerMode::EndOfTrack => state
            .sleep_timer
            .set_end_of_track()
            .await
            .map(Json)
            .map_err(sleep_timer_error_response),
    }
}

pub(in crate::web) async fn api_player_sleep_timer_cancel(
    State(state): State<AppState>,
) -> Json<SleepTimerState> {
    Json(state.sleep_timer.cancel())
}

pub(in crate::web) async fn api_player_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    answer(events(&state).await)
}

pub(in crate::web) async fn api_player_devices(State(state): State<AppState>) -> Json<PlayerDevicesResponse> {
    let snap = state.player.snapshot().await;
    Json(PlayerDevicesResponse {
        active_device_id: snap.active_device_id,
        devices: snap.devices,
    })
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct LyricsQueryParams {
    track_uri: Option<String>,
    track_name: Option<String>,
    artist_name: Option<String>,
    album_name: Option<String>,
    duration_ms: Option<i64>,
    #[serde(default)]
    refresh: bool,
}

pub(in crate::web) async fn api_player_lyrics(
    State(state): State<AppState>,
    Query(params): Query<LyricsQueryParams>,
) -> Result<Json<TrackLyrics>, (StatusCode, Json<ApiError>)> {
    let snap = state.player.snapshot().await;
    let requested_uri = params
        .track_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let track_uri = match requested_uri.or_else(|| snap.track.as_ref().map(|t| t.uri.clone())) {
        Some(uri) if !uri.is_empty() => uri,
        _ => return Ok(Json(TrackLyrics::empty(""))),
    };

    let current = snap.track.as_ref().filter(|t| t.uri == track_uri);
    let fallback = current.map(LyricsQuery::for_track).unwrap_or_default();
    let non_empty = |s: String| (!s.trim().is_empty()).then(|| s.trim().to_string());
    let query = LyricsQuery {
        track_uri,
        track_name: params
            .track_name
            .and_then(non_empty)
            .or(fallback.track_name),
        artist_name: params
            .artist_name
            .and_then(non_empty)
            .or(fallback.artist_name),
        album_name: params
            .album_name
            .and_then(non_empty)
            .or(fallback.album_name),
        duration_ms: params
            .duration_ms
            .filter(|&ms| ms > 0)
            .or(fallback.duration_ms)
            .or_else(|| (current.is_some() && snap.duration_ms > 0).then_some(snap.duration_ms)),
    };
    match state.player.lyrics(query, params.refresh).await {
        Ok(lyrics) => Ok(Json(lyrics)),
        Err(err) => Err((
            StatusCode::BAD_GATEWAY,
            Json(ApiError {
                error: format!("Failed to fetch lyrics: {err}"),
                code: Some("lyrics_fetch_failed".to_string()),
                retry_after_secs: None,
            }),
        )),
    }
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct MoodQueryParams {
    track_uri: String,
}

/// A song does not change, so the browser keeps the answer.
const MOOD_CACHE_CONTROL: &str = "private, max-age=86400";

/// What happens in a song, for the background of the player. See `spotify::mood`.
pub(in crate::web) async fn api_player_mood(
    State(state): State<AppState>,
    Query(params): Query<MoodQueryParams>,
) -> Result<Response, (StatusCode, Json<ApiError>)> {
    let track_uri = params.track_uri.trim();
    if state.player.is_offline() || track_id_from_uri(track_uri).is_none() {
        return Ok(Json(TrackMood::unknown(track_uri)).into_response());
    }
    let mood = match state.player.active_session().await {
        Some(session) => fetch_track_mood(&session, track_uri)
            .await
            .map_err(|err| err.to_string()),
        None => Err("Spotify is not connected".to_string()),
    };
    match mood {
        Ok(mood) => Ok((
            [(header::CACHE_CONTROL, MOOD_CACHE_CONTROL)],
            Json(mood),
        )
            .into_response()),
        Err(err) => Err((
            StatusCode::BAD_GATEWAY,
            Json(ApiError {
                error: format!("Failed to fetch the mood of the song: {err}"),
                code: Some("mood_fetch_failed".to_string()),
                retry_after_secs: None,
            }),
        )),
    }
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

#[derive(Debug, Deserialize)]
pub(in crate::web) struct PlayInOrder {
    context_uri: String,
    /// `None` for the order that the playlist has.
    songs: Option<Vec<String>>,
    /// Only the songs changed, so shuffle stays on if it is.
    #[serde(default)]
    keeps_shuffle: bool,
}

/// Lets a playlist that is on go on in this order. Changes nothing in the playlist.
pub(in crate::web) async fn api_player_order(
    State(state): State<AppState>,
    Json(body): Json<PlayInOrder>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    // In a Jam of somebody else, their player decides.
    if !state.jam.is_member() && state.player.follows_library() {
        match body.songs {
            Some(songs) => state
                .player
                .play_in_order(&body.context_uri, songs, body.keeps_shuffle)
                .await
                .map_err(player_error_response)?,
            None => tell_player(&state, &body.context_uri, &[], true).await,
        }
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// A playlist that plays in an order of bside does not hear by itself that it was changed. `added`
/// are its new songs, and with `is_own` it goes on as it is from now on.
pub(super) async fn tell_player(
    state: &AppState,
    playlist_uri: &str,
    added: &[String],
    is_own: bool,
) {
    if !state.player.follows_library() || !state.player.keeps_order_of(playlist_uri) {
        return;
    }
    match state.library.songs_to_play(playlist_uri).await {
        Ok(songs) => state.player.follow_changes(playlist_uri, songs, added, is_own).await,
        Err(err) => log::warn!("The player does not know how the playlist goes on: {err:?}"),
    }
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
    let mode = ShuffleMode::new(body.enabled, body.smart);
    let (mode, device_id, player) = state
        .player
        .set_shuffle(mode, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: Some(mode.is_on()),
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

pub(in crate::web) async fn api_player_queue_remove(
    State(state): State<AppState>,
    Json(body): Json<RemoveFromQueueBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let player = state
        .player
        .remove_from_queue(&body.queue_id, &body.track_uri)
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id: player.active_device_id.clone().unwrap_or_default(),
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: Some(body.track_uri),
    }))
}

pub(in crate::web) async fn api_player_queue_clear(
    State(state): State<AppState>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let player = state
        .player
        .clear_queue()
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id: player.active_device_id.clone().unwrap_or_default(),
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

pub(in crate::web) async fn api_player_queue_move(
    State(state): State<AppState>,
    Json(body): Json<MoveInQueueBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    if body.before_queue_id.is_some() && body.before_track_uri.is_none() {
        return Err(player_error_response(PlayerError::invalid_input(
            "before_queue_id and before_track_uri must be provided together",
        )));
    }
    let track_uri = body.track_uri.clone();
    let player = match (body.from_index, body.to_index) {
        (Some(from_index), Some(to_index)) => state
            .player
            .move_queue_item(QueueMove {
                queue_id: body.queue_id,
                track_uri: body.track_uri,
                from_index,
                before_queue_id: body.before_queue_id,
                before_track_uri: body.before_track_uri,
                to_index,
            })
            .await
            .map_err(player_error_response)?,
        (None, None) => {
            let Some(queue_id) = body.queue_id else {
                return Err(player_error_response(PlayerError::invalid_input(
                    "queue_id or from_index/to_index must be provided",
                )));
            };
            let before = match (body.before_queue_id, body.before_track_uri) {
                (Some(id), Some(uri)) => Some((id, uri)),
                (None, None) => None,
                _ => {
                    return Err(player_error_response(PlayerError::invalid_input(
                        "before_queue_id and before_track_uri must be provided together",
                    )));
                }
            };
            state
                .player
                .move_in_queue((queue_id, body.track_uri), before)
                .await
                .map_err(player_error_response)?
        }
        _ => {
            return Err(player_error_response(PlayerError::invalid_input(
                "from_index and to_index must be provided together",
            )));
        }
    };
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id: player.active_device_id.clone().unwrap_or_default(),
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: Some(track_uri),
    }))
}

/// Puts a whole album or playlist into the queue, or as much of it as goes in at once.
pub(in crate::web) async fn api_player_queue_all(
    State(state): State<AppState>,
    Json(body): Json<QueueAllBody>,
) -> Result<Json<QueueAllResponse>, (StatusCode, Json<ApiError>)> {
    let target = state.player.queue_target().await;
    let songs = state.library.playable_songs(body.uri.trim(), MAX_QUEUED_AT_ONCE);
    let (songs, total) = songs.await.map_err(library_error_response)?;
    if songs.is_empty() {
        let err = PlayerError::invalid_input("There is nothing to play in it");
        return Err(player_error_response(err));
    }
    let player = state.player.queue_songs(target, &songs).await;
    Ok(Json(QueueAllResponse {
        ok: true,
        player: player.map_err(player_error_response)?,
        added: songs.len(),
        total,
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
