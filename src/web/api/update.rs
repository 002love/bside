use std::sync::Arc;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use serde::Deserialize;

use crate::update::{
    InstallRefused, UpdateHub, UpdateNotesResponse, UpdateSettingsPatch, UpdateStatus,
};
use crate::web::error::{ApiError, internal_error};

type ApiResult = Result<Json<UpdateStatus>, (StatusCode, Json<ApiError>)>;

fn refused(status: StatusCode, code: &str, message: &str) -> (StatusCode, Json<ApiError>) {
    (
        status,
        Json(ApiError {
            error: message.to_string(),
            code: Some(code.to_string()),
            retry_after_secs: None,
        }),
    )
}

pub(in crate::web) async fn api_update_status(State(updates): State<Arc<UpdateHub>>) -> Json<UpdateStatus> {
    Json(updates.fresh_status().await)
}

pub(in crate::web) async fn api_update_settings(
    State(updates): State<Arc<UpdateHub>>,
    Json(patch): Json<UpdateSettingsPatch>,
) -> ApiResult {
    updates.apply(patch).await.map_err(internal_error)?;
    Ok(Json(updates.status()))
}

pub(in crate::web) async fn api_update_check(State(updates): State<Arc<UpdateHub>>) -> ApiResult {
    if updates.status().check_locked {
        return Err(refused(
            StatusCode::CONFLICT,
            "check_locked",
            "This bside does not look for updates",
        ));
    }
    if let Err(err) = updates.check_now().await {
        eprintln!("[warn] Could not look for updates: {err:#}");
        return Err(refused(
            StatusCode::BAD_GATEWAY,
            "check_failed",
            "Could not reach GitHub",
        ));
    }
    Ok(Json(updates.status()))
}

pub(in crate::web) async fn api_update_install(State(updates): State<Arc<UpdateHub>>) -> ApiResult {
    match updates.begin_install().await {
        Ok(()) | Err(InstallRefused::AlreadyRunning) => Ok(Json(updates.status())),
        Err(InstallRefused::NothingNew) => Err(refused(
            StatusCode::CONFLICT,
            "nothing_new",
            "bside is up to date",
        )),
        Err(InstallRefused::NotSupported) => Err(refused(
            StatusCode::CONFLICT,
            "not_supported",
            "This bside cannot replace itself",
        )),
    }
}

#[derive(Default, Deserialize)]
pub(in crate::web) struct UpdateNotesQuery {
    #[serde(default)]
    pub passive: bool,
    #[serde(default)]
    pub force: bool,
}

pub(in crate::web) async fn api_update_notes(
    State(updates): State<Arc<UpdateHub>>,
    Query(query): Query<UpdateNotesQuery>,
) -> Json<UpdateNotesResponse> {
    Json(updates.notes(query.passive, query.force).await)
}
