use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;

use crate::update::{InstallRefused, UpdateSettingsPatch, UpdateStatus};
use crate::web::error::{ApiError, internal_error};
use crate::web::router::AppState;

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

pub(in crate::web) async fn api_update_status(State(state): State<AppState>) -> Json<UpdateStatus> {
    Json(state.updates.status())
}

pub(in crate::web) async fn api_update_settings(
    State(state): State<AppState>,
    Json(patch): Json<UpdateSettingsPatch>,
) -> ApiResult {
    state.updates.apply(patch).await.map_err(internal_error)?;
    Ok(Json(state.updates.status()))
}

pub(in crate::web) async fn api_update_check(State(state): State<AppState>) -> ApiResult {
    if state.updates.status().check_locked {
        return Err(refused(
            StatusCode::CONFLICT,
            "check_locked",
            "This bside does not look for updates",
        ));
    }
    if let Err(err) = state.updates.check_now().await {
        eprintln!("[warn] Could not look for updates: {err:#}");
        return Err(refused(
            StatusCode::BAD_GATEWAY,
            "check_failed",
            "Could not reach GitHub",
        ));
    }
    Ok(Json(state.updates.status()))
}

pub(in crate::web) async fn api_update_install(State(state): State<AppState>) -> ApiResult {
    match state.updates.request_install() {
        Ok(()) | Err(InstallRefused::AlreadyRunning) => Ok(Json(state.updates.status())),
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
