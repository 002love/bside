use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::http::{Method, StatusCode, header};
use axum::response::{Html, Redirect};
use axum::routing::{any, get};
use axum::{Json, Router};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::time::timeout;

use super::{ServerChoice, find_server};
use crate::db::Database;
use crate::update::Distribution;
use crate::web::autostart::{Autostart, fake::FakeItems};
use crate::web::server::{start_desktop_server, start_embedded_server};
use crate::web::tests::make_temp_db_path;
use crate::web::{EmbeddedServerHandle, UiConfig};

const PASSWORD: &str = "correct horse";
const PAGE: &str = "text/html,application/xhtml+xml";
const SOON: Duration = Duration::from_secs(5);

/// One bside with a database of its own, which outlives a restart.
struct Bside {
    db_path: PathBuf,
    port: u16,
    autostart: Option<Arc<Autostart>>,
    handle: Option<EmbeddedServerHandle>,
}

impl Bside {
    fn config(db_path: &std::path::Path, port: u16) -> UiConfig {
        UiConfig {
            cache_dir: db_path.with_extension("cache"),
            db_path: db_path.to_path_buf(),
            port,
            offline: true,
            ..UiConfig::desktop_default()
        }
    }

    /// `bside ui` on a home server.
    async fn server(label: &str) -> Self {
        let mut server = Self::stopped(label);
        server.start_server().await;
        server
    }

    async fn start_server(&mut self) {
        let config = UiConfig {
            distribution: Distribution::Docker,
            password: true,
            keep_port: false,
            ..Self::config(&self.db_path, self.port)
        };
        self.started(start_embedded_server(config).await.expect("start the server"));
    }

    async fn app(label: &str) -> Self {
        let mut app = Self::stopped(label);
        app.start_app().await;
        app
    }

    async fn start_app(&mut self) {
        let config = UiConfig {
            autostart: self.autostart.clone(),
            ..Self::config(&self.db_path, 0)
        };
        self.started(start_desktop_server(config).await.expect("start the app"));
    }

    /// The app as the desktop shell runs it: it starts again when another bside was chosen.
    async fn restart_app(&mut self) {
        let choice = self.handle().server_choice.clone().expect("the app has a choice");
        timeout(SOON, choice.changed()).await.expect("a new choice");
        self.stop().await;
        self.start_app().await;
    }

    fn stopped(label: &str) -> Self {
        Self {
            db_path: make_temp_db_path(label),
            port: 0,
            autostart: None,
            handle: None,
        }
    }

    fn started(&mut self, handle: EmbeddedServerHandle) {
        self.port = handle.addr.port();
        self.handle = Some(handle);
    }

    async fn stop(&mut self) {
        self.handle.take().expect("it runs").shutdown().await;
    }

    fn handle(&self) -> &EmbeddedServerHandle {
        self.handle.as_ref().expect("it runs")
    }

    fn address(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        http.request(method, format!("{}{path}", self.address()))
    }

    async fn json(&self, method: Method, path: &str, body: Value) -> (StatusCode, Value) {
        let answer = self
            .request(method, path)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send()
            .await
            .expect("an answer");
        let status = answer.status();
        let text = answer.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    async fn get(&self, path: &str) -> (StatusCode, Value) {
        self.json(Method::GET, path, Value::Null).await
    }

    async fn page(&self, path: &str) -> (StatusCode, String) {
        let request = self.request(Method::GET, path).header(header::ACCEPT, PAGE);
        let answer = request.send().await.expect("a page");
        (answer.status(), answer.text().await.unwrap())
    }

    async fn connect_to(&mut self, server: &Bside) {
        let wish = json!({ "address": server.address() });
        let (status, answer) = self.json(Method::PUT, "/api/server", wish).await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(answer["address"], server.address());
        self.restart_app().await;
    }
}

impl Drop for Bside {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.db_path);
    }
}

/// Something that is not bside.
async fn website(app: Router) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    addr
}

