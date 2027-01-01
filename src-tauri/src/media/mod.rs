//! System media playback integration (macOS Now Playing / MediaPlayer,
//! Windows SMTC, Linux MPRIS).
//!
//! Mirrors the built-in Soloist player to the OS so hardware media keys, Control Center /
//! notch widgets, Windows media flyout, and Linux MPRIS clients see what is playing and can
//! control playback, even while the window is hidden in the tray or connected to a remote
//! bside server.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use bside::pictures::{PictureStore, picture_url};
use bside::soloist::{MediaCommand, SoloistManager, SystemMediaState};
use tauri::async_runtime::JoinHandle;
use tauri::AppHandle;
use tokio::sync::mpsc;
use tokio::sync::oneshot;

mod jam;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

/// Minimum drift (in ms) from the previously published timeline before pushing a
/// position-only update to the OS. Prevents scrubber jitter during normal playback
/// while catching seeks immediately.
const POSITION_SYNC_TOLERANCE_MS: i64 = 1_500;

/// Decoded cover artwork bytes cached for the current track.
#[derive(Clone)]
pub(crate) struct MediaArtwork {
    pub url: String,
    pub bytes: Vec<u8>,
}

/// Commands coming back from the OS media backend.
pub(crate) enum BackendEvent {
    Command(MediaCommand),
    #[cfg(target_os = "macos")]
    SleepOrWake,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    RaiseWindow,
}

/// Handle kept by the desktop app to clear OS media state cleanly on quit or server switch.
pub struct MediaSessionHandle {
    stop_tx: Option<oneshot::Sender<()>>,
    task: Option<JoinHandle<()>>,
}

impl MediaSessionHandle {
    pub async fn shutdown(mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), task).await;
        }
    }
}

/// Clears OS media controls synchronously when quitting on the main thread.
pub fn clear_for_exit() {
    #[cfg(target_os = "macos")]
    macos::tear_down_on_main_thread();
}

/// Starts mirroring Soloist playback state to the OS media layer and routing OS commands back.
pub fn spawn(
    app: AppHandle,
    soloist: Arc<SoloistManager>,
    pictures: Arc<PictureStore>,
) -> MediaSessionHandle {
    let (stop_tx, stop_rx) = oneshot::channel();
    let task = tauri::async_runtime::spawn(run_loop(app, soloist, pictures, stop_rx));
    MediaSessionHandle {
        stop_tx: Some(stop_tx),
        task: Some(task),
    }
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(target_os = "macos")]
type PlatformBackend = macos::MacOsBackend;
#[cfg(windows)]
type PlatformBackend = windows::WindowsBackend;
#[cfg(target_os = "linux")]
type PlatformBackend = linux::LinuxBackend;
#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
type PlatformBackend = NoopBackend;

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
struct NoopBackend;

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
impl NoopBackend {
    async fn start(_app: AppHandle, _events: mpsc::UnboundedSender<BackendEvent>) -> Option<Self> {
        None
    }
    async fn update(&mut self, _state: &SystemMediaState, _artwork: Option<Arc<MediaArtwork>>, _seeked: bool) {}
    async fn clear(&mut self) {}
    async fn shutdown(&mut self) {}
}

