//! Optional Rich Presence for the desktop app running its own bside.
mod ipc;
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

use super::error::{ApiError, internal_error};
use super::router::AppState;
use crate::db::Database;
use crate::listen_along::{ListenAlongState, ListenAlongStatus};
use crate::pictures::picture_url;
use crate::spotify::PlayerSnapshot;

const KEY: &str = "discord_presence";
const PATH: &str = "/discord/settings";

#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct Settings {
    enabled: bool,
    application_id: String,
}

impl Settings {
    fn valid(&self) -> bool {
        let id = &self.application_id;
        (!self.enabled && id.is_empty())
            || ((17..=20).contains(&id.len())
                && !id.starts_with('0')
                && id.parse::<u64>().is_ok()
                && id.bytes().all(|b| b.is_ascii_digit()))
    }
}

struct Store {
    path: Arc<PathBuf>,
    settings: watch::Sender<Settings>,
    writing: Arc<Mutex<()>>,
}

pub(super) fn routes(app: &AppState, shutdown: Option<watch::Receiver<bool>>) -> Router<AppState> {
    let Some(shutdown) = shutdown.filter(|_| app.server_choice.is_some()) else {
        return Router::new().route(PATH, get(|| async { Json(Option::<Settings>::None) }));
    };
    let initial = Database::open(&app.db_path)
        .and_then(|db| db.get_setting_json::<Settings>(KEY))
        .ok()
        .flatten()
        .filter(Settings::valid)
        .unwrap_or_else(|| Settings {
            enabled: false,
            application_id: option_env!("BSIDE_DISCORD_APPLICATION_ID")
                .unwrap_or_default()
                .into(),
        });
    let (settings, rx) = watch::channel(initial);
    let store = Arc::new(Store {
        path: app.db_path.clone(),
        settings,
        writing: Arc::default(),
    });
    tokio::spawn(run(app.clone(), rx, shutdown));
    Router::new()
        .route(PATH, get(current).put(save))
        .with_state(store)
}

async fn current(State(store): State<Arc<Store>>) -> Json<Settings> {
    Json(store.settings.borrow().clone())
}

async fn save(
    State(store): State<Arc<Store>>,
    Json(next): Json<Settings>,
) -> Result<Json<Settings>, (StatusCode, Json<ApiError>)> {
    if !next.valid() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(ApiError {
                error: "Enter the numeric application ID from Discord.".into(),
                code: Some("invalid_input".into()),
                retry_after_secs: None,
            }),
        ));
    }
    // Keep publication and disk writes in the same order, even if the request is cancelled.
    let guard = store.writing.clone().lock_owned().await;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        Database::open(&store.path)?.set_setting_json(KEY, &next)?;
        store.settings.send_if_modified(|old| {
            if old == &next {
                return false;
            }
            *old = next.clone();
            true
        });
        Ok(Json(next))
    })
    .await
    .map_err(|e| internal_error(e.into()))?
    .map_err(internal_error)
}

async fn run(
    app: AppState,
    mut settings: watch::Receiver<Settings>,
    mut shutdown: watch::Receiver<bool>,
) {
    loop {
        let config = settings.borrow_and_update().clone();
        if *shutdown.borrow() {
            return;
        }
        if !config.enabled {
            tokio::select! {
                _ = shutdown.changed() => return,
                changed = settings.changed() => if changed.is_err() { return; }
            }
            continue;
        }
        // Dropping the sender on exit, disable or ID change asks IPC to clear before returning.
        let (tx, rx) = watch::channel(None);
        let observe = async {
            tokio::select! {
                _ = shutdown.changed() => true,
                changed = settings.changed() => changed.is_err(),
                _ = follow(&app, tx) => true,
            }
        };
        let (stop, ()) = tokio::join!(observe, ipc::run(&config.application_id, rx, ipc::connect));
        if stop {
            return;
        }
    }
}

async fn follow(app: &AppState, tx: watch::Sender<Option<Activity>>) {
    let mut player = app.player.subscribe();
    let mut along = app.listen_along.subscribe();
    let mut jam = app.jam.subscribe();
    let mut host = app.party.subscribe_guest_updates();
    loop {
        let snapshot = app.player.snapshot().await;
        let listening = app.listen_along.state().await;
        let now = Utc::now().timestamp_millis();
        let next = activity(&snapshot, app.jam.listening_together(), &listening, now);
        let expires = next
            .as_ref()
            .and_then(|a| a.timestamps.end)
            .map(|end| Duration::from_millis((end * 1000 - now).max(1) as u64));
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
    details: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    assets: Option<Assets>,
    timestamps: Timestamps,
    #[serde(skip)]
    uri: String,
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
            && self.timestamps.start.abs_diff(other.timestamps.start) <= 1
            && match (self.timestamps.end, other.timestamps.end) {
                (Some(a), Some(b)) => a.abs_diff(b) <= 1,
                (None, None) => true,
                _ => false,
            }
    }
}

fn activity(
    player: &PlayerSnapshot,
    jam: bool,
    along: &ListenAlongState,
    now: i64,
) -> Option<Activity> {
    let track = player.track.as_ref()?;
    if !player.connected
        || !player.is_playing
        || player.is_paused
        || player.is_buffering
        || track.name.trim().is_empty()
    {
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
    let context = if jam {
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
    let suffix = if artists.is_empty() || context.is_empty() {
        context.into()
    } else {
        format!(" · {context}")
    };
    let mut state: String = artists.chars().take(128 - suffix.chars().count()).collect();
    state.push_str(&suffix);
    let assets = track
        .cover_url
        .as_deref()
        .and_then(picture_url)
        .filter(|url| url.query().is_none())
        .map(|url| Assets {
            large_image: url.into(),
        });
    Some(Activity {
        kind: 2, // Listening
        details: track.name.trim().chars().take(128).collect(),
        state,
        assets,
        timestamps: Timestamps {
            start: (now - elapsed) / 1000,
            end,
        },
        uri: track.uri.clone(),
    })
}
