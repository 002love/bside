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
    AuthCompletionInput, NEEDS_PREMIUM, PendingOAuthSession, begin_oauth_session,
    connect_with_access_token, exchange_oauth_code, open_cache, parse_auth_completion_input,
};
use crate::web::error::{ApiError, internal_error};
use crate::web::live::{AccountProfile, LiveHub, LiveSnapshot};
use crate::web::router::AppState;

const OAUTH_LOGIN_TIMEOUT_SECS: u64 = 600;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(in crate::web) struct AuthFlowError {
    pub code: String,
    pub message: String,
}

pub(in crate::web) struct PendingAuthFlow {
    session: PendingOAuthSession,
    created_at: Instant,
    local_listener_active: bool,
    cancel_tx: Option<oneshot::Sender<()>>,
    done_rx: Option<oneshot::Receiver<()>>,
    last_error: Option<AuthFlowError>,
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
    /// How many sign-ins were finished since bside runs. It tells a new one from the account that
    /// was there before.
    sign_ins: u64,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    last_error: Option<AuthFlowError>,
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

fn classify_auth_flow_error(raw: &str) -> AuthFlowError {
    if raw.contains(NEEDS_PREMIUM) {
        return AuthFlowError {
            code: "needs_premium".to_string(),
            message: NEEDS_PREMIUM.to_string(),
        };
    }
    if raw.contains("access_denied") {
        return AuthFlowError {
            code: "access_denied".to_string(),
            message: "Sign-in was canceled on Spotify. Press Agree on Spotify\u{2019}s page to connect your account.".to_string(),
        };
    }
    AuthFlowError {
        code: "oauth_failed".to_string(),
        message: raw.to_string(),
    }
}

async fn record_pending_auth_error(
    pending_auth: &Arc<Mutex<Option<PendingAuthFlow>>>,
    auth_in_progress: &Arc<AtomicBool>,
    expected_session_state: &str,
    raw_error: &str,
) {
    let flow_error = classify_auth_flow_error(raw_error);
    let mut guard = pending_auth.lock().await;
    if let Some(flow) = guard.as_mut()
        && flow.session.state == expected_session_state
    {
        flow.last_error = Some(flow_error);
        flow.cancel_tx = None;
        flow.local_listener_active = false;
        auth_in_progress.store(false, Ordering::SeqCst);
    }
}

async fn cancel_pending_auth(
    pending_auth: &Arc<Mutex<Option<PendingAuthFlow>>>,
    auth_in_progress: &Arc<AtomicBool>,
) {
    let prev = {
        let mut guard = pending_auth.lock().await;
        guard.take()
    };
    if let Some(mut flow) = prev {
        if let Some(cancel_tx) = flow.cancel_tx.take() {
            let _ = cancel_tx.send(());
        }
        if let Some(done_rx) = flow.done_rx.take() {
            let _ = tokio::time::timeout(Duration::from_millis(250), done_rx).await;
        }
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

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The page Spotify sends the browser to after someone agrees or declines. It continues the
/// dashboard's start screen: the same record, turned to its colored side once it worked.
fn build_callback_html(title: &str, body: &str, ok: bool) -> String {
    const STYLE: &str = "body{margin:0;min-height:100vh;display:grid;place-items:center;overflow:hidden;\
        background:#09090b;color:#fff;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}\
        main{position:relative;padding:32px;text-align:center}\
        .record{position:relative;width:240px;height:240px;margin:0 auto 44px;border-radius:50%;\
        background:repeating-radial-gradient(circle closest-side,rgba(255,255,255,.06) 0 1px,transparent 1px 4px),#0d0d11}\
        .record::before{content:'';position:absolute;inset:0;border-radius:50%;\
        background:conic-gradient(from 285deg,transparent,rgba(167,216,255,.38) 28deg,transparent 60deg 180deg,\
        rgba(200,182,255,.26) 209deg,transparent 240deg)}\
        .label{position:absolute;inset:33%;border-radius:50%}\
        .label::after{content:'';position:absolute;inset:44%;border-radius:50%;background:#09090b}\
        .ok .record{box-shadow:0 0 90px rgba(146,122,255,.5)}\
        .ok .label{background:conic-gradient(from 210deg,#d4b5ff,#a7d8ff,#b8f2e6,#fce4c4,#ffb8c9,#d4b5ff)}\
        .failed .label{background:#2b2b34}\
        h1{margin:0;font-size:clamp(34px,6vw,52px);line-height:1.05;letter-spacing:-.045em}\
        p{max-width:26em;margin:18px auto 0;color:#b3b3bd;font-size:18px;line-height:1.6;overflow-wrap:anywhere}";
    let title = escape_html(title);
    let body = escape_html(body);
    let class = if ok { "ok" } else { "failed" };
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"/>\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"/>\
         <title>{title}</title><style>{STYLE}</style></head>\
         <body class=\"{class}\"><main><div class=\"record\"><div class=\"label\"></div></div>\
         <h1>{title}</h1><p>{body}</p></main></body></html>"
    )
}

/// What to tell someone whose sign-in came back from Spotify without an account.
fn build_callback_failure_html(error: &str) -> String {
    if error.contains("access_denied") {
        return build_callback_html(
            "Nothing was connected",
            "bside needs you to press Agree on Spotify\u{2019}s page. Go back to bside and open Spotify again.",
            false,
        );
    }
    if error.contains(NEEDS_PREMIUM) {
        return build_callback_html(
            "bside needs Spotify Premium",
            "This account doesn\u{2019}t have it. Go back to bside and sign in with a Premium account.",
            false,
        );
    }
    build_callback_html(
        "That didn\u{2019}t work",
        &format!("Go back to bside and open Spotify again. Spotify said: {error}"),
        false,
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
            "That address belongs to an earlier sign-in. Open Spotify again, press Agree, and paste the new address.",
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

struct PendingAuthStatus {
    in_progress: bool,
    auth_url: Option<String>,
    redirect_uri: Option<String>,
    expires_in_secs: Option<u64>,
    local_listener_active: Option<bool>,
    last_error: Option<AuthFlowError>,
}

async fn snapshot_pending_auth(
    pending_auth: &Arc<Mutex<Option<PendingAuthFlow>>>,
    auth_in_progress: &Arc<AtomicBool>,
) -> PendingAuthStatus {
    let (pending_info, last_error) = {
        let mut guard = pending_auth.lock().await;
        if let Some(flow) = guard.as_ref() {
            if flow.is_expired() {
                if let Some(mut expired) = guard.take()
                    && let Some(tx) = expired.cancel_tx.take()
                {
                    let _ = tx.send(());
                }
                auth_in_progress.store(false, Ordering::SeqCst);
                (None, None)
            } else if let Some(err) = flow.last_error.clone() {
                (None, Some(err))
            } else {
                (
                    Some((
                        flow.session.auth_url.clone(),
                        flow.session.redirect_uri.clone(),
                        flow.remaining_secs(),
                        flow.local_listener_active,
                    )),
                    None,
                )
            }
        } else {
            (None, None)
        }
    };

    let in_progress = pending_info.is_some() || auth_in_progress.load(Ordering::SeqCst);
    let (auth_url, redirect_uri, expires_in_secs, local_listener_active) = match pending_info {
        Some((url, redirect, rem, local)) => (Some(url), Some(redirect), Some(rem), Some(local)),
        None => (None, None, None, None),
    };

    PendingAuthStatus {
        in_progress,
        auth_url,
        redirect_uri,
        expires_in_secs,
        local_listener_active,
        last_error,
    }
}

async fn try_reuse_pending_auth(
    pending_auth: &Arc<Mutex<Option<PendingAuthFlow>>>,
    auth_in_progress: &Arc<AtomicBool>,
) -> Option<AuthLoginResponse> {
    let stale = {
        let mut guard = pending_auth.lock().await;
        if let Some(flow) = guard.as_ref() {
            if !flow.is_expired() && flow.last_error.is_none() {
                return Some(AuthLoginResponse {
                    started: false,
                    in_progress: true,
                    auth_url: Some(flow.session.auth_url.clone()),
                    redirect_uri: Some(flow.session.redirect_uri.clone()),
                    expires_in_secs: Some(flow.remaining_secs()),
                    local_listener_active: flow.local_listener_active,
                });
            }
            guard.take()
        } else {
            None
        }
    };
    if let Some(mut old) = stale {
        if let Some(tx) = old.cancel_tx.take() {
            let _ = tx.send(());
        }
        if let Some(done_rx) = old.done_rx.take() {
            let _ = tokio::time::timeout(Duration::from_millis(250), done_rx).await;
        }
        auth_in_progress.store(false, Ordering::SeqCst);
    }
    None
}

#[allow(clippy::too_many_arguments)]
async fn run_local_callback_listener(
    listener: TcpListener,
    cache_dir: std::path::PathBuf,
    live: Arc<LiveHub>,
    pending_auth: Arc<Mutex<Option<PendingAuthFlow>>>,
    auth_in_progress: Arc<AtomicBool>,
    pending_session: PendingOAuthSession,
    mut cancel_rx: oneshot::Receiver<()>,
    done_tx: oneshot::Sender<()>,
) {
    let expected_session_state = pending_session.state.clone();
    let timeout = tokio::time::sleep(Duration::from_secs(OAUTH_LOGIN_TIMEOUT_SECS));
    tokio::pin!(timeout);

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
                                        "You\u{2019}re in",
                                        "Go back to bside, your friends are waiting there. You can close this page.",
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
                                live.notify_signed_in();
                                break;
                            }
                            Err((_, Json(err))) => {
                                write_http_html(
                                    &mut stream,
                                    "400 Bad Request",
                                    &build_callback_failure_html(&err.error),
                                )
                                .await;
                                record_pending_auth_error(
                                    &pending_auth,
                                    &auth_in_progress,
                                    &expected_session_state,
                                    &err.error,
                                )
                                .await;
                                break;
                            }
                        }
                    }
                    Ok(AuthCompletionInput::AccessToken(_)) => {
                        let msg = "Expected an OAuth authorization code from Spotify.";
                        write_http_html(
                            &mut stream,
                            "400 Bad Request",
                            &build_callback_html("Invalid callback", msg, false),
                        )
                        .await;
                        record_pending_auth_error(
                            &pending_auth,
                            &auth_in_progress,
                            &expected_session_state,
                            msg,
                        )
                        .await;
                        break;
                    }
                    Err(err) => {
                        let raw = format!("{err:#}");
                        write_http_html(
                            &mut stream,
                            "400 Bad Request",
                            &build_callback_failure_html(&raw),
                        )
                        .await;
                        record_pending_auth_error(
                            &pending_auth,
                            &auth_in_progress,
                            &expected_session_state,
                            &raw,
                        )
                        .await;
                        break;
                    }
                }
            }
        }
    }

    drop(listener);
    let _ = done_tx.send(());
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

    let pending = snapshot_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
    let account_profile = state
        .account_profile
        .read()
        .await
        .clone()
        .or(snapshot.account_profile);

    Json(AuthStatusResponse {
        authenticated,
        sign_ins: state.live.sign_ins(),
        in_progress: pending.in_progress,
        account: snapshot.account,
        account_profile,
        auth_url: pending.auth_url,
        redirect_uri: pending.redirect_uri,
        expires_in_secs: pending.expires_in_secs,
        local_listener_active: pending.local_listener_active,
        last_error: pending.last_error,
    })
}

