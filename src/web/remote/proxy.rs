//! Passes what the window asks on to the bside of the server.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use axum::Router;
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{FromRef, OriginalUri, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use reqwest::redirect::Policy;
use serde::Serialize;
use serde_json::Value;
use tokio::sync::watch;
use url::Url;

use super::ServerChoice;
use crate::pictures::PictureStore;
use crate::soloist::pairing::{BoxFuture, MintedPairCode, RemotePairError, RemotePairingClient};
use crate::update::UpdateHub;
use crate::web::autostart::Autostart;
use crate::web::error::ApiError;
use crate::web::guard::{RequestGuard, local_request_guard};
use crate::web::hotkeys::Hotkeys;
use crate::web::password::{COOKIE_HTTP, COOKIE_HTTPS};
use crate::web::relay::read_capped;
use crate::web::router::app_routes;
use crate::web::static_files::logo;

/// The same limit as axum has for the bside at the other end.
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_PAGE_BYTES: usize = 1024 * 1024;
const MAX_PAIR_RESPONSE_BYTES: usize = 64 * 1024;
const PAIR_CODE_PATH: &str = "/api/soloist/pair-code";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// A new connection takes three times the way to the server, a kept one takes it once. So they
/// stay open while somebody only listens for a while.
const KEEP_CONNECTIONS_FOR: Duration = Duration::from_secs(15 * 60);
/// Finds out which of them are dead before somebody presses something.
const PROBE_CONNECTIONS_EVERY: Duration = Duration::from_secs(30);
/// Event streams have something to say every 15 seconds. After a longer silence, for example
/// because the computer slept, the connection is dead.
const SILENCE_LIMIT: Duration = Duration::from_secs(45);
const STREAM_RETRY: Duration = Duration::from_secs(2);
/// Cookies of bside. Others belong to other programs on this computer, whose pages have the same
/// host name.
const COOKIE_PREFIX: &str = "bside_";

/// Not passed on in either direction: they are about one connection only, or this side sets them.
const OWN_HEADERS: [HeaderName; 8] = [
    header::CONNECTION,
    HeaderName::from_static("keep-alive"),
    header::PROXY_AUTHENTICATE,
    header::PROXY_AUTHORIZATION,
    header::TE,
    header::TRAILER,
    header::TRANSFER_ENCODING,
    header::UPGRADE,
];
/// Name this computer or its address, and mean nothing at the other end.
const OWN_REQUEST_HEADERS: [HeaderName; 6] = [
    header::HOST,
    header::ORIGIN,
    header::REFERER,
    header::COOKIE,
    header::CONTENT_LENGTH,
    header::FORWARDED,
];
/// Would be taken for something said about this computer.
const OWN_ANSWER_HEADERS: [HeaderName; 3] = [
    header::SET_COOKIE,
    header::STRICT_TRANSPORT_SECURITY,
    header::ALT_SVC,
];

/// The way to the bside of the server.
#[derive(Clone)]
pub struct Proxy {
    server: Url,
    choice: Arc<ServerChoice>,
    http: reqwest::Client,
    /// Separate client with a longer read timeout for large Extended History uploads/imports.
    import_http: reqwest::Client,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Wanted {
    /// Something for the whole window. If it does not come, the person has to be told.
    Page,
    EventStream,
    Other,
}

impl Wanted {
    fn by(request: &Parts) -> Self {
        let accepts = |kind: &str| {
            let accept = request.headers.get(header::ACCEPT);
            accept.is_some_and(|value| value.to_str().is_ok_and(|value| value.contains(kind)))
        };
        let path = request.uri.path();
        if accepts("text/event-stream") {
            Self::EventStream
        } else if request.method == Method::GET
            && accepts("text/html")
            && !path.starts_with("/api/")
            && !path.starts_with("/embed/")
        {
            Self::Page
        } else {
            Self::Other
        }
    }
}

impl Proxy {
    pub fn new(server: Url, choice: Arc<ServerChoice>) -> Result<Self> {
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(SILENCE_LIMIT)
            .pool_idle_timeout(KEEP_CONNECTIONS_FOR)
            .tcp_keepalive(PROBE_CONNECTIONS_EVERY)
            .redirect(Policy::none())
            // The window unpacks what it gets.
            .no_gzip()
            .no_brotli()
            .no_zstd()
            .no_deflate()
            .build()?;
        let import_http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(Duration::from_secs(300))
            .timeout(Duration::from_secs(300))
            .redirect(Policy::none())
            .no_gzip()
            .no_brotli()
            .no_zstd()
            .no_deflate()
            .build()?;
        Ok(Self {
            server,
            choice,
            http,
            import_http,
        })
    }

    pub(in crate::web) fn choice(&self) -> &ServerChoice {
        &self.choice
    }

    fn address(&self) -> String {
        self.server.origin().ascii_serialization()
    }

    /// `path` can never lead to another host, not even as `//other.example/`.
    fn url(&self, path: &str, query: Option<&str>) -> Url {
        let mut url = self.server.clone();
        url.set_path(path);
        url.set_query(query);
        url
    }

    /// Asks for something on behalf of the app itself.
    pub(in crate::web) async fn get(&self, path: &str) -> reqwest::Result<reqwest::Response> {
        self.get_with_query(path, None).await
    }

    pub(in crate::web) async fn get_with_query(
        &self,
        path: &str,
        query: Option<&str>,
    ) -> reqwest::Result<reqwest::Response> {
        let mut request = self
            .http
            .get(self.url(path, query))
            .header(header::ACCEPT_ENCODING, "identity");
        if let Some(session) = self.choice.session() {
            request = request.header(header::COOKIE, session);
        }
        request.send().await
    }

    /// Posts JSON on behalf of the app itself. Satisfies the remote server's `RequestGuard`:
    /// `reqwest` supplies the target `Host`, `Cookie` carries the stored dashboard session, and
    /// neither `Origin` nor `Sec-Fetch-Site` is sent.
    pub(super) async fn post_json<T: Serialize + ?Sized>(
        &self,
        path: &str,
        body: &T,
    ) -> Result<reqwest::Response> {
        let payload = serde_json::to_vec(body)?;
        let mut request = self
            .http
            .post(self.url(path, None))
            .header(header::ACCEPT, "application/json")
            .header(header::ACCEPT_ENCODING, "identity")
            .header(header::CONTENT_TYPE, "application/json")
            .body(payload);
        if let Some(session) = self.choice.session() {
            request = request.header(header::COOKIE, session);
        }
        Ok(request.send().await?)
    }

    async fn send(
        &self,
        request: &Parts,
        wanted: Wanted,
        body: Bytes,
    ) -> reqwest::Result<reqwest::Response> {
        let client =
            if request.method == Method::POST && request.uri.path() == "/api/history/import" {
                &self.import_http
            } else {
                &self.http
            };
        client
            .request(
                request.method.clone(),
                self.url(request.uri.path(), request.uri.query()),
            )
            .headers(self.request_headers(&request.headers, wanted))
            .body(body)
            .send()
            .await
    }

    /// [`send`](Self::send), and once more if a kept connection turns out to be dead. Only for
    /// questions: a change may have arrived.
    async fn send_again(
        &self,
        request: &Parts,
        wanted: Wanted,
        body: Bytes,
    ) -> reqwest::Result<reqwest::Response> {
        match self.send(request, wanted, body.clone()).await {
            Err(err) if request.method == Method::GET && !err.is_connect() && !err.is_timeout() => {
                self.send(request, wanted, body).await
            }
            answer => answer,
        }
    }

    fn request_headers(&self, from: &HeaderMap, wanted: Wanted) -> HeaderMap {
        let mut headers = from.clone();
        for name in OWN_HEADERS.iter().chain(&OWN_REQUEST_HEADERS) {
            headers.remove(name);
        }
        // What a proxy says about a visitor. The window is not behind one.
        let claims: Vec<HeaderName> = headers
            .keys()
            .filter(|name| {
                let name = name.as_str();
                name.starts_with("x-forwarded-") || name.starts_with("tailscale-")
            })
            .cloned()
            .collect();
        for name in claims {
            headers.remove(name);
        }
        if wanted == Wanted::Page {
            // The address is written into the page, so it has to come whole and unpacked.
            headers.remove(header::ACCEPT_ENCODING);
            headers.remove(header::IF_NONE_MATCH);
            headers.remove(header::IF_MODIFIED_SINCE);
        }
        // The guard has made sure that it was the origin of the window.
        if from.contains_key(header::ORIGIN)
            && let Ok(origin) = HeaderValue::from_str(&self.address())
        {
            headers.insert(header::ORIGIN, origin);
        }
        if let Some(cookies) = self.cookies(from) {
            headers.insert(header::COOKIE, cookies);
        }
        headers
    }

    /// The session, which the window never gets to see, and what else bside keeps in the window.
    fn cookies(&self, from: &HeaderMap) -> Option<HeaderValue> {
        let kept = from
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(';'))
            .map(str::trim)
            .filter(|cookie| cookie.starts_with(COOKIE_PREFIX) && session_in(cookie).is_none())
            .map(str::to_string);
        let cookies: Vec<String> = kept.chain(self.choice.session()).collect();
        (!cookies.is_empty())
            .then(|| HeaderValue::from_str(&cookies.join("; ")).ok())
            .flatten()
    }

    /// Hands an answer to the window as it comes in.
    async fn pass_on(&self, answer: reqwest::Response) -> Response {
        let (mut parts, body) = axum::http::Response::from(answer).into_parts();
        let from = std::mem::take(&mut parts.headers);
        self.keep_session(&from).await;
        parts.headers = answer_headers(from);
        Response::from_parts(parts, Body::new(body))
    }

    async fn keep_session(&self, answer: &HeaderMap) {
        for cookie in answer.get_all(header::SET_COOKIE) {
            let Some(session) = cookie.to_str().ok().and_then(session_in) else {
                continue;
            };
            if let Err(err) = self.choice.remember_session(session).await {
                eprintln!("[warn] The app will ask for the password again: {err:#}");
            }
        }
    }

    /// The page with the address of the server in it. It goes by that where it would otherwise
    /// take its own.
    async fn pass_on_page(&self, answer: reqwest::Response) -> Response {
        let is_html = answer
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|value| value.as_bytes().starts_with(b"text/html"));
        if !is_html {
            return self.pass_on(answer).await;
        }
        let status = answer.status();
        let mut headers = answer_headers(answer.headers().clone());
        headers.remove(header::CONTENT_LENGTH);
        let Some(page) = read_capped(answer, MAX_PAGE_BYTES).await else {
            return self.explain(None);
        };
        let page = String::from_utf8_lossy(&page);
        let meta = format!(
            "<head><meta name=\"bside-server\" content=\"{}\" />",
            self.address()
        );
        (status, headers, page.replacen("<head>", &meta, 1)).into_response()
    }

    /// Tells the person in place of the page why there is none.
    fn explain(&self, answered: Option<StatusCode>) -> Response {
        // Without the scheme, as people read it.
        let address = &self.server[url::Position::BeforeHost..url::Position::AfterPort];
        let problem = match answered {
            None => format!(
                "{address} does not answer. Is it switched on, and can this computer reach it?"
            ),
            Some(status) => format!(
                "Something at {address} answers, but not with bside ({}).",
                status.as_u16()
            ),
        };
        let page = include_str!("unreachable.html")
            .replace("{{logo}}", &logo())
            .replace("{{problem}}", &problem);
        let headers = [(header::CACHE_CONTROL, "no-store")];
        (StatusCode::SERVICE_UNAVAILABLE, headers, Html(page)).into_response()
    }
}

