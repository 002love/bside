//! System-wide keyboard shortcuts backed by `tauri-plugin-global-shortcut`.
//!
//! Shortcuts fire even when the window is hidden in the tray, and work identically whether the
//! desktop app runs its own local bside or proxies a remote bside server.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use bside::web::{GlobalShortcutBackend, HotkeyAction, HotkeyBindings};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Wry, plugin::TauriPlugin};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use url::Url;

use crate::AppState;

const API_TIMEOUT: Duration = Duration::from_secs(10);

/// Shared dispatch table between the plugin's key handler and [`TauriShortcutBackend`].
#[derive(Default)]
pub struct HotkeyDispatch {
    by_id: Mutex<HashMap<u32, HotkeyAction>>,
    last_listen_along: Mutex<Option<String>>,
    http: reqwest::Client,
}

impl HotkeyDispatch {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(API_TIMEOUT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            by_id: Mutex::new(HashMap::new()),
            last_listen_along: Mutex::new(None),
            http,
        }
    }

    fn action_for(&self, id: u32) -> Option<HotkeyAction> {
        self.by_id
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&id)
            .copied()
    }

    fn replace_all(&self, next: HashMap<u32, HotkeyAction>) {
        *self.by_id.lock().unwrap_or_else(PoisonError::into_inner) = next;
    }

    fn remember_listen_along(&self, user_uri: String) {
        *self
            .last_listen_along
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(user_uri);
    }

    fn last_listen_along(&self) -> Option<String> {
        self.last_listen_along
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

pub fn plugin() -> TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let Some(dispatch) = app.try_state::<Arc<HotkeyDispatch>>() else {
                return;
            };
            let Some(action) = dispatch.action_for(shortcut.id()) else {
                return;
            };
            let app = app.clone();
            let dispatch = Arc::clone(dispatch.inner());
            tauri::async_runtime::spawn(async move {
                run_action(&app, &dispatch, action).await;
            });
        })
        .build()
}

pub fn backend(app: AppHandle, dispatch: Arc<HotkeyDispatch>) -> Box<dyn GlobalShortcutBackend> {
    Box::new(TauriShortcutBackend { app, dispatch })
}

struct TauriShortcutBackend {
    app: AppHandle,
    dispatch: Arc<HotkeyDispatch>,
}

impl GlobalShortcutBackend for TauriShortcutBackend {
    fn apply(&self, bindings: &HotkeyBindings) -> BTreeMap<HotkeyAction, String> {
        let mut errors = BTreeMap::new();
        let mut registered = HashMap::new();

        let _ = self.app.global_shortcut().unregister_all();

        for (action, raw) in bindings.iter() {
            let shortcut: Shortcut = match raw.parse() {
                Ok(shortcut) => shortcut,
                Err(err) => {
                    errors.insert(action, format!("Unsupported shortcut: {err}"));
                    continue;
                }
            };
            match self.app.global_shortcut().register(shortcut) {
                Ok(()) => {
                    registered.insert(shortcut.id(), action);
                }
                Err(err) => {
                    errors.insert(action, friendly_register_error(&err.to_string()));
                }
            }
        }

        self.dispatch.replace_all(registered);
        errors
    }

    fn suspend(&self) {
        let _ = self.app.global_shortcut().unregister_all();
        self.dispatch.replace_all(HashMap::new());
    }

    fn platform(&self) -> &'static str {
        if cfg!(target_os = "macos") {
            "macos"
        } else if cfg!(windows) {
            "windows"
        } else if cfg!(target_os = "linux") {
            "linux"
        } else {
            "unknown"
        }
    }

    fn platform_note(&self) -> Option<String> {
        #[cfg(target_os = "linux")]
        {
            if is_wayland_session() {
                return Some(
                    "On Wayland, your compositor may block global shortcuts while bside is in the background. If a shortcut does not fire, bind it in your compositor or use an X11 session."
                        .to_string(),
                );
            }
        }
        None
    }
}

#[cfg(target_os = "linux")]
pub fn is_wayland_session() -> bool {
    std::env::var("XDG_SESSION_TYPE")
        .ok()
        .is_some_and(|v| v.eq_ignore_ascii_case("wayland"))
        || std::env::var_os("WAYLAND_DISPLAY").is_some()
}

fn friendly_register_error(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("already registered") || lower.contains("in use") || lower.contains("busy") {
        return "Already in use by another app or the system.".to_string();
    }
    if lower.contains("wayland") || lower.contains("display") || lower.contains("x11") {
        return "Could not register in this desktop session.".to_string();
    }
    format!("Could not register this shortcut ({raw}).")
}