#[tokio::test]
async fn the_app_shows_the_server_until_it_is_disconnected() {
    let server = Bside::server("remote-server").await;
    let mut app = Bside::app("remote-app").await;
    let (_, choice) = app.get("/api/server").await;
    assert_eq!(choice, json!({ "available": true, "address": null }));

    // A setting that each bside has for itself tells them apart.
    let muted = json!({ "muted_users": ["server"] });
    server.json(Method::PUT, "/api/notifications/settings", muted).await;
    let muted_in_app = async |app: &Bside| {
        let (_, answer) = app.get("/api/notifications/settings").await;
        answer["settings"]["muted_users"].clone()
    };
    assert_eq!(muted_in_app(&app).await, json!([]));

    let port = app.port;
    app.connect_to(&server).await;
    assert_eq!(app.port, port, "links and the window lead to the same place");
    assert_eq!(muted_in_app(&app).await, json!(["server"]));
    let (_, choice) = app.get("/api/server").await;
    assert_eq!(choice, json!({ "available": true, "address": server.address() }));

    // What is changed in the app is changed on the server.
    let muted = json!({ "muted_users": ["app"] });
    let (status, _) = app.json(Method::PUT, "/api/notifications/settings", muted).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(muted_in_app(&server).await, json!(["app"]));

    // Updates are about the app: the server is updated where it runs.
    assert_eq!(app.get("/api/update").await.1["method"], "download");
    assert_eq!(server.get("/api/update").await.1["method"], "command");

    let (status, _) = app.json(Method::DELETE, "/api/server", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    app.restart_app().await;
    assert_eq!(muted_in_app(&app).await, json!([]), "its own data is still there");
}

#[tokio::test]
async fn only_the_desktop_app_can_show_another_bside() {
    let server = Bside::server("remote-not-app").await;
    let (_, choice) = server.get("/api/server").await;
    assert_eq!(choice, json!({ "available": false, "address": null }));
    let wish = json!({ "address": "http://192.168.1.10:8787" });
    let (status, answer) = server.json(Method::PUT, "/api/server", wish).await;
    assert_eq!((status, &answer["code"]), (StatusCode::NOT_FOUND, &json!("not_the_app")));
    let (status, _) = server.json(Method::DELETE, "/api/server", Value::Null).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_password_is_entered_once_and_the_window_never_sees_the_session() {
    let mut server = Bside::server("remote-password").await;
    let set = json!({ "current": "", "password": PASSWORD });
    server.json(Method::PUT, "/api/password", set).await;
    let mut app = Bside::app("remote-password-app").await;
    app.connect_to(&server).await;

    let (status, answer) = app.get("/api/overview").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(answer["code"], "password_required");

    let unlock = app
        .request(Method::POST, "/api/password/unlock")
        .header(header::CONTENT_TYPE, "application/json")
        .body(json!({ "password": PASSWORD }).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(unlock.status(), StatusCode::NO_CONTENT);
    assert!(!unlock.headers().contains_key(header::SET_COOKIE));
    assert_eq!(app.get("/api/overview").await.0, StatusCode::OK);

    // Neither end has to be asked again after a restart.
    app.stop().await;
    app.start_app().await;
    server.stop().await;
    server.start_server().await;
    assert_eq!(app.get("/api/overview").await.0, StatusCode::OK);

    app.json(Method::POST, "/api/password/lock", Value::Null).await;
    assert_eq!(app.get("/api/overview").await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn notifications_of_the_server_reach_the_app() {
    let server = Bside::server("remote-notices").await;
    let set = json!({ "current": "", "password": PASSWORD });
    server.json(Method::PUT, "/api/password", set).await;
    let mut app = Bside::app("remote-notices-app").await;
    app.connect_to(&server).await;
    let mut shown = app.handle().notifications.subscribe();

    let unlock = json!({ "password": PASSWORD });
    app.json(Method::POST, "/api/password/unlock", unlock).await;
    let delivered = async {
        loop {
            let (_, answer) = app.json(Method::POST, "/api/notifications/test", Value::Null).await;
            if answer["delivered"] == true {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    timeout(SOON, delivered).await.expect("the app listens once it is let in");
    let notice = timeout(SOON, shown.recv()).await.expect("in time").unwrap();
    assert_eq!(notice.body, "Notifications are working");
}

#[tokio::test]
async fn the_page_knows_the_address_of_the_server() {
    // The page as it is written, because the web UI is not always built where the tests run.
    const DASHBOARD: &str = include_str!("../../../web/index.html");
    let server = website(
        Router::new()
            .route("/api/password", get(async || Json(json!({"unlocked": true, "serves_app": true}))))
            .fallback(async || Html(DASHBOARD)),
    )
    .await;
    let mut app = Bside::app("remote-page-app").await;
    let wish = json!({ "address": server.to_string() });
    let (status, _) = app.json(Method::PUT, "/api/server", wish).await;
    assert_eq!(status, StatusCode::OK);
    app.restart_app().await;

    let (status, page) = app.page("/jam?link=x").await;
    assert_eq!(status, StatusCode::OK);
    let meta = format!("<meta name=\"bside-server\" content=\"http://{server}\" />");
    assert!(page.contains(&meta), "{page}");
    assert_eq!(page.replacen(&meta, "", 1), DASHBOARD, "nothing else is changed");
}

#[tokio::test]
async fn a_server_that_is_away_is_explained_and_comes_back() {
    let mut server = Bside::server("remote-away").await;
    let mut app = Bside::app("remote-away-app").await;
    app.connect_to(&server).await;
    server.stop().await;

    let (status, page) = app.page("/").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(page.contains(&format!("<p>127.0.0.1:{} does not answer", server.port)));
    assert!(!page.contains("{{"), "{page}");
    let (status, answer) = app.get("/api/overview").await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(answer["code"], "server_unreachable");
    assert_eq!(app.get("/api/server").await.0, StatusCode::OK, "the way out still works");

    // An error would make the browser give up on the stream.
    let stream = app
        .request(Method::GET, "/api/live/stream")
        .header(header::ACCEPT, "text/event-stream")
        .send();
    let stream = tokio::spawn(stream);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!stream.is_finished());
    server.start_server().await;
    let mut stream = timeout(SOON, stream).await.expect("in time").unwrap().unwrap();
    assert_eq!(stream.status(), StatusCode::OK);
    let first = timeout(SOON, stream.chunk()).await.expect("in time").unwrap().unwrap();
    assert!(first.starts_with(b"event: snapshot"), "nothing holds events back");
}

#[tokio::test]
async fn nothing_but_the_window_gets_through() {
    let server = Bside::server("remote-guard").await;
    let mut app = Bside::app("remote-guard-app").await;
    app.connect_to(&server).await;
    let own = app.address();
    for (name, value, expected) in [
        (header::ORIGIN, "https://evil.example", StatusCode::FORBIDDEN),
        (header::HOST, "evil.example", StatusCode::FORBIDDEN),
        (header::ORIGIN, own.as_str(), StatusCode::OK),
    ] {
        for path in ["/api/live/refresh", "/api/server"] {
            let method = match path {
                "/api/server" => Method::DELETE,
                _ => Method::POST,
            };
            let request = app.request(method, path).header(&name, value);
            assert_eq!(request.send().await.unwrap().status(), expected, "{name}: {value} {path}");
        }
    }
}

#[tokio::test]
async fn cookies_and_paths_go_nowhere_else() {
    use std::sync::{Arc, Mutex};
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    let echo = any(move |request: axum::extract::Request| {
        let headers = request.headers();
        let text = |name: &str| headers.get(name).map(|value| value.to_str().unwrap().to_string());
        log.lock().unwrap().push((
            request.uri().to_string(),
            text("host").unwrap(),
            text("cookie"),
            text("x-forwarded-for"),
        ));
        async { ([(header::SET_COOKIE, "bside_party_guest=1; Path=/")], "ok") }
    });
    let addr = website(
        Router::new()
            .route("/api/password", get(async || Json(json!({"unlocked": true, "serves_app": true}))))
            .fallback(echo),
    )
    .await;

    let mut app = Bside::app("remote-cookies").await;
    let wish = json!({ "address": addr.to_string() });
    let (status, _) = app.json(Method::PUT, "/api/server", wish).await;
    assert_eq!(status, StatusCode::OK);
    app.restart_app().await;
    let choice = app.handle().server_choice.clone().unwrap();
    let session = "__Host-bside_session=1.a".to_string();
    choice.remember_session(Some(session.clone())).await.unwrap();

    seen.lock().unwrap().clear();
    let answer = app
        .request(Method::GET, "//evil.example/x?y=%20z")
        .header(header::COOKIE, "jupyter=secret; bside_party_guest=7; bside_session=forged")
        .header("x-forwarded-for", "1.2.3.4")
        .send()
        .await
        .unwrap();
    assert_eq!(answer.headers()[header::SET_COOKIE], "bside_party_guest=1; Path=/");
    let (path, host, cookie, forwarded) = seen
        .lock()
        .unwrap()
        .iter()
        .find(|(path, ..)| path.contains("evil"))
        .cloned()
        .expect("the server was asked");
    assert_eq!((path.as_str(), host), ("//evil.example/x?y=%20z", addr.to_string()));
    assert_eq!(cookie, Some(format!("bside_party_guest=7; {session}")));
    assert_eq!(forwarded, None);
}

#[tokio::test]
async fn an_address_that_cannot_work_is_refused_with_the_reason() {
    let page = website(Router::new().fallback(async || "<html>Sign in</html>")).await;
    let old = website(Router::new().route(
        "/api/password",
        get(async || Json(json!({ "available": true, "enabled": false, "unlocked": true }))),
    ))
    .await;
    let older = website(Router::new().fallback(async || {
        (StatusCode::NOT_FOUND, Json(json!({ "error": "API endpoint not found" })))
    }))
    .await;
    let picky = website(Router::new().fallback(async || {
        let refusal = json!({ "error": "Host header", "code": "forbidden_host" });
        (StatusCode::FORBIDDEN, Json(refusal))
    }))
    .await;
    let asleep = website(Router::new().fallback(async || StatusCode::BAD_GATEWAY)).await;
    let nobody = {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        listener.local_addr().unwrap()
    };

    for (addr, code) in [
        (page, "not_bside"),
        (old, "server_too_old"),
        (older, "server_too_old"),
        (picky, "refused"),
        (asleep, "no_answer"),
        (nobody, "no_answer"),
    ] {
        let err = find_server(&addr.to_string(), 1).await.unwrap_err();
        assert_eq!(err.code(), code, "{err:?}");
    }

    let app = Bside::app("remote-refused").await;
    let wish = json!({ "address": app.address() });
    let (status, answer) = app.json(Method::PUT, "/api/server", wish).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(answer["code"], "this_app");
    assert_eq!(app.get("/api/server").await.1["address"], Value::Null);
}

#[tokio::test]
async fn a_redirect_leads_to_the_address_that_is_kept() {
    let server = Bside::server("remote-redirect").await;
    let target = format!("{}/api/password", server.address());
    let front = website(Router::new().fallback(async move || Redirect::permanent(&target))).await;
    let found = find_server(&format!("http://{front}/"), 1).await;
    assert_eq!(found, Ok(server.address()));
}

#[test]
fn a_stored_address_that_makes_no_sense_does_not_lock_anyone_out() {
    let db_path = make_temp_db_path("remote-broken");
    let db = Database::open(&db_path).unwrap();
    db.set_setting_json(super::SETTINGS_KEY, &json!({ "address": "nonsense" })).unwrap();
    drop(db);
    let choice = ServerChoice::load(db_path.clone(), 1).unwrap();
    assert_eq!((choice.address(), choice.server()), (None, None));
    let _ = std::fs::remove_file(db_path);
}

#[tokio::test]
async fn the_app_starts_with_the_computer_whichever_bside_it_shows() {
    let server = Bside::server("autostart-server").await;
    let mut app = Bside::stopped("autostart-app");
    let items = FakeItems::default();
    // From a version that opened its window.
    items.get().entry = Some("bside".to_string());
    items.get().command = "bside --background".to_string();
    let autostart = Autostart::new(app.db_path.clone(), Box::new(items.clone()));
    app.autostart = Some(autostart.into());
    app.start_app().await;
    assert_eq!(items.get().entry.as_deref(), Some("bside --background"));

    let switched = |enabled: bool| (StatusCode::OK, json!({"available": true, "enabled": enabled}));
    let switch = |enabled: bool| json!({ "enabled": enabled });
    assert_eq!(app.get("/api/autostart").await, switched(true));
    let answer = app.json(Method::PUT, "/api/autostart", switch(false)).await;
    assert_eq!(answer, switched(false));
    assert_eq!(items.get().entry, None);

    let address = json!({ "address": server.address() });
    let (status, _) = app.json(Method::PUT, "/api/server", address).await;
    assert_eq!(status, StatusCode::OK);
    app.restart_app().await;
    // It is still about this computer, and the server hears nothing of it.
    let answer = app.json(Method::PUT, "/api/autostart", switch(true)).await;
    assert_eq!(answer, switched(true));
    assert!(items.get().entry.is_some());

    items.get().broken = true;
    let (status, _) = app.json(Method::PUT, "/api/autostart", switch(false)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(app.get("/api/autostart").await, switched(true));
}

#[tokio::test]
async fn only_the_app_can_start_with_the_computer() {
    let server = Bside::server("autostart-none").await;
    let (status, answer) = server.get("/api/autostart").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer, json!({"available": false, "enabled": false}));
    let change = json!({ "enabled": true });
    let (status, _) = server.json(Method::PUT, "/api/autostart", change).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// A kept connection can be dead without anybody knowing, for example after the server restarted.
#[tokio::test]
async fn a_dead_connection_costs_nobody_an_answer_and_repeats_no_change() {
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&asked);
    tokio::spawn(async move {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = vec![0; 8192];
            let read = socket.read(&mut request).await.unwrap_or(0);
            let text = String::from_utf8_lossy(&request[..read]).into_owned();
            let line = text.lines().next().unwrap_or_default().to_string();
            let is_first = !log.lock().unwrap().contains(&line);
            log.lock().unwrap().push(line.clone());
            // Takes a question for the first time and goes away without a word.
            if line.contains("/api/thing") && is_first {
                continue;
            }
            let body = r#"{"unlocked":true,"serves_app":true}"#;
            let answer = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(answer.as_bytes()).await;
        }
    });
    let mut app = Bside::app("remote-dead-connection").await;
    let wish = json!({ "address": addr.to_string() });
    assert_eq!(app.json(Method::PUT, "/api/server", wish).await.0, StatusCode::OK);
    app.restart_app().await;

    assert_eq!(app.get("/api/thing").await.0, StatusCode::OK);
    let change = app.json(Method::POST, "/api/thing", json!({})).await;
    assert_eq!(change.0, StatusCode::BAD_GATEWAY, "it may have arrived");
    let times = |line: &str| asked.lock().unwrap().iter().filter(|asked| asked.starts_with(line)).count();
    assert_eq!((times("GET /api/thing"), times("POST /api/thing")), (2, 1));
}

#[tokio::test]
async fn remote_soloist_pair_code_proxy_handles_password_unlock_and_errors() {
    use std::sync::Mutex;

    use axum::routing::post;
    use url::Url;

    use super::Proxy;
    use crate::soloist::pairing::{MintedPairCode, RemotePairError, RemotePairingClient};

    // 1. Against a real password-protected Bside server:
    //    - Before unlock -> Unauthorized (401)
    //    - Unlock via desktop proxy -> subscribe_session wakes immediately
    //    - After unlock -> passes RequestGuard & password cookie, reaches handler -> NoSession (503)
    let server = Bside::server("remote-pair-password").await;
    let set = json!({ "current": "", "password": PASSWORD });
    server.json(Method::PUT, "/api/password", set).await;

    let mut app = Bside::app("remote-pair-password-app").await;
    app.connect_to(&server).await;

    let choice = app.handle().server_choice.clone().unwrap();
    let proxy = Proxy::new(Url::parse(&server.address()).unwrap(), Arc::clone(&choice)).unwrap();
    let mut session_rx = proxy.subscribe_session();

    let err = proxy
        .mint_pair_code("cid", "jkt", "chal")
        .await
        .expect_err("locked server must reject unauthenticated pair-code");
    assert!(matches!(err, RemotePairError::Unauthorized), "got {err:?}");

    let unlock = app
        .request(Method::POST, "/api/password/unlock")
        .header(header::CONTENT_TYPE, "application/json")
        .body(json!({ "password": PASSWORD }).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(unlock.status(), StatusCode::NO_CONTENT);
    timeout(SOON, session_rx.changed())
        .await
        .expect("session change should notify promptly")
        .unwrap();

    let err = proxy
        .mint_pair_code("cid", "jkt", "chal")
        .await
        .expect_err("offline server has no Spotify session");
    assert!(matches!(err, RemotePairError::NoSession), "got {err:?}");

    // 2. Against a mock remote server returning every mapped status code & checking headers:
    let next_response = Arc::new(Mutex::new((StatusCode::OK, json!({}))));
    let seen_headers = Arc::new(Mutex::new(None::<(Option<String>, Option<String>, Option<String>, Option<String>)>));

    let mock_addr = website(Router::new().route(
        "/api/soloist/pair-code",
        post({
            let next_response = Arc::clone(&next_response);
            let seen_headers = Arc::clone(&seen_headers);
            move |req: axum::extract::Request| {
                let next_response = Arc::clone(&next_response);
                let seen_headers = Arc::clone(&seen_headers);
                async move {
                    let h = req.headers();
                    let get = |name: &str| h.get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
                    *seen_headers.lock().unwrap() = Some((
                        get("cookie"),
                        get("origin"),
                        get("sec-fetch-site"),
                        get("content-type"),
                    ));
                    let (status, body) = next_response.lock().unwrap().clone();
                    (status, Json(body))
                }
            }
        }),
    ))
    .await;

    let mock_proxy = Proxy::new(
        Url::parse(&format!("http://{mock_addr}")).unwrap(),
        Arc::clone(&choice),
    )
    .unwrap();

    *next_response.lock().unwrap() = (
        StatusCode::OK,
        json!({ "username": "alice", "code": "single-use-code" }),
    );
    let minted = mock_proxy
        .mint_pair_code("cid", "jkt", "chal")
        .await
        .expect("200 OK should parse MintedPairCode");
    assert_eq!(
        minted,
        MintedPairCode {
            username: "alice".to_string(),
            code: "single-use-code".to_string(),
        }
    );
    let (cookie, origin, sec_fetch_site, content_type) = seen_headers.lock().unwrap().clone().unwrap();
    assert!(cookie.is_some(), "stored remote session cookie should be sent");
    assert_eq!(origin, None, "must not spoof Origin");
    assert_eq!(sec_fetch_site, None, "must not spoof Sec-Fetch-Site");
    assert!(
        content_type.as_deref().is_some_and(|v| v.starts_with("application/json")),
        "expected application/json, got {content_type:?}"
    );

    *next_response.lock().unwrap() = (StatusCode::NOT_FOUND, json!({ "error": "not found" }));
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Unsupported)
    ));

    *next_response.lock().unwrap() = (StatusCode::METHOD_NOT_ALLOWED, json!({}));
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Unsupported)
    ));

    *next_response.lock().unwrap() = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "error": "busy", "code": "rate_limited" }),
    );
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Rejected("rate_limited"))
    ));

    *next_response.lock().unwrap() = (
        StatusCode::UNPROCESSABLE_ENTITY,
        json!({ "error": "declined", "code": "declined" }),
    );
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Rejected("declined"))
    ));

    *next_response.lock().unwrap() = (
        StatusCode::SERVICE_UNAVAILABLE,
        json!({ "error": "not connected", "code": "no_session" }),
    );
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::NoSession)
    ));

    // A plain 503 from a reverse proxy (without code == "no_session") is Transient.
    *next_response.lock().unwrap() = (StatusCode::SERVICE_UNAVAILABLE, json!({}));
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Transient(_))
    ));

    *next_response.lock().unwrap() = (
        StatusCode::BAD_GATEWAY,
        json!({ "error": "failed", "code": "pair_failed" }),
    );
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Transient(_))
    ));

    // 403 Forbidden (e.g. forbidden_host / WAF) must NOT spin as Unauthorized waiting for unlock.
    *next_response.lock().unwrap() = (
        StatusCode::FORBIDDEN,
        json!({ "error": "forbidden", "code": "forbidden_host" }),
    );
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Transient(_))
    ));

    // Redirects (Proxy disables following redirects) and incomplete 200 payloads are Transient.
    *next_response.lock().unwrap() = (StatusCode::FOUND, json!({}));
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Transient(_))
    ));

    *next_response.lock().unwrap() = (
        StatusCode::OK,
        json!({ "username": "", "code": "single-use-code" }),
    );
    assert!(matches!(
        mock_proxy.mint_pair_code("cid", "jkt", "chal").await,
        Err(RemotePairError::Transient(_))
    ));
}