pub(in crate::web) async fn api_auth_login(
    State(state): State<AppState>,
    body: Option<Json<AuthLoginRequest>>,
) -> Result<Json<AuthLoginResponse>, (StatusCode, Json<ApiError>)> {
    let restart = body.map(|Json(b)| b.restart).unwrap_or(false);

    if !restart {
        if let Some(existing) =
            try_reuse_pending_auth(&state.pending_auth, &state.auth_in_progress).await
        {
            return Ok(Json(existing));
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
    let (done_tx, done_rx) = oneshot::channel::<()>();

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
            done_rx: Some(done_rx),
            last_error: None,
        });
    }
    state.auth_in_progress.store(true, Ordering::SeqCst);

    let cache_dir = (*state.cache_dir).clone();
    let live = Arc::clone(&state.live);
    let pending_auth = Arc::clone(&state.pending_auth);
    let auth_in_progress = Arc::clone(&state.auth_in_progress);
    let expected_session_state = pending_session.state.clone();

    tokio::spawn(async move {
        if let Some(listener) = listener {
            run_local_callback_listener(
                listener,
                cache_dir,
                live,
                pending_auth,
                auth_in_progress,
                pending_session,
                cancel_rx,
                done_tx,
            )
            .await;
        } else {
            let timeout = tokio::time::sleep(Duration::from_secs(OAUTH_LOGIN_TIMEOUT_SECS));
            tokio::pin!(timeout);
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
            let _ = done_tx.send(());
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
                            "This sign-in took too long and expired. Open Spotify again, press Agree, and paste the new address.",
                        ));
                    }
                    None => {
                        return Err(bad_request_error(
                            "This sign-in is no longer active. Open Spotify again, press Agree, and paste the new address.",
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
    state.live.notify_signed_in();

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
    if let Err(err) = state.jam.leave().await {
        log::warn!("Signing out without leaving the Spotify Jam: {err}");
    }
    // Its songs went to the player of this account.
    state.party.stop().await;
    state.player.sign_out().await;
    state.library.forget_account().await;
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
    state.live.notify_signed_out();

    Ok(Json(AuthLogoutResponse {
        ok: true,
        authenticated: false,
    }))
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    use super::*;

    fn test_session(state: &str) -> PendingOAuthSession {
        let mut session = begin_oauth_session(None).expect("begin oauth session");
        session.state = state.to_string();
        session
    }

    #[test]
    fn callback_page_escapes_text_from_the_redirect_url() {
        let html = build_callback_failure_html("<script>alert(\"x\")</script> & more");
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more"));
    }

    #[test]
    fn declining_on_spotify_says_what_to_do_next() {
        let html = build_callback_failure_html("Spotify authorization declined: access_denied");
        assert!(html.contains("press Agree"));
        assert!(!html.contains("access_denied"));
    }

    #[test]
    fn an_account_without_premium_is_told_so() {
        let html = build_callback_failure_html(NEEDS_PREMIUM);
        assert!(html.contains("bside needs Spotify Premium"));
        assert!(!html.contains("Spotify said"));
    }

    #[test]
    fn classifies_oauth_errors_for_ui() {
        let premium = classify_auth_flow_error(NEEDS_PREMIUM);
        assert_eq!(premium.code, "needs_premium");
        assert_eq!(premium.message, NEEDS_PREMIUM);

        let denied = classify_auth_flow_error("Spotify authorization declined: access_denied");
        assert_eq!(denied.code, "access_denied");
        assert!(denied.message.contains("canceled"));

        let other = classify_auth_flow_error("Token exchange failed: invalid_grant");
        assert_eq!(other.code, "oauth_failed");
        assert_eq!(other.message, "Token exchange failed: invalid_grant");
    }

    #[tokio::test]
    async fn recording_error_sets_last_error_and_stops_in_progress_until_cleared() {
        let pending_auth = Arc::new(Mutex::new(Some(PendingAuthFlow {
            session: test_session("state-1"),
            created_at: Instant::now(),
            local_listener_active: true,
            cancel_tx: None,
            done_rx: None,
            last_error: None,
        })));
        let auth_in_progress = Arc::new(AtomicBool::new(true));

        // Mismatched state must not overwrite the active flow.
        record_pending_auth_error(&pending_auth, &auth_in_progress, "other-state", NEEDS_PREMIUM)
            .await;
        assert!(auth_in_progress.load(Ordering::SeqCst));
        assert!(
            snapshot_pending_auth(&pending_auth, &auth_in_progress)
                .await
                .last_error
                .is_none()
        );

        record_pending_auth_error(&pending_auth, &auth_in_progress, "state-1", NEEDS_PREMIUM).await;

        let status = snapshot_pending_auth(&pending_auth, &auth_in_progress).await;
        assert!(!status.in_progress);
        assert!(status.auth_url.is_none());
        assert_eq!(
            status.last_error,
            Some(AuthFlowError {
                code: "needs_premium".to_string(),
                message: NEEDS_PREMIUM.to_string(),
            })
        );

        // A failed flow must not be reused on a subsequent login attempt.
        let reused = try_reuse_pending_auth(&pending_auth, &auth_in_progress).await;
        assert!(reused.is_none());
        assert!(
            snapshot_pending_auth(&pending_auth, &auth_in_progress)
                .await
                .last_error
                .is_none()
        );
    }

    #[tokio::test]
    async fn cancel_pending_auth_clears_last_error() {
        let pending_auth = Arc::new(Mutex::new(Some(PendingAuthFlow {
            session: test_session("state-cancel"),
            created_at: Instant::now(),
            local_listener_active: false,
            cancel_tx: None,
            done_rx: None,
            last_error: Some(classify_auth_flow_error(NEEDS_PREMIUM)),
        })));
        let auth_in_progress = Arc::new(AtomicBool::new(false));

        cancel_pending_auth(&pending_auth, &auth_in_progress).await;
        let status = snapshot_pending_auth(&pending_auth, &auth_in_progress).await;
        assert!(!status.in_progress);
        assert!(status.last_error.is_none());
    }

    #[tokio::test]
    async fn local_callback_listener_records_access_denied_and_ignores_favicon() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local addr");
        let session = test_session("state-live");
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let (done_tx, done_rx) = oneshot::channel();

        let pending_auth = Arc::new(Mutex::new(Some(PendingAuthFlow {
            session: session.clone(),
            created_at: Instant::now(),
            local_listener_active: true,
            cancel_tx: Some(cancel_tx),
            done_rx: None,
            last_error: None,
        })));
        let auth_in_progress = Arc::new(AtomicBool::new(true));
        let live = Arc::new(LiveHub::new(30, false));

        let task = tokio::spawn(run_local_callback_listener(
            listener,
            std::env::temp_dir(),
            live,
            Arc::clone(&pending_auth),
            Arc::clone(&auth_in_progress),
            session,
            cancel_rx,
            done_tx,
        ));

        // Non-/login requests (such as favicon.ico) return 404 and keep the flow alive.
        {
            let mut stream = TcpStream::connect(addr).await.expect("connect favicon");
            stream
                .write_all(b"GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .expect("write favicon");
            let mut resp = String::new();
            stream.read_to_string(&mut resp).await.expect("read favicon");
            assert!(resp.starts_with("HTTP/1.1 404 Not Found"));
        }
        let mid_status = snapshot_pending_auth(&pending_auth, &auth_in_progress).await;
        assert!(mid_status.in_progress);
        assert!(mid_status.last_error.is_none());

        // An access_denied callback responds 400, records last_error, and stops listening.
        {
            let mut stream = TcpStream::connect(addr).await.expect("connect callback");
            stream
                .write_all(b"GET /login?error=access_denied HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .expect("write callback");
            let mut resp = String::new();
            stream.read_to_string(&mut resp).await.expect("read callback");
            assert!(resp.starts_with("HTTP/1.1 400 Bad Request"));
            assert!(resp.contains("Nothing was connected"));
        }

        tokio::time::timeout(Duration::from_secs(2), done_rx)
            .await
            .expect("listener should exit")
            .expect("done signal");
        task.await.expect("task join");

        let status = snapshot_pending_auth(&pending_auth, &auth_in_progress).await;
        assert!(!status.in_progress);
        let err = status.last_error.expect("last_error recorded");
        assert_eq!(err.code, "access_denied");
    }

    #[tokio::test]
    async fn local_callback_listener_records_state_mismatch_error() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local addr");
        let session = test_session("expected-state");
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let (done_tx, done_rx) = oneshot::channel();

        let pending_auth = Arc::new(Mutex::new(Some(PendingAuthFlow {
            session: session.clone(),
            created_at: Instant::now(),
            local_listener_active: true,
            cancel_tx: Some(cancel_tx),
            done_rx: None,
            last_error: None,
        })));
        let auth_in_progress = Arc::new(AtomicBool::new(true));
        let live = Arc::new(LiveHub::new(30, false));

        let task = tokio::spawn(run_local_callback_listener(
            listener,
            std::env::temp_dir(),
            live,
            Arc::clone(&pending_auth),
            Arc::clone(&auth_in_progress),
            session,
            cancel_rx,
            done_tx,
        ));

        {
            let mut stream = TcpStream::connect(addr).await.expect("connect callback");
            stream
                .write_all(
                    b"GET /login?code=AQTestCode123&state=wrong-state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
                )
                .await
                .expect("write callback");
            let mut resp = String::new();
            stream.read_to_string(&mut resp).await.expect("read callback");
            assert!(resp.starts_with("HTTP/1.1 400 Bad Request"));
        }

        tokio::time::timeout(Duration::from_secs(2), done_rx)
            .await
            .expect("listener should exit")
            .expect("done signal");
        task.await.expect("task join");

        let status = snapshot_pending_auth(&pending_auth, &auth_in_progress).await;
        assert!(!status.in_progress);
        let err = status.last_error.expect("last_error recorded");
        assert_eq!(err.code, "oauth_failed");
        assert!(err.message.contains("earlier sign-in"));
    }
}
