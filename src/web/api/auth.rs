use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::Result;
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, oneshot};
use url::Url;

use crate::spotify::{
    AuthCompletionInput, PendingOAuthSession, begin_oauth_session, connect_with_access_token,
    exchange_oauth_code, open_cache, parse_auth_completion_input,
};
use crate::web::error::{ApiError, internal_error};
use crate::web::live::{AccountProfile, LiveSnapshot};
use crate::web::router::AppState;

const OAUTH_LOGIN_TIMEOUT_SECS: u64 = 600;

pub(in crate::web) struct PendingAuthFlow {
    session: PendingOAuthSession,
    created_at: Instant,
    local_listener_active: bool,
    cancel_tx: Option<oneshot::Sender<()>>,
}

impl PendingAuthFlow {
    fn is_expired(&self) -> bool {
        self.created_at.elapsed() >= Duration::from_secs(OAUTH_LOGIN_TIMEOUT_SECS)
    }

    fn remaining_secs(&self) -> u64 {
        OAUTH_LOGIN_TIMEOUT_SECS.saturating_sub(self.created_at.elapsed().as_secs())
    }
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct AuthStatusResponse {
    authenticated: bool,
    in_progress: bool,
    account: Option<String>,
    account_profile: Option<AccountProfile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    auth_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    redirect_uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_in_secs: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_listener_active: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct AuthLoginRequest {
    #[serde(default)]
    restart: bool,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct AuthLoginResponse {
    started: bool,
    in_progress: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    auth_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    redirect_uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_in_secs: Option<u64>,
    local_listener_active: bool,
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct AuthCompleteRequest {
    input: Option<String>,
    redirect_url: Option<String>,
    code: Option<String>,
    access_token: Option<String>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct AuthCompleteResponse {
    ok: bool,
    authenticated: bool,
    account: Option<String>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct AuthCancelResponse {
    ok: bool,
    in_progress: bool,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct AuthLogoutResponse {
    ok: bool,
    authenticated: bool,
}

fn bad_request_error(msg: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::BAD_REQUEST,
        Json(ApiError {
            error: msg.into(),
            code: Some("invalid_auth_input".to_string()),
            retry_after_secs: None,
        }),
    )
}

async fn cancel_pending_auth(
    pending_auth: &Arc<Mutex<Option<PendingAuthFlow>>>,
    auth_in_progress: &Arc<AtomicBool>,
) {
    let prev = {
        let mut guard = pending_auth.lock().await;
        guard.take()
    };
    if let Some(mut flow) = prev
        && let Some(cancel_tx) = flow.cancel_tx.take()
    {
        let _ = cancel_tx.send(());
    }
    auth_in_progress.store(false, Ordering::SeqCst);
}

fn callback_socket_addr(redirect_uri: &str) -> Option<SocketAddr> {
    let url = Url::parse(redirect_uri).ok()?;
    if url.scheme() != "http" || url.port().is_none() {
        return None;
    }
    url.socket_addrs(|| None).ok()?.into_iter().next()
}

fn build_callback_html(title: &str, body: &str, ok: bool) -> String {
    let accent = if ok { "#1db954" } else { "#ef4444" };
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"/><title>{title}</title>\
         <style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0e;\
         color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;}}\
         .card{{max-width:420px;padding:28px 32px;border-radius:16px;background:#141418;\
         border:1px solid rgba(255,255,255,0.09);text-align:center;}}\
         .dot{{width:12px;height:12px;border-radius:999px;background:{accent};margin:0 auto 14px;}}\
         h1{{margin:0 0 8px;font-size:18px;}}p{{margin:0;color:#a1a1aa;font-size:14px;line-height:1.5;}}</style>\
         </head><body><div class=\"card\"><div class=\"dot\"></div><h1>{title}</h1><p>{body}</p></div></body></html>"
    )
}

async fn write_http_html(stream: &mut tokio::net::TcpStream, status_line: &str, html: &str) {
    let resp = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn complete_oauth_with_code(
    cache_dir: &Path,
    pending_session: &PendingOAuthSession,
    code: &str,
    expected_state: Option<&str>,
) -> Result<String, (StatusCode, Json<ApiError>)> {
    if let Some(received_state) = expected_state
        && received_state != pending_session.state
    {
        return Err(bad_request_error(
            "This redirect URL does not match the active login session. Open the latest Spotify login link and try again.",
        ));
    }

    let access_token = exchange_oauth_code(pending_session, code)
        .await
        .map_err(|e| bad_request_error(format!("{e:#}")))?;

    let session = connect_with_access_token(cache_dir, access_token)
        .await
        .map_err(|e| bad_request_error(format!("{e:#}")))?;

    let username = session.username();
    session.shutdown();
    Ok(username)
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

pub(in crate::web) async fn api_auth_status(
    State(state): State<AppState>,
) -> Json<AuthStatusResponse> {
    let snapshot = state.live.snapshot().await;
    let cache_dir = (*state.cache_dir).clone();
    let has_creds = tokio::task::spawn_blocking(move || has_cached_credentials(&cache_dir))
        .await
        .unwrap_or(false);
    let authenticated = has_creds || (snapshot.connected && snapshot.status == "live");

    let pending_info = {
        let mut guard = state.pending_auth.lock().await;
        if let Some(flow) = guard.as_ref() {
            if flow.is_expired() {
                if let Some(mut expired) = guard.take()
                    && let Some(tx) = expired.cancel_tx.take()
                {
                    let _ = tx.send(());
                }
                state.auth_in_progress.store(false, Ordering::SeqCst);
                None
            } else {
                Some((
                    flow.session.auth_url.clone(),
                    flow.session.redirect_uri.clone(),
                    flow.remaining_secs(),
                    flow.local_listener_active,
                ))
            }
        } else {
            None
        }
    };

    let in_progress = pending_info.is_some() || state.auth_in_progress.load(Ordering::SeqCst);
    let account_profile = state
        .account_profile
        .read()
        .await
        .clone()
        .or(snapshot.account_profile);

    let (auth_url, redirect_uri, expires_in_secs, local_listener_active) = match pending_info {
        Some((url, redirect, rem, local)) => (Some(url), Some(redirect), Some(rem), Some(local)),
        None => (None, None, None, None),
    };

    Json(AuthStatusResponse {
        authenticated,
        in_progress,
        account: snapshot.account,
        account_profile,
        auth_url,
        redirect_uri,
        expires_in_secs,
        local_listener_active,
    })
}

pub(in crate::web) async fn api_auth_login(
    State(state): State<AppState>,
    body: Option<Json<AuthLoginRequest>>,
) -> Result<Json<AuthLoginResponse>, (StatusCode, Json<ApiError>)> {
    let restart = body.map(|Json(b)| b.restart).unwrap_or(false);

    if !restart {
        let mut guard = state.pending_auth.lock().await;
        if let Some(flow) = guard.as_ref() {
            if !flow.is_expired() {
                return Ok(Json(AuthLoginResponse {
                    started: false,
                    in_progress: true,
                    auth_url: Some(flow.session.auth_url.clone()),
                    redirect_uri: Some(flow.session.redirect_uri.clone()),
                    expires_in_secs: Some(flow.remaining_secs()),
                    local_listener_active: flow.local_listener_active,
                }));
            }
            if let Some(mut expired) = guard.take()
                && let Some(tx) = expired.cancel_tx.take()
            {
                let _ = tx.send(());
            }
        }
    } else {
        cancel_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
    }

    let pending_session = begin_oauth_session(None).map_err(internal_error)?;
    let auth_url = pending_session.auth_url.clone();
    let redirect_uri = pending_session.redirect_uri.clone();

    let listener = match callback_socket_addr(&redirect_uri) {
        Some(addr) => match TcpListener::bind(addr).await {
            Ok(l) => Some(l),
            Err(err) => {
                eprintln!(
                    "[info] Local OAuth callback listener on {addr} unavailable ({err}); manual redirect URL paste remains active."
                );
                None
            }
        },
        None => None,
    };

    let local_listener_active = listener.is_some();
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();

    {
        let mut guard = state.pending_auth.lock().await;
        if let Some(mut prev) = guard.take()
            && let Some(tx) = prev.cancel_tx.take()
        {
            let _ = tx.send(());
        }
        *guard = Some(PendingAuthFlow {
            session: pending_session.clone(),
            created_at: Instant::now(),
            local_listener_active,
            cancel_tx: Some(cancel_tx),
        });
    }
    state.auth_in_progress.store(true, Ordering::SeqCst);

    let cache_dir = (*state.cache_dir).clone();
    let live = Arc::clone(&state.live);
    let pending_auth = Arc::clone(&state.pending_auth);
    let auth_in_progress = Arc::clone(&state.auth_in_progress);
    let expected_session_state = pending_session.state.clone();

    tokio::spawn(async move {
        let timeout = tokio::time::sleep(Duration::from_secs(OAUTH_LOGIN_TIMEOUT_SECS));
        tokio::pin!(timeout);

        if let Some(listener) = listener {
            loop {
                tokio::select! {
                    _ = &mut cancel_rx => {
                        break;
                    }
                    _ = &mut timeout => {
                        let mut guard = pending_auth.lock().await;
                        if guard
                            .as_ref()
                            .is_some_and(|f| f.session.state == expected_session_state)
                        {
                            *guard = None;
                            auth_in_progress.store(false, Ordering::SeqCst);
                        }
                        break;
                    }
                    accept_res = listener.accept() => {
                        let Ok((mut stream, _)) = accept_res else {
                            continue;
                        };
                        let mut reader = BufReader::new(&mut stream);
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).await.is_err() {
                            continue;
                        }
                        let Some(path) = request_line.split_whitespace().nth(1) else {
                            continue;
                        };
                        if !path.starts_with("/login") {
                            write_http_html(
                                &mut stream,
                                "404 Not Found",
                                &build_callback_html("Not found", "Waiting for Spotify callback on /login.", false),
                            )
                            .await;
                            continue;
                        }

                        let parsed = parse_auth_completion_input(&format!("http://127.0.0.1{path}"));
                        match parsed {
                            Ok(AuthCompletionInput::AuthorizationCode { code, state: cb_state }) => {
                                match complete_oauth_with_code(
                                    &cache_dir,
                                    &pending_session,
                                    &code,
                                    cb_state.as_deref(),
                                )
                                .await
                                {
                                    Ok(_username) => {
                                        write_http_html(
                                            &mut stream,
                                            "200 OK",
                                            &build_callback_html(
                                                "Spotify connected",
                                                "Authorization successful! You can close this tab and return to bside.",
                                                true,
                                            ),
                                        )
                                        .await;
                                        let mut guard = pending_auth.lock().await;
                                        if guard
                                            .as_ref()
                                            .is_some_and(|f| f.session.state == expected_session_state)
                                        {
                                            *guard = None;
                                        }
                                        auth_in_progress.store(false, Ordering::SeqCst);
                                        live.notify_auth_changed();
                                        break;
                                    }
                                    Err((_, Json(err))) => {
                                        write_http_html(
                                            &mut stream,
                                            "400 Bad Request",
                                            &build_callback_html("Spotify login failed", &err.error, false),
                                        )
                                        .await;
                                    }
                                }
                            }
                            Ok(AuthCompletionInput::AccessToken(_)) => {
                                write_http_html(
                                    &mut stream,
                                    "400 Bad Request",
                                    &build_callback_html(
                                        "Invalid callback",
                                        "Expected an OAuth authorization code from Spotify.",
                                        false,
                                    ),
                                )
                                .await;
                            }
                            Err(err) => {
                                write_http_html(
                                    &mut stream,
                                    "400 Bad Request",
                                    &build_callback_html("Spotify login failed", &format!("{err:#}"), false),
                                )
                                .await;
                            }
                        }
                    }
                }
            }
        } else {
            tokio::select! {
                _ = &mut cancel_rx => {}
                _ = &mut timeout => {
                    let mut guard = pending_auth.lock().await;
                    if guard
                        .as_ref()
                        .is_some_and(|f| f.session.state == expected_session_state)
                    {
                        *guard = None;
                        auth_in_progress.store(false, Ordering::SeqCst);
                    }
                }
            }
        }
    });

    Ok(Json(AuthLoginResponse {
        started: true,
        in_progress: true,
        auth_url: Some(auth_url),
        redirect_uri: Some(redirect_uri),
        expires_in_secs: Some(OAUTH_LOGIN_TIMEOUT_SECS),
        local_listener_active,
    }))
}

pub(in crate::web) async fn api_auth_complete(
    State(state): State<AppState>,
    Json(body): Json<AuthCompleteRequest>,
) -> Result<Json<AuthCompleteResponse>, (StatusCode, Json<ApiError>)> {
    let parsed = if let Some(token) = body
        .access_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        AuthCompletionInput::AccessToken(token.to_string())
    } else if let Some(code) = body
        .code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        AuthCompletionInput::AuthorizationCode {
            code: code.to_string(),
            state: None,
        }
    } else if let Some(raw) = body
        .redirect_url
        .as_deref()
        .or(body.input.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parse_auth_completion_input(raw).map_err(|e| bad_request_error(format!("{e:#}")))?
    } else {
        return Err(bad_request_error(
            "Paste the Spotify redirect URL (http://127.0.0.1:8898/login?code=...) or an access token.",
        ));
    };

    let cache_dir = (*state.cache_dir).clone();
    let username = match parsed {
        AuthCompletionInput::AccessToken(token) => {
            let session = connect_with_access_token(&cache_dir, token)
                .await
                .map_err(|e| bad_request_error(format!("{e:#}")))?;
            let username = session.username();
            session.shutdown();
            username
        }
        AuthCompletionInput::AuthorizationCode {
            code,
            state: received_state,
        } => {
            let pending_session = {
                let mut guard = state.pending_auth.lock().await;
                match guard.as_ref() {
                    Some(flow) if !flow.is_expired() => flow.session.clone(),
                    Some(_) => {
                        if let Some(mut expired) = guard.take()
                            && let Some(tx) = expired.cancel_tx.take()
                        {
                            let _ = tx.send(());
                        }
                        state.auth_in_progress.store(false, Ordering::SeqCst);
                        return Err(bad_request_error(
                            "The Spotify login session expired. Generate a fresh login link and try again.",
                        ));
                    }
                    None => {
                        return Err(bad_request_error(
                            "No active Spotify login session. Click 'Open Spotify Login' to generate a fresh link, or paste a Spotify access token directly.",
                        ));
                    }
                }
            };

            complete_oauth_with_code(
                &cache_dir,
                &pending_session,
                &code,
                received_state.as_deref(),
            )
            .await?
        }
    };

    cancel_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
    state.live.notify_auth_changed();

    Ok(Json(AuthCompleteResponse {
        ok: true,
        authenticated: true,
        account: Some(username),
    }))
}

pub(in crate::web) async fn api_auth_cancel(
    State(state): State<AppState>,
) -> Json<AuthCancelResponse> {
    cancel_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
    Json(AuthCancelResponse {
        ok: true,
        in_progress: false,
    })
}

pub(in crate::web) async fn api_auth_logout(
    State(state): State<AppState>,
) -> Result<Json<AuthLogoutResponse>, (StatusCode, Json<ApiError>)> {
    cancel_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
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
