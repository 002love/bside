//! Built-in music player powered by Spotify Soloist.
//!
//! Runs as an owned child process inside the desktop app (both local and remote-server
//! modes), managed automatically: official CDN download, 90-day expiry tracking,
//! crash-trial rollback, automatic DPoP pairing (with Spotify Connect fallback),
//! server-side quality selection, local WebSocket control, and exact playback position
//! updates for lyrics, beat-sync effects, and Jam.

pub mod audio_devices;
pub mod install;
pub mod owned;
pub mod pairing;
pub mod protocol;
pub mod quality;

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, ensure};
use librespot_core::session::Session;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{Mutex, Notify, RwLock, watch};

use crate::db::Database;
use crate::spotify::server_clock::ServerClock;
use crate::web::PlayerHub;

use audio_devices::AudioOutputDevice;
use install::Build;
use protocol::{LocalClient, SoloistPlaybackSnapshot, now_ms};
use quality::{AudioQuality, LoudnessNormalization, StreamInfo, StreamLogReader, redact_line};

pub const SETTINGS_KEY: &str = "soloist_settings";
pub const SOLOIST_DASHBOARD_URL: &str = "https://developer.spotify.com/dashboard/soloist";
const EXIT_FAILURE: i32 = 1;
const EXIT_EXPIRED: i32 = 10;
const RECONNECT_WINDOW: Duration = Duration::from_secs(15);
const MAX_LOG_BYTES: usize = 5 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoloistSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_device_name")]
    pub device_name: String,
    #[serde(default)]
    pub quality: AudioQuality,
    #[serde(default)]
    pub normalization: LoudnessNormalization,
    #[serde(default)]
    pub audio_device: Option<String>,
    #[serde(default)]
    pub exclusive: bool,
    #[serde(default = "default_initial_volume")]
    pub initial_volume: u8,
}

impl Default for SoloistSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            device_name: default_device_name(),
            quality: AudioQuality::VeryHigh,
            normalization: LoudnessNormalization::Normal,
            audio_device: None,
            exclusive: false,
            initial_volume: default_initial_volume(),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SoloistSettingsPatch {
    pub enabled: Option<bool>,
    pub device_name: Option<String>,
    pub quality: Option<AudioQuality>,
    pub normalization: Option<LoudnessNormalization>,
    /// `null` is the system default, which is something else than no change.
    #[serde(default, deserialize_with = "even_null")]
    pub audio_device: Option<Option<String>>,
    pub exclusive: Option<bool>,
    pub initial_volume: Option<u8>,
}

fn even_null<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

fn default_initial_volume() -> u8 {
    50
}

pub fn default_device_name() -> String {
    let raw = gethostname::gethostname().to_string_lossy().into_owned();
    let host = raw
        .split('.')
        .next()
        .unwrap_or("")
        .trim()
        .trim_end_matches(".local");
    if host.is_empty() {
        "bside".to_string()
    } else {
        let short: String = host.chars().take(24).collect();
        format!("bside ({short})")
    }
}

fn sanitize_cli_arg(raw: &str, max_chars: usize) -> Option<String> {
    let clean: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(max_chars)
        .collect();
    if clean.is_empty() || clean.starts_with('-') {
        return None;
    }
    Some(clean)
}