async fn run_loop(
    app: AppHandle,
    soloist: Arc<SoloistManager>,
    pictures: Arc<PictureStore>,
    mut stop_rx: oneshot::Receiver<()>,
) {
    let (event_tx, mut event_rx) = mpsc::unbounded_channel();
    let Some(mut backend) = PlatformBackend::start(app.clone(), event_tx).await else {
        return;
    };

    let mut soloist_rx = soloist.subscribe();
    let mut hub_rx = soloist
        .player_hub()
        .await
        .map(|hub| hub.subscribe());

    let (art_tx, mut art_rx) = mpsc::unbounded_channel::<(String, Option<Arc<MediaArtwork>>)>();
    let mut art_task: Option<JoinHandle<()>> = None;
    let mut cached_art: Option<Arc<MediaArtwork>> = None;
    let mut fetching_url: Option<String> = None;
    let mut last_published: Option<SystemMediaState> = None;
    let mut last_art_url: Option<String> = None;

    sync_once(
        &soloist,
        &pictures,
        &mut backend,
        &art_tx,
        &mut art_task,
        &mut cached_art,
        &mut fetching_url,
        &mut last_published,
        &mut last_art_url,
        false,
    )
    .await;

    loop {
        tokio::select! {
            _ = &mut stop_rx => break,
            changed = soloist_rx.changed() => {
                if changed.is_err() {
                    break;
                }
                sync_once(
                    &soloist,
                    &pictures,
                    &mut backend,
                    &art_tx,
                    &mut art_task,
                    &mut cached_art,
                    &mut fetching_url,
                    &mut last_published,
                    &mut last_art_url,
                    false,
                )
                .await;
            }
            hub_event = async {
                match hub_rx.as_mut() {
                    Some(rx) => Some(rx.recv().await),
                    None => std::future::pending().await,
                }
            } => {
                match hub_event {
                    Some(Ok(_)) | Some(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => {
                        sync_once(
                            &soloist,
                            &pictures,
                            &mut backend,
                            &art_tx,
                            &mut art_task,
                            &mut cached_art,
                            &mut fetching_url,
                            &mut last_published,
                            &mut last_art_url,
                            false,
                        )
                        .await;
                    }
                    Some(Err(tokio::sync::broadcast::error::RecvError::Closed)) => {
                        hub_rx = None;
                    }
                    None => {}
                }
            }
            Some((url, loaded)) = art_rx.recv() => {
                if fetching_url.as_deref() == Some(url.as_str()) {
                    fetching_url = None;
                }
                if let Some(art) = loaded {
                    cached_art = Some(art);
                    sync_once(
                        &soloist,
                        &pictures,
                        &mut backend,
                        &art_tx,
                        &mut art_task,
                        &mut cached_art,
                        &mut fetching_url,
                        &mut last_published,
                        &mut last_art_url,
                        true,
                    )
                    .await;
                }
            }
            Some(event) = event_rx.recv() => {
                match event {
                    #[cfg(target_os = "macos")]
                    BackendEvent::SleepOrWake => soloist.on_sleep_or_wake(),
                    BackendEvent::Command(cmd) => {
                        let (app, soloist) = (app.clone(), Arc::clone(&soloist));
                        tauri::async_runtime::spawn(async move {
                            jam::run(&app, &soloist, cmd).await;
                        });
                    }
                    BackendEvent::RaiseWindow => {
                        crate::show_main_window(&app);
                    }
                }
            }
        }
    }

    if let Some(task) = art_task.take() {
        task.abort();
    }
    backend.shutdown().await;
}

#[allow(clippy::too_many_arguments)]
async fn sync_once(
    soloist: &SoloistManager,
    pictures: &Arc<PictureStore>,
    backend: &mut PlatformBackend,
    art_tx: &mpsc::UnboundedSender<(String, Option<Arc<MediaArtwork>>)>,
    art_task: &mut Option<JoinHandle<()>>,
    cached_art: &mut Option<Arc<MediaArtwork>>,
    fetching_url: &mut Option<String>,
    last_published: &mut Option<SystemMediaState>,
    last_art_url: &mut Option<String>,
    force_art_refresh: bool,
) {
    let next = soloist.media_state().await;
    let Some(state) = next else {
        if last_published.is_some() {
            if let Some(task) = art_task.take() {
                task.abort();
            }
            *fetching_url = None;
            *last_published = None;
            *last_art_url = None;
            backend.clear().await;
        }
        return;
    };

    let artwork = match state.cover_url.as_deref() {
        Some(url) if cached_art.as_ref().is_some_and(|art| art.url == url) => cached_art.clone(),
        Some(url) => {
            if fetching_url.as_deref() != Some(url) {
                if let Some(parsed) = picture_url(url) {
                    if let Some(task) = art_task.take() {
                        task.abort();
                    }
                    *fetching_url = Some(url.to_string());
                    let store = Arc::clone(pictures);
                    let url_owned = url.to_string();
                    let tx = art_tx.clone();
                    *art_task = Some(tauri::async_runtime::spawn(async move {
                        let loaded = store.get_or_fetch(&parsed).await.map(|pic| {
                            Arc::new(MediaArtwork {
                                url: url_owned.clone(),
                                bytes: pic.bytes,
                            })
                        });
                        let _ = tx.send((url_owned, loaded));
                    }));
                }
            }
            None
        }
        None => None,
    };

    let now = now_ms();
    let art_url = artwork.as_ref().map(|a| a.url.clone());
    let art_changed = force_art_refresh && art_url != *last_art_url && art_url.is_some();

    let (should_update, seeked) = match last_published.as_ref() {
        None => (true, false),
        Some(prev) => {
            let same_track = prev.track_uri == state.track_uri;
            let jumped = same_track
                && (state.estimated_position_ms(now) - prev.estimated_position_ms(now)).abs()
                    > POSITION_SYNC_TOLERANCE_MS;
            let changed = art_changed
                || state.materially_differs(prev, now, POSITION_SYNC_TOLERANCE_MS);
            (changed, jumped)
        }
    };

    if should_update {
        backend.update(&state, artwork, seeked).await;
        *last_published = Some(state);
        *last_art_url = art_url;
    }
}

/// Converts a Spotify URI into a valid D-Bus object path suffix (`[A-Za-z0-9_]+`).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn mpris_track_path(track_uri: &str) -> String {
    let mut slug = String::with_capacity(track_uri.len());
    for byte in track_uri.bytes() {
        if byte.is_ascii_alphanumeric() {
            slug.push(byte as char);
        } else {
            slug.push('_');
        }
    }
    if slug.is_empty() {
        slug.push_str("current");
    }
    format!("/io/github/_002love/bside/track/{slug}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mpris_track_path_is_always_valid_dbus_object_path() {
        assert_eq!(
            mpris_track_path("spotify:track:4cOdK2wGLETKBW3PvgPWqT"),
            "/io/github/_002love/bside/track/spotify_track_4cOdK2wGLETKBW3PvgPWqT"
        );
        assert_eq!(
            mpris_track_path("spotify:local:Artist:Album:Track Name:123"),
            "/io/github/_002love/bside/track/spotify_local_Artist_Album_Track_Name_123"
        );
        assert_eq!(
            mpris_track_path(""),
            "/io/github/_002love/bside/track/current"
        );
    }
}
