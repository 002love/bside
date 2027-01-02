//! Optional Rich Presence for the desktop app running its own bside.
mod ipc;
mod stats;
#[cfg(test)]
mod tests;

use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::routing::get;
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, watch};

use super::embed::link::has_spotify_page;
use super::error::{ApiError, internal_error};
use super::remote::Proxy;
use super::router::AppState;
use crate::db::Database;
use crate::format::spotify_uri_to_url;
use crate::listen_along::{ListenAlongState, ListenAlongStatus};
use crate::pictures::picture_url;
use crate::spotify::PlayerSnapshot;
use stats::{DailyStat, RemoteToday, Today};

const APPLICATION_ID: &str = "1587288760847175763";
const SMALL_IMAGE: &str = "icon-maskable-512";
const KEY: &str = "discord_presence";
const PATH: &str = "/discord/settings";

// Old rows contain a user-supplied application_id. Ignore it, retaining the original
// sharing choice without opting existing users into new links or statistics.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
struct Settings {
    enabled: bool,
    #[serde(default = "yes")]
    show_cover: bool,
    #[serde(default = "yes")]
    show_progress: bool,
    #[serde(default = "yes")]
    show_context: bool,
    #[serde(default)]
    daily_stat: DailyStat,
    #[serde(default)]
    spotify_button: bool,
    #[serde(default)]
    bside_button: bool,
}

fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            show_cover: true,
            show_progress: true,
            show_context: true,
            daily_stat: DailyStat::Off,
            spotify_button: true,
            bside_button: true,
        }
    }
}

struct Store {
    path: Arc<PathBuf>,
    settings: watch::Sender<Settings>,
    writing: Arc<Mutex<()>>,
    preview: watch::Receiver<Option<Activity>>,
}

pub(super) fn routes_with_db(
    app: &AppState,
    startup_db: Option<&Database>,
    shutdown: Option<watch::Receiver<bool>>,
) -> Router<AppState> {
    let Some(shutdown) = shutdown.filter(|_| app.server_choice.is_some()) else {
        return Router::new().route(PATH, get(|| async { Json(Option::<Settings>::None) }));
    };
    let app = app.clone();
    spawn_routes(
        app.db_path.as_ref().clone(),
        startup_db,
        shutdown,
        move |rx, tx| async move {
            follow(&app, rx, tx).await;
        },
    )
}

/// Rich Presence for the desktop app while it shows a remote bside server. Settings stay in this
/// computer's database and IPC talks to Discord here, while playback comes from the server's stream.
pub(super) fn remote_routes<S>(
    db_path: PathBuf,
    startup_db: Option<&Database>,
    proxy: Proxy,
    shutdown: watch::Receiver<bool>,
) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    spawn_routes(db_path, startup_db, shutdown, move |rx, tx| async move {
        follow_remote(proxy, rx, tx).await;
    })
}

fn spawn_routes<S, F, Fut>(
    db_path: PathBuf,
    startup_db: Option<&Database>,
    mut shutdown: watch::Receiver<bool>,
    run_follow: F,
) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
    F: FnOnce(watch::Receiver<Settings>, watch::Sender<Option<Activity>>) -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let initial = match startup_db {
        Some(db) => db.get_setting_json::<Settings>(KEY).ok().flatten(),
        None => Database::open(&db_path)
            .and_then(|db| db.get_setting_json::<Settings>(KEY))
            .ok()
            .flatten(),
    }
    .unwrap_or_default();
    let (tx, preview) = watch::channel(None);
    let (settings, rx) = watch::channel(initial);
    let store = Arc::new(Store {
        path: Arc::new(db_path),
        settings,
        writing: Arc::default(),
        preview: preview.clone(),
    });
    tokio::spawn(async move {
        // Dropping tx asks IPC to clear before shutdown completes.
        let observe = async {
            tokio::select! {
                _ = shutdown.wait_for(|done| *done) => {}
                _ = run_follow(rx, tx) => {}
            }
        };
        tokio::join!(observe, ipc::run(preview, ipc::connect));
        drop(shutdown);
    });
    Router::new()
        .route(PATH, get(current).put(save))
        .route("/discord/preview", get(preview_activity))
        .with_state(store)
}

async fn preview_activity(State(store): State<Arc<Store>>) -> Json<Option<Activity>> {
    Json(store.preview.borrow().clone())
}

async fn current(State(store): State<Arc<Store>>) -> Json<Settings> {
    Json(*store.settings.borrow())
}

