use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use oauth2::CsrfToken;
use serde::Serialize;

use super::embed::API_TOKEN_SETTINGS_KEY;
use super::error::ApiError;
use super::password::{DashboardPassword, needs_password};
use crate::db::Database;
use crate::party::{PartyGuardSnapshot, PartyManager, normalize_room_code};

// --- Optional Bearer API token for external native clients -----------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ApiTokenSource {
    None,
    EnvOrCli,
    Settings,
}

/// Optional Bearer token (`--api-token` / `BSIDE_API_TOKEN` or stored in `app_settings`)
/// allowing external native clients (e.g. a standalone desktop player) to authenticate to
/// `/api/*` safely without weakening browser CSRF protection.
#[derive(Clone, Debug, Default)]
pub struct ApiToken {
    env_or_cli: Option<Arc<str>>,
    settings: Arc<RwLock<Option<String>>>,
}

impl ApiToken {
    pub fn from_cli(raw: Option<String>) -> Self {
        let env_or_cli = raw
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(Arc::<str>::from);
        Self {
            env_or_cli,
            settings: Arc::new(RwLock::new(None)),
        }
    }

    pub fn load_with_db(cli_token: Option<String>, db_path: &Path) -> Self {
        let token = Self::from_cli(cli_token);
        if token.env_or_cli.is_none()
            && let Ok(db) = Database::open(db_path)
        {
            token.load_settings_from_database(&db);
        }
        token
    }

    pub fn load_from_database(cli_token: Option<String>, db: &Database) -> Self {
        let token = Self::from_cli(cli_token);
        if token.env_or_cli.is_none() {
            token.load_settings_from_database(db);
        }
        token
    }

    fn load_settings_from_database(&self, db: &Database) {
        if let Ok(Some(Some(stored))) =
            db.get_setting_json::<Option<String>>(API_TOKEN_SETTINGS_KEY)
        {
            let trimmed = stored.trim().to_string();
            if !trimmed.is_empty() {
                *self.settings.write().unwrap() = Some(trimmed);
            }
        }
    }

    pub fn is_configured(&self) -> bool {
        self.source() != ApiTokenSource::None
    }

    pub fn source(&self) -> ApiTokenSource {
        if self.env_or_cli.is_some() {
            ApiTokenSource::EnvOrCli
        } else if self.settings.read().unwrap().is_some() {
            ApiTokenSource::Settings
        } else {
            ApiTokenSource::None
        }
    }

    pub fn active_token(&self) -> Option<String> {
        if let Some(ref cli) = self.env_or_cli {
            Some(cli.to_string())
        } else {
            self.settings.read().unwrap().clone()
        }
    }

    /// Returns a masked preview safe for display in Settings UI (never reveals the full secret).
    pub fn preview(&self) -> Option<String> {
        let token = self.active_token()?;
        let chars: Vec<char> = token.chars().collect();
        if chars.len() >= 12 {
            let head: String = chars[..4].iter().collect();
            let tail: String = chars[chars.len() - 4..].iter().collect();
            Some(format!("{head}••••{tail}"))
        } else {
            Some("••••••••".to_string())
        }
    }

    pub fn set_settings_token(&self, next: Option<String>) -> Result<(), &'static str> {
        if self.env_or_cli.is_some() {
            return Err("API token is managed by --api-token / BSIDE_API_TOKEN");
        }
        let cleaned = next.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        *self.settings.write().unwrap() = cleaned;
        Ok(())
    }

    pub fn verify(&self, candidate: &str) -> bool {
        let Some(expected) = self.active_token() else {
            return false;
        };
        constant_time_eq(expected.as_bytes(), candidate.as_bytes())
    }
}

pub fn generate_api_token() -> String {
    format!("bside_{}", CsrfToken::new_random_len(32).secret())
}

pub(super) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub(super) fn extract_bearer_token(headers: &HeaderMap) -> Option<Result<&str, ()>> {
    let raw = headers.get(header::AUTHORIZATION)?;
    let Ok(text) = raw.to_str() else {
        return Some(Err(()));
    };
    let trimmed = text.trim();
    let Some((scheme, token)) = trimmed.split_once(' ') else {
        return Some(Err(()));
    };
    let token = token.trim();
    if scheme.eq_ignore_ascii_case("bearer") && !token.is_empty() {
        Some(Ok(token))
    } else {
        Some(Err(()))
    }
}

pub(super) fn is_cross_site_fetch(headers: &HeaderMap) -> bool {
    headers
        .get("sec-fetch-site")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|site| {
            site.eq_ignore_ascii_case("cross-site") || site.eq_ignore_ascii_case("same-site")
        })
}

fn request_unauthorized(code: &str, message: &str) -> Response {
    let mut resp = (
        StatusCode::UNAUTHORIZED,
        Json(ApiError {
            error: message.to_string(),
            code: Some(code.to_string()),
            retry_after_secs: None,
        }),
    )
        .into_response();
    resp.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"bside\""),
    );
    resp
}

// --- Request guard: CSRF, DNS rebinding, public embeds, party guests, Bearer API auth, password ---

/// Tailscale puts this on requests that Funnel let in from the internet, and removes it from
/// everything else it forwards (since 1.74).
const TAILSCALE_FUNNEL_HEADER: &str = "tailscale-funnel-request";

#[derive(Clone, Default)]
pub struct RequestGuard {
    pub allowed_hosts: AllowedHosts,
    pub api_token: ApiToken,
    pub embeds_enabled: Arc<AtomicBool>,
    pub party: Option<Arc<PartyManager>>,
    pub password: Option<Arc<DashboardPassword>>,
}

impl RequestGuard {
    /// Funnel puts bside on the internet, usually for party guests. The dashboard is only there
    /// for people who asked for that name with `--allow-host` and set a password. `Host` cannot
    /// decide it: Funnel picks the target by the TLS name and passes on any `Host` a visitor sends.
    fn open_to_funnel(&self, headers: &HeaderMap) -> bool {
        self.password.as_ref().is_some_and(|password| password.is_set())
            && headers
                .get(header::HOST)
                .and_then(|value| value.to_str().ok())
                .and_then(|host| parse_any_valid_authority(host, 0))
                .is_some_and(|(name, _)| self.allowed_hosts.iter().any(|allowed| allowed == name))
    }
}

