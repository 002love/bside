use axum::Json;
use axum::http::StatusCode;
use serde::Serialize;

use crate::listen_along::{ListenAlongError, ListenAlongErrorCode};
use crate::party::{PartyError, PartyErrorCode};
use crate::spotify::{PlayerError, PlayerErrorCode};

#[derive(Debug, Serialize)]
pub(crate) struct ApiError {
    pub(super) error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) retry_after_secs: Option<u64>,
}

pub(super) fn internal_error(err: anyhow::Error) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(ApiError {
            error: format!("{err:#}"),
            code: None,
            retry_after_secs: None,
        }),
    )
}

pub(crate) fn player_error_response(err: PlayerError) -> (StatusCode, Json<ApiError>) {
    let status = match err.code {
        PlayerErrorCode::InvalidInput => StatusCode::BAD_REQUEST,
        PlayerErrorCode::Unauthenticated => StatusCode::UNAUTHORIZED,
        PlayerErrorCode::NoActiveDevice => StatusCode::CONFLICT,
        PlayerErrorCode::Offline => StatusCode::SERVICE_UNAVAILABLE,
        PlayerErrorCode::CommandFailed => StatusCode::BAD_GATEWAY,
    };
    (
        status,
        Json(ApiError {
            error: err.message,
            code: Some(err.code.as_str().to_string()),
            retry_after_secs: None,
        }),
    )
}

pub(super) fn listen_along_error_response(err: ListenAlongError) -> (StatusCode, Json<ApiError>) {
    let status = match err.code {
        ListenAlongErrorCode::InvalidInput | ListenAlongErrorCode::SelfTarget => {
            StatusCode::BAD_REQUEST
        }
        ListenAlongErrorCode::Unauthenticated => StatusCode::UNAUTHORIZED,
        ListenAlongErrorCode::NoActiveDevice | ListenAlongErrorCode::NotActive => {
            StatusCode::CONFLICT
        }
        ListenAlongErrorCode::Offline => StatusCode::SERVICE_UNAVAILABLE,
        ListenAlongErrorCode::CommandFailed => StatusCode::BAD_GATEWAY,
    };
    (
        status,
        Json(ApiError {
            error: err.message,
            code: Some(err.code.as_str().to_string()),
            retry_after_secs: None,
        }),
    )
}

pub(super) fn party_error_response(err: PartyError) -> (StatusCode, Json<ApiError>) {
    let status = match err.code {
        PartyErrorCode::RoomNotFound => StatusCode::NOT_FOUND,
        PartyErrorCode::GuestBlocked | PartyErrorCode::NotAllowed => StatusCode::FORBIDDEN,
        PartyErrorCode::InvalidInput | PartyErrorCode::NameRequired => StatusCode::BAD_REQUEST,
        PartyErrorCode::RateLimited | PartyErrorCode::GuestQueueLimit => {
            StatusCode::TOO_MANY_REQUESTS
        }
        PartyErrorCode::RoomPaused
        | PartyErrorCode::RoomNotActive
        | PartyErrorCode::DuplicateTrack
        | PartyErrorCode::Busy
        | PartyErrorCode::NoActiveDevice => StatusCode::CONFLICT,
        PartyErrorCode::Unauthenticated => StatusCode::UNAUTHORIZED,
        PartyErrorCode::Offline | PartyErrorCode::RoomFull => StatusCode::SERVICE_UNAVAILABLE,
        PartyErrorCode::CommandFailed => StatusCode::BAD_GATEWAY,
    };
    (
        status,
        Json(ApiError {
            error: err.message,
            code: Some(err.code.as_str().to_string()),
            retry_after_secs: err.retry_after_secs,
        }),
    )
}

pub(super) async fn api_not_found() -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::NOT_FOUND,
        Json(ApiError {
            error: "API endpoint not found".to_string(),
            code: None,
            retry_after_secs: None,
        }),
    )
}