#[derive(Serialize)]
struct PairCodeBody<'a> {
    client_id: &'a str,
    jkt: &'a str,
    challenge: &'a str,
}

impl RemotePairingClient for Proxy {
    fn mint_pair_code<'a>(
        &'a self,
        client_id: &'a str,
        jkt: &'a str,
        challenge: &'a str,
    ) -> BoxFuture<'a, std::result::Result<MintedPairCode, RemotePairError>> {
        Box::pin(async move {
            let response = self
                .post_json(
                    PAIR_CODE_PATH,
                    &PairCodeBody {
                        client_id,
                        jkt,
                        challenge,
                    },
                )
                .await
                .context("Could not reach the remote server for Soloist pairing")
                .map_err(RemotePairError::Transient)?;

            let status = response.status();
            if status.is_success() {
                let Some(bytes) = read_capped(response, MAX_PAIR_RESPONSE_BYTES).await else {
                    return Err(RemotePairError::Transient(anyhow::anyhow!(
                        "Remote server sent an unreadable pairing response"
                    )));
                };
                let minted: MintedPairCode = serde_json::from_slice(&bytes)
                    .context("Invalid pairing response from remote server")
                    .map_err(RemotePairError::Transient)?;
                if minted.username.is_empty() || minted.code.is_empty() {
                    return Err(RemotePairError::Transient(anyhow::anyhow!(
                        "Remote server returned an incomplete pairing code"
                    )));
                }
                return Ok(minted);
            }

            if matches!(status, StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED) {
                return Err(RemotePairError::Unsupported);
            }
            if status == StatusCode::UNAUTHORIZED {
                return Err(RemotePairError::Unauthorized);
            }

            let code = read_capped(response, MAX_PAIR_RESPONSE_BYTES)
                .await
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                .and_then(|value| value["code"].as_str().map(str::to_string));

            if status == StatusCode::SERVICE_UNAVAILABLE && code.as_deref() == Some("no_session") {
                return Err(RemotePairError::NoSession);
            }
            if status == StatusCode::TOO_MANY_REQUESTS || code.as_deref() == Some("rate_limited") {
                return Err(RemotePairError::Rejected("rate_limited"));
            }
            if status == StatusCode::UNPROCESSABLE_ENTITY || code.as_deref() == Some("declined") {
                return Err(RemotePairError::Rejected("declined"));
            }

            let detail = match code {
                Some(code) => format!("Remote pairing failed ({status}, code={code})"),
                None => format!("Remote pairing failed ({status})"),
            };
            Err(RemotePairError::Transient(anyhow::anyhow!(detail)))
        })
    }

    fn subscribe_session(&self) -> watch::Receiver<u64> {
        self.choice.subscribe_session()
    }
}