pub fn validate_api_key(raw: &str) -> Result<String> {
    let key = raw.trim();
    ensure!(
        !key.is_empty() && key.len() <= 4096 && key.bytes().all(|b| b.is_ascii_graphic()),
        "That doesn't look like a Spotify Soloist API key."
    );
    Ok(key.to_string())
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoloistPhase {
    Unsupported,
    #[default]
    Disabled,
    NeedsKey,
    Downloading,
    Starting,
    Pairing,
    Ready,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SoloistStateSnapshot {
    pub available: bool,
    pub supported: bool,
    pub platform: String,
    pub demo: bool,
    pub has_key: bool,
    pub phase: SoloistPhase,
    pub pairing_mode: Option<String>,
    pub settings: SoloistSettings,
    pub device_id: Option<String>,
    pub version: Option<String>,
    pub expires_at: Option<u64>,
    pub days_remaining: Option<i64>,
    pub update_available: Option<String>,
    pub rolled_back: bool,
    pub download_received: u64,
    pub download_total: u64,
    pub playback: SoloistPlaybackSnapshot,
    pub error: Option<String>,
    pub error_code: Option<String>,
}

impl SoloistStateSnapshot {
    pub fn unavailable() -> Self {
        Self {
            available: false,
            supported: install::supported(),
            platform: install::platform_label().to_string(),
            demo: false,
            has_key: false,
            phase: SoloistPhase::Disabled,
            pairing_mode: None,
            settings: SoloistSettings::default(),
            device_id: None,
            version: None,
            expires_at: None,
            days_remaining: None,
            update_available: None,
            rolled_back: false,
            download_received: 0,
            download_total: 0,
            playback: SoloistPlaybackSnapshot::default(),
            error: None,
            error_code: None,
        }
    }
}

struct RuntimeSlot {
    stop_tx: Option<watch::Sender<bool>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

pub struct SoloistManager {
    root_dir: PathBuf,
    db_path: PathBuf,
    http: reqwest::Client,
    demo: bool,
    state: RwLock<SoloistStateSnapshot>,
    session: RwLock<Option<Session>>,
    player_hub: RwLock<Option<Arc<PlayerHub>>>,
    client: LocalClient,
    runtime: Mutex<RuntimeSlot>,
    /// Serializes lifecycle transitions (`save_key`, `remove_key`, `update_settings`, `re_pair`, `shutdown`).
    lifecycle: Mutex<()>,
    quality_poke: Arc<Notify>,
}

impl SoloistManager {
    pub fn new(data_dir: PathBuf, db_path: PathBuf) -> Arc<Self> {
        let root_dir = data_dir.join("soloist");
        let supported = install::supported();
        let settings = load_settings(&db_path);
        let has_key = key_path(&root_dir).is_file();
        let phase = if !supported {
            SoloistPhase::Unsupported
        } else if !settings.enabled {
            SoloistPhase::Disabled
        } else if !has_key {
            SoloistPhase::NeedsKey
        } else {
            SoloistPhase::Starting
        };

        let snapshot = SoloistStateSnapshot {
            available: true,
            supported,
            platform: install::platform_label().to_string(),
            demo: false,
            has_key,
            phase,
            pairing_mode: None,
            settings,
            device_id: read_device_id(&soloist_data_dir(&root_dir)),
            version: None,
            expires_at: None,
            days_remaining: None,
            update_available: None,
            rolled_back: false,
            download_received: 0,
            download_total: 0,
            playback: SoloistPlaybackSnapshot::default(),
            error: None,
            error_code: None,
        };
        let http = reqwest::Client::builder()
            .user_agent(format!("bside/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Arc::new(Self {
            root_dir,
            db_path,
            http,
            demo: false,
            state: RwLock::new(snapshot),
            session: RwLock::new(None),
            player_hub: RwLock::new(None),
            client: LocalClient::default(),
            runtime: Mutex::new(RuntimeSlot {
                stop_tx: None,
                task: None,
            }),
            lifecycle: Mutex::new(()),
            quality_poke: Arc::new(Notify::new()),
        })
    }

    /// Creates a simulated Soloist manager for `bside demo` so visitors can try
    /// the full setup, quality switch, and live signal-path stage without a real key.
    pub fn demo(db_path: PathBuf) -> Arc<Self> {
        let now = install::now();
        let expires_at = now + 87 * install::DAY;
        let settings = SoloistSettings {
            enabled: true,
            device_name: "bside (MacBook Pro)".to_string(),
            quality: AudioQuality::Lossless,
            normalization: LoudnessNormalization::Normal,
            audio_device: Some("BuiltInSpeakerDevice".to_string()),
            exclusive: false,
            initial_volume: 65,
        };
        let stream = demo_stream_for(settings.quality);
        let snapshot = SoloistStateSnapshot {
            available: true,
            supported: true,
            platform: "Apple Silicon Mac".to_string(),
            demo: true,
            has_key: true,
            phase: SoloistPhase::Ready,
            pairing_mode: None,
            settings,
            device_id: Some("demo-soloist-device".to_string()),
            version: Some("2.1.1".to_string()),
            expires_at: Some(expires_at),
            days_remaining: Some(87),
            update_available: None,
            rolled_back: false,
            download_received: 0,
            download_total: 0,
            playback: SoloistPlaybackSnapshot {
                logged_in: true,
                is_active: true,
                status: "playing".to_string(),
                is_playing: true,
                is_paused: false,
                is_buffering: false,
                volume_percent: Some(65),
                stream: Some(stream),
                ..SoloistPlaybackSnapshot::default()
            },
            error: None,
            error_code: None,
        };
        Arc::new(Self {
            root_dir: PathBuf::new(),
            db_path,
            http: reqwest::Client::new(),
            demo: true,
            state: RwLock::new(snapshot),
            session: RwLock::new(None),
            player_hub: RwLock::new(None),
            client: LocalClient::default(),
            runtime: Mutex::new(RuntimeSlot {
                stop_tx: None,
                task: None,
            }),
            lifecycle: Mutex::new(()),
            quality_poke: Arc::new(Notify::new()),
        })
    }

    pub fn is_demo(&self) -> bool {
        self.demo
    }

    pub fn client(&self) -> LocalClient {
        self.client.clone()
    }

    pub async fn snapshot(&self) -> SoloistStateSnapshot {
        self.state.read().await.clone()
    }

    pub async fn attach_player_hub(self: &Arc<Self>, player: Arc<PlayerHub>) {
        *self.player_hub.write().await = Some(player);
    }

    pub async fn set_session(self: &Arc<Self>, session: Option<Session>) {
        let valid = session.as_ref().is_some_and(|s| !s.is_invalid());
        *self.session.write().await = session;
        if valid {
            self.quality_poke.notify_one();
        }
    }

    /// Starts Soloist automatically on app launch if it was previously enabled with a key.
    pub async fn start_if_enabled(self: &Arc<Self>) {
        if self.demo {
            return;
        }
        let snap = self.snapshot().await;
        if snap.supported && snap.settings.enabled && snap.has_key {
            self.ensure_running().await;
        }
    }

    pub fn list_audio_devices(&self) -> Vec<AudioOutputDevice> {
        if self.demo {
            return vec![
                AudioOutputDevice {
                    id: "BuiltInSpeakerDevice".to_string(),
                    name: "MacBook Pro Speakers".to_string(),
                    is_default: true,
                },
                AudioOutputDevice {
                    id: "AirPodsPro2".to_string(),
                    name: "AirPods Pro".to_string(),
                    is_default: false,
                },
                AudioOutputDevice {
                    id: "ExternalUSBDAC".to_string(),
                    name: "Studio USB-C DAC".to_string(),
                    is_default: false,
                },
            ];
        }
        audio_devices::list_output_devices()
    }

    pub async fn save_key(
        self: &Arc<Self>,
        api_key: String,
        enable: bool,
    ) -> Result<SoloistStateSnapshot> {
        let key = validate_api_key(&api_key)?;
        if self.demo {
            let snap = self
                .mutate(|s| {
                    s.has_key = true;
                    s.error = None;
                    s.error_code = None;
                    if enable {
                        s.settings.enabled = true;
                        s.phase = SoloistPhase::Ready;
                        s.playback.logged_in = true;
                        s.playback.is_active = true;
                        s.playback.is_playing = true;
                        s.playback.stream = Some(demo_stream_for(s.settings.quality));
                    }
                })
                .await;
            return Ok(snap);
        }

        ensure!(
            install::supported(),
            "Spotify does not publish Soloist for {}.",
            install::platform_label()
        );

        let _guard = self.lifecycle.lock().await;
        let path = key_path(&self.root_dir);
        let key_bytes = key.into_bytes();
        tokio::task::spawn_blocking(move || install::write_private_atomic(&path, &key_bytes))
            .await??;
        // A wrong key can look like a broken build, so with a new one every build gets a new try.
        install::forget_trial(&builds_dir(&self.root_dir)).await;

        let next_settings = {
            let mut s = self.state.write().await;
            s.has_key = true;
            s.error = None;
            s.error_code = None;
            if enable {
                s.settings.enabled = true;
            }
            s.phase = if s.settings.enabled {
                SoloistPhase::Starting
            } else {
                SoloistPhase::Disabled
            };
            s.settings.clone()
        };
        save_settings(&self.db_path, &next_settings)?;

        if next_settings.enabled {
            self.restart_supervisor_locked().await;
        }
        Ok(self.snapshot().await)
    }

    pub async fn remove_key(self: &Arc<Self>) -> Result<SoloistStateSnapshot> {
        if self.demo {
            let snap = self
                .mutate(|s| {
                    s.has_key = false;
                    s.settings.enabled = false;
                    s.phase = SoloistPhase::Disabled;
                    s.playback = SoloistPlaybackSnapshot::default();
                    s.error = None;
                    s.error_code = None;
                })
                .await;
            return Ok(snap);
        }

        let _guard = self.lifecycle.lock().await;
        self.stop_supervisor_locked().await;
        let _ = tokio::fs::remove_file(key_path(&self.root_dir)).await;
        let _ = tokio::fs::remove_dir_all(soloist_data_dir(&self.root_dir)).await;

        let next_settings = {
            let mut s = self.state.write().await;
            s.has_key = false;
            s.settings.enabled = false;
            s.phase = if s.supported {
                SoloistPhase::Disabled
            } else {
                SoloistPhase::Unsupported
            };
            s.device_id = None;
            s.pairing_mode = None;
            s.playback = SoloistPlaybackSnapshot::default();
            s.error = None;
            s.error_code = None;
            s.settings.clone()
        };
        save_settings(&self.db_path, &next_settings)?;
        Ok(self.snapshot().await)
    }

    pub async fn update_settings(
        self: &Arc<Self>,
        patch: SoloistSettingsPatch,
    ) -> Result<SoloistStateSnapshot> {
        let _guard = self.lifecycle.lock().await;
        let (prev, next, has_key, supported) = {
            let mut s = self.state.write().await;
            let prev = s.settings.clone();
            if let Some(enabled) = patch.enabled {
                s.settings.enabled = enabled;
            }
            if let Some(name) = patch.device_name
                && let Some(clean) = sanitize_cli_arg(&name, 48)
            {
                s.settings.device_name = clean;
            }
            if let Some(quality) = patch.quality {
                s.settings.quality = quality;
            }
            if let Some(norm) = patch.normalization {
                s.settings.normalization = norm;
            }
            if let Some(dev) = patch.audio_device {
                s.settings.audio_device = dev.and_then(|v| sanitize_cli_arg(&v, 256));
            }
            if let Some(exclusive) = patch.exclusive {
                s.settings.exclusive = exclusive;
            }
            if let Some(vol) = patch.initial_volume {
                s.settings.initial_volume = vol.min(100);
            }
            (prev, s.settings.clone(), s.has_key, s.supported)
        };

        if self.demo {
            let snap = self
                .mutate(|s| {
                    if !s.settings.enabled {
                        s.phase = SoloistPhase::Disabled;
                        s.playback.is_active = false;
                        s.playback.is_playing = false;
                    } else if !s.has_key {
                        s.phase = SoloistPhase::NeedsKey;
                    } else {
                        s.phase = SoloistPhase::Ready;
                        s.playback.logged_in = true;
                        s.playback.is_active = true;
                        s.playback.is_playing = true;
                        s.playback.stream = Some(demo_stream_for(s.settings.quality));
                    }
                })
                .await;
            return Ok(snap);
        }

        save_settings(&self.db_path, &next)?;

        if !supported {
            return Ok(self.snapshot().await);
        }

        if !next.enabled {
            self.stop_supervisor_locked().await;
            self.mutate(|s| {
                s.phase = SoloistPhase::Disabled;
                s.pairing_mode = None;
                s.error = None;
                s.error_code = None;
                s.playback = SoloistPlaybackSnapshot::default();
            })
            .await;
            return Ok(self.snapshot().await);
        }

        if !has_key {
            self.mutate(|s| {
                s.phase = SoloistPhase::NeedsKey;
                s.error = None;
                s.error_code = None;
            })
            .await;
            return Ok(self.snapshot().await);
        }

        let needs_restart = !prev.enabled
            || prev.device_name != next.device_name
            || prev.audio_device != next.audio_device
            || prev.exclusive != next.exclusive
            || prev.normalization != next.normalization;

        let quality_changed = prev.quality != next.quality;

        if needs_restart {
            self.restart_supervisor_locked().await;
        } else if quality_changed {
            let _ = self.apply_quality_settings().await;
            self.restart_supervisor_locked().await;
        } else {
            self.ensure_running_locked().await;
        }

        Ok(self.snapshot().await)
    }

    pub async fn activate(self: &Arc<Self>) -> Result<SoloistStateSnapshot> {
        if self.demo {
            let snap = self
                .mutate(|s| {
                    if s.phase == SoloistPhase::Ready {
                        s.playback.is_active = true;
                        s.playback.is_playing = true;
                    }
                })
                .await;
            return Ok(snap);
        }
        // Try local WebSocket activate first; if we have a PlayerHub + device_id, transfer too.
        let _ = self.client.activate().await;
        if let Some(device_id) = self.client.device_id()
            && let Some(hub) = self.player_hub.read().await.clone()
        {
            let _ = hub.transfer(&device_id, Some(true)).await;
        }
        Ok(self.snapshot().await)
    }

    pub async fn re_pair(self: &Arc<Self>) -> Result<SoloistStateSnapshot> {
        if self.demo {
            return Ok(self.snapshot().await);
        }
        let _guard = self.lifecycle.lock().await;
        self.stop_supervisor_locked().await;
        install::forget_trial(&builds_dir(&self.root_dir)).await;
        // Clear stored Connect session while keeping the saved API key file in `root_dir`.
        let _ = tokio::fs::remove_dir_all(soloist_data_dir(&self.root_dir)).await;
        self.mutate(|s| {
            s.device_id = None;
            s.playback = SoloistPlaybackSnapshot::default();
            s.error = None;
            s.error_code = None;
        })
        .await;
        let snap = self.snapshot().await;
        if snap.settings.enabled && snap.has_key && snap.supported {
            self.ensure_running_locked().await;
        }
        Ok(self.snapshot().await)
    }

    pub async fn check_update(self: &Arc<Self>) -> Result<SoloistStateSnapshot> {
        if self.demo {
            return Ok(self.snapshot().await);
        }
        ensure!(
            install::supported(),
            "Spotify does not publish Soloist for this platform."
        );
        let builds_dir = builds_dir(&self.root_dir);
        let current = install::saved(&builds_dir, "current.json").await;
        let next = install::download(&builds_dir, &self.http, &|_, _| {}).await?;
        let trial = install::load_trial(&builds_dir).await;
        if trial.is_bad(&next.digest) {
            return Ok(self.snapshot().await);
        }
        let is_newer = current
            .as_ref()
            .is_none_or(|cur| cur.digest != next.digest && next.built >= cur.built);
        if is_newer {
            install::remember(&builds_dir, "pending.json", &next).await?;
            self.mutate(|s| {
                s.update_available = Some(next.version.clone());
            })
            .await;
            // If currently idle or not active, restart right away; otherwise the running
            // supervisor will pick up `pending.json` on the next pause/idle.
            let _guard = self.lifecycle.lock().await;
            let snap = self.snapshot().await;
            let idle = !snap.playback.is_active || !snap.playback.is_playing;
            if snap.settings.enabled && snap.has_key && idle {
                self.restart_supervisor_locked().await;
            }
        } else if let Some(mut cur) = current {
            cur.checked = install::now();
            let _ = install::remember(&builds_dir, "current.json", &cur).await;
        }
        Ok(self.snapshot().await)
    }

    pub async fn shutdown(&self) {
        let _guard = self.lifecycle.lock().await;
        self.stop_supervisor_locked().await;
    }

    /// Returns `true` only when Spotify's server-side `WriteDeviceValue` succeeded.
    async fn apply_quality_settings(&self) -> bool {
        let (settings, device_id) = {
            let s = self.state.read().await;
            (s.settings.clone(), s.device_id.clone())
        };
        let data_dir = soloist_data_dir(&self.root_dir);
        let q = settings.quality;
        let n = settings.normalization;
        let _ = tokio::task::spawn_blocking(move || quality::apply_legacy_prefs(&data_dir, q, n))
            .await;

        let Some(device_id) = device_id else {
            return false;
        };
        let Some(session) = self.session.read().await.clone().filter(|s| !s.is_invalid()) else {
            return false;
        };
        match quality::write_device_settings(&session, &self.http, &device_id, q, n).await {
            Ok(()) => {
                log::info!(
                    "Saved Soloist quality ({:?}) & normalization ({:?}) on Spotify for device {}",
                    q,
                    n,
                    device_id
                );
                true
            }
            Err(err) => {
                log::warn!("Soloist WriteDeviceValue failed (will rely on prefs/retry): {err:#}");
                false
            }
        }
    }

    async fn ensure_running(self: &Arc<Self>) {
        let _guard = self.lifecycle.lock().await;
        self.ensure_running_locked().await;
    }

    async fn ensure_running_locked(self: &Arc<Self>) {
        {
            let s = self.state.read().await;
            if !s.supported || !s.settings.enabled || !s.has_key {
                return;
            }
        }
        let mut slot = self.runtime.lock().await;
        if slot
            .task
            .as_ref()
            .is_some_and(|handle| !handle.is_finished())
        {
            return;
        }
        let (stop_tx, stop_rx) = watch::channel(false);
        let mgr = Arc::clone(self);
        let task = tokio::spawn(async move {
            mgr.supervisor_loop(stop_rx).await;
        });
        slot.stop_tx = Some(stop_tx);
        slot.task = Some(task);
    }

    async fn stop_supervisor_locked(&self) {
        let (stop_tx, task) = {
            let mut slot = self.runtime.lock().await;
            (slot.stop_tx.take(), slot.task.take())
        };
        self.client.clear();
        if let Some(tx) = stop_tx {
            let _ = tx.send(true);
        }
        if let Some(task) = task {
            let abort = task.abort_handle();
            if tokio::time::timeout(Duration::from_secs(5), task)
                .await
                .is_err()
            {
                log::warn!("Soloist supervisor did not stop within 5s; aborting task");
                abort.abort();
            }
        }
    }

    async fn restart_supervisor_locked(self: &Arc<Self>) {
        self.stop_supervisor_locked().await;
        self.ensure_running_locked().await;
    }

    async fn mutate(&self, f: impl FnOnce(&mut SoloistStateSnapshot)) -> SoloistStateSnapshot {
        let mut guard = self.state.write().await;
        f(&mut guard);
        guard.clone()
    }

    async fn supervisor_loop(self: Arc<Self>, mut stopped: watch::Receiver<bool>) {
        if let Err(err) = self.run_supervisor(&mut stopped).await {
            if *stopped.borrow() {
                return;
            }
            let message = err.to_string();
            let code = err
                .downcast_ref::<StartProblem>()
                .map_or("soloist_error", |problem| problem.code);
            log::warn!("Soloist supervisor stopped with error: {err:#}");
            self.client.clear();
            self.mutate(|s| {
                s.phase = SoloistPhase::Error;
                s.error = Some(message);
                s.error_code = Some(code.to_string());
                s.playback.is_playing = false;
                s.playback.is_active = false;
            })
            .await;
        }
    }

    async fn run_supervisor(self: &Arc<Self>, stopped: &mut watch::Receiver<bool>) -> Result<()> {
        ensure!(
            install::supported(),
            "Spotify does not publish Soloist for {}.",
            install::platform_label()
        );

        let api_key = read_api_key(&self.root_dir)
            .context("Save your Spotify Soloist API key to start the built-in player.")?;

        let builds = builds_dir(&self.root_dir);
        let data = soloist_data_dir(&self.root_dir);
        let cache = soloist_cache_dir(&self.root_dir);
        {
            let (b, d, c) = (builds.clone(), data.clone(), cache.clone());
            tokio::task::spawn_blocking(move || -> Result<()> {
                install::private_dir(&b)?;
                install::private_dir(&d)?;
                install::private_dir(&c)?;
                Ok(())
            })
            .await??;
        }

        let trial = install::load_trial(&builds).await;
        let mut build = None;
        for pointer in ["pending.json", "current.json", "previous.json"] {
            if let Some(saved) = install::saved(&builds, pointer).await
                && !trial.is_bad(&saved.digest)
            {
                build = Some(saved);
                break;
            }
        }

        let mut build = match build {
            Some(b) => b,
            None => self.download_build(&builds, stopped).await?,
        };

        let keep = install::kept(&builds, &build).await;
        let _ = install::collect(&builds, &keep).await;

        let mut expired_retries = 0u32;

        loop {
            if *stopped.borrow() {
                return Ok(());
            }

            let previous = install::saved(&builds, "current.json").await;
            let outcome = self
                .run_child_once(&builds, &data, &cache, &api_key, &build, stopped.clone())
                .await;

            match outcome {
                Ok(ChildOutcome::Stopped) => return Ok(()),
                Ok(ChildOutcome::Update(next)) => {
                    build = next;
                    continue;
                }
                Ok(ChildOutcome::Expired) if expired_retries == 0 => {
                    expired_retries += 1;
                    build = self.download_build(&builds, stopped).await?;
                    continue;
                }
                Ok(ChildOutcome::Expired) => {
                    anyhow::bail!(
                        "This Soloist build has expired and Spotify hasn't published a new one yet."
                    );
                }
                Ok(ChildOutcome::Refused(problem)) => return Err(problem.into()),
                Ok(ChildOutcome::Crashed { early }) => {
                    if !early {
                        anyhow::bail!("Soloist stopped unexpectedly. Try restarting the player.");
                    }
                    let bad = record_early_crash(&builds, &build).await?;
                    if !bad {
                        // Brief pause before retrying an early crash.
                        tokio::select! {
                            _ = stopped.changed() => return Ok(()),
                            _ = tokio::time::sleep(Duration::from_secs(2)) => continue,
                        }
                    }
                    if let Some(fallback) = fallback_build(&builds, &build).await {
                        log::warn!("Rolling back Soloist to {}", fallback.label());
                        install::remember(&builds, "current.json", &fallback).await?;
                        for ptr in ["previous.json", "pending.json"] {
                            let _ = tokio::fs::remove_file(builds.join(ptr)).await;
                        }
                        self.mutate(|s| {
                            s.rolled_back = true;
                        })
                        .await;
                        build = fallback;
                        continue;
                    }
                    // Try fetching a fresher build from Spotify CDN in case Spotify fixed it.
                    match self.download_build(&builds, stopped).await {
                        Ok(next) if !install::load_trial(&builds).await.is_bad(&next.digest) => {
                            build = next;
                            continue;
                        }
                        _ => {
                            anyhow::bail!(
                                "Spotify's current Soloist build keeps crashing on this computer."
                            );
                        }
                    }
                }
                Err(_)
                    if previous
                        .as_ref()
                        .is_some_and(|old| old.digest != build.digest) =>
                {
                    let old = previous.expect("checked previous build");
                    install::remember(&builds, "current.json", &old).await?;
                    let _ = tokio::fs::remove_file(builds.join("pending.json")).await;
                    self.mutate(|s| {
                        s.rolled_back = true;
                    })
                    .await;
                    build = old;
                }
                Err(err) => return Err(err),
            }
        }
    }

    async fn download_build(
        self: &Arc<Self>,
        builds: &Path,
        stopped: &mut watch::Receiver<bool>,
    ) -> Result<Build> {
        self.mutate(|s| {
            s.phase = SoloistPhase::Downloading;
            s.download_received = 0;
            s.download_total = 0;
            s.error = None;
            s.error_code = None;
        })
        .await;

        let state_arc = Arc::clone(self);
        let progress = move |received: u64, total: u64| {
            if let Ok(mut guard) = state_arc.state.try_write() {
                guard.phase = SoloistPhase::Downloading;
                guard.download_received = received;
                guard.download_total = total;
            }
        };

        let next = tokio::select! {
            _ = stopped.changed() => anyhow::bail!("Stopped while downloading Soloist"),
            res = install::download(builds, &self.http, &progress) => res.context("Couldn't download Soloist from Spotify. Check your connection and try again.")?,
        };
        let trial = install::load_trial(builds).await;
        ensure!(
            !trial.is_bad(&next.digest),
            "Spotify still serves a Soloist build that keeps crashing on this computer."
        );
        Ok(next)
    }

    async fn run_child_once(
        self: &Arc<Self>,
        builds: &Path,
        data: &Path,
        cache: &Path,
        api_key: &str,
        build: &Build,
        mut stopped: watch::Receiver<bool>,
    ) -> Result<ChildOutcome> {
        let settings = self.state.read().await.settings.clone();
        self.mutate(|s| {
            s.phase = SoloistPhase::Starting;
            s.version = Some(build.version.clone());
            s.expires_at = Some(build.expires_at());
            s.days_remaining = Some(build.days_remaining(install::now()));
            s.update_available = None;
            s.error = None;
            s.error_code = None;
        })
        .await;

        owned::kill_stale(data).await;
        for f in ["ws.addr", "ws.port"] {
            let _ = tokio::fs::remove_file(data.join(f)).await;
        }

        // Write legacy prefs before launch.
        {
            let d = data.to_path_buf();
            let q = settings.quality;
            let n = settings.normalization;
            let _ = tokio::task::spawn_blocking(move || quality::apply_legacy_prefs(&d, q, n))
                .await;
        }

        // Persist API key into Soloist's data dir via stdin so it never appears on argv.
        setup_api_key_via_stdin(&build.path(builds), data, api_key).await?;

        let mut command = tokio::process::Command::new(build.path(builds));
        command
            .args([
                "--device-name",
                &settings.device_name,
                "--integrator-name",
                "bside",
                "--ws",
                "127.0.0.1:0",
                "--cache-size",
                "512",
                "--initial-volume",
                &settings.initial_volume.to_string(),
                "--volume-normalization",
                settings.normalization.cli_flag(),
                "--verbose",
            ])
            .arg("--data-dir")
            .arg(data)
            .arg("--cache-dir")
            .arg(cache)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(audio_dev) = settings.audio_device.as_deref() {
            command.args(["--audio-device", audio_dev]);
        }
        if settings.exclusive {
            command.arg("--exclusive");
        }

        let (mut child, bond) = owned::spawn(command)
            .await
            .context("Could not start Spotify Soloist.")?;
        let started = Instant::now();

        // Spawn log reader tasks for stdout & stderr to parse stream quality & ZeroConf port,
        // and write redacted logs to `<data>/soloist-output.log`.
        let (zc_tx, mut zc_rx) = watch::channel::<Option<u16>>(None);
        let last_words = LastWords::default();
        let (log_stream_tx, mut log_stream_rx) =
            tokio::sync::mpsc::unbounded_channel::<quality::LogStream>();
        let log_file_path = data.join("soloist-output.log");
        {
            let p = log_file_path.clone();
            let _ = tokio::task::spawn_blocking(move || install::write_private_atomic(&p, b""))
                .await;
        }

        if let Some(stdout) = child.stdout.take() {
            spawn_log_reader(
                stdout,
                log_file_path.clone(),
                api_key.to_string(),
                zc_tx.clone(),
                log_stream_tx.clone(),
                last_words.clone(),
            );
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_log_reader(
                stderr,
                log_file_path,
                api_key.to_string(),
                zc_tx,
                log_stream_tx,
                last_words.clone(),
            );
        }

        // Wait for Soloist to publish ws.port and ws.addr.
        let startup = tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                if *stopped.borrow() {
                    return Ok(StartupWait::Stopped);
                }
                if let Some(exit) = child.try_wait()? {
                    log::warn!("Soloist exited during startup with code {:?}", exit.code());
                    return Ok(StartupWait::Exited(exit.code()));
                }
                if let Ok(port_text) = tokio::fs::read_to_string(data.join("ws.port")).await
                    && let Ok(port) = port_text.trim().parse::<u16>()
                    && port != 0
                    && let Ok(addr_text) = tokio::fs::read_to_string(data.join("ws.addr")).await
                {
                    let addr = addr_text.trim();
                    if !addr.is_empty() {
                        ensure!(
                            addr == "127.0.0.1",
                            "Soloist did not bind its WebSocket API to localhost."
                        );
                        return Ok(StartupWait::Port(port));
                    }
                }
                tokio::select! {
                    _ = stopped.changed() => return Ok(StartupWait::Stopped),
                    _ = tokio::time::sleep(Duration::from_millis(80)) => {}
                }
            }
        })
        .await
        .context("Soloist took too long to start.")??;

        let port = match startup {
            StartupWait::Port(port) => port,
            StartupWait::Stopped => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                bond.release();
                return Ok(ChildOutcome::Stopped);
            }
            StartupWait::Exited(code) => {
                let _ = child.wait().await;
                bond.release();
                return Ok(how_it_ended(code, true, &last_words).await);
            }
        };

        let mut socket = tokio::time::timeout(Duration::from_secs(5), protocol::connect(port))
            .await
            .context("Could not connect to Soloist's local WebSocket.")??;

        install::adopt(builds, build).await?;
        self.client.set_port(Some(port));
        // Pre-populate device_id if already known from an earlier run so local commands work immediately.
        if let Some(existing_id) = read_device_id(data) {
            self.client.set_device_id(Some(existing_id.clone()));
            self.mutate(|s| {
                s.device_id = Some(existing_id);
            })
            .await;
        }

        let mut clock = ServerClock::default();
        let mut unproven = true;
        let mut played = false;
        let mut logged_in = false;
        let mut active = false;
        let mut player_idle = true;
        let mut auto_pair_tried = false;
        let mut quality_synced = false;
        let mut checked = build.checked;
        let mut pending_update: Option<Build> = None;
        let mut update_task: Option<tokio::task::JoinHandle<Result<Build>>> = None;
        let mut last_reconnect: Option<Instant> = None;
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        let mut device_poll = tokio::time::interval(Duration::from_secs(2));
        let quality_poke = Arc::clone(&self.quality_poke);

        // Request initial auth state right away.
        let _ = protocol::send_command(&mut socket, json!({"command": "get_auth_state"})).await;

        let outcome: Result<ChildOutcome> = loop {
            let mut reconnected = false;
            tokio::select! {
                _ = stopped.changed() => break Ok(ChildOutcome::Stopped),
                exit = child.wait() => {
                    let early = !played && started.elapsed() < install::TRIAL;
                    break Ok(how_it_ended(exit?.code(), early, &last_words).await);
                }
                Some(log_stream) = log_stream_rx.recv() => {
                    let snap = self.mutate(|s| {
                        match &mut s.playback.stream {
                            Some(info) => info.merge_log_stream(&log_stream),
                            None => {
                                let mut info = StreamInfo::default();
                                info.merge_log_stream(&log_stream);
                                if info.codec.is_some() {
                                    s.playback.stream = Some(info);
                                }
                            }
                        }
                    }).await;
                    self.push_to_player_hub(&snap).await;
                }
                _ = zc_rx.changed(), if !logged_in && !auto_pair_tried => {
                    let zc_port = *zc_rx.borrow();
                    if let Some(zc_port) = zc_port {
                        auto_pair_tried = self.try_auto_pair(zc_port, &settings.device_name).await;
                    }
                }
                _ = quality_poke.notified() => {
                    if logged_in && !quality_synced && self.state.read().await.device_id.is_some() {
                        quality_synced = self.apply_quality_settings().await;
                    }
                    let zc_port = *zc_rx.borrow();
                    if !logged_in && !auto_pair_tried
                        && let Some(zc_port) = zc_port
                    {
                        auto_pair_tried = self.try_auto_pair(zc_port, &settings.device_name).await;
                    }
                }
                _ = device_poll.tick(), if self.state.read().await.device_id.is_none() => {
                    if let Some(dev_id) = read_device_id(data) {
                        self.client.set_device_id(Some(dev_id.clone()));
                        self.mutate(|s| {
                            s.device_id = Some(dev_id);
                        }).await;
                        if logged_in && !quality_synced {
                            quality_synced = self.apply_quality_settings().await;
                        }
                    }
                }
                _ = tick.tick() => {
                    reconnected |= protocol::send_reconnecting(&mut socket, port, json!({"command": "get_auth_state"})).await?;
                    if logged_in {
                        reconnected |= protocol::send_reconnecting(&mut socket, port, json!({"command": "get_state"})).await?;
                    }
                    if unproven && started.elapsed() >= install::TRIAL {
                        let _ = prove_build(builds, build).await;
                        unproven = false;
                    }
                    // Refresh remaining days & check for updates when due.
                    self.mutate(|s| {
                        s.days_remaining = Some(build.days_remaining(install::now()));
                    }).await;
                    let mut current = build.clone();
                    current.checked = checked;
                    let waiting = install::load_trial(builds).await.waiting(build);
                    if current.due(install::now(), waiting) && update_task.is_none() && pending_update.is_none() {
                        checked = install::now();
                        let bdir = builds.to_path_buf();
                        let http = self.http.clone();
                        update_task = Some(tokio::spawn(async move {
                            install::download(&bdir, &http, &|_, _| {}).await
                        }));
                    }
                    if update_task.as_ref().is_some_and(|t| t.is_finished()) {
                        let res = update_task.take().expect("checked").await?;
                        match res {
                            Ok(mut next) => {
                                next.checked = checked;
                                let bad = install::load_trial(builds).await.is_bad(&next.digest);
                                if next.digest != build.digest && next.built > build.built && !bad {
                                    let _ = install::remember(builds, "pending.json", &next).await;
                                    self.mutate(|s| {
                                        s.update_available = Some(next.version.clone());
                                    }).await;
                                    pending_update = Some(next);
                                } else {
                                    let mut same = build.clone();
                                    same.checked = checked;
                                    let _ = install::remember(builds, "current.json", &same).await;
                                }
                            }
                            Err(err) => {
                                log::debug!("Background Soloist update check failed: {err:#}");
                            }
                        }
                    }
                }
                msg = protocol::receive(&mut socket) => {
                    let ev = match msg {
                        Ok(ev) => Some(ev),
                        Err(_) => {
                            // Check whether Soloist itself exited/expired before attempting WS reconnect.
                            // A dying child needs a brief moment to report its exit status.
                            if let Ok(Ok(exit)) = tokio::time::timeout(Duration::from_millis(250), child.wait()).await {
                                let early = !played && started.elapsed() < install::TRIAL;
                                break Ok(how_it_ended(exit.code(), early, &last_words).await);
                            }
                            socket = tokio::time::timeout(Duration::from_secs(5), protocol::connect(port))
                                .await
                                .context("Soloist local WebSocket did not reconnect in time")??;
                            reconnected = true;
                            None
                        }
                    };
                    if let Some(mut ev) = ev {
                        let now = now_ms();
                        let behind_secs = self.session.read().await.as_ref().map_or(0, Session::time_delta);
                        protocol::localize(&mut ev, &mut clock, behind_secs.saturating_mul(-1_000), now);
                        let kind = ev["type"].as_str().unwrap_or_default();
                        let mut became_logged_in = false;
                        let mut became_logged_out = false;
                        let mut became_playing = false;

                        let snap = self.mutate(|s| {
                            s.playback.apply_event(&ev, now);
                            if let Some(is_active) = ev["is_active"].as_bool() {
                                active = is_active;
                            }
                            if kind == "auth_state" {
                                let auth = ev["logged_in"].as_bool().unwrap_or(false);
                                if auth && !logged_in {
                                    logged_in = true;
                                    became_logged_in = true;
                                    s.phase = SoloistPhase::Ready;
                                    s.pairing_mode = None;
                                    s.error = None;
                                    s.error_code = None;
                                } else if !auth {
                                    if logged_in {
                                        logged_in = false;
                                        became_logged_out = true;
                                    }
                                    if s.phase != SoloistPhase::Pairing {
                                        s.phase = SoloistPhase::Pairing;
                                        if s.pairing_mode.is_none() {
                                            s.pairing_mode = Some("manual".to_string());
                                        }
                                    }
                                }
                            }
                            if matches!(kind, "playback_state" | "playback_changed") {
                                match ev["status"].as_str() {
                                    Some("idle") => player_idle = true,
                                    Some("playing") => {
                                        player_idle = false;
                                        if !played {
                                            played = true;
                                            became_playing = true;
                                        }
                                    }
                                    Some("buffering" | "paused") => player_idle = false,
                                    _ => {}
                                }
                            }
                        }).await;

                        self.client.set_active(active);

                        if became_logged_in {
                            if let Some(dev_id) = read_device_id(data) {
                                self.client.set_device_id(Some(dev_id.clone()));
                                self.mutate(|s| s.device_id = Some(dev_id)).await;
                            }
                            if !quality_synced {
                                quality_synced = self.apply_quality_settings().await;
                            }
                            reconnected |= protocol::send_reconnecting(&mut socket, port, json!({"command": "get_state"})).await?;
                        } else if became_logged_out {
                            auto_pair_tried = false;
                            quality_synced = false;
                        } else if !logged_in && !auto_pair_tried {
                            let zc_port = *zc_rx.borrow();
                            if let Some(zc_port) = zc_port {
                                auto_pair_tried = self.try_auto_pair(zc_port, &settings.device_name).await;
                            }
                        }

                        if became_playing && unproven {
                            let _ = prove_build(builds, build).await;
                            unproven = false;
                        }

                        if matches!(
                            kind,
                            "playback_state"
                                | "position_sync"
                                | "playback_changed"
                                | "track_changed"
                                | "volume_changed"
                                | "device_changed"
                                | "options_changed"
                        ) {
                            self.push_to_player_hub(&snap).await;
                        }
                    }
                }
            }

            if reconnected {
                if last_reconnect.is_some_and(|at| at.elapsed() < RECONNECT_WINDOW) {
                    break Err(anyhow::anyhow!("Soloist keeps losing its local connection."));
                }
                last_reconnect = Some(Instant::now());
            }

            if !active || player_idle {
                if let Some(next) = pending_update.take() {
                    break Ok(ChildOutcome::Update(next));
                }
                if self.state.read().await.update_available.is_some()
                    && let Some(next) = install::saved(builds, "pending.json").await
                    && next.digest != build.digest
                {
                    break Ok(ChildOutcome::Update(next));
                }
            }
        };

        if let Some(task) = update_task {
            task.abort();
        }
        self.client.clear();
        let _ = child.kill().await;
        let _ = child.wait().await;
        bond.release();
        outcome
    }

    /// Returns `true` if a valid Spotify session was available and automatic pairing was dispatched.
    async fn try_auto_pair(self: &Arc<Self>, zc_port: u16, device_name: &str) -> bool {
        let session = self.session.read().await.clone();
        let Some(session) = session.filter(|s| !s.is_invalid()) else {
            self.mutate(|s| {
                if !s.playback.logged_in {
                    s.phase = SoloistPhase::Pairing;
                    s.pairing_mode = Some("manual".to_string());
                }
            })
            .await;
            return false;
        };

        self.mutate(|s| {
            if !s.playback.logged_in {
                s.phase = SoloistPhase::Pairing;
                s.pairing_mode = Some("auto".to_string());
            }
        })
        .await;

        let http = self.http.clone();
        let name = device_name.to_string();
        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            match pairing::auto_pair(&http, &session, zc_port, &name).await {
                Ok(()) => {
                    log::info!("Soloist auto-paired via Spotify token exchange");
                }
                Err(err) => {
                    log::warn!("Soloist auto-pairing fell back to Spotify Connect: {err:#}");
                    mgr.mutate(|s| {
                        if !s.playback.logged_in && s.phase == SoloistPhase::Pairing {
                            s.pairing_mode = Some("manual".to_string());
                        }
                    })
                    .await;
                }
            }
        });
        true
    }

    async fn push_to_player_hub(&self, snap: &SoloistStateSnapshot) {
        let Some(hub) = self.player_hub.read().await.clone() else {
            return;
        };
        hub.apply_soloist_snapshot(snap).await;
    }
}

