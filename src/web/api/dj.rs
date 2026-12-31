//! The talk with Spotify's DJ, and the moods to start one with.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::sse::Event;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::stream::{Events, now_and_changes};
use crate::dj::DjView;
use crate::dj::moods::{Mood, MoodForm};
use crate::spotify::{DjTalks, DjVoices, dj_uri};
use crate::web::error::{
    ApiError, dj_error_response, dj_player_error_response, library_error_response,
    party_error_response,
};
use crate::web::router::AppState;

type Answer<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

/// A changed picture has another name.
const PICTURE_CACHE: &str = "private, max-age=31536000, immutable";

#[derive(Debug, Deserialize)]
pub(in crate::web) struct Ask {
    /// Without them, the ones of the mood.
    words: Option<String>,
    mood_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct OneMood {
    id: String,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct SavedMood {
    mood: Mood,
    dj: DjView,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct Ideas {
    ideas: Vec<String>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct Voices {
    languages: Vec<DjVoices>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct OneVoice {
    id: String,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct Talks {
    talks: DjTalks,
}

fn dj_event(view: &DjView) -> Event {
    let data = serde_json::to_string(view).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("dj").data(data)
}

/// Says nothing at first while no account is connected: the page asks once there is one.
pub(super) async fn events(state: &AppState) -> Events {
    let changes = state.dj.subscribe();
    let now = match state.dj.view().await {
        Ok(view) => dj_event(&view),
        Err(_) => Event::default().comment("no account yet"),
    };
    now_and_changes(now, changes, dj_event)
}

pub(in crate::web) async fn api_dj(State(state): State<AppState>) -> Answer<DjView> {
    let view = state.dj.view().await.map_err(dj_error_response)?;
    Ok(Json(view))
}

pub(in crate::web) async fn api_dj_ideas(State(state): State<AppState>) -> Json<Ideas> {
    let ideas = state.dj.ideas().await;
    Json(Ideas { ideas })
}

pub(in crate::web) async fn api_dj_ask(
    State(state): State<AppState>,
    Json(ask): Json<Ask>,
) -> Answer<DjView> {
    // In somebody's Jam the DJ would talk to everyone, so the room answers as it does to any
    // other playlist.
    let playlist = json!({ "context_uri": dj_uri() });
    if let Some(answer) = state.jam.take_command("play", &playlist).await {
        answer.map_err(party_error_response)?;
    }
    let view = state.dj.ask(ask.words.as_deref(), ask.mood_id);
    Ok(Json(view.await.map_err(dj_error_response)?))
}

pub(in crate::web) async fn api_dj_clear(State(state): State<AppState>) -> Answer<DjView> {
    let view = state.dj.clear().await.map_err(dj_error_response)?;
    Ok(Json(view))
}

pub(in crate::web) async fn api_dj_jump(State(state): State<AppState>) -> Answer<serde_json::Value> {
    let playlist = json!({ "context_uri": dj_uri() });
    if let Some(answer) = state.jam.take_command("play", &playlist).await {
        answer.map_err(party_error_response)?;
    }
    state.dj.jump().await.map_err(dj_player_error_response)?;
    Ok(Json(json!({ "ok": true })))
}

pub(in crate::web) async fn api_dj_voices(State(state): State<AppState>) -> Answer<Voices> {
    let languages = state.dj.voices().await.map_err(dj_error_response)?;
    Ok(Json(Voices { languages }))
}

pub(in crate::web) async fn api_dj_voice(
    State(state): State<AppState>,
    Json(voice): Json<OneVoice>,
) -> Answer<DjView> {
    let view = state.dj.pick_voice(&voice.id).await;
    Ok(Json(view.map_err(library_error_response)?))
}

pub(in crate::web) async fn api_dj_talks(
    State(state): State<AppState>,
    Json(Talks { talks }): Json<Talks>,
) -> Answer<DjView> {
    let view = state.dj.pick_talks(talks).await;
    Ok(Json(view.map_err(library_error_response)?))
}

pub(in crate::web) async fn api_mood_save(
    State(state): State<AppState>,
    Json(form): Json<MoodForm>,
) -> Answer<SavedMood> {
    let saved = state.dj.save_mood(form).await;
    let (mood, dj) = saved.map_err(dj_error_response)?;
    Ok(Json(SavedMood { mood, dj }))
}

pub(in crate::web) async fn api_mood_delete(
    State(state): State<AppState>,
    Json(mood): Json<OneMood>,
) -> Answer<DjView> {
    let view = state.dj.delete_mood(&mood.id).await;
    Ok(Json(view.map_err(dj_error_response)?))
}

pub(in crate::web) async fn api_mood_picture(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let dj = Arc::clone(&state.dj);
    let Some(jpeg) = dj.picture(&id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let headers = [
        (header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg")),
        (header::CACHE_CONTROL, HeaderValue::from_static(PICTURE_CACHE)),
        (header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
    ];
    (headers, jpeg).into_response()
}