/// Middleware applied to every route (API, SSE, embeds, and static assets) that rejects requests
/// a foreign website could make the user's browser send, while allowing opt-in public `GET /embed/*`
/// badges, Bearer-authenticated remote `/api/*` clients and the guest routes of an active party
/// room. See [`check_local_request`] and [`check_party_guest_request`] for the host rules.
pub(super) async fn local_request_guard(
    State(guard): State<RequestGuard>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let path = request.uri().path();
    let method = request.method();
    let headers = request.headers();

    // 1. Opt-in public read-only embed endpoints (`/embed/*`).
    // Only bypassed when explicitly enabled by the user and strictly limited to GET/HEAD.
    if (path == "/embed" || path.starts_with("/embed/"))
        && guard.embeds_enabled.load(Ordering::Acquire)
        && matches!(*method, Method::GET | Method::HEAD)
    {
        return next.run(request).await;
    }

    // 2. Optional Bearer API token for external native clients targeting `/api/*`.
    // Never weakens browser CSRF protection: cross-site browser fetches are still rejected,
    // and any malformed/wrong Authorization header when a token is configured gets 401.
    if guard.api_token.is_configured()
        && let Some(bearer) = extract_bearer_token(headers)
    {
        match bearer {
            Ok(candidate) if guard.api_token.verify(candidate) => {
                if is_cross_site_fetch(headers) {
                    return request_forbidden(
                        "forbidden_origin",
                        "Cross-origin request rejected",
                    )
                    .into_response();
                }
                if path == "/api" || path.starts_with("/api/") {
                    return next.run(request).await;
                }
            }
            _ => {
                return request_unauthorized("invalid_api_token", "Invalid or malformed API token");
            }
        }
    }

    // 3. Default local Host + Origin/Sec-Fetch-Site CSRF & DNS rebinding protection.
    let rejection = match check_local_request(method, headers, &guard.allowed_hosts) {
        Err(rejection) => rejection,
        Ok(()) if headers.contains_key(TAILSCALE_FUNNEL_HEADER) && !guard.open_to_funnel(headers) => {
            request_forbidden(
                "forbidden_funnel",
                "This address is open to the internet. It only leads to the dashboard once a password is set and the name is allowed with --allow-host",
            )
        }
        Ok(()) => return run_dashboard(guard.password.as_deref(), request, next).await,
    };

    // 4. Code-gated guest routes of an active party room, reachable through a public tunnel.
    if let Some(party) = guard.party.as_ref()
        && check_party_guest_request(method, path, headers, &party.guard_snapshot()).is_ok()
    {
        return next.run(request).await;
    }

    rejection.into_response()
}

/// Serves a request that may use the dashboard as far as its address goes, if it also has the
/// password. Event streams end when the password changes: the browser then asks again, and stays
/// out if it no longer may.
async fn run_dashboard(
    password: Option<&DashboardPassword>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let Some(password) = password.filter(|_| needs_password(request.uri().path())) else {
        return next.run(request).await;
    };
    let mut changes = password.subscribe();
    if !password.lets_in(request.headers()) {
        return request_unauthorized("password_required", "Enter the password of this bside first");
    }
    let response = next.run(request).await;
    let is_event_stream = response
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|value| value.as_bytes().starts_with(b"text/event-stream"));
    if !is_event_stream {
        return response;
    }
    response.map(|body| {
        Body::from_stream(body.into_data_stream().take_until(async move {
            let _ = changes.changed().await;
        }))
    })
}

/// Allows public/tunneled access strictly to an active Party Queue's code-gated guest routes
/// (`/party/{code}`, `/api/party/room/{code}/*`) and the static bundle assets loaded by those
/// pages — without ever opening up the host dashboard or admin APIs on that hostname.
fn check_party_guest_request(
    method: &Method,
    path: &str,
    headers: &HeaderMap,
    party: &PartyGuardSnapshot,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let Some(active_code) = party.active_code.as_deref() else {
        return Err(request_forbidden("forbidden_host", "No active party room"));
    };

    let is_guest_api = extract_party_code_from_prefix(path, "/api/party/room/")
        .is_some_and(|code| normalize_room_code(code) == active_code);
    let is_guest_page = matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS)
        && extract_party_code_from_prefix(path, "/party/")
            .is_some_and(|code| normalize_room_code(code) == active_code);
    let is_guest_asset = matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS)
        && is_party_static_asset_path(path);

    if !is_guest_api && !is_guest_page && !is_guest_asset {
        return Err(request_forbidden(
            "forbidden_host",
            "Host routes are not exposed to party guest origins",
        ));
    }

    let Some(own_origin) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|host| parse_any_valid_authority(host, implied_host_port(headers)))
    else {
        return Err(request_forbidden("forbidden_host", "Invalid Host header"));
    };

    if is_guest_asset {
        let matches_own_address = party
            .own_address_host
            .as_deref()
            .is_some_and(|h| h == own_origin.0);
        let matches_party_referer = headers
            .get(header::REFERER)
            .and_then(|v| v.to_str().ok())
            .and_then(|r| url::Url::parse(r).ok())
            .and_then(|u| {
                extract_party_code_from_prefix(u.path(), "/party/")
                    .map(normalize_room_code)
            })
            .is_some_and(|code| code == active_code);

        if !matches_own_address && !matches_party_referer {
            return Err(request_forbidden(
                "forbidden_host",
                "Static asset access requires an active party room referer or the address guests are sent to",
            ));
        }
        return Ok(());
    }

    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Ok(());
    }

    // Mutating guest requests (POST /api/party/room/{code}/queue or /join) still require
    // same-origin CSRF protection matching the tunnel/public Host.
    let allowed = match headers.get(header::ORIGIN) {
        Some(origin) => origin
            .to_str()
            .ok()
            .and_then(parse_any_valid_origin)
            .is_some_and(|origin| origin == own_origin),
        None => !headers
            .get("sec-fetch-site")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|site| {
                site.eq_ignore_ascii_case("cross-site") || site.eq_ignore_ascii_case("same-site")
            }),
    };
    if allowed {
        Ok(())
    } else {
        Err(request_forbidden(
            "forbidden_origin",
            "Cross-origin request rejected",
        ))
    }
}

fn extract_party_code_from_prefix<'a>(path: &'a str, prefix: &str) -> Option<&'a str> {
    let rest = path.strip_prefix(prefix)?;
    let code = rest.split('/').next()?;
    (!code.is_empty()).then_some(code)
}

fn is_party_static_asset_path(path: &str) -> bool {
    path.starts_with("/assets/")
        || path.starts_with("/demo-art/")
        || path == "/favicon.svg"
        || path == "/favicon.ico"
}

fn parse_any_valid_origin(origin: &str) -> Option<(String, u16)> {
    let (scheme, authority) = origin.split_once("://")?;
    let default_port = if scheme.eq_ignore_ascii_case("http") {
        80
    } else if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        return None;
    };
    parse_any_valid_authority(authority, default_port)
}