enum StartupWait {
    Port(u16),
    Stopped,
    Exited(Option<i32>),
}

enum ChildOutcome {
    Stopped,
    Update(Build),
    Expired,
    /// It said what is wrong, and another build would say the same.
    Refused(StartProblem),
    Crashed { early: bool },
}

#[derive(Debug, PartialEq, Eq)]
struct StartProblem {
    code: &'static str,
    message: String,
}

impl std::fmt::Display for StartProblem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for StartProblem {}

/// The last lines Soloist wrote. They say why it stopped.
#[derive(Clone, Default)]
struct LastWords(Arc<std::sync::Mutex<VecDeque<String>>>);

impl LastWords {
    fn push(&self, line: String) {
        let mut lines = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if lines.len() == 40 {
            lines.pop_front();
        }
        lines.push_back(line);
    }

    /// Exit code 1 is every problem that Soloist noticed by itself, from a wrong key to a folder
    /// that is in use.
    fn problem(&self) -> StartProblem {
        let lines = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let said = |text: &str| lines.iter().any(|line| line.contains(text));
        if said("login failed") {
            return StartProblem {
                code: "bad_key",
                message: "Spotify did not accept the key. Create a new one and paste it here."
                    .to_string(),
            };
        }
        if said("another session is running") {
            return StartProblem {
                code: "in_use",
                message: "The player is still running from before. Try again in a moment."
                    .to_string(),
            };
        }
        // After the time, the level and the place in the code: `09:50:11.277 E [/f:1 ] text`.
        let last = lines.iter().rev().map(|line| match line.split_once("] ") {
            Some((_, text)) => text.trim(),
            None => line.trim(),
        });
        StartProblem {
            code: "start_failed",
            message: match last.into_iter().find(|text| !text.is_empty()) {
                Some(text) => {
                    let text: String = text.chars().take(200).collect();
                    format!("The player could not start. It says: {text}")
                }
                None => "The player could not start.".to_string(),
            },
        }
    }
}

