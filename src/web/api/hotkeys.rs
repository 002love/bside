//! HTTP endpoints for desktop global shortcuts.

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::Deserialize;

use crate::web::error::{ApiError, internal_error};
use crate::web::hotkeys::{HotkeyBindings, HotkeyError, Hotkeys, HotkeysStatus};

type ApiResult = Result<Json<HotkeysStatus>, (StatusCode, Json<ApiError>)>;
type AppHotkeys = State<Option<Arc<Hotkeys>>>;

#[derive(Deserialize)]
pub(in crate::web) struct UpdateHotkeysBody {
    bindings: HotkeyBindings,
}

#[derive(Deserialize)]
pub(in crate::web) struct RecordingBody {
    active: bool,
}

pub(in crate::web) async fn api_hotkeys_status(State(hotkeys): AppHotkeys) -> ApiResult {
    let Some(hotkeys) = hotkeys else {
        return Ok(Json(HotkeysStatus::unavailable()));
    };
    Ok(Json(hotkeys.status()))
}

pub(in crate::web) async fn api_hotkeys_update(
    State(hotkeys): AppHotkeys,
    Json(body): Json<UpdateHotkeysBody>,
) -> ApiResult {
    let Some(hotkeys) = hotkeys else {
        return Err(not_the_app());
    };
    let result = tokio::task::spawn_blocking(move || hotkeys.update(body.bindings))
        .await
        .map_err(|err| internal_error(err.into()))?;
    match result {
        Ok(status) => Ok(Json(status)),
        Err(err @ HotkeyError::Invalid { .. }) => Err((
            StatusCode::BAD_REQUEST,
            Json(ApiError {
                error: err.to_string(),
                code: Some("invalid_shortcut".to_string()),
                retry_after_secs: None,
            }),
        )),
        Err(err @ HotkeyError::Conflict { .. }) => Err((
            StatusCode::CONFLICT,
            Json(ApiError {
                error: err.to_string(),
                code: Some("shortcut_conflict".to_string()),
                retry_after_secs: None,
            }),
        )),
        Err(HotkeyError::Storage(err)) => Err(internal_error(err)),
    }
}

pub(in crate::web) async fn api_hotkeys_recording(
    State(hotkeys): AppHotkeys,
    Json(body): Json<RecordingBody>,
) -> ApiResult {
    let Some(hotkeys) = hotkeys else {
        return Err(not_the_app());
    };
    let status = tokio::task::spawn_blocking(move || hotkeys.set_recording(body.active))
        .await
        .map_err(|err| internal_error(err.into()))?;
    Ok(Json(status))
}

fn not_the_app() -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::NOT_FOUND,
        Json(ApiError {
            error: "Global shortcuts are only available in the desktop app.".to_string(),
            code: Some("not_the_app".to_string()),
            retry_after_secs: None,
        }),
    )
}