/// What a cookie says about the session of bside: `None` if it is another cookie, `Some(None)` if
/// the session is over.
fn session_in(cookie: &str) -> Option<Option<String>> {
    let pair = cookie.split(';').next()?.trim();
    let (name, value) = pair.split_once('=')?;
    (name == COOKIE_HTTP || name == COOKIE_HTTPS)
        .then(|| (!value.is_empty()).then(|| pair.to_string()))
}

fn answer_headers(from: HeaderMap) -> HeaderMap {
    let mut headers = from.clone();
    for name in OWN_HEADERS.iter().chain(&OWN_ANSWER_HEADERS) {
        headers.remove(name);
    }
    for cookie in from.get_all(header::SET_COOKIE) {
        if cookie.to_str().is_ok_and(|cookie| session_in(cookie).is_none()) {
            headers.append(header::SET_COOKIE, cookie.clone());
        }
    }
    headers
}

/// The server is there, but the bside behind its proxy is not, or not yet.
fn is_missing(status: StatusCode) -> bool {
    matches!(status.as_u16(), 502..=504)
}

async fn forward(
    State(proxy): State<Proxy>,
    // Below `/api` the router has cut the path.
    OriginalUri(uri): OriginalUri,
    request: Request,
) -> Response {
    let (mut parts, body) = request.into_parts();
    parts.uri = uri;
    let wanted = Wanted::by(&parts);
    let max_body = if parts.method == Method::POST && parts.uri.path() == "/api/history/import" {
        crate::extended_history::MAX_REQUEST_BODY_BYTES
    } else {
        MAX_BODY_BYTES
    };
    let Ok(body) = to_bytes(body, max_body).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    match wanted {
        // A browser gives up on a stream for good when it gets an error. While it only waits, it
        // goes on by itself once the server is back.
        Wanted::EventStream => loop {
            match proxy.send(&parts, wanted, body.clone()).await {
                Ok(answer) if !is_missing(answer.status()) => return proxy.pass_on(answer).await,
                _ => tokio::time::sleep(STREAM_RETRY).await,
            }
        },
        Wanted::Page => match proxy.send(&parts, wanted, body).await {
            Ok(answer) if answer.status().is_success() => proxy.pass_on_page(answer).await,
            Ok(answer) if !is_missing(answer.status()) => proxy.explain(Some(answer.status())),
            _ => proxy.explain(None),
        },
        Wanted::Other => match proxy.send_again(&parts, wanted, body).await {
            Ok(answer) => proxy.pass_on(answer).await,
            Err(_) => (
                StatusCode::BAD_GATEWAY,
                axum::Json(ApiError {
                    error: "Your server does not answer.".to_string(),
                    code: Some("server_unreachable".to_string()),
                    retry_after_secs: None,
                }),
            )
                .into_response(),
        },
    }
}