async fn save(
    State(store): State<Arc<Store>>,
    Json(next): Json<Settings>,
) -> Result<Json<Settings>, (StatusCode, Json<ApiError>)> {
    // Keep publication and disk writes in the same order, even if the request is cancelled.
    let guard = store.writing.clone().lock_owned().await;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        Database::open(&store.path)?.set_setting_json(KEY, &next)?;
        store.settings.send_if_modified(|old| {
            if old == &next {
                return false;
            }
            *old = next;
            true
        });
        Ok(Json(next))
    })
    .await
    .map_err(|e| internal_error(e.into()))?
    .map_err(internal_error)
}

async fn follow(
    app: &AppState,
    mut settings: watch::Receiver<Settings>,
    tx: watch::Sender<Option<Activity>>,
) {
    while settings.wait_for(|s| s.enabled).await.is_ok() {
        if settings.has_changed().is_err() {
            return;
        }
        listen(app, &mut settings, &tx).await;
        tx.send_replace(None);
    }
}

const REMOTE_STREAM_PATH: &str = "/api/stream";
const REMOTE_FIRST_RETRY: Duration = Duration::from_secs(2);
const REMOTE_LAST_RETRY: Duration = Duration::from_secs(60);
const MAX_REMOTE_EVENT_BYTES: usize = 512 * 1024;

#[derive(Default)]
struct RemoteState {
    player: PlayerSnapshot,
    along: ListenAlongState,
    jam: bool,
    owner: Option<String>,
}

#[derive(Deserialize)]
struct RemoteJamEvent {
    #[serde(default)]
    role: String,
    #[serde(default)]
    sync: String,
}

#[derive(Deserialize)]
struct RemoteLiveEvent {
    account_profile: Option<RemoteAccountProfile>,
}

#[derive(Deserialize)]
struct RemoteAccountProfile {
    user_uri: String,
}

fn apply_remote_sse(event: &[u8], state: &mut RemoteState) -> bool {
    let Ok(text) = std::str::from_utf8(event) else {
        return false;
    };
    let mut kind: Option<&str> = None;
    let mut data_lines: Vec<&str> = Vec::new();
    for line in text.lines() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(rest) = line.strip_prefix("event:") {
            kind = Some(rest.trim());
        } else if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.strip_prefix(' ').unwrap_or(rest));
        }
    }
    if data_lines.is_empty() {
        return false;
    }
    let data = data_lines.join("\n");
    match kind {
        Some("player") => {
            if let Ok(snapshot) = serde_json::from_str::<PlayerSnapshot>(&data) {
                state.player = snapshot;
                return true;
            }
        }
        Some("listen_along") => {
            if let Ok(along) = serde_json::from_str::<ListenAlongState>(&data) {
                state.along = along;
                return true;
            }
        }
        Some("jam") => {
            if let Ok(jam) = serde_json::from_str::<RemoteJamEvent>(&data) {
                state.jam = !jam.role.is_empty()
                    && jam.role != "none"
                    && jam.sync != "stepped_out";
                return true;
            }
        }
        Some("snapshot") => {
            if let Ok(live) = serde_json::from_str::<RemoteLiveEvent>(&data) {
                let next_owner = live.account_profile.map(|p| p.user_uri);
                if state.owner != next_owner {
                    state.owner = next_owner;
                    return true;
                }
            }
        }
        _ => {}
    }
    false
}

fn split_sse_frame(unread: &mut Vec<u8>) -> Option<Vec<u8>> {
    let mut i = 0;
    while i + 1 < unread.len() {
        if unread[i] == b'\n' && unread[i + 1] == b'\n' {
            let frame = unread[..i].to_vec();
            unread.drain(..i + 2);
            return Some(frame);
        }
        if i + 3 < unread.len()
            && unread[i] == b'\r'
            && unread[i + 1] == b'\n'
            && unread[i + 2] == b'\r'
            && unread[i + 3] == b'\n'
        {
            let frame = unread[..i].to_vec();
            unread.drain(..i + 4);
            return Some(frame);
        }
        i += 1;
    }
    None
}