fn parse_any_valid_authority(authority: &str, default_port: u16) -> Option<(String, u16)> {
    let (host, port) = match authority.rfind(':') {
        Some(idx) if !authority[idx..].contains(']') => {
            let port = &authority[idx + 1..];
            if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (&authority[..idx], port.parse::<u16>().ok()?)
        }
        _ => (authority, default_port),
    };

    if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return Some((format!("[{}]", inner.parse::<Ipv6Addr>().ok()?), port));
    }
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        return Some((ip.to_string(), port));
    }
    let normalized = normalize_allowed_host(host).ok()?;
    if normalized.is_empty() {
        return None;
    }
    Some((normalized, port))
}

/// Decides whether a request may reach the app.
///
/// 1. Host (every method and path): the `Host` header must name `localhost`, an IP literal or a
///    name in [`AllowedHosts`]. DNS rebinding needs an attacker-controlled domain name, and an IP
///    literal can't be rebound, so LAN access via `--host 0.0.0.0` keeps working.
///    Browsers always send `Host`, so a missing one is rejected too.
/// 2. Origin (every method except GET/HEAD/OPTIONS): a present `Origin` must equal the request's
///    own origin, `{scheme}://{Host}`, compared by host and port (`null` never matches). The
///    scheme only matters for a `Host` without a port: it is http, this server's own protocol,
///    unless a TLS-terminating proxy reports `X-Forwarded-Proto: https`. Without `Origin`, a
///    `Sec-Fetch-Site` of `cross-site`/`same-site` is rejected; requests with neither header come
///    from non-browser clients (curl, scripts), which aren't a CSRF vector.
fn check_local_request(
    method: &Method,
    headers: &HeaderMap,
    allowed_hosts: &AllowedHosts,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let Some(own_origin) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|host| parse_local_authority(host, implied_host_port(headers), allowed_hosts))
    else {
        return Err(request_forbidden(
            "forbidden_host",
            "Host header must be localhost, an IP address, a Tailscale name or a host name allowed with --allow-host",
        ));
    };

    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Ok(());
    }

    let allowed = match headers.get(header::ORIGIN) {
        Some(origin) => origin
            .to_str()
            .ok()
            .and_then(|origin| parse_local_origin(origin, allowed_hosts))
            .is_some_and(|origin| origin == own_origin),
        None => !is_cross_site_fetch(headers),
    };
    if allowed {
        Ok(())
    } else {
        Err(request_forbidden(
            "forbidden_origin",
            "Cross-origin request rejected",
        ))
    }
}

/// The port a `Host` without one stands for. The server itself only speaks plain HTTP (port 80),
/// but behind a TLS-terminating proxy such as Tailscale Serve the browser talked https (port
/// 443), which the proxy reports in `X-Forwarded-Proto` (first entry when proxies are chained).
/// A page can't attach this header to a cross-origin request without a CORS preflight, which
/// this server never approves, so it can't be used to forge a matching origin.
fn implied_host_port(headers: &HeaderMap) -> u16 {
    if is_forwarded_https(headers) { 443 } else { 80 }
}

pub(super) fn is_forwarded_https(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|protos| protos.split(',').next())
        .is_some_and(|proto| proto.trim().eq_ignore_ascii_case("https"))
}

fn request_forbidden(code: &str, message: &str) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::FORBIDDEN,
        Json(ApiError {
            error: message.to_string(),
            code: Some(code.to_string()),
            retry_after_secs: None,
        }),
    )
}

/// Parses an `Origin` header (`scheme://host[:port]`) into a normalized host and port, using the
/// scheme's default port when none is given. Returns `None` for `null`, schemes other than
/// http/https, and hosts that aren't `localhost`, an IP literal or an accepted host name.
fn parse_local_origin(origin: &str, allowed_hosts: &AllowedHosts) -> Option<(String, u16)> {
    let (scheme, authority) = origin.split_once("://")?;
    let default_port = if scheme.eq_ignore_ascii_case("http") {
        80
    } else if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        return None;
    };
    parse_local_authority(authority, default_port, allowed_hosts)
}

/// Parses `host[:port]` into a normalized host and port. Returns `None` unless the host is
/// `localhost` (any case), an IP literal (IPv6 in brackets) or accepted by `allowed_hosts` (any
/// case, optional trailing dot); anything else, including paths, userinfo or a malformed port, is
/// rejected.
fn parse_local_authority(
    authority: &str,
    default_port: u16,
    allowed_hosts: &AllowedHosts,
) -> Option<(String, u16)> {
    let (host, port) = match authority.rfind(':') {
        // A colon after any closing bracket starts the port; one inside brackets is IPv6.
        Some(idx) if !authority[idx..].contains(']') => {
            let port = &authority[idx + 1..];
            if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (&authority[..idx], port.parse::<u16>().ok()?)
        }
        _ => (authority, default_port),
    };

    let host = if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        format!("[{}]", inner.parse::<Ipv6Addr>().ok()?)
    } else if host.eq_ignore_ascii_case("localhost") {
        "localhost".to_string()
    } else if let Ok(ip) = host.parse::<Ipv4Addr>() {
        ip.to_string()
    } else {
        let name = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
        allowed_hosts.contains(&name).then_some(name)?
    };
    Some((host, port))
}

/// Host names the request guard accepts in `Host` and `Origin` besides `localhost` and IP
/// literals. Three kinds:
///
/// - names the user allowed (`--allow-host` / `BSIDE_ALLOWED_HOSTS`), for a reverse proxy that
///   keeps the browser's `Host`. Only these are listed by [`iter`](Self::iter);
/// - names in a tailnet (`*.ts.net`). Tailscale hands them out and decides where they lead, so
///   nobody can point one at this machine from outside;
/// - this machine's own name, which is also its short name in a tailnet.
#[derive(Clone, Debug, Default)]
pub struct AllowedHosts {
    allowed: Arc<[String]>,
    own: Arc<[String]>,
}

impl AllowedHosts {
    /// Validates and normalizes each name with [`normalize_allowed_host`], skipping empty ones.
    pub fn new<I, S>(hosts: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut names = Vec::new();
        for host in hosts {
            let name = normalize_allowed_host(host.as_ref())?;
            if !name.is_empty() && !names.contains(&name) {
                names.push(name);
            }
        }
        Ok(Self {
            allowed: names.into(),
            own: Arc::default(),
        })
    }

    /// Also accepts the machine's own host name, bare and as announced on the local network.
    pub fn with_own_name(mut self, host_name: &str) -> Self {
        self.own = match normalize_allowed_host(host_name) {
            Ok(full) if !full.is_empty() => {
                let bare = full.split('.').next().unwrap_or(&full).to_string();
                [format!("{bare}.local"), bare, full].into()
            }
            _ => Arc::default(),
        };
        self
    }

