use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};

use crate::web::error::{ApiError, internal_error};
use crate::web::password::{DashboardPassword, MIN_CHARS, PasswordError, expired_cookie};
use crate::web::router::AppState;

type Rejection = (StatusCode, Json<ApiError>);

#[derive(Serialize)]
pub(in crate::web) struct PasswordStatus {
    /// `false` in the desktop app and the demo, which have no password.
    available: bool,
    enabled: bool,
    /// Whether this browser may use the dashboard.
    unlocked: bool,
    /// Tells the desktop app that it can show this bside. Older ones lack what it needs.
    serves_app: bool,
}

#[derive(Deserialize)]
pub(in crate::web) struct UnlockRequest {
    password: String,
}

#[derive(Deserialize)]
pub(in crate::web) struct ChangeRequest {
    #[serde(default)]
    current: String,
    /// `null` removes the password.
    password: Option<String>,
}

fn reject(
    status: StatusCode,
    code: &str,
    error: String,
    retry_after_secs: Option<u64>,
) -> Rejection {
    (
        status,
        Json(ApiError {
            error,
            code: Some(code.to_string()),
            retry_after_secs,
        }),
    )
}

fn rejection(err: PasswordError) -> Rejection {
    match err {
        PasswordError::Wrong => reject(
            StatusCode::FORBIDDEN,
            "wrong_password",
            "That\u{2019}s not the password.".to_string(),
            None,
        ),
        PasswordError::TooManyAttempts { retry_after_secs } => reject(
            StatusCode::TOO_MANY_REQUESTS,
            "too_many_attempts",
            "Too many wrong passwords. Wait a few seconds and try again.".to_string(),
            Some(retry_after_secs),
        ),
        PasswordError::TooShort => reject(
            StatusCode::BAD_REQUEST,
            "password_too_short",
            format!("Use at least {MIN_CHARS} characters."),
            None,
        ),
        PasswordError::TooLong => reject(
            StatusCode::BAD_REQUEST,
            "password_too_long",
            "That password is too long.".to_string(),
            None,
        ),
        PasswordError::Storage(err) => internal_error(err),
    }
}

fn available(state: &AppState) -> Result<&Arc<DashboardPassword>, Rejection> {
    state.password.as_ref().ok_or_else(|| {
        reject(
            StatusCode::NOT_FOUND,
            "password_unavailable",
            "This bside has no password.".to_string(),
            None,
        )
    })
}

fn no_content(cookie: Option<String>) -> Result<Response, Rejection> {
    let mut response = StatusCode::NO_CONTENT.into_response();
    if let Some(cookie) = cookie {
        let value = HeaderValue::from_str(&cookie).map_err(|err| internal_error(err.into()))?;
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
    Ok(response)
}

pub(in crate::web) async fn api_password_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<PasswordStatus>, Rejection> {
    let Some(password) = &state.password else {
        return Ok(Json(PasswordStatus {
            available: false,
            enabled: false,
            unlocked: true,
            serves_app: true,
        }));
    };
    password.reload().await.map_err(internal_error)?;
    Ok(Json(PasswordStatus {
        available: true,
        enabled: password.is_set(),
        unlocked: password.lets_in(&headers),
        serves_app: true,
    }))
}

pub(in crate::web) async fn api_password_unlock(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<UnlockRequest>,
) -> Result<Response, Rejection> {
    let cookie = available(&state)?
        .unlock(body.password, &headers)
        .await
        .map_err(rejection)?;
    no_content(cookie)
}

pub(in crate::web) async fn api_password_change(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ChangeRequest>,
) -> Result<Response, Rejection> {
    let cookie = available(&state)?
        .change(body.current, body.password, &headers)
        .await
        .map_err(rejection)?;
    no_content(cookie)
}

/// Asks for the password again in this browser. Others stay signed in.
pub(in crate::web) async fn api_password_lock(headers: HeaderMap) -> Result<Response, Rejection> {
    no_content(Some(expired_cookie(&headers)))
}