async fn follow_remote(
    proxy: Proxy,
    mut settings: watch::Receiver<Settings>,
    tx: watch::Sender<Option<Activity>>,
) {
    let mut session_rx = proxy.choice().subscribe_session();
    while settings.wait_for(|s| s.enabled).await.is_ok() {
        if settings.has_changed().is_err() {
            return;
        }
        let mut wait = REMOTE_FIRST_RETRY;
        loop {
            if !settings.borrow_and_update().enabled {
                break;
            }
            let _ = *session_rx.borrow_and_update();
            let connect = tokio::select! {
                res = proxy.get(REMOTE_STREAM_PATH) => res,
                changed = settings.changed() => {
                    if changed.is_err() { return; }
                    continue;
                }
            };
            match connect {
                Ok(answer)
                    if answer.status().is_success()
                        && answer
                            .headers()
                            .get(header::CONTENT_TYPE)
                            .is_some_and(|v| v.as_bytes().starts_with(b"text/event-stream")) =>
                {
                    wait = REMOTE_FIRST_RETRY;
                    listen_remote(&proxy, answer, &mut settings, &tx).await;
                    tx.send_replace(None);
                    if !settings.borrow().enabled {
                        break;
                    }
                }
                Ok(answer) if answer.status() == StatusCode::UNAUTHORIZED => {
                    tx.send_replace(None);
                    tokio::select! {
                        _ = tokio::time::sleep(REMOTE_LAST_RETRY) => {}
                        _ = session_rx.changed() => {}
                        changed = settings.changed() => {
                            if changed.is_err() { return; }
                        }
                    }
                    continue;
                }
                _ => {
                    tx.send_replace(None);
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                changed = settings.changed() => {
                    if changed.is_err() { return; }
                }
            }
            wait = (wait * 2).min(REMOTE_LAST_RETRY);
        }
        tx.send_replace(None);
    }
}

async fn listen_remote(
    proxy: &Proxy,
    mut answer: reqwest::Response,
    settings: &mut watch::Receiver<Settings>,
    tx: &watch::Sender<Option<Activity>>,
) {
    let mut state = RemoteState::default();
    let mut today = RemoteToday::default();
    let mut unread = Vec::new();
    let mut dirty = false;
    let mut expires_at_secs: Option<i64> = None;
    let mut refresh = false;

    loop {
        let config = *settings.borrow_and_update();
        if !config.enabled {
            return;
        }
        if dirty {
            dirty = false;
            let counting = config.daily_stat != DailyStat::Off && playing(&state.player);
            let stat = if counting {
                today
                    .label(proxy, state.owner.as_deref(), config.daily_stat)
                    .await
            } else {
                None
            };
            let now = Utc::now().timestamp_millis();
            let next = activity(
                &state.player,
                state.jam,
                &state.along,
                now,
                config,
                stat.as_deref(),
            );
            expires_at_secs = next.as_ref().and_then(|a| a.expires);
            refresh = counting && next.is_some();
            tx.send_if_modified(|old| match (&*old, &next) {
                (None, None) => false,
                (Some(a), Some(b)) if a.same_play(b) => false,
                _ => {
                    *old = next;
                    true
                }
            });
        }
        let now = Utc::now().timestamp_millis();
        let expires =
            expires_at_secs.map(|end| Duration::from_millis((end * 1000 - now).max(1) as u64));

        tokio::select! {
            changed = settings.changed() => {
                if changed.is_err() {
                    return;
                }
                dirty = true;
            }
            _ = tokio::time::sleep(today.until_refresh()), if refresh => {
                dirty = true;
            }
            _ = tokio::time::sleep(expires.unwrap_or_default()), if expires.is_some() => {
                dirty = true;
            }
            chunk = answer.chunk() => {
                match chunk {
                    Ok(Some(bytes)) => {
                        unread.extend_from_slice(&bytes);
                        if unread.len() > MAX_REMOTE_EVENT_BYTES {
                            return;
                        }
                        while let Some(frame) = split_sse_frame(&mut unread) {
                            if apply_remote_sse(&frame, &mut state) {
                                dirty = true;
                            }
                        }
                    }
                    Ok(None) | Err(_) => return,
                }
            }
        }
    }
}

async fn listen(
    app: &AppState,
    settings: &mut watch::Receiver<Settings>,
    tx: &watch::Sender<Option<Activity>>,
) {
    let mut player = app.player.subscribe();
    let mut along = app.listen_along.subscribe();
    let mut jam = app.jam.subscribe();
    let mut host = app.party.subscribe_guest_updates();
    let mut today = Today::default();
    loop {
        let config = *settings.borrow_and_update();
        if !config.enabled {
            return;
        }
        let snapshot = app.player.snapshot().await;
        let listening = app.listen_along.state().await;
        let counting = config.daily_stat != DailyStat::Off && playing(&snapshot);
        let stat = if counting {
            today.label(app, config.daily_stat).await
        } else {
            None
        };
        // A database read may have overlapped a pause, track change or settings edit.
        match settings.has_changed() {
            Err(_) => return,
            Ok(true) => continue,
            Ok(false) => {}
        }
        if !player.is_empty() {
            player = player.resubscribe();
            continue;
        }
        let now = Utc::now().timestamp_millis();
        let next = activity(
            &snapshot,
            app.jam.listening_together(),
            &listening,
            now,
            config,
            stat.as_deref(),
        );
        let expires = next
            .as_ref()
            .and_then(|a| a.expires)
            .map(|end| Duration::from_millis((end * 1000 - now).max(1) as u64));
        let refresh = counting && next.is_some();
        tx.send_if_modified(|old| match (&*old, &next) {
            (None, None) => false,
            (Some(a), Some(b)) if a.same_play(b) => false,
            _ => {
                *old = next;
                true
            }
        });
        // Refresh from the hubs even after a receiver lagged. A missing stop event should
        // never leave the last song on the profile indefinitely.
        tokio::select! {
            changed = settings.changed() => { if changed.is_err() { return; } }
            _ = tokio::time::sleep(today.until_refresh()), if refresh => {}
            _ = player.recv() => {}
            _ = along.recv() => {}
            _ = jam.changed() => {}
            _ = host.recv() => {}
            _ = tokio::time::sleep(expires.unwrap_or_default()), if expires.is_some() => {}
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Activity {
    #[serde(rename = "type")]
    kind: u8,
    name: &'static str,
    details: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    assets: Option<Assets>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamps: Option<Timestamps>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    buttons: Vec<Button>,
    #[serde(skip)]
    expires: Option<i64>,
    #[serde(skip)]
    uri: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Button {
    label: &'static str,
    url: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Assets {
    large_image: String,
    small_image: &'static str,
    small_text: &'static str,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Timestamps {
    start: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    end: Option<i64>,
}

impl Activity {
    fn same_play(&self, other: &Self) -> bool {
        self.uri == other.uri
            && self.details == other.details
            && self.state == other.state
            && self.assets == other.assets
            && self.buttons == other.buttons
            && match (&self.timestamps, &other.timestamps) {
                (Some(a), Some(b)) => {
                    a.start.abs_diff(b.start) <= 1
                        && match (a.end, b.end) {
                            (Some(a), Some(b)) => a.abs_diff(b) <= 1,
                            (None, None) => true,
                            _ => false,
                        }
                }
                (None, None) => true,
                _ => false,
            }
    }
}

fn playing(player: &PlayerSnapshot) -> bool {
    player.connected
        && player.is_playing
        && !player.is_paused
        && !player.is_buffering
        && player.track.is_some()
}

fn activity(
    player: &PlayerSnapshot,
    jam: bool,
    along: &ListenAlongState,
    now: i64,
    config: Settings,
    stat: Option<&str>,
) -> Option<Activity> {
    let track = player.track.as_ref()?;
    if !config.enabled || !playing(player) || track.name.trim().is_empty() {
        return None;
    }
    let position = player.estimated_position_ms(now);
    let duration = if player.duration_ms > 0 {
        player.end_ms(now)
    } else {
        track.duration_ms
    };
    if duration > 0 && position >= duration {
        return None;
    }
    let speed = if player.playback_speed.is_finite() && player.playback_speed > 0.0 {
        player.playback_speed
    } else {
        1.0
    };
    let elapsed = (position as f64 / speed) as i64;
    let end = (duration > 0).then(|| {
        let remaining = ((duration - position) as f64 / speed) as i64;
        now.saturating_add(remaining).saturating_add(999) / 1000
    });
    let context = if !config.show_context {
        ""
    } else if jam {
        "In a Jam"
    } else if along.active
        && matches!(
            along.status,
            ListenAlongStatus::Syncing | ListenAlongStatus::Synced
        )
    {
        "Listening along with a friend"
    } else {
        ""
    };
    let artists = track.all_artists.trim();
    let stat = stat.filter(|_| config.daily_stat != DailyStat::Off);
    let mut suffix = String::new();
    for extra in [context, stat.unwrap_or_default()] {
        if !extra.is_empty() {
            if !artists.is_empty() || !suffix.is_empty() {
                suffix.push_str(" · ");
            }
            suffix.push_str(extra);
        }
    }
    let mut state: String = artists.chars().take(128 - suffix.chars().count()).collect();
    state.push_str(&suffix);
    let mut buttons = Vec::new();
    if config.spotify_button && has_spotify_page(&track.uri) {
        buttons.push(Button {
            label: "Listen on Spotify",
            url: spotify_uri_to_url(&track.uri),
        });
    }
    if config.bside_button {
        buttons.push(Button {
            label: "Open bside",
            url: "https://bside.dentry.rocks/#open-bside".into(),
        });
    }
    let assets = track
        .cover_url
        .as_deref()
        .and_then(picture_url)
        .filter(|url| config.show_cover && url.query().is_none())
        .map(|url| Assets {
            large_image: url.into(),
            small_image: SMALL_IMAGE,
            small_text: "bside",
        });
    Some(Activity {
        kind: 2, // Listening
        name: "bside",
        buttons,
        expires: end,
        details: track.name.trim().chars().take(128).collect(),
        state,
        assets,
        timestamps: config.show_progress.then_some(Timestamps {
            start: (now - elapsed) / 1000,
            end,
        }),
        uri: track.uri.clone(),
    })
}