    pub fn is_empty(&self) -> bool {
        self.allowed.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = &str> {
        self.allowed.iter().map(String::as_str)
    }

    /// `name` must already be lowercase without a trailing dot.
    fn contains(&self, name: &str) -> bool {
        self.allowed.iter().chain(self.own.iter()).any(|known| known == name)
            || is_tailnet_name(name)
    }
}

/// `machine.tailnet.ts.net`, lowercase and without a trailing dot.
fn is_tailnet_name(name: &str) -> bool {
    name.strip_suffix(".ts.net")
        .is_some_and(|machine| machine.contains('.'))
        && normalize_allowed_host(name).is_ok()
}

/// Validates one `--allow-host` value and returns it the way the guard compares host names:
/// trimmed, lowercase, without a trailing dot. Only a bare DNS name is accepted (ASCII letters,
/// digits, `-` and `_` in non-empty dot-separated labels), so a URL, port, path or wildcard is an
/// error rather than an entry that silently never matches. Blank input yields an empty string,
/// which [`AllowedHosts::new`] skips, so an empty `BSIDE_ALLOWED_HOSTS` is a no-op.
pub fn normalize_allowed_host(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let name = trimmed.strip_suffix('.').unwrap_or(trimmed);
    let valid = name.len() <= 253
        && name.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        });
    if valid {
        Ok(name.to_ascii_lowercase())
    } else {
        Err(format!(
            "invalid host name '{trimmed}': expected a bare host name such as \
             my-pc.tailnet.ts.net (no scheme, port, path or wildcard)"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::Arc;

    use axum::Router;
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::get;
    use serde_json::Value;
    use tower::ServiceExt;

    use crate::db::Database;
    use crate::web::tests::{TEST_HOST, make_temp_db_path};
    use crate::web::{LiveHub, build_router};

    // --- Request guard (CSRF / DNS rebinding) ---

    /// Minimal router with the same guard wiring as `build_router_with_hubs`.
    fn guarded_test_router() -> Router {
        guarded_test_router_allowing(&[])
    }

    /// [`guarded_test_router`] that also accepts the given `--allow-host` names.
    fn guarded_test_router_allowing(hosts: &[&str]) -> Router {
        guarded_test_router_with(RequestGuard {
            allowed_hosts: AllowedHosts::new(hosts).expect("valid allowed hosts"),
            api_token: ApiToken::default(),
            embeds_enabled: Arc::new(AtomicBool::new(false)),
            party: None,
            password: None,
        })
    }

    fn guarded_test_router_with(guard: RequestGuard) -> Router {
        async fn ok() -> &'static str {
            "ok"
        }
        Router::new()
            .route("/api/action", get(ok).post(ok).patch(ok))
            .route("/embed/now-playing.svg", get(ok).post(ok))
            .fallback(ok)
            .layer(axum::middleware::from_fn_with_state(
                guard,
                local_request_guard,
            ))
    }

    /// Sends a request with exactly the given headers. For a 401/403 (except to HEAD, whose body is
    /// stripped), also checks the JSON error shape and returns its `code`.
    async fn guarded_send(
        app: &Router,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, Option<String>) {
        let is_head = method == Method::HEAD;
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let resp = app
            .clone()
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .expect("router response");
        let status = resp.status();
        if !matches!(status, StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED) || is_head {
            return (status, None);
        }
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .expect("read body");
        let json: Value = serde_json::from_slice(&bytes).expect("error body is json");
        assert!(json["error"].as_str().is_some_and(|e| !e.is_empty()));
        (status, json["code"].as_str().map(str::to_string))
    }

    #[tokio::test]
    async fn test_guard_allows_same_origin_post() {
        let app = guarded_test_router();
        for (host, origin) in [
            ("127.0.0.1:8787", "http://127.0.0.1:8787"),
            ("localhost:8787", "http://localhost:8787"),
            ("[::1]:8787", "http://[::1]:8787"),
            ("192.168.1.20:8787", "http://192.168.1.20:8787"),
            // Case-insensitive host, scheme-default ports, equivalent IPv6 spellings.
            ("localhost:8787", "HTTP://LocalHost:8787"),
            ("127.0.0.1", "http://127.0.0.1"),
            ("127.0.0.1", "http://127.0.0.1:80"),
            ("127.0.0.1:80", "http://127.0.0.1"),
            ("[::1]:8787", "http://[0:0:0:0:0:0:0:1]:8787"),
        ] {
            for method in [Method::POST, Method::PATCH] {
                let (status, _) = guarded_send(
                    &app,
                    method.clone(),
                    "/api/action",
                    &[
                        ("host", host),
                        ("origin", origin),
                        ("sec-fetch-site", "same-origin"),
                    ],
                )
                .await;
                assert_eq!(
                    status,
                    StatusCode::OK,
                    "{method} host={host} origin={origin}"
                );
            }
        }
    }

    #[tokio::test]
    async fn test_guard_rejects_cross_origin_post() {
        let app = guarded_test_router();
        for origin in [
            "https://evil.example",
            "http://evil.example:8787",
            "http://localhost:8787", // localhost and 127.0.0.1 are different origins
            "http://127.0.0.1:9999",
            "http://127.0.0.1",
            "https://127.0.0.1", // default port 443, not 8787
            "http://127.0.0.2:8787",
            "http://127.0.0.1:8787/",
            "http://user@127.0.0.1:8787",
            "file://127.0.0.1:8787",
            "chrome-extension://abcdef",
            "127.0.0.1:8787",
            "null", // sandboxed iframes and local files
            "",
        ] {
            for method in [Method::POST, Method::PATCH, Method::DELETE] {
                let (status, code) = guarded_send(
                    &app,
                    method.clone(),
                    "/api/action",
                    &[("host", "127.0.0.1:8787"), ("origin", origin)],
                )
                .await;
                assert_eq!(status, StatusCode::FORBIDDEN, "{method} origin={origin:?}");
                assert_eq!(code.as_deref(), Some("forbidden_origin"));
            }
        }

        // https origin vs a Host without a port: 443 vs this plain-HTTP server's 80.
        let (status, _) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[("host", "127.0.0.1"), ("origin", "https://127.0.0.1")],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn test_guard_allows_post_without_origin() {
        let app = guarded_test_router();
        // curl / scripts send neither Origin nor Sec-Fetch-Site.
        let (status, _) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[("host", "127.0.0.1:8787")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        for site in ["same-origin", "none"] {
            let (status, _) = guarded_send(
                &app,
                Method::POST,
                "/api/action",
                &[("host", "127.0.0.1:8787"), ("sec-fetch-site", site)],
            )
            .await;
            assert_eq!(status, StatusCode::OK, "sec-fetch-site={site}");
        }
    }

    #[tokio::test]
    async fn test_guard_rejects_post_without_origin_from_other_site() {
        let app = guarded_test_router();
        for site in ["cross-site", "same-site", "Cross-Site"] {
            let (status, code) = guarded_send(
                &app,
                Method::POST,
                "/api/action",
                &[("host", "127.0.0.1:8787"), ("sec-fetch-site", site)],
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "sec-fetch-site={site}");
            assert_eq!(code.as_deref(), Some("forbidden_origin"));
        }
    }

    #[tokio::test]
    async fn test_guard_rejects_foreign_or_missing_host() {
        let app = guarded_test_router();
        for host in [
            "evil.example",
            "evil.example:8787",
            "localhost.evil.example:8787",
            "127.0.0.1.evil.example:8787",
            "sub.localhost:8787",
            "::1:8787",
            "[::1",
            "[evil.example]:8787",
            "127.1:8787",
            "127.0.0.1:",
            "127.0.0.1:+80",
            "127.0.0.1:99999",
            "",
        ] {
            for (method, uri) in [
                (Method::GET, "/api/action"),
                (Method::GET, "/"), // static assets / SPA fallback
                (Method::HEAD, "/index.html"),
                (Method::POST, "/api/action"),
            ] {
                let (status, code) =
                    guarded_send(&app, method.clone(), uri, &[("host", host)]).await;
                assert_eq!(
                    status,
                    StatusCode::FORBIDDEN,
                    "{method} {uri} host={host:?}"
                );
                let expected_code = (method != Method::HEAD).then_some("forbidden_host");
                assert_eq!(code.as_deref(), expected_code);
            }
        }

        // A matching Origin doesn't rescue a rebound host name.
        let (status, code) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[
                ("host", "evil.example:8787"),
                ("origin", "http://evil.example:8787"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));

        // No Host header at all.
        let (status, code) = guarded_send(&app, Method::GET, "/api/action", &[]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));
    }

    #[tokio::test]
    async fn test_guard_allows_reads_with_foreign_origin() {
        // Reads are covered by CORS (no Access-Control-Allow-Origin) plus the Host check.
        let app = guarded_test_router();
        for method in [Method::GET, Method::HEAD, Method::OPTIONS] {
            let (status, _) = guarded_send(
                &app,
                method.clone(),
                "/api/action",
                &[
                    ("host", "127.0.0.1:8787"),
                    ("origin", "https://evil.example"),
                    ("sec-fetch-site", "cross-site"),
                ],
            )
            .await;
            assert_ne!(status, StatusCode::FORBIDDEN, "{method}");
        }
    }

    #[tokio::test]
    async fn test_router_applies_request_guard() {
        let db_path = make_temp_db_path("request-guard");
        let _ = Database::open(&db_path).expect("open db");
        let app = build_router(db_path.clone(), Arc::new(LiveHub::new(15, true)));

        // Foreign Host is rejected on API, SSE and static routes.
        for uri in ["/api/overview", "/api/live/stream", "/", "/mini", "/index.html"] {
            let (status, code) =
                guarded_send(&app, Method::GET, uri, &[("host", "evil.example:8787")]).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "GET {uri}");
            assert_eq!(code.as_deref(), Some("forbidden_host"));
        }

        // Cross-origin control requests are rejected before reaching the handler.
        for uri in [
            "/api/player/pause",
            "/api/auth/logout",
            "/api/listen-along/settings",
        ] {
            let (status, code) = guarded_send(
                &app,
                Method::POST,
                uri,
                &[("host", TEST_HOST), ("origin", "https://evil.example")],
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "POST {uri}");
            assert_eq!(code.as_deref(), Some("forbidden_origin"));
        }

        // Same-origin requests pass the guard (offline player answers 503 itself).
        let (status, _) = guarded_send(
            &app,
            Method::POST,
            "/api/player/pause",
            &[("host", TEST_HOST), ("origin", "http://127.0.0.1:8787")],
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);

        let _ = std::fs::remove_file(&db_path);
    }

    // --- Allowed host names (reverse proxies such as Tailscale Serve) ---

    const TS_HOST: &str = "bside.tail1234.ts.net";

    #[test]
    fn test_normalize_allowed_host_accepts_bare_host_names() {
        for (raw, expected) in [
            (TS_HOST, TS_HOST),
            ("Bside.Tail1234.TS.net", TS_HOST),
            ("bside.tail1234.ts.net.", TS_HOST),
            ("  bside.tail1234.ts.net  ", TS_HOST),
            ("my-pc", "my-pc"),
            ("bside_web", "bside_web"),
            // Empty entries (e.g. an unset BSIDE_ALLOWED_HOSTS in compose) are a no-op.
            ("", ""),
            ("   ", ""),
        ] {
            assert_eq!(
                normalize_allowed_host(raw).as_deref(),
                Ok(expected),
                "raw={raw:?}"
            );
        }
    }

    #[test]
    fn test_normalize_allowed_host_rejects_urls_ports_and_wildcards() {
        for raw in [
            "https://bside.tail1234.ts.net",
            "https://bside.tail1234.ts.net/",
            "bside.tail1234.ts.net:443",
            "bside.tail1234.ts.net/",
            "user@bside.tail1234.ts.net",
            "*.ts.net",
            ".ts.net",
            "bside..ts.net",
            "bside.tail1234.ts.net..",
            "[::1]",
            "bside tail",
            "bsíde.ts.net",
        ] {
            let err = normalize_allowed_host(raw).expect_err(raw);
            assert!(err.contains(raw.trim()), "error names the value: {err}");
        }
    }

    #[test]
    fn test_allowed_hosts_skips_empty_entries() {
        assert!(
            AllowedHosts::new(["", " "])
                .expect("empty entries")
                .is_empty()
        );
        let hosts = AllowedHosts::new(["", "Bside.Tail1234.ts.net."]).expect("valid");
        assert_eq!(hosts.iter().collect::<Vec<_>>(), [TS_HOST]);
        assert!(AllowedHosts::new(["ok.example", "https://bad.example"]).is_err());
    }

    #[tokio::test]
    async fn test_guard_allows_configured_host_names() {
        let app = guarded_test_router_allowing(&[TS_HOST]);
        for host in [
            TS_HOST,
            "BSIDE.Tail1234.ts.net",
            "bside.tail1234.ts.net.",
            "bside.tail1234.ts.net:443",
            "bside.tail1234.ts.net:8787",
            // Built-in hosts keep working next to the allowlist.
            "127.0.0.1:8787",
            "localhost:8787",
        ] {
            for (method, uri) in [(Method::GET, "/api/action"), (Method::GET, "/")] {
                let (status, _) = guarded_send(&app, method.clone(), uri, &[("host", host)]).await;
                assert_eq!(status, StatusCode::OK, "{method} {uri} host={host}");
            }
        }
    }

    #[tokio::test]
    async fn test_guard_rejects_host_names_outside_allowlist() {
        let app = guarded_test_router_allowing(&[TS_HOST]);
        for host in [
            "bside.tail1234.ts.net.evil.example",
            "bside.tail1234.ts.net..",
            "user@bside.tail1234.ts.net",
            "bside.tail1234.ts.net:",
            "evil.example",
        ] {
            let (status, code) = guarded_send(&app, Method::GET, "/", &[("host", host)]).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "host={host}");
            assert_eq!(code.as_deref(), Some("forbidden_host"));
        }

        // Without --allow-host a name of your own domain is rejected.
        let app = guarded_test_router();
        let (status, code) =
            guarded_send(&app, Method::GET, "/", &[("host", "bside.example.com")]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));
    }

    // --- Tailscale and the machine's own name ---

    #[tokio::test]
    async fn test_guard_accepts_tailnet_names_without_allow_host() {
        let app = guarded_test_router();
        // Serve on https, Serve on another port, and straight to the port by MagicDNS name.
        for (host, origin, forwarded_proto) in [
            (TS_HOST, "https://bside.tail1234.ts.net", Some("https")),
            (
                "bside.tail1234.ts.net:8443",
                "https://bside.tail1234.ts.net:8443",
                Some("https"),
            ),
            (
                "Bside.tail1234.ts.net:8787",
                "http://bside.tail1234.ts.net:8787",
                None,
            ),
        ] {
            let mut headers = vec![("host", host), ("origin", origin)];
            if let Some(proto) = forwarded_proto {
                headers.push(("x-forwarded-proto", proto));
            }
            for method in [Method::GET, Method::POST] {
                let (status, _) = guarded_send(&app, method, "/api/action", &headers).await;
                assert_eq!(status, StatusCode::OK, "host={host}");
            }
        }

        // Another machine in the tailnet is still another origin.
        let (status, code) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[
                ("host", TS_HOST),
                ("origin", "https://other.tail1234.ts.net"),
                ("x-forwarded-proto", "https"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_origin"));

        for host in [
            "ts.net",
            "bside.ts.net",
            "bside.tail1234.ts.net..",
            "user@bside.tail1234.ts.net",
            "bside..ts.net",
            "bside.tail1234.nots.net",
        ] {
            let (status, _) = guarded_send(&app, Method::GET, "/", &[("host", host)]).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "host={host}");
        }
    }

    #[tokio::test]
    async fn test_guard_accepts_the_machines_own_name() {
        for reported in ["My-PC", "my-pc.local", "my-pc.fritz.box"] {
            let app = guarded_test_router_with(RequestGuard {
                allowed_hosts: AllowedHosts::default().with_own_name(reported),
                ..Default::default()
            });
            for (host, expected) in [
                ("my-pc:8787", StatusCode::OK),
                ("my-pc.local:8787", StatusCode::OK),
                ("other-pc:8787", StatusCode::FORBIDDEN),
                ("my-pc.evil.example:8787", StatusCode::FORBIDDEN),
            ] {
                let (status, _) = guarded_send(&app, Method::GET, "/", &[("host", host)]).await;
                assert_eq!(status, expected, "reported={reported} host={host}");
            }
        }
        // Not a name that belongs in party links or in the startup banner.
        assert!(AllowedHosts::default().with_own_name("my-pc").is_empty());
        // Whatever the system reports, a name that isn't one accepts nothing.
        assert!(!AllowedHosts::default().with_own_name("").contains(""));
        assert!(!AllowedHosts::default().with_own_name("my pc").contains("my"));
    }

    /// Funnel chooses the target by the TLS name, so a visitor can send any `Host`.
    #[tokio::test]
    async fn test_guard_keeps_funnel_visitors_out_of_the_dashboard() {
        const FUNNEL: (&str, &str) = (TAILSCALE_FUNNEL_HEADER, "?1");
        let db_path = make_temp_db_path("funnel");
        let password = Arc::new(DashboardPassword::load(&db_path).expect("load"));
        let guard = |allowed: &[&str]| RequestGuard {
            allowed_hosts: AllowedHosts::new(allowed).expect("valid").with_own_name("my-pc"),
            password: Some(Arc::clone(&password)),
            ..Default::default()
        };

        for allowed in [&[][..], &[TS_HOST][..]] {
            let app = guarded_test_router_with(guard(allowed));
            for host in [TS_HOST, "127.0.0.1:8787", "localhost", "my-pc", "100.101.102.103"] {
                for uri in ["/", "/api/action"] {
                    let (status, code) =
                        guarded_send(&app, Method::GET, uri, &[("host", host), FUNNEL]).await;
                    assert_eq!(status, StatusCode::FORBIDDEN, "host={host} {uri}");
                    assert_eq!(code.as_deref(), Some("forbidden_funnel"));
                }
            }
        }

        password
            .change(String::new(), Some("long enough".to_string()), &HeaderMap::new())
            .await
            .expect("set password");

        // A password alone does not open it.
        let app = guarded_test_router_with(guard(&[]));
        let (status, _) = guarded_send(&app, Method::GET, "/", &[("host", TS_HOST), FUNNEL]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);

        // With the name allowed too, visitors get as far as the lock screen.
        let app = guarded_test_router_with(guard(&[TS_HOST]));
        let (status, _) = guarded_send(&app, Method::GET, "/", &[("host", TS_HOST), FUNNEL]).await;
        assert_eq!(status, StatusCode::OK);
        let (status, code) =
            guarded_send(&app, Method::GET, "/api/action", &[("host", TS_HOST), FUNNEL]).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(code.as_deref(), Some("password_required"));

        let _ = std::fs::remove_file(&db_path);
    }

    #[tokio::test]
    async fn test_guard_allows_same_origin_post_through_https_proxy() {
        let app = guarded_test_router_allowing(&[TS_HOST]);
        for (host, origin, forwarded_proto) in [
            // Tailscale Serve: https on 443, Host kept, X-Forwarded-Proto: https.
            (TS_HOST, "https://bside.tail1234.ts.net", Some("https")),
            (TS_HOST, "https://bside.tail1234.ts.net:443", Some("HTTPS")),
            (
                TS_HOST,
                "https://bside.tail1234.ts.net",
                Some("https, http"),
            ),
            // A non-default https port is spelled out in Host, so no header is needed.
            (
                "bside.tail1234.ts.net:8443",
                "https://bside.tail1234.ts.net:8443",
                None,
            ),
            // Plain http through a proxy that still sets the header.
            (TS_HOST, "http://bside.tail1234.ts.net", Some("http")),
            // An IP-literal Host behind a TLS proxy.
            ("127.0.0.1", "https://127.0.0.1", Some("https")),
        ] {
            let mut headers = vec![("host", host), ("origin", origin)];
            if let Some(proto) = forwarded_proto {
                headers.push(("x-forwarded-proto", proto));
            }
            for method in [Method::POST, Method::PATCH] {
                let (status, _) = guarded_send(&app, method.clone(), "/api/action", &headers).await;
                assert_eq!(
                    status,
                    StatusCode::OK,
                    "{method} host={host} origin={origin} proto={forwarded_proto:?}"
                );
            }
        }
    }

    #[tokio::test]
    async fn test_guard_rejects_cross_origin_post_through_https_proxy() {
        let app = guarded_test_router_allowing(&[TS_HOST]);
        for (origin, forwarded_proto) in [
            ("https://evil.example", Some("https")),
            ("https://other.tail1234.ts.net", Some("https")),
            ("https://bside.tail1234.ts.net:8443", Some("https")),
            ("null", Some("https")),
            // Without X-Forwarded-Proto a port-less Host means this server's plain-HTTP port 80.
            ("https://bside.tail1234.ts.net", None),
            ("https://bside.tail1234.ts.net", Some("http")),
            ("https://bside.tail1234.ts.net", Some("wss")),
            ("http://bside.tail1234.ts.net", Some("https")),
        ] {
            let mut headers = vec![("host", TS_HOST), ("origin", origin)];
            if let Some(proto) = forwarded_proto {
                headers.push(("x-forwarded-proto", proto));
            }
            let (status, code) = guarded_send(&app, Method::POST, "/api/action", &headers).await;
            assert_eq!(
                status,
                StatusCode::FORBIDDEN,
                "origin={origin} proto={forwarded_proto:?}"
            );
            assert_eq!(code.as_deref(), Some("forbidden_origin"));
        }
    }

    #[tokio::test]
    async fn test_guard_party_guest_routes_isolated_on_tunnel_host() {
        use crate::listen_along::BoxFuture;
        use crate::party::{GuestsVia, PartyNetworkInfo, PartyPlayerAdapter, StartPartyRequest};
        use crate::spotify::{PlayerError, PlayerSnapshot, SearchTrackItem};

        struct DummyPartyAdapter;
        impl PartyPlayerAdapter for DummyPartyAdapter {
            fn add_to_queue(
                &self,
                track_uri: String,
                _device_id: Option<String>,
            ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>> {
                Box::pin(async move { Ok((track_uri, PlayerSnapshot::default())) })
            }
            fn search_tracks(
                &self,
                _query: String,
                _limit: usize,
            ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>> {
                Box::pin(async move { Ok(Vec::new()) })
            }
            fn lookup_track(
                &self,
                _track_uri: String,
            ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>> {
                Box::pin(async move { Ok(None) })
            }
            fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
                Box::pin(async move { PlayerSnapshot::default() })
            }
        }

        async fn ok() -> &'static str {
            "ok"
        }

        let party = Arc::new(PartyManager::new(
            Arc::new(DummyPartyAdapter),
            PartyNetworkInfo::default(),
        ));
        let guard = RequestGuard {
            party: Some(Arc::clone(&party)),
            ..Default::default()
        };
        let app = Router::new()
            .route("/api/overview", get(ok))
            .route("/api/player/pause", axum::routing::post(ok))
            .route("/api/party", get(ok))
            .route("/api/party/start", axum::routing::post(ok))
            .route("/api/party/room/{code}", get(ok))
            .route("/api/party/room/{code}/search", get(ok))
            .route("/api/party/room/{code}/queue", axum::routing::post(ok))
            .route("/party/{code}", get(ok))
            .route("/assets/app.js", get(ok))
            .fallback(ok)
            .layer(axum::middleware::from_fn_with_state(
                guard,
                local_request_guard,
            ));

        let tunnel_host = "jukebox-123.trycloudflare.com";

        // Before party starts, tunnel host is blocked everywhere.
        let (status, code) =
            guarded_send(&app, Method::GET, "/party/ABCDEF12", &[("host", tunnel_host)]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));

        // Start a party whose guests come in through a tunnel.
        party
            .set_addresses(None, Some(format!("https://{tunnel_host}")))
            .await;
        let started = party
            .start(
                StartPartyRequest {
                    guests_via: Some(GuestsVia::OwnAddress),
                    ..Default::default()
                },
                None,
            )
            .await
            .expect("start party");
        let room_code = started.code.expect("room code");

        // Active party guest page, API GET, and same-origin API POST work on the tunnel host.
        for uri in [
            format!("/party/{room_code}"),
            format!("/api/party/room/{room_code}"),
            format!("/api/party/room/{room_code}/search"),
            "/assets/app.js".to_string(),
        ] {
            let (status, _) =
                guarded_send(&app, Method::GET, &uri, &[("host", tunnel_host)]).await;
            assert_eq!(status, StatusCode::OK, "GET {uri}");
        }

        let (status, _) = guarded_send(
            &app,
            Method::POST,
            &format!("/api/party/room/{room_code}/queue"),
            &[
                ("host", tunnel_host),
                ("origin", &format!("https://{tunnel_host}")),
                ("x-forwarded-proto", "https"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        // None of them gets to the library of the owner.
        let library = [
            "/api/library/liked",
            "/api/library/keep",
            "/api/library/folders/create",
            "/api/library/folders/rename",
            "/api/library/folders/delete",
            "/api/library/move",
            "/api/library/pin",
            "/api/library/unpin",
            "/api/playlist/create",
            "/api/playlist/rename",
            "/api/playlist/mix",
            "/api/playlist/delete",
            "/api/playlist/songs/add",
            "/api/playlist/songs/remove",
            "/api/playlist/songs/move",
            "/api/playlist/songs/arrange",
            "/api/player/order",
        ];
        for uri in library {
            let origin = format!("https://{tunnel_host}");
            let from_tunnel = [
                ("host", tunnel_host),
                ("origin", origin.as_str()),
                ("x-forwarded-proto", "https"),
            ];
            let from_funnel = [("host", "127.0.0.1:8787"), (TAILSCALE_FUNNEL_HEADER, "?1")];
            let from_website = [("host", "127.0.0.1:8787"), ("origin", "https://example.com")];
            for headers in [&from_tunnel[..], &from_funnel[..], &from_website[..]] {
                let (status, _) = guarded_send(&app, Method::POST, uri, headers).await;
                assert_eq!(status, StatusCode::FORBIDDEN, "POST {uri} {headers:?}");
            }
        }

        // Tailscale Funnel lets guests in too, and nobody further, whatever `Host` they send.
        for host in ["bside.tail1234.ts.net", "127.0.0.1:8787"] {
            let headers = [("host", host), (TAILSCALE_FUNNEL_HEADER, "?1")];
            for uri in [
                format!("/party/{room_code}"),
                format!("/api/party/room/{room_code}"),
            ] {
                let (status, _) = guarded_send(&app, Method::GET, &uri, &headers).await;
                assert_eq!(status, StatusCode::OK, "GET {uri} host={host}");
            }
            for uri in ["/", "/api/overview", "/api/party"] {
                let (status, code) = guarded_send(&app, Method::GET, uri, &headers).await;
                assert_eq!(status, StatusCode::FORBIDDEN, "GET {uri} host={host}");
                assert_eq!(code.as_deref(), Some("forbidden_funnel"));
            }
        }

        // Unconfigured tunnel host STILL works for exact room code + assets with matching Referer.
        let adhoc_host = "other-tunnel.ngrok-free.app";
        let (status, _) = guarded_send(
            &app,
            Method::GET,
            &format!("/party/{room_code}"),
            &[("host", adhoc_host)],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (status, _) = guarded_send(
            &app,
            Method::GET,
            "/assets/app.js",
            &[
                ("host", adhoc_host),
                ("referer", &format!("https://{adhoc_host}/party/{room_code}")),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        // Without Referer on an unconfigured host, static assets are still rejected.
        let (status, code) =
            guarded_send(&app, Method::GET, "/assets/app.js", &[("host", adhoc_host)]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));

        // Cross-origin POST to the guest queue endpoint is still rejected (CSRF protection).
        let (status, code) = guarded_send(
            &app,
            Method::POST,
            &format!("/api/party/room/{room_code}/queue"),
            &[
                ("host", tunnel_host),
                ("origin", "https://evil.example"),
                ("x-forwarded-proto", "https"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));

        // Wrong room code is rejected on tunnel host.
        let (status, code) = guarded_send(
            &app,
            Method::GET,
            "/api/party/room/WRONGCODE",
            &[("host", tunnel_host)],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));

        // ALL host/admin routes stay strictly blocked on the tunnel host!
        for (method, uri) in [
            (Method::GET, "/"),
            (Method::GET, "/api/overview"),
            (Method::GET, "/api/party"),
            (Method::POST, "/api/party/start"),
            (Method::POST, "/api/player/pause"),
        ] {
            let (status, code) = guarded_send(
                &app,
                method.clone(),
                uri,
                &[
                    ("host", tunnel_host),
                    ("origin", &format!("https://{tunnel_host}")),
                    ("x-forwarded-proto", "https"),
                ],
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{method} {uri}");
            assert_eq!(code.as_deref(), Some("forbidden_host"));
        }

        // Stopping the party closes tunnel access immediately.
        party.stop().await;
        let (status, code) = guarded_send(
            &app,
            Method::GET,
            &format!("/party/{room_code}"),
            &[("host", tunnel_host)],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));
    }

    // --- Optional Bearer API token & opt-in public embeds ---

    #[tokio::test]
    async fn test_guard_bearer_token_allows_remote_api_requests() {
        let app = guarded_test_router_with(RequestGuard {
            allowed_hosts: AllowedHosts::default(),
            api_token: ApiToken::from_cli(Some("bside_secret_token_123".to_string())),
            embeds_enabled: Arc::new(AtomicBool::new(false)),
            party: None,
            password: None,
        });

        for method in [Method::GET, Method::POST, Method::PATCH] {
            let (status, _) = guarded_send(
                &app,
                method.clone(),
                "/api/action",
                &[
                    ("host", "remote.example.com"),
                    ("authorization", "Bearer bside_secret_token_123"),
                ],
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{method} with valid bearer token");
        }

        // Native desktop clients (e.g. Tauri) may send a custom Origin header alongside Bearer.
        let (status, _) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[
                ("host", "remote.example.com"),
                ("origin", "tauri://localhost"),
                ("authorization", "bearer bside_secret_token_123"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        // Bearer auth is scoped to `/api/*` and does not bypass Host checks on static routes.
        let (status, code) = guarded_send(
            &app,
            Method::GET,
            "/",
            &[
                ("host", "remote.example.com"),
                ("authorization", "Bearer bside_secret_token_123"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));
    }

    #[tokio::test]
    async fn test_guard_bearer_token_rejects_invalid_and_preserves_browser_csrf() {
        let app = guarded_test_router_with(RequestGuard {
            allowed_hosts: AllowedHosts::default(),
            api_token: ApiToken::from_cli(Some("bside_secret_token_123".to_string())),
            embeds_enabled: Arc::new(AtomicBool::new(false)),
            party: None,
            password: None,
        });

        // Wrong or malformed Authorization headers are rejected with 401 even on localhost.
        for bad_auth in [
            "Bearer wrong-token",
            "Bearer ",
            "Basic dXNlcjpwYXNz",
            "bside_secret_token_123",
        ] {
            let (status, code) = guarded_send(
                &app,
                Method::GET,
                "/api/action",
                &[("host", "127.0.0.1:8787"), ("authorization", bad_auth)],
            )
            .await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "auth={bad_auth:?}");
            assert_eq!(code.as_deref(), Some("invalid_api_token"));
        }

        // Browser CSRF protection stays intact: cross-origin POST without token is rejected.
        let (status, code) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[("host", "127.0.0.1:8787"), ("origin", "https://evil.example")],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_origin"));

        // Even with a valid Bearer token, a browser cross-site fetch is rejected.
        let (status, code) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[
                ("host", "127.0.0.1:8787"),
                ("authorization", "Bearer bside_secret_token_123"),
                ("sec-fetch-site", "cross-site"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_origin"));

        // Local same-origin browser UI requests keep working without a Bearer token.
        let (status, _) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[
                ("host", "127.0.0.1:8787"),
                ("origin", "http://127.0.0.1:8787"),
                ("sec-fetch-site", "same-origin"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn test_guard_embeds_bypass_host_only_when_enabled_and_readonly() {
        let embeds_enabled = Arc::new(AtomicBool::new(false));
        let app = guarded_test_router_with(RequestGuard {
            allowed_hosts: AllowedHosts::default(),
            api_token: ApiToken::default(),
            embeds_enabled: Arc::clone(&embeds_enabled),
            party: None,
            password: None,
        });

        // Disabled by default: foreign Host on /embed/* is blocked.
        let (status, code) = guarded_send(
            &app,
            Method::GET,
            "/embed/now-playing.svg",
            &[("host", "public.example.com")],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));

        // Once enabled, GET/HEAD on /embed/* work from any Host, while /api/*, /, and POST stay blocked.
        embeds_enabled.store(true, Ordering::Release);
        for method in [Method::GET, Method::HEAD] {
            let (status, _) = guarded_send(
                &app,
                method.clone(),
                "/embed/now-playing.svg",
                &[("host", "public.example.com")],
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{method} /embed/now-playing.svg");
        }

        for (method, uri) in [
            (Method::POST, "/embed/now-playing.svg"),
            (Method::GET, "/api/action"),
            (Method::POST, "/api/action"),
            (Method::GET, "/"),
        ] {
            let (status, code) =
                guarded_send(&app, method.clone(), uri, &[("host", "public.example.com")]).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{method} {uri}");
            assert_eq!(code.as_deref(), Some("forbidden_host"));
        }
    }
}