#[derive(Clone)]
struct AppState {
    proxy: Proxy,
    updates: Arc<UpdateHub>,
    autostart: Option<Arc<Autostart>>,
    hotkeys: Option<Arc<Hotkeys>>,
    soloist: Option<Arc<crate::soloist::SoloistManager>>,
    pictures: Arc<PictureStore>,
}

impl FromRef<AppState> for Proxy {
    fn from_ref(state: &AppState) -> Self {
        state.proxy.clone()
    }
}

impl FromRef<AppState> for Arc<UpdateHub> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.updates)
    }
}

impl FromRef<AppState> for Option<Arc<ServerChoice>> {
    fn from_ref(state: &AppState) -> Self {
        Some(Arc::clone(&state.proxy.choice))
    }
}

impl FromRef<AppState> for Option<Arc<Autostart>> {
    fn from_ref(state: &AppState) -> Self {
        state.autostart.clone()
    }
}

impl FromRef<AppState> for Option<Arc<Hotkeys>> {
    fn from_ref(state: &AppState) -> Self {
        state.hotkeys.clone()
    }
}

impl FromRef<AppState> for Option<Arc<crate::soloist::SoloistManager>> {
    fn from_ref(state: &AppState) -> Self {
        state.soloist.clone()
    }
}

impl FromRef<AppState> for Arc<PictureStore> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.pictures)
    }
}

/// The dashboard of the server for the window on this computer. It carries the session, so it
/// keeps other websites out the same way as a dashboard of its own.
#[allow(clippy::too_many_arguments)]
pub fn build_proxy_router(
    proxy: Proxy,
    updates: Arc<UpdateHub>,
    autostart: Option<Arc<Autostart>>,
    hotkeys: Option<Arc<Hotkeys>>,
    soloist: Option<Arc<crate::soloist::SoloistManager>>,
    pictures: Arc<PictureStore>,
    db_path: std::path::PathBuf,
    startup_db: Option<&crate::db::Database>,
    shutdown: watch::Receiver<bool>,
) -> Router {
    let discord = crate::web::discord::remote_routes(db_path, startup_db, proxy.clone(), shutdown);
    Router::new()
        .nest("/api", app_routes().merge(discord).fallback(forward))
        .fallback(forward)
        .layer(axum::middleware::from_fn_with_state(
            RequestGuard::default(),
            local_request_guard,
        ))
        .with_state(AppState {
            proxy,
            updates,
            autostart,
            hotkeys,
            soloist,
            pictures,
        })
}
