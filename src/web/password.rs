//! The optional password for the dashboard.
//!
//! Without one, everybody who can reach bside can use it. With one, the API asks for a signed
//! session cookie. The page itself and what party guests need stay open, see
//! [`needs_password`]. Only a salted hash is stored, next to the key that signs the cookies.

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{Context, Result};
use axum::http::{HeaderMap, header};
use chrono::Utc;
use hmac::{Hmac, Mac};
use oauth2::CsrfToken;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use tokio::sync::{Mutex, watch};
use tokio::time::Instant;

use super::guard::{constant_time_eq, is_forwarded_https};
use crate::db::Database;

const SETTINGS_KEY: &str = "dashboard_password";
pub(super) const MIN_CHARS: usize = 8;
/// Longer ones would only keep the hash busy.
const MAX_BYTES: usize = 1024;
/// What OWASP recommends for PBKDF2 with HMAC-SHA256.
const ROUNDS: u32 = if cfg!(test) { 2 } else { 600_000 };
const SESSION_SECS: i64 = 365 * 24 * 60 * 60;
/// Wrong passwords in a row before each further try has to wait.
const FREE_ATTEMPTS: u32 = 10;
const ATTEMPT_PAUSE: Duration = Duration::from_secs(10);

/// Browsers don't let a page on http replace a cookie that was set on https, and a bside behind
/// Tailscale Serve is often used both ways, so each has a cookie of its own.
pub(super) const COOKIE_HTTP: &str = "bside_session";
pub(super) const COOKIE_HTTPS: &str = "__Host-bside_session";

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Stored {
    salt: String,
    rounds: u32,
    hash: Vec<u8>,
    /// Signs the session cookies. It is new with every password, which ends all sessions.
    session_key: String,
}

impl Stored {
    fn new(password: &str) -> Self {
        let salt = random_secret();
        Self {
            hash: derive(password, &salt, ROUNDS),
            salt,
            rounds: ROUNDS,
            session_key: random_secret(),
        }
    }

    fn matches(&self, candidate: &str) -> bool {
        constant_time_eq(&derive(candidate, &self.salt, self.rounds), &self.hash)
    }

    /// `expires.signature`, the value of the session cookie.
    fn session(&self, now: i64) -> String {
        let expires = now + SESSION_SECS;
        format!("{expires}.{}", self.sign(expires))
    }

    fn accepts_session(&self, session: &str, now: i64) -> bool {
        let Some((expires, signature)) = session.split_once('.') else {
            return false;
        };
        let Ok(expires) = expires.parse::<i64>() else {
            return false;
        };
        expires > now && constant_time_eq(self.sign(expires).as_bytes(), signature.as_bytes())
    }

    fn sign(&self, expires: i64) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(self.session_key.as_bytes())
            .expect("HMAC takes a key of any length");
        mac.update(expires.to_string().as_bytes());
        let bytes = mac.finalize().into_bytes();
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }
}

fn random_secret() -> String {
    CsrfToken::new_random_len(32).secret().clone()
}

