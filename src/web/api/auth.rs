use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use anyhow::Result;
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use chrono::Utc;
use serde::Serialize;

use crate::spotify::{login_oauth, open_cache};
use crate::web::error::{ApiError, internal_error};
use crate::web::live::{AccountProfile, LiveSnapshot};
use crate::web::router::AppState;

const OAUTH_LOGIN_TIMEOUT_SECS: u64 = 180;

#[derive(Debug, Serialize)]
pub(in crate::web) struct AuthStatusResponse {
    authenticated: bool,
    in_progress: bool,
    account: Option<String>,
    account_profile: Option<AccountProfile>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct AuthLoginResponse {
    started: bool,
    in_progress: bool,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct AuthLogoutResponse {
    ok: bool,
    authenticated: bool,
}

pub(in crate::web) fn has_cached_credentials(cache_dir: &Path) -> bool {
    open_cache(cache_dir)
        .ok()
        .and_then(|cache| cache.credentials())
        .is_some()
}

fn remove_cached_credentials(cache_dir: &Path) -> Result<()> {
    let cred_path = cache_dir.join("credentials.json");
    match std::fs::remove_file(&cred_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(anyhow::anyhow!(
            "Failed to remove cached credentials at {}: {err}",
            cred_path.display()
        )),
    }
}

pub(in crate::web) async fn api_auth_status(State(state): State<AppState>) -> Json<AuthStatusResponse> {
    let snapshot = state.live.snapshot().await;
    let in_progress = state.auth_in_progress.load(Ordering::SeqCst);
    let cache_dir = (*state.cache_dir).clone();
    let has_creds = tokio::task::spawn_blocking(move || has_cached_credentials(&cache_dir))
        .await
        .unwrap_or(false);
    let authenticated = has_creds || (snapshot.connected && snapshot.status == "live");
    let account_profile = state
        .account_profile
        .read()
        .await
        .clone()
        .or(snapshot.account_profile);

    Json(AuthStatusResponse {
        authenticated,
        in_progress,
        account: snapshot.account,
        account_profile,
    })
}

pub(in crate::web) async fn api_auth_login(State(state): State<AppState>) -> Json<AuthLoginResponse> {
    if state
        .auth_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Json(AuthLoginResponse {
            started: false,
            in_progress: true,
        });
    }

    let cache_dir = (*state.cache_dir).clone();
    let live = Arc::clone(&state.live);
    let auth_in_progress = Arc::clone(&state.auth_in_progress);

    tokio::spawn(async move {
        let prev = live.snapshot().await;
        live.publish(LiveSnapshot {
            connected: false,
            status: "connecting".to_string(),
            transport: prev.transport,
            message: Some("Waiting for Spotify browser login...".to_string()),
            account: prev.account,
            account_uri: prev.account_uri,
            account_profile: prev.account_profile,
            updated_at_ms: Some(Utc::now().timestamp_millis()),
            poll_interval_secs: prev.poll_interval_secs,
            friends: prev.friends,
        })
        .await;

        let login_result = tokio::time::timeout(
            Duration::from_secs(OAUTH_LOGIN_TIMEOUT_SECS),
            login_oauth(&cache_dir, true, None),
        )
        .await;

        auth_in_progress.store(false, Ordering::SeqCst);

        match login_result {
            Ok(Ok(session)) => {
                session.shutdown();
                live.notify_auth_changed();
            }
            Ok(Err(err)) => {
                let err_msg = format!("{err:#}");
                eprintln!("[warn] In-app OAuth login failed: {err_msg}");
                let has_creds = has_cached_credentials(&cache_dir);
                let prev = live.snapshot().await;
                live.publish(LiveSnapshot {
                    connected: false,
                    status: if has_creds { "error" } else { "unauthenticated" }.to_string(),
                    transport: if has_creds { prev.transport } else { None },
                    message: Some(format!("Spotify login failed: {err_msg}")),
                    account: if has_creds { prev.account } else { None },
                    account_uri: if has_creds { prev.account_uri } else { None },
                    account_profile: if has_creds { prev.account_profile } else { None },
                    updated_at_ms: Some(Utc::now().timestamp_millis()),
                    poll_interval_secs: prev.poll_interval_secs,
                    friends: if has_creds { prev.friends } else { Vec::new() },
                })
                .await;
            }
            Err(_) => {
                eprintln!(
                    "[warn] In-app OAuth login timed out after {OAUTH_LOGIN_TIMEOUT_SECS}s"
                );
                let has_creds = has_cached_credentials(&cache_dir);
                let prev = live.snapshot().await;
                live.publish(LiveSnapshot {
                    connected: false,
                    status: if has_creds { "error" } else { "unauthenticated" }.to_string(),
                    transport: if has_creds { prev.transport } else { None },
                    message: Some("Spotify login timed out. Please try again.".to_string()),
                    account: if has_creds { prev.account } else { None },
                    account_uri: if has_creds { prev.account_uri } else { None },
                    account_profile: if has_creds { prev.account_profile } else { None },
                    updated_at_ms: Some(Utc::now().timestamp_millis()),
                    poll_interval_secs: prev.poll_interval_secs,
                    friends: if has_creds { prev.friends } else { Vec::new() },
                })
                .await;
            }
        }
    });

    Json(AuthLoginResponse {
        started: true,
        in_progress: true,
    })
}

pub(in crate::web) async fn api_auth_logout(
    State(state): State<AppState>,
) -> Result<Json<AuthLogoutResponse>, (StatusCode, Json<ApiError>)> {
    let cache_dir = (*state.cache_dir).clone();
    tokio::task::spawn_blocking(move || remove_cached_credentials(&cache_dir))
        .await
        .map_err(|e| internal_error(anyhow::anyhow!("Logout task panicked: {e}")))?
        .map_err(internal_error)?;

    state.listen_along.handle_disconnect_or_logout().await;
    state.player.set_session(None).await;
    state.live.set_account_profile(None).await;
    let prev = state.live.snapshot().await;
    state
        .live
        .publish(LiveSnapshot {
            connected: false,
            status: "unauthenticated".to_string(),
            transport: None,
            message: Some("Signed out of Spotify".to_string()),
            account: None,
            account_uri: None,
            account_profile: None,
            updated_at_ms: Some(Utc::now().timestamp_millis()),
            poll_interval_secs: prev.poll_interval_secs,
            friends: Vec::new(),
        })
        .await;
    state.live.notify_auth_changed();

    Ok(Json(AuthLogoutResponse {
        ok: true,
        authenticated: false,
    }))
}
