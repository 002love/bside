//! Optional Rich Presence for the desktop app running its own bside.
mod ipc;
mod stats;
#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, watch};

use super::embed::{EmbedHub, link::has_spotify_page};
use super::error::{ApiError, internal_error};
use super::router::AppState;
use crate::db::Database;
use crate::format::spotify_uri_to_url;
use crate::listen_along::{ListenAlongState, ListenAlongStatus};
use crate::pictures::picture_url;
use crate::spotify::PlayerSnapshot;
use stats::{DailyStat, Today, stats_url};

const APPLICATION_ID: &str = "1587288760847175763";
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
    stats_button: bool,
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
            stats_button: false,
        }
    }
}

struct Store {
    path: Arc<PathBuf>,
    settings: watch::Sender<Settings>,
    writing: Arc<Mutex<()>>,
    preview: watch::Receiver<Option<Activity>>,
    embeds: Arc<EmbedHub>,
}

pub(super) fn routes(app: &AppState, shutdown: Option<watch::Receiver<bool>>) -> Router<AppState> {
    let Some(mut shutdown) = shutdown.filter(|_| app.server_choice.is_some()) else {
        return Router::new().route(PATH, get(|| async { Json(Option::<Settings>::None) }));
    };
    let initial = Database::open(&app.db_path)
        .and_then(|db| db.get_setting_json::<Settings>(KEY))
        .ok()
        .flatten()
        .unwrap_or_default();
    let (tx, preview) = watch::channel(None);
    let (settings, rx) = watch::channel(initial);
    let store = Arc::new(Store {
        path: app.db_path.clone(),
        settings,
        writing: Arc::default(),
        preview: preview.clone(),
        embeds: app.embeds.clone(),
    });
    let app = app.clone();
    tokio::spawn(async move {
        // Dropping tx asks IPC to clear before shutdown completes.
        let observe = async {
            tokio::select! {
                _ = shutdown.wait_for(|done| *done) => {}
                _ = follow(&app, rx, tx) => {}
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

#[derive(Serialize)]
struct Preview {
    activity: Option<Activity>,
    stats_available: bool,
}

async fn preview_activity(State(store): State<Arc<Store>>) -> Json<Preview> {
    Json(Preview {
        activity: store.preview.borrow().clone(),
        stats_available: stats_url(&store.embeds).is_some(),
    })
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

async fn listen(
    app: &AppState,
    settings: &mut watch::Receiver<Settings>,
    tx: &watch::Sender<Option<Activity>>,
) {
    let mut player = app.player.subscribe();
    let mut along = app.listen_along.subscribe();
    let mut jam = app.jam.subscribe();
    let mut host = app.party.subscribe_guest_updates();
    let mut cards = app.embeds.relay().subscribe_wakes();
    let mut relay = app.embeds.relay().subscribe_status();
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
            || stats_url(&app.embeds),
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
            _ = cards.changed(), if config.stats_button => {}
            _ = relay.changed(), if config.stats_button => {}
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
    card_url: impl FnOnce() -> Option<String>,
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
    if config.stats_button
        && let Some(url) = card_url()
    {
        buttons.push(Button {
            label: "My music stats",
            url,
        });
    }
    let assets = track
        .cover_url
        .as_deref()
        .and_then(picture_url)
        .filter(|url| config.show_cover && url.query().is_none())
        .map(|url| Assets {
            large_image: url.into(),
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