async fn how_it_ended(code: Option<i32>, early: bool, last_words: &LastWords) -> ChildOutcome {
    match code {
        Some(EXIT_EXPIRED) => ChildOutcome::Expired,
        Some(EXIT_FAILURE) if early => {
            // Its last lines can still be on their way.
            tokio::time::sleep(Duration::from_millis(300)).await;
            ChildOutcome::Refused(last_words.problem())
        }
        Some(0) => ChildOutcome::Crashed { early: false },
        _ => ChildOutcome::Crashed { early },
    }
}

fn spawn_log_reader<R: tokio::io::AsyncRead + Unpin + Send + 'static>(
    reader: R,
    log_path: PathBuf,
    api_key: String,
    zc_tx: watch::Sender<Option<u16>>,
    stream_tx: tokio::sync::mpsc::UnboundedSender<quality::LogStream>,
    last_words: LastWords,
) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        let mut stream_reader = StreamLogReader::default();
        let mut file = tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .await
            .ok();
        let mut written_bytes: usize = 0;
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(port) = pairing::parse_zeroconf_port(&line) {
                let _ = zc_tx.send(Some(port));
            }
            if let Some(stream) = stream_reader.line(&line) {
                let _ = stream_tx.send(stream);
            }
            let clean = redact_line(&line, Some(&api_key));
            last_words.push(clean.clone());
            if written_bytes < MAX_LOG_BYTES
                && let Some(f) = file.as_mut()
            {
                written_bytes = written_bytes.saturating_add(clean.len() + 1);
                let _ = f.write_all(clean.as_bytes()).await;
                let _ = f.write_all(b"\n").await;
            }
        }
    });
}