async fn run_action(app: &AppHandle, dispatch: &HotkeyDispatch, action: HotkeyAction) {
    if action == HotkeyAction::ToggleMini {
        crate::mini::toggle(app);
        return;
    }
    if action == HotkeyAction::ToggleWindow {
        toggle_window(app);
        return;
    }

    let Some(dashboard) = app
        .try_state::<AppState>()
        .map(|state| state.dashboard.clone())
    else {
        return;
    };

    let result = match action {
        HotkeyAction::PlayPause => post_empty(&dispatch.http, &dashboard, "/api/player/toggle").await,
        HotkeyAction::NextTrack => post_empty(&dispatch.http, &dashboard, "/api/player/next").await,
        HotkeyAction::PreviousTrack => {
            post_empty(&dispatch.http, &dashboard, "/api/player/previous").await
        }
        HotkeyAction::ToggleLike => toggle_like(app, &dispatch.http, &dashboard).await,
        HotkeyAction::ListenAlong => toggle_listen_along(app, dispatch, &dashboard).await,
        HotkeyAction::ToggleWindow | HotkeyAction::ToggleMini => Ok(()),
    };

    if let Err(err) = result {
        eprintln!("[warn] Global shortcut {} failed: {err}", action.label());
    }
}

fn toggle_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        if visible && !minimized {
            #[cfg(target_os = "macos")]
            crate::fullscreen::hide(&window.as_ref().window());
            #[cfg(not(target_os = "macos"))]
            let _ = window.hide();
            return;
        }
    }
    crate::show_main_window(app);
}

fn api_url(base: &Url, path: &str, query: Option<&str>) -> Url {
    let mut url = base.clone();
    url.set_path(path);
    url.set_query(query);
    url
}

async fn post_empty(http: &reqwest::Client, base: &Url, path: &str) -> Result<(), String> {
    let response = http
        .post(api_url(base, path, None))
        .header("content-type", "application/json")
        .body("{}")
        .send()
        .await
        .map_err(|err| err.to_string())?;
    if !response.status().is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(extract_error(&text).unwrap_or_else(|| "Request failed".to_string()));
    }
    Ok(())
}

pub(crate) async fn get_json(
    http: &reqwest::Client,
    base: &Url,
    path: &str,
    query: Option<&str>,
) -> Result<Value, String> {
    let response = http
        .get(api_url(base, path, query))
        .send()
        .await
        .map_err(|err| err.to_string())?;
    let status = response.status();
    let text = response.text().await.map_err(|err| err.to_string())?;
    if !status.is_success() {
        return Err(extract_error(&text).unwrap_or_else(|| format!("HTTP {status}")));
    }
    serde_json::from_str(&text).map_err(|err| err.to_string())
}

pub(crate) async fn post_json(
    http: &reqwest::Client,
    base: &Url,
    path: &str,
    body: &Value,
) -> Result<Value, String> {
    let payload = serde_json::to_vec(body).map_err(|err| err.to_string())?;
    let response = http
        .post(api_url(base, path, None))
        .header("content-type", "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|err| err.to_string())?;
    let status = response.status();
    let text = response.text().await.map_err(|err| err.to_string())?;
    if !status.is_success() {
        return Err(extract_error(&text).unwrap_or_else(|| format!("HTTP {status}")));
    }
    serde_json::from_str(&text).map_err(|err| err.to_string())
}

async fn toggle_like(app: &AppHandle, http: &reqwest::Client, base: &Url) -> Result<(), String> {
    let player = get_json(http, base, "/api/player", None).await?;
    let Some(track) = player.get("track").filter(|t| !t.is_null()) else {
        notify(app, "Nothing is playing", "");
        return Ok(());
    };
    let Some(uri) = track.get("uri").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        notify(app, "Nothing is playing", "");
        return Ok(());
    };
    let name = track.get("name").and_then(Value::as_str).unwrap_or("");
    let artist = track.get("all_artists").and_then(Value::as_str).unwrap_or("");
    let track_line = if !name.is_empty() && !artist.is_empty() {
        format!("{name} — {artist}")
    } else {
        name.to_string()
    };

    let mut liked_url = api_url(base, "/api/library/liked", None);
    liked_url.query_pairs_mut().append_pair("uris", uri);
    let liked_resp = http
        .get(liked_url)
        .send()
        .await
        .map_err(|err| err.to_string())?;
    let liked_text = liked_resp.text().await.map_err(|err| err.to_string())?;
    let liked_json: Value = serde_json::from_str(&liked_text).unwrap_or(Value::Null);
    let is_saved = liked_json
        .get("saved")
        .and_then(Value::as_array)
        .is_some_and(|list| list.iter().any(|v| v.as_str() == Some(uri)));

    let next_saved = !is_saved;
    match post_json(
        http,
        base,
        "/api/library/liked",
        &json!({ "uris": [uri], "saved": next_saved }),
    )
    .await
    {
        Ok(_) => {
            let title = if next_saved {
                "Saved to Liked Songs"
            } else {
                "Removed from Liked Songs"
            };
            notify(app, title, &track_line);
            Ok(())
        }
        Err(err) => {
            notify(app, "Could not update Liked Songs", &err);
            Err(err)
        }
    }
}

