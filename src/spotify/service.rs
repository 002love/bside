//! Signed requests to the services behind Spotify's own apps.

use std::fmt;
use std::time::Duration;

use bytes::Bytes;
use http::header::{ACCEPT, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, HeaderName, RETRY_AFTER};
use http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use librespot_core::session::Session;
use librespot_core::spclient::CLIENT_TOKEN;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// How long to leave Spotify alone if it refuses without saying for how long.
const DEFAULT_PAUSE: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServiceError {
    /// It does not exist, or this account may not see it.
    NotFound,
    /// It is there, but this account may not change it.
    NotAllowed,
    /// Too many requests. Nothing should be asked before the time is over.
    Busy(Duration),
    /// Spotify no longer knows this way of asking.
    Outdated,
    Refused(u16),
    NoAnswer(String),
    Unreadable(String),
}

impl fmt::Display for ServiceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound => f.write_str("Spotify does not have this, or does not show it to you"),
            Self::NotAllowed => f.write_str("Spotify does not let you change this"),
            Self::Busy(pause) => write!(
                f,
                "Spotify wants bside to slow down. Try again in {} seconds",
                pause.as_secs().max(1)
            ),
            Self::Outdated => {
                f.write_str("Spotify changed how this works. Check if there is a newer bside")
            }
            Self::Refused(status) => write!(f, "Spotify refused the request ({status})"),
            Self::NoAnswer(reason) => write!(f, "Spotify did not answer: {reason}"),
            Self::Unreadable(reason) => write!(f, "Could not read Spotify's answer: {reason}"),
        }
    }
}

impl std::error::Error for ServiceError {}

/// What is sent along with a request.
pub(super) enum Payload {
    None,
    Json(Vec<u8>),
    /// Changes of playlists. Spotify answers 400 to the same as JSON.
    Protobuf(Vec<u8>),
}

/// Sends one request and never repeats it: a change that arrived would be made twice, and a
/// refusal is not to be answered with more requests.
pub(super) async fn send(
    session: &Session,
    method: Method,
    url: &str,
    payload: Payload,
) -> Result<Bytes, ServiceError> {
    tokio::time::timeout(REQUEST_TIMEOUT, send_signed(session, method, url, payload))
        .await
        .map_err(|_| ServiceError::NoAnswer("it took too long".to_string()))?
}

/// The same for the services at the address of the session.
pub(super) async fn send_to_path(
    session: &Session,
    method: Method,
    path: &str,
    payload: Payload,
) -> Result<Bytes, ServiceError> {
    let base_url = session
        .spclient()
        .base_url()
        .await
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;
    send(session, method, &format!("{base_url}{path}"), payload).await
}

/// Changes something. If there is no answer, the change may have been made all the same.
pub(super) async fn send_change(
    session: &Session,
    path: &str,
    payload: Payload,
) -> Result<Bytes, ServiceError> {
    send_to_path(session, Method::POST, path, payload)
        .await
        .map_err(refused_change)
}

/// What cannot be seen or is locked cannot be changed either; the lists bside changes are on the
/// screen, so "not found" would be the wrong word.
pub(super) fn refused_change(err: ServiceError) -> ServiceError {
    match err {
        ServiceError::NotFound | ServiceError::Refused(401 | 405 | 423) => ServiceError::NotAllowed,
        other => other,
    }
}

async fn send_signed(
    session: &Session,
    method: Method,
    url: &str,
    payload: Payload,
) -> Result<Bytes, ServiceError> {
    let no_answer = |err: librespot_core::Error| ServiceError::NoAnswer(err.to_string());
    let token = session.login5().auth_token().await.map_err(no_answer)?;
    let mut request = Request::builder()
        .method(method)
        .uri(url)
        .header(ACCEPT, "application/json")
        .header(HeaderName::from_static("app-platform"), "WebPlayer")
        .header(
            AUTHORIZATION,
            format!("{} {}", token.token_type, token.access_token),
        );
    if let Ok(client_token) = session.spclient().client_token().await {
        request = request.header(CLIENT_TOKEN, client_token);
    }
    let (kind, body) = match payload {
        Payload::None => (None, Vec::new()),
        Payload::Json(body) => (Some("application/json"), body),
        Payload::Protobuf(body) => (Some("application/x-protobuf"), body),
    };
    if let Some(kind) = kind {
        // Without a length the services answer 400.
        request = request
            .header(CONTENT_TYPE, kind)
            .header(CONTENT_LENGTH, body.len());
    }
    let request = request
        .body(Bytes::from(body))
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;

    let answer = session
        .http_client()
        .request_fut(request)
        .map_err(no_answer)?
        .await
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;
    let status = answer.status();
    if !status.is_success() {
        let retry_after = answer
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse().ok())
            .map(Duration::from_secs);
        return Err(refusal(status, retry_after));
    }
    let body = answer
        .into_body()
        .collect()
        .await
        .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;
    Ok(body.to_bytes())
}

fn refusal(status: StatusCode, retry_after: Option<Duration>) -> ServiceError {
    match status {
        StatusCode::TOO_MANY_REQUESTS => ServiceError::Busy(retry_after.unwrap_or(DEFAULT_PAUSE)),
        StatusCode::NOT_FOUND | StatusCode::GONE | StatusCode::FORBIDDEN => ServiceError::NotFound,
        status => ServiceError::Refused(status.as_u16()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_says_how_long_to_wait() {
        assert_eq!(
            refusal(StatusCode::TOO_MANY_REQUESTS, Some(Duration::from_secs(7))),
            ServiceError::Busy(Duration::from_secs(7))
        );
        assert_eq!(
            refusal(StatusCode::TOO_MANY_REQUESTS, None),
            ServiceError::Busy(DEFAULT_PAUSE)
        );
        assert_eq!(refusal(StatusCode::NOT_FOUND, None), ServiceError::NotFound);
        assert_eq!(refusal(StatusCode::BAD_REQUEST, None), ServiceError::Refused(400));
        assert_eq!(
            refused_change(refusal(StatusCode::FORBIDDEN, None)),
            ServiceError::NotAllowed
        );
    }
}