async fn setup_api_key_via_stdin(bin: &Path, data_dir: &Path, api_key: &str) -> Result<()> {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.arg("setup-api-key")
        .arg("--data-dir")
        .arg(data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.spawn().context("Could not run soloist setup-api-key")?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(api_key.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.shutdown().await?;
    }
    let output = tokio::time::timeout(Duration::from_secs(10), child.wait_with_output()).await??;
    ensure!(
        output.status.success(),
        "Soloist rejected the API key during setup."
    );
    Ok(())
}

async fn record_early_crash(builds: &Path, build: &Build) -> Result<bool> {
    let mut trial = install::load_trial(builds).await;
    let bad = trial.crashed(build);
    install::save_trial(builds, &trial).await?;
    Ok(bad)
}

async fn prove_build(builds: &Path, build: &Build) -> Result<()> {
    let mut trial = install::load_trial(builds).await;
    let before = trial.clone();
    trial.proved(build);
    if trial != before {
        install::save_trial(builds, &trial).await?;
    }
    Ok(())
}

async fn fallback_build(builds: &Path, current: &Build) -> Option<Build> {
    let previous = install::saved(builds, "previous.json").await?;
    let trial = install::load_trial(builds).await;
    (previous.digest != current.digest && !trial.is_bad(&previous.digest)).then_some(previous)
}

fn builds_dir(root: &Path) -> PathBuf {
    root.join("builds")
}

fn soloist_data_dir(root: &Path) -> PathBuf {
    root.join("data")
}

fn soloist_cache_dir(root: &Path) -> PathBuf {
    root.join("cache")
}

fn key_path(root: &Path) -> PathBuf {
    root.join("api-key")
}

fn read_api_key(root: &Path) -> Option<String> {
    std::fs::read_to_string(key_path(root))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn read_device_id(data_dir: &Path) -> Option<String> {
    std::fs::read_to_string(data_dir.join(".device_id"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn load_settings(db_path: &Path) -> SoloistSettings {
    Database::open(db_path)
        .ok()
        .and_then(|db| db.get_setting_json::<SoloistSettings>(SETTINGS_KEY).ok().flatten())
        .unwrap_or_default()
}

fn save_settings(db_path: &Path, settings: &SoloistSettings) -> Result<()> {
    let db = Database::open(db_path)?;
    db.set_setting_json(SETTINGS_KEY, settings)?;
    Ok(())
}

fn demo_stream_for(quality: AudioQuality) -> StreamInfo {
    match quality {
        AudioQuality::Lossless => StreamInfo {
            tier: Some("lossless".to_string()),
            source_bit_depth: Some(24),
            codec: Some("FLAC".to_string()),
            bitrate_kbps: Some(1411),
            sample_rate_hz: Some(44_100),
            sample_format: Some("32-bit-float-pcm".to_string()),
            output_format: Some("32-bit-float-pcm, 44100 Hz".to_string()),
            gain_db: Some(-4.2),
            label: "FLAC 24-bit / 44.1 kHz".to_string(),
            lossless: true,
        },
        AudioQuality::VeryHigh => StreamInfo {
            tier: Some("very_high".to_string()),
            source_bit_depth: None,
            codec: Some("Vorbis".to_string()),
            bitrate_kbps: Some(320),
            sample_rate_hz: Some(44_100),
            sample_format: Some("32-bit-float-pcm".to_string()),
            output_format: Some("32-bit-float-pcm, 44100 Hz".to_string()),
            gain_db: Some(-4.2),
            label: "Vorbis 320 kbps".to_string(),
            lossless: false,
        },
        AudioQuality::High => StreamInfo {
            tier: Some("high".to_string()),
            source_bit_depth: None,
            codec: Some("Vorbis".to_string()),
            bitrate_kbps: Some(160),
            sample_rate_hz: Some(44_100),
            sample_format: Some("32-bit-float-pcm".to_string()),
            output_format: Some("32-bit-float-pcm, 44100 Hz".to_string()),
            gain_db: Some(-4.2),
            label: "Vorbis 160 kbps".to_string(),
            lossless: false,
        },
        AudioQuality::Normal => StreamInfo {
            tier: Some("normal".to_string()),
            source_bit_depth: None,
            codec: Some("Vorbis".to_string()),
            bitrate_kbps: Some(96),
            sample_rate_hz: Some(44_100),
            sample_format: Some("32-bit-float-pcm".to_string()),
            output_format: Some("32-bit-float-pcm, 44100 Hz".to_string()),
            gain_db: Some(-4.2),
            label: "Vorbis 96 kbps".to_string(),
            lossless: false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_output_goes_back_to_the_system_default() {
        let dir = std::env::temp_dir().join(format!("bside-soloist-{}", rand::random::<u64>()));
        std::fs::create_dir_all(&dir).unwrap();
        let manager = SoloistManager::new(dir.clone(), dir.join("history.db"));
        let patch = |json: &str| serde_json::from_str::<SoloistSettingsPatch>(json).unwrap();

        manager.update_settings(patch(r#"{"audio_device":"headphones"}"#)).await.unwrap();
        let after = manager.update_settings(patch(r#"{"quality":"high"}"#)).await.unwrap();
        assert_eq!(after.settings.audio_device.as_deref(), Some("headphones"));
        let after = manager.update_settings(patch(r#"{"audio_device":null}"#)).await.unwrap();
        assert_eq!(after.settings.audio_device, None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_problem_that_soloist_names_is_not_a_broken_build() {
        let ended = async |lines: &[&str], code: Option<i32>, early: bool| {
            let words = LastWords::default();
            lines.iter().for_each(|line| words.push(line.to_string()));
            how_it_ended(code, early, &words).await
        };
        let key = "09:50:11.277 E [/f:1 ] login failed: make sure --api-key is valid";
        let refused = |outcome| match outcome {
            ChildOutcome::Refused(problem) => problem,
            _ => panic!("counted as a crash"),
        };
        assert_eq!(refused(ended(&[key, "bye"], Some(1), true).await).code, "bad_key");
        let busy = "E [/f:1 ] another session is running for data directory";
        assert_eq!(refused(ended(&[busy], Some(1), true).await).code, "in_use");
        let other = refused(ended(&["09:50 E [/f:2 ] no such device", ""], Some(1), true).await);
        assert_eq!(other.message, "The player could not start. It says: no such device");

        assert!(matches!(ended(&[], Some(10), true).await, ChildOutcome::Expired));
        // Killed by a signal, or by Windows.
        for code in [None, Some(-1_073_741_819)] {
            let outcome = ended(&[key], code, true).await;
            assert!(matches!(outcome, ChildOutcome::Crashed { early: true }));
        }
        let outcome = ended(&[], Some(1), false).await;
        assert!(matches!(outcome, ChildOutcome::Crashed { early: false }));
    }
}