fn derive(password: &str, salt: &str, rounds: u32) -> Vec<u8> {
    let mut hash = vec![0; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(password.as_bytes(), salt.as_bytes(), rounds, &mut hash);
    hash
}

#[derive(Debug)]
pub(super) enum PasswordError {
    Wrong,
    TooManyAttempts { retry_after_secs: u64 },
    TooShort,
    TooLong,
    Storage(anyhow::Error),
}

#[derive(Default)]
struct Attempts {
    failed: u32,
    last_failure: Option<Instant>,
}

pub struct DashboardPassword {
    db_path: PathBuf,
    stored: RwLock<Option<Arc<Stored>>>,
    /// Ticks whenever the password changes, so that open event streams end and ask again.
    changes: watch::Sender<()>,
    /// Held while a password is checked or replaced: one at a time, since hashing is slow on
    /// purpose.
    attempts: Mutex<Attempts>,
}

impl DashboardPassword {
    pub fn load(db_path: &Path) -> Result<Self> {
        let db = Database::open(db_path)?;
        Self::load_from_db(&db, db_path)
    }

    pub fn load_from_db(db: &Database, db_path: &Path) -> Result<Self> {
        Ok(Self {
            db_path: db_path.to_path_buf(),
            stored: RwLock::new(read_from_db(db)?.map(Arc::new)),
            changes: watch::channel(()).0,
            attempts: Mutex::default(),
        })
    }

    pub fn is_set(&self) -> bool {
        self.current().is_some()
    }

    fn current(&self) -> Option<Arc<Stored>> {
        self.stored.read().unwrap().clone()
    }

    pub(super) fn subscribe(&self) -> watch::Receiver<()> {
        self.changes.subscribe()
    }

    /// Whether these headers carry a session, or none is needed.
    pub(super) fn lets_in(&self, headers: &HeaderMap) -> bool {
        let Some(stored) = self.current() else {
            return true;
        };
        let now = Utc::now().timestamp();
        session_cookies(headers).any(|session| stored.accepts_session(session, now))
    }

    /// Picks up a `bside password reset` that ran while the server was up.
    pub(super) async fn reload(self: &Arc<Self>) -> Result<()> {
        let this = Arc::clone(self);
        let stored = tokio::task::spawn_blocking(move || read(&this.db_path)).await??;
        self.replace(stored);
        Ok(())
    }

    fn replace(&self, next: Option<Stored>) {
        let mut stored = self.stored.write().unwrap();
        if stored.as_deref() != next.as_ref() {
            *stored = next.map(Arc::new);
            drop(stored);
            let _ = self.changes.send(());
        }
    }

    /// Checks a password and returns the `Set-Cookie` value that lets the browser in.
    pub(super) async fn unlock(
        self: &Arc<Self>,
        candidate: String,
        headers: &HeaderMap,
    ) -> Result<Option<String>, PasswordError> {
        let mut attempts = self.attempts.lock().await;
        self.reload().await.map_err(PasswordError::Storage)?;
        self.check(&mut attempts, candidate).await?;
        Ok(self.session_cookie(headers))
    }

    /// Sets, replaces or (with `next: None`) removes the password. Needs the current one if there
    /// is one. Returns the cookie for the browser that asked; all other browsers are out.
    pub(super) async fn change(
        self: &Arc<Self>,
        current: String,
        next: Option<String>,
        headers: &HeaderMap,
    ) -> Result<Option<String>, PasswordError> {
        if let Some(next) = &next {
            if next.chars().count() < MIN_CHARS {
                return Err(PasswordError::TooShort);
            }
            if next.len() > MAX_BYTES {
                return Err(PasswordError::TooLong);
            }
        }
        let mut attempts = self.attempts.lock().await;
        self.reload().await.map_err(PasswordError::Storage)?;
        self.check(&mut attempts, current).await?;

        let this = Arc::clone(self);
        let stored = tokio::task::spawn_blocking(move || {
            let stored = next.as_deref().map(Stored::new);
            write(&this.db_path, stored.as_ref()).map(|()| stored)
        })
        .await
        .map_err(anyhow::Error::from)
        .and_then(|result| result)
        .map_err(PasswordError::Storage)?;
        self.replace(stored);
        Ok(self.session_cookie(headers))
    }

    async fn check(&self, attempts: &mut Attempts, candidate: String) -> Result<(), PasswordError> {
        let Some(stored) = self.current() else {
            return Ok(());
        };
        if attempts.failed >= FREE_ATTEMPTS
            && let Some(last) = attempts.last_failure
            && let Some(wait) = ATTEMPT_PAUSE.checked_sub(last.elapsed())
            && !wait.is_zero()
        {
            return Err(PasswordError::TooManyAttempts {
                retry_after_secs: wait.as_secs().max(1),
            });
        }
        let matches = candidate.len() <= MAX_BYTES
            && tokio::task::spawn_blocking(move || stored.matches(&candidate))
                .await
                .map_err(|err| PasswordError::Storage(err.into()))?;
        if matches {
            *attempts = Attempts::default();
            Ok(())
        } else {
            attempts.failed += 1;
            attempts.last_failure = Some(Instant::now());
            Err(PasswordError::Wrong)
        }
    }

    fn session_cookie(&self, headers: &HeaderMap) -> Option<String> {
        let session = self.current()?.session(Utc::now().timestamp());
        Some(cookie(headers, &session, SESSION_SECS))
    }
}

/// Removes the stored password. A running server notices when someone opens its lock screen.
pub fn reset_password(db_path: &Path) -> Result<bool> {
    let was_set = read(db_path)?.is_some();
    if was_set {
        write(db_path, None)?;
    }
    Ok(was_set)
}

fn read(db_path: &Path) -> Result<Option<Stored>> {
    let db = Database::open(db_path)?;
    read_from_db(&db)
}

fn read_from_db(db: &Database) -> Result<Option<Stored>> {
    Ok(db
        .get_setting_json::<Option<Stored>>(SETTINGS_KEY)
        .context("Failed to read the dashboard password")?
        .flatten())
}

fn write(db_path: &Path, stored: Option<&Stored>) -> Result<()> {
    Database::open(db_path)?
        .set_setting_json(SETTINGS_KEY, &stored)
        .context("Failed to save the dashboard password")
}

fn cookie(headers: &HeaderMap, value: &str, max_age: i64) -> String {
    let (name, secure) = if is_forwarded_https(headers) {
        (COOKIE_HTTPS, "; Secure")
    } else {
        (COOKIE_HTTP, "")
    };
    format!("{name}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}")
}

/// The `Set-Cookie` value that ends the session of the browser that asked.
pub(super) fn expired_cookie(headers: &HeaderMap) -> String {
    cookie(headers, "", 0)
}

fn session_cookies(headers: &HeaderMap) -> impl Iterator<Item = &str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .filter(|(name, _)| *name == COOKIE_HTTP || *name == COOKIE_HTTPS)
        .map(|(_, value)| value)
}

