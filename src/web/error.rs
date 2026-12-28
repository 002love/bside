use axum::Json;
use axum::http::StatusCode;
use serde::Serialize;

use crate::library::LibraryError;
use crate::listen_along::{ListenAlongError, ListenAlongErrorCode};
use crate::party::{PartyError, PartyErrorCode};
use crate::spotify::{DJ_UNAVAILABLE_MESSAGE, PlayerError, PlayerErrorCode, ServiceError};

pub(super) const DJ_UNAVAILABLE_CODE: &str = "dj_unavailable";

#[derive(Debug, Clone, Serialize)]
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
        PlayerErrorCode::Refused => StatusCode::CONFLICT,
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

pub(super) fn library_error_response(err: LibraryError) -> (StatusCode, Json<ApiError>) {
    let (status, code) = match &err {
        LibraryError::NotConnected => (StatusCode::UNAUTHORIZED, "unauthenticated"),
        LibraryError::InvalidInput(_) => (StatusCode::BAD_REQUEST, "invalid_input"),
        LibraryError::Spotify(ServiceError::NotFound) => (StatusCode::NOT_FOUND, "not_found"),
        LibraryError::Spotify(ServiceError::NotAllowed) => (StatusCode::FORBIDDEN, "not_allowed"),
        LibraryError::Spotify(ServiceError::Busy(_)) => (StatusCode::TOO_MANY_REQUESTS, "busy"),
        LibraryError::Spotify(ServiceError::Outdated) => (StatusCode::BAD_GATEWAY, "outdated"),
        LibraryError::Spotify(_) => (StatusCode::BAD_GATEWAY, "spotify_failed"),
        LibraryError::NotKept => (StatusCode::INTERNAL_SERVER_ERROR, "not_kept"),
    };
    let retry_after_secs = match &err {
        LibraryError::Spotify(ServiceError::Busy(pause)) => {
            let secs = pause.as_secs() + u64::from(pause.subsec_nanos() > 0);
            Some(secs.max(1))
        }
        _ => None,
    };
    (
        status,
        Json(ApiError {
            error: err.to_string(),
            code: Some(code.to_string()),
            retry_after_secs,
        }),
    )
}

pub(super) fn dj_error_response(err: LibraryError) -> (StatusCode, Json<ApiError>) {
    match &err {
        LibraryError::Spotify(ServiceError::NotFound | ServiceError::NotAllowed) => (
            StatusCode::FORBIDDEN,
            Json(ApiError {
                error: DJ_UNAVAILABLE_MESSAGE.to_string(),
                code: Some(DJ_UNAVAILABLE_CODE.to_string()),
                retry_after_secs: None,
            }),
        ),
        _ => library_error_response(err),
    }
}

pub(super) fn dj_player_error_response(err: PlayerError) -> (StatusCode, Json<ApiError>) {
    if err.message == DJ_UNAVAILABLE_MESSAGE {
        return (
            StatusCode::FORBIDDEN,
            Json(ApiError {
                error: DJ_UNAVAILABLE_MESSAGE.to_string(),
                code: Some(DJ_UNAVAILABLE_CODE.to_string()),
                retry_after_secs: None,
            }),
        );
    }
    player_error_response(err)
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

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn dj_error_response_maps_regional_unavailability() {
        for err in [
            LibraryError::Spotify(ServiceError::NotFound),
            LibraryError::Spotify(ServiceError::NotAllowed),
        ] {
            let (status, Json(body)) = dj_error_response(err);
            assert_eq!(status, StatusCode::FORBIDDEN);
            assert_eq!(body.code.as_deref(), Some(DJ_UNAVAILABLE_CODE));
            assert_eq!(body.error, DJ_UNAVAILABLE_MESSAGE);
            assert_eq!(body.retry_after_secs, None);
        }

        // Other library errors keep their existing status, code, and retry_after_secs.
        let (status, Json(body)) =
            dj_error_response(LibraryError::Spotify(ServiceError::Busy(Duration::from_secs(7))));
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(body.code.as_deref(), Some("busy"));
        assert_eq!(body.retry_after_secs, Some(7));

        let (status, Json(body)) = dj_error_response(LibraryError::NotConnected);
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body.code.as_deref(), Some("unauthenticated"));

        // Non-DJ library error mapping remains unchanged.
        let (status, Json(body)) =
            library_error_response(LibraryError::Spotify(ServiceError::NotFound));
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body.code.as_deref(), Some("not_found"));

        let (status, Json(body)) =
            library_error_response(LibraryError::Spotify(ServiceError::NotAllowed));
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body.code.as_deref(), Some("not_allowed"));
    }

    #[test]
    fn dj_player_error_response_maps_regional_unavailability() {
        let (status, Json(body)) =
            dj_player_error_response(PlayerError::command_failed(DJ_UNAVAILABLE_MESSAGE));
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body.code.as_deref(), Some(DJ_UNAVAILABLE_CODE));
        assert_eq!(body.error, DJ_UNAVAILABLE_MESSAGE);

        let (status, Json(body)) =
            dj_player_error_response(PlayerError::no_active_device("No active device"));
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body.code.as_deref(), Some("no_active_device"));
        assert_eq!(body.error, "No active device");
    }
}
