//! Lets the desktop app start with the computer.

use std::sync::Arc;

use anyhow::Result;
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};

use crate::web::autostart::Autostart;
use crate::web::error::{ApiError, internal_error};

type ApiResult = Result<Json<AutostartStatus>, (StatusCode, Json<ApiError>)>;
type AppAutostart = State<Option<Arc<Autostart>>>;

#[derive(Serialize)]
pub(in crate::web) struct AutostartStatus {
    /// `true` only in a desktop app that will still be in the same place next time.
    available: bool,
    enabled: bool,
}

#[derive(Deserialize)]
pub(in crate::web) struct AutostartChange {
    enabled: bool,
}

pub(in crate::web) async fn api_autostart_status(State(autostart): AppAutostart) -> ApiResult {
    let Some(autostart) = autostart else {
        return Ok(Json(AutostartStatus {
            available: false,
            enabled: false,
        }));
    };
    answer(move || autostart.is_on()).await
}

pub(in crate::web) async fn api_autostart_change(
    State(autostart): AppAutostart,
    Json(change): Json<AutostartChange>,
) -> ApiResult {
    let Some(autostart) = autostart else {
        return Err((
            StatusCode::NOT_FOUND,
            Json(ApiError {
                error: "Only the desktop app can start with the computer.".to_string(),
                code: Some("not_the_app".to_string()),
                retry_after_secs: None,
            }),
        ));
    };
    answer(move || {
        autostart.set(change.enabled)?;
        autostart.is_on()
    })
    .await
}

/// Runs `work` where it may take its time, and answers with whether bside starts by itself now.
async fn answer(work: impl FnOnce() -> Result<bool> + Send + 'static) -> ApiResult {
    let enabled = tokio::task::spawn_blocking(work)
        .await
        .map_err(|err| internal_error(err.into()))?
        .map_err(internal_error)?;
    Ok(Json(AutostartStatus {
        available: true,
        enabled,
    }))
}