async fn toggle_listen_along(
    app: &AppHandle,
    dispatch: &HotkeyDispatch,
    base: &Url,
) -> Result<(), String> {
    let state = get_json(&dispatch.http, base, "/api/listen-along", None).await?;
    let active = state
        .get("active")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    if active {
        if let Some(uri) = state
            .pointer("/target/user_uri")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            dispatch.remember_listen_along(uri.to_string());
        }
        let target_name = state
            .pointer("/target/user_name")
            .and_then(Value::as_str)
            .unwrap_or("");
        post_json(&dispatch.http, base, "/api/listen-along/stop", &json!({})).await?;
        notify(app, "Stopped listening along", target_name);
        return Ok(());
    }

    let live = get_json(&dispatch.http, base, "/api/live", None).await?;
    let account_uri = live.get("account_uri").and_then(Value::as_str);
    let preferred = dispatch.last_listen_along();
    let playing_friends: Vec<&Value> = live
        .get("friends")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|friend| {
            let is_playing = friend
                .get("playing")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let uri = friend.get("user_uri").and_then(Value::as_str);
            is_playing && uri.is_some() && uri != account_uri
        })
        .collect();

    let chosen = preferred
        .as_deref()
        .and_then(|last| {
            playing_friends.iter().copied().find(|friend| {
                friend
                    .get("user_uri")
                    .and_then(Value::as_str)
                    .is_some_and(|uri| uri.eq_ignore_ascii_case(last))
            })
        })
        .or_else(|| playing_friends.first().copied());

    let Some(friend) = chosen else {
        notify(app, "No friends are playing right now", "");
        return Ok(());
    };

    let user_uri = friend
        .get("user_uri")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let user_name = friend
        .get("user_name")
        .and_then(Value::as_str)
        .unwrap_or("your friend");
    let track_name = friend
        .get("track_name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let artist_name = friend
        .get("artist_name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let track_line = if !track_name.is_empty() && !artist_name.is_empty() {
        format!("{track_name} — {artist_name}")
    } else {
        track_name.to_string()
    };

    match post_json(
        &dispatch.http,
        base,
        "/api/listen-along/start",
        &json!({ "user_uri": user_uri }),
    )
    .await
    {
        Ok(_) => {
            dispatch.remember_listen_along(user_uri.to_string());
            notify(
                app,
                &format!("Listening along with {user_name}"),
                &track_line,
            );
            Ok(())
        }
        Err(err) => {
            notify(app, "Could not start Listen along", &err);
            Err(err)
        }
    }
}

fn extract_error(body: &str) -> Option<String> {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let mut builder = app.notification().builder().title(title);
    if !body.is_empty() {
        builder = builder.body(body);
    }
    if let Err(err) = builder.show() {
        eprintln!("[warn] Failed to show shortcut notification: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalized_shortcuts_parse_with_tauri_global_shortcut() {
        let samples = [
            "Super+Shift+L",
            "Ctrl+Alt+P",
            "CmdOrCtrl+Shift+ArrowRight",
            "Alt+Shift+ArrowLeft",
            "Ctrl+Shift+Space",
            "F13",
            "MediaPlayPause",
            "MediaTrackNext",
            "MediaTrackPrevious",
            "Ctrl+Alt+Minus",
            "Super+Shift+1",
        ];
        for sample in samples {
            assert!(
                sample.parse::<Shortcut>().is_ok(),
                "expected {sample:?} to parse as tauri global shortcut"
            );
        }
    }
}