/// Everything with data or controls in it. Open are the page itself, which has to load before it
/// can ask for the password, the questions about the password, and what party guests use, which
/// checks their room code.
pub(super) fn needs_password(path: &str) -> bool {
    let under = |prefix: &str| {
        path.strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    (under("/api") || under("/embed")) && !under("/api/password") && !under("/api/party/room")
}

#[cfg(test)]
mod tests {
    use super::*;

    use axum::Router;
    use axum::body::Body;
    use axum::http::{Method, Request, StatusCode};
    use axum::response::Response;
    use serde_json::{Value, json};
    use tokio_stream::StreamExt;
    use tower::ServiceExt;

    use crate::listen_along::ListenAlongManager;
    use crate::web::player_hub::HubPlayerAdapter;
    use crate::web::tests::{TEST_HOST, make_temp_db_path};
    use crate::web::{ApiToken, LiveHub, PlayerHub, RouterOptions, build_router_with_options};

    const FIRST: &str = "correct horse";
    const SECOND: &str = "battery staple";

    struct Server {
        app: Router,
        db_path: PathBuf,
    }

    impl Drop for Server {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.db_path);
        }
    }

    impl Server {
        fn new(label: &str) -> Self {
            Self::at(make_temp_db_path(label))
        }

        /// The whole dashboard, as `bside ui` serves it. Again on the same path is a restart.
        fn at(db_path: PathBuf) -> Self {
            let password = DashboardPassword::load(&db_path).expect("load password");
            Self::with(db_path, Some(Arc::new(password)))
        }

        fn with(db_path: PathBuf, password: Option<Arc<DashboardPassword>>) -> Self {
            let player = Arc::new(PlayerHub::new(true));
            let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
                Arc::clone(&player),
            ))));
            let app = build_router_with_options(
                db_path.clone(),
                db_path.with_extension("cache"),
                Arc::new(LiveHub::new(15, true)),
                player,
                listen_along,
                RouterOptions {
                    api_token: Some(ApiToken::from_cli(Some("native-client".to_string()))),
                    password,
                    ..Default::default()
                },
            );
            Self { app, db_path }
        }

        async fn send(
            &self,
            method: Method,
            uri: &str,
            headers: &[(&str, &str)],
            body: Value,
        ) -> Response {
            let mut request = Request::builder()
                .method(method)
                .uri(uri)
                .header(header::HOST, TEST_HOST)
                .header(header::CONTENT_TYPE, "application/json");
            for (name, value) in headers {
                request = request.header(*name, *value);
            }
            let body = Body::from(body.to_string());
            let response = self.app.clone().oneshot(request.body(body).unwrap()).await;
            response.expect("router response")
        }

        async fn get(&self, uri: &str, cookie: &str) -> StatusCode {
            self.send(Method::GET, uri, &[("cookie", cookie)], json!(null))
                .await
                .status()
        }

        async fn change(&self, current: &str, password: Option<&str>) -> Response {
            let body = json!({ "current": current, "password": password });
            self.send(Method::PUT, "/api/password", &[], body).await
        }

        async fn unlock(&self, password: &str) -> Response {
            let body = json!({ "password": password });
            self.send(Method::POST, "/api/password/unlock", &[], body)
                .await
        }

        async fn status(&self, cookie: &str) -> Value {
            let headers = [("cookie", cookie)];
            let response = self
                .send(Method::GET, "/api/password", &headers, json!(null))
                .await;
            body_json(response).await
        }
    }

    async fn body_json(response: Response) -> Value {
        let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
            .await
            .expect("read body");
        serde_json::from_slice(&bytes).expect("json body")
    }

    /// `name=value` of the cookie a response sets, as a browser would send it back.
    fn cookie_of(response: &Response) -> String {
        let set = response.headers()[header::SET_COOKIE].to_str().unwrap();
        set.split(';').next().unwrap().to_string()
    }

    #[tokio::test]
    async fn test_without_a_password_everything_is_open() {
        let server = Server::new("password-none");
        assert_eq!(server.get("/api/friends", "").await, StatusCode::OK);
        assert_eq!(
            server.status("").await,
            json!({ "available": true, "enabled": false, "unlocked": true, "serves_app": true })
        );
    }

    #[tokio::test]
    async fn test_password_locks_everyone_else_out() {
        let server = Server::new("password-lock");
        let response = server.change("", Some(FIRST)).await;
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let mine = cookie_of(&response);

        for uri in [
            "/api/friends",
            "/api/live",
            "/api/live/stream",
            "/api/auth/status",
            "/api/party",
            "/api/update",
            "/api/passwords",
            "/embed/overlay",
        ] {
            let response = server.send(Method::GET, uri, &[], json!(null)).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{uri}");
            let body = body_json(response).await;
            assert_eq!(body["code"], "password_required", "{uri}");
            assert_ne!(server.get(uri, &mine).await, StatusCode::UNAUTHORIZED);
        }
        for uri in [
            "/api/player/pause",
            "/api/auth/logout",
            "/api/update/install",
        ] {
            let response = server.send(Method::POST, uri, &[], json!(null)).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{uri}");
        }

        // The page has to load to ask for the password, and party guests have a code instead.
        assert_ne!(server.get("/", "").await, StatusCode::UNAUTHORIZED);
        assert_eq!(
            server.get("/api/party/room/ABCDEF", "").await,
            StatusCode::NOT_FOUND
        );
        // Native clients have a token of their own.
        let token = [("authorization", "Bearer native-client")];
        let response = server
            .send(Method::GET, "/api/friends", &token, json!(null))
            .await;
        assert_eq!(response.status(), StatusCode::OK);

        assert_eq!(server.status("").await["unlocked"], false);
        assert_eq!(server.status(&mine).await["unlocked"], true);
    }

    #[tokio::test]
    async fn test_unlock_and_lock_again() {
        let server = Server::new("password-unlock");
        server.change("", Some(FIRST)).await;

        let response = server.unlock("not it").await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(!response.headers().contains_key(header::SET_COOKIE));

        let response = server.unlock(FIRST).await;
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let set = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(set.contains("; HttpOnly") && set.contains("; SameSite=Strict"));
        assert!(!set.contains("Secure"));
        let session = cookie_of(&response);
        let among_others = format!("theme=dark; {session}; other=1");
        assert_eq!(
            server.get("/api/friends", &among_others).await,
            StatusCode::OK
        );

        // A restart keeps people signed in.
        let restarted = Server::at(server.db_path.clone());
        assert_eq!(
            restarted.get("/api/friends", &session).await,
            StatusCode::OK
        );

        let response = server
            .send(Method::POST, "/api/password/lock", &[], json!(null))
            .await;
        let set = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(set.starts_with("bside_session=;") && set.contains("Max-Age=0"));
    }

    #[tokio::test]
    async fn test_https_has_a_cookie_of_its_own() {
        let server = Server::new("password-https");
        server.change("", Some(FIRST)).await;
        let response = server
            .send(
                Method::POST,
                "/api/password/unlock",
                &[("x-forwarded-proto", "https")],
                json!({ "password": FIRST }),
            )
            .await;
        let set = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(set.starts_with("__Host-bside_session=") && set.ends_with("; Secure"));
        assert_eq!(
            server.get("/api/friends", &cookie_of(&response)).await,
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn test_changing_needs_the_old_password_and_ends_other_sessions() {
        let server = Server::new("password-change");
        let old = cookie_of(&server.change("", Some(FIRST)).await);

        for (current, next, expected) in [
            ("", Some(SECOND), "wrong_password"),
            ("nope", Some(SECOND), "wrong_password"),
            ("nope", None, "wrong_password"),
            (FIRST, Some("short"), "password_too_short"),
        ] {
            let body = body_json(server.change(current, next).await).await;
            assert_eq!(body["code"], expected);
        }
        assert_eq!(server.get("/api/friends", &old).await, StatusCode::OK);

        let new = cookie_of(&server.change(FIRST, Some(SECOND)).await);
        assert_eq!(
            server.get("/api/friends", &old).await,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(server.get("/api/friends", &new).await, StatusCode::OK);
        assert_eq!(server.unlock(FIRST).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(server.unlock(SECOND).await.status(), StatusCode::NO_CONTENT);

        // Without one, everything is open again.
        let response = server.change(SECOND, None).await;
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert_eq!(server.get("/api/friends", "").await, StatusCode::OK);
    }

    #[tokio::test]
    async fn test_open_streams_end_when_the_password_changes() {
        let server = Server::new("password-stream");
        let response = server
            .send(Method::GET, "/api/live/stream", &[], json!(null))
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut events = response.into_body().into_data_stream();
        assert!(events.next().await.is_some(), "the stream is live");

        server.change("", Some(FIRST)).await;
        let rest = async { while events.next().await.is_some() {} };
        tokio::time::timeout(Duration::from_secs(5), rest)
            .await
            .expect("the stream ends");
    }

    #[tokio::test]
    async fn test_reset_reaches_a_running_server() {
        let server = Server::new("password-reset");
        assert!(!reset_password(&server.db_path).expect("nothing to reset"));
        server.change("", Some(FIRST)).await;
        assert!(reset_password(&server.db_path).expect("reset"));

        // Opening the lock screen asks for the status, and that notices.
        assert_eq!(
            server.status("").await,
            json!({ "available": true, "enabled": false, "unlocked": true, "serves_app": true })
        );
        assert_eq!(server.get("/api/friends", "").await, StatusCode::OK);
    }

    #[tokio::test]
    async fn test_guessing_is_slowed_down() {
        let server = Server::new("password-guess");
        server.change("", Some(FIRST)).await;
        for _ in 0..FREE_ATTEMPTS {
            assert_eq!(server.unlock("guess").await.status(), StatusCode::FORBIDDEN);
        }
        let response = server.unlock(FIRST).await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        let wait = body_json(response).await["retry_after_secs"].as_u64();
        assert!(wait.is_some_and(|secs| (1..=10).contains(&secs)));

        // From here on only the clock of the limit has to move.
        tokio::time::pause();
        tokio::time::advance(ATTEMPT_PAUSE).await;
        tokio::time::resume();
        assert_eq!(server.unlock(FIRST).await.status(), StatusCode::NO_CONTENT);
        assert_eq!(server.unlock("guess").await.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn test_demo_and_desktop_cannot_be_locked() {
        let server = Server::with(make_temp_db_path("password-off"), None);
        assert_eq!(
            server.status("").await,
            json!({ "available": false, "enabled": false, "unlocked": true, "serves_app": true })
        );
        let response = server.change("", Some(FIRST)).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(server.get("/api/friends", "").await, StatusCode::OK);
    }

    #[test]
    fn test_sessions_expire_and_cannot_be_made_up() {
        let stored = Stored::new(FIRST);
        let session = stored.session(1_000);
        assert!(stored.accepts_session(&session, 1_000 + SESSION_SECS - 1));
        assert!(!stored.accepts_session(&session, 1_000 + SESSION_SECS));

        let (expires, signature) = session.split_once('.').unwrap();
        let later = expires.parse::<i64>().unwrap() + 1;
        for forged in [
            format!("{later}.{signature}"),
            format!("{expires}."),
            format!("{expires}.{}", Stored::new(FIRST).sign(later - 1)),
            signature.to_string(),
            String::new(),
        ] {
            assert!(!stored.accepts_session(&forged, 1_000), "{forged}");
        }
    }

    #[test]
    fn test_only_a_hash_is_stored() {
        let json = serde_json::to_string(&Stored::new(FIRST)).unwrap();
        assert!(!json.contains(FIRST));
        assert_ne!(Stored::new(FIRST).hash, Stored::new(FIRST).hash, "salted");
    }
}
