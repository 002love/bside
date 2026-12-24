//! Lets the desktop app show the bside of a server instead of its own.

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};

use crate::web::error::{ApiError, internal_error};
use crate::web::remote::{ConnectError, ServerChoice, find_server};

type ApiResult = Result<Json<ServerStatus>, (StatusCode, Json<ApiError>)>;
type Choice = State<Option<Arc<ServerChoice>>>;

#[derive(Serialize)]
pub(in crate::web) struct ServerStatus {
    /// `true` only in the desktop app.
    available: bool,
    /// The server the app is connected to, if it is.
    address: Option<String>,
}

#[derive(Deserialize)]
pub(in crate::web) struct ConnectRequest {
    address: String,
}

fn reject(status: StatusCode, code: &str, error: String) -> (StatusCode, Json<ApiError>) {
    (
        status,
        Json(ApiError {
            error,
            code: Some(code.to_string()),
            retry_after_secs: None,
        }),
    )
}

fn in_app(choice: Option<Arc<ServerChoice>>) -> Result<Arc<ServerChoice>, (StatusCode, Json<ApiError>)> {
    choice.ok_or_else(|| {
        reject(
            StatusCode::NOT_FOUND,
            "not_the_app",
            "Only the desktop app can show another bside.".to_string(),
        )
    })
}

fn rejection(err: &ConnectError) -> (StatusCode, Json<ApiError>) {
    let status = match err {
        ConnectError::NotAnAddress | ConnectError::ThisApp => StatusCode::BAD_REQUEST,
        _ => StatusCode::BAD_GATEWAY,
    };
    reject(status, err.code(), err.message())
}

fn status(choice: &ServerChoice) -> Json<ServerStatus> {
    Json(ServerStatus {
        available: true,
        address: choice.address(),
    })
}

pub(in crate::web) async fn api_server_status(State(choice): Choice) -> Json<ServerStatus> {
    match choice {
        Some(choice) => status(&choice),
        None => Json(ServerStatus {
            available: false,
            address: None,
        }),
    }
}

/// Answers once the server is found; the app starts again right after that.
pub(in crate::web) async fn api_server_connect(
    State(choice): Choice,
    Json(body): Json<ConnectRequest>,
) -> ApiResult {
    let choice = in_app(choice)?;
    let address = find_server(&body.address, choice.own_port())
        .await
        .map_err(|err| rejection(&err))?;
    choice.connect(address).await.map_err(internal_error)?;
    Ok(status(&choice))
}

pub(in crate::web) async fn api_server_disconnect(State(choice): Choice) -> ApiResult {
    let choice = in_app(choice)?;
    choice.disconnect().await.map_err(internal_error)?;
    Ok(status(&choice))
}