#[tokio::test]
async fn discord_presence_requires_opt_in_and_persists_only_on_the_desktop() {
    let path = "/api/discord/settings";
    let mut app = Bside::app("discord").await;
    let mut settings = app.get(path).await.1;
    assert_eq!(settings["enabled"], false);
    assert!(settings.get("application_id").is_none());
    assert_eq!(settings["daily_stat"], "off");
    assert_eq!(settings["bside_button"], true);
    assert_eq!(settings["spotify_button"], true);
    settings["daily_stat"] = json!("minutes");
    settings["show_context"] = json!(false);
    settings["bside_button"] = json!(false);
    assert_eq!(app.get("/api/discord/preview").await.1, Value::Null);
    for enabled in [true, false] {
        settings["enabled"] = json!(enabled);
        assert_eq!(
            app.json(Method::PUT, path, settings.clone()).await.0,
            StatusCode::OK
        );
        app.stop().await;
        app.start_app().await;
        assert_eq!(app.get(path).await.1, settings);
    }
    app.stop().await;
    let mut server = Bside::server("discord-server").await;
    assert_eq!(server.get(path).await, (StatusCode::OK, Value::Null));
    assert_eq!(
        server.json(Method::PUT, path, settings.clone()).await.0,
        StatusCode::METHOD_NOT_ALLOWED
    );

    // Connecting the desktop app to a remote server keeps Discord Rich Presence available locally.
    app.start_app().await;
    app.connect_to(&server).await;
    assert_eq!(app.get(path).await, (StatusCode::OK, settings.clone()));
    settings["enabled"] = json!(true);
    assert_eq!(
        app.json(Method::PUT, path, settings.clone()).await.0,
        StatusCode::OK
    );
    assert_eq!(app.get("/api/discord/preview").await.0, StatusCode::OK);
    app.stop().await;
    app.start_app().await;
    assert_eq!(app.get(path).await, (StatusCode::OK, settings));
    app.stop().await;
    server.stop().await;
}
