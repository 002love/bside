//! Built-in music player powered by Spotify Soloist.
//!
//! Runs as an owned child process inside the desktop app (both local and remote-server
//! modes), managed automatically: official CDN download, 90-day expiry tracking,
//! crash-trial rollback, automatic DPoP pairing (with Spotify Connect fallback),
//! server-side quality selection, local WebSocket control, and exact playback position
//! updates for lyrics, beat-sync effects, and Jam.

pub mod audio_devices;
#[cfg(all(feature = "desktop-eq", any(target_os = "linux", target_os = "macos")))]
mod equalizer;
pub mod install;
pub mod media;
pub mod owned;
pub mod pairing;
pub mod protocol;
pub mod quality;
mod resume;

pub use media::{MediaCommand, MediaPlaybackStatus, SystemMediaState};

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, ensure};
use librespot_core::session::Session;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{Mutex, Notify, RwLock, watch};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::MissedTickBehavior;

use crate::db::Database;
use crate::pictures::{MB, empty_folder, folder_size};
use crate::spotify::{PlayerSnapshot, RepeatMode, ShuffleMode};
use crate::spotify::server_clock::ServerClock;
use crate::web::PlayerHub;

use audio_devices::AudioOutputDevice;
use install::Build;
use protocol::{LocalClient, SoloistPlaybackSnapshot, now_ms};
use quality::{
    AudioQuality, LogStream, LoudnessNormalization, StreamInfo, StreamLogReader, redact_line,
};
use resume::{Interrupted, Step};

pub const SETTINGS_KEY: &str = "soloist_settings";
pub const SOLOIST_DASHBOARD_URL: &str = "https://developer.spotify.com/dashboard/soloist";
const EXIT_FAILURE: i32 = 1;
const EXIT_EXPIRED: i32 = 10;
/// The only problem that goes away with the next connection to Spotify.
const NO_DOWNLOAD: &str = "no_download";
const RECONNECT_WINDOW: Duration = Duration::from_secs(15);
const MAX_LOG_BYTES: usize = 5 * 1024 * 1024;
const MAX_DIARY_BYTES: u64 = 256 * 1024;
/// How long to wait before each new start after the player stopped by itself.
const RETRY_AFTER: [Duration; 3] =
    [Duration::from_secs(2), Duration::from_secs(10), Duration::from_secs(30)];
/// Whatever stopped a player that ran for this long has nothing to do with the last time.
const STEADY: Duration = Duration::from_secs(10 * 60);
/// Spotify answers in less than a second, or not at all.
const SAVE_QUALITY_WITHIN: Duration = Duration::from_secs(8);
const SAVE_QUALITY_TRIES: u32 = 4;
const SAVE_QUALITY_AGAIN: Duration = Duration::from_secs(30);
/// How long a player that was paired may take to say so.
const PAIRED_WITHIN: Duration = Duration::from_secs(8);
const PAIR_INPUT_WAIT: Duration = Duration::from_secs(10);
/// A slow network must not multiply the full request timeout by the number of retries.
const PAIR_ATTEMPT_BUDGET: Duration = Duration::from_secs(25);
const REMOTE_NO_SESSION_POLL_FAST: Duration = Duration::from_millis(500);
const REMOTE_NO_SESSION_POLL_SLOW: Duration = Duration::from_secs(1);
const REMOTE_NO_SESSION_POLL_MAX: Duration = Duration::from_secs(15);
const REMOTE_AUTH_RECHECK: Duration = Duration::from_secs(15);
/// The demo starts over when the last visitor left it alone for this long.
const DEMO_STARTS_OVER_AFTER: Duration = Duration::from_secs(30 * 60);
/// How much room the songs may take, in MB.
pub const CACHE_LIMITS_MB: [u32; 6] = [256, 512, 1024, 2048, 5120, 10240];
const DEFAULT_CACHE_LIMIT_MB: u32 = 512;
const DEMO_CACHE_BYTES: u64 = 214 * 1024 * 1024;

/// Ten gains in tenths of a decibel. Keep the saved curve when bypassed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct EqSettings {
    pub enabled: bool,
    pub bands: [i16; 10],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EqStatus {
    #[default]
    Unsupported,
    Direct,
    Waiting,
    Routed,
    Failed,
}

impl EqStatus {
    fn initial() -> Self {
        #[cfg(all(feature = "desktop-eq", target_os = "macos"))]
        if equalizer::available() {
            return Self::Direct;
        }
        if cfg!(all(feature = "desktop-eq", target_os = "linux")) {
            Self::Direct
        } else {
            Self::Unsupported
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoloistSettings {
    #[serde(default)]
    pub equalizer: EqSettings,
    #[serde(default)]
    pub equalizer_presets: std::collections::BTreeMap<String, [i16; 10]>,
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
    /// How much of the disk the player may use to keep songs it has played.
    #[serde(default = "default_cache_limit_mb")]
    pub cache_limit_mb: u32,
}

impl Default for SoloistSettings {
    fn default() -> Self {
        Self {
            equalizer: EqSettings::default(),
            equalizer_presets: Default::default(),
            enabled: false,
            device_name: default_device_name(),
            quality: AudioQuality::VeryHigh,
            normalization: LoudnessNormalization::Normal,
            audio_device: None,
            exclusive: false,
            initial_volume: default_initial_volume(),
            cache_limit_mb: DEFAULT_CACHE_LIMIT_MB,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SoloistSettingsPatch {
    pub equalizer: Option<EqSettings>,
    pub equalizer_presets: Option<std::collections::BTreeMap<String, [i16; 10]>>,
    pub enabled: Option<bool>,
    pub device_name: Option<String>,
    pub quality: Option<AudioQuality>,
    pub normalization: Option<LoudnessNormalization>,
    /// `null` is the system default, which is something else than no change.
    #[serde(default, deserialize_with = "even_null")]
    pub audio_device: Option<Option<String>>,
    pub exclusive: Option<bool>,
    pub initial_volume: Option<u8>,
    pub cache_limit_mb: Option<u32>,
}

fn even_null<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

fn default_initial_volume() -> u8 {
    50
}

fn default_cache_limit_mb() -> u32 {
    DEFAULT_CACHE_LIMIT_MB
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
        "That does not look like a Soloist key."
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
    /// Zero until both the local listener and the Spotify session are available.
    #[serde(default)]
    pub pairing_attempt: u8,
    pub settings: SoloistSettings,
    #[serde(default)]
    pub eq_status: EqStatus,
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
            pairing_attempt: 0,
            settings: SoloistSettings::default(),
            eq_status: EqStatus::Unsupported,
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

#[derive(Default)]
struct RuntimeSlot {
    stop_tx: Option<watch::Sender<bool>>,
    task: Option<JoinHandle<()>>,
}

pub struct SoloistManager {
    root_dir: PathBuf,
    db_path: PathBuf,
    http: reqwest::Client,
    demo: bool,
    remote_server: bool,
    state: RwLock<SoloistStateSnapshot>,
    state_tx: watch::Sender<SoloistStateSnapshot>,
    session: RwLock<Option<Session>>,
    player_hub: RwLock<Option<Arc<PlayerHub>>>,
    remote_pairer: RwLock<Option<Arc<dyn pairing::RemotePairingClient>>>,
    client: LocalClient,
    runtime: Mutex<RuntimeSlot>,
    /// Serializes lifecycle transitions (`save_key`, `remove_key`, `update_settings`, `re_pair`, `shutdown`).
    lifecycle: Mutex<()>,
    quality_poke: Arc<Notify>,
    sleep_or_wake: watch::Sender<()>,
    retry_pair: Notify,
    /// What to go on with after a restart.
    interrupted: std::sync::Mutex<Option<Interrupted>>,
    /// Select after explicit setup or a restart of an active player, unless another device
    /// took over in the meantime.
    reclaim_on_start: AtomicBool,
    /// bside is on its way out, so nothing starts any more.
    closing: AtomicBool,
    /// A new limit for the songs on the disk waits until nothing plays.
    limit_waits: AtomicBool,
    demo_changed_at: std::sync::Mutex<Option<Instant>>,
    demo_cache_bytes: AtomicU64,
}

impl SoloistManager {
    pub fn new(data_dir: PathBuf, db_path: PathBuf) -> Arc<Self> {
        Self::for_desktop(data_dir, db_path, false)
    }

    pub(crate) fn for_desktop(data_dir: PathBuf, db_path: PathBuf, remote_server: bool) -> Arc<Self> {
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
            pairing_attempt: 0,
            settings,
            eq_status: EqStatus::initial(),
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

        let mut manager = Self::with(root_dir, db_path, http, false, snapshot);
        manager.remote_server = remote_server;
        Arc::new(manager)
    }

    fn with(
        root_dir: PathBuf,
        db_path: PathBuf,
        http: reqwest::Client,
        demo: bool,
        state: SoloistStateSnapshot,
    ) -> Self {
        let (state_tx, _) = watch::channel(state.clone());
        Self {
            root_dir,
            db_path,
            http,
            demo,
            remote_server: false,
            state: RwLock::new(state),
            state_tx,
            session: RwLock::new(None),
            player_hub: RwLock::new(None),
            remote_pairer: RwLock::new(None),
            client: LocalClient::default(),
            runtime: Mutex::default(),
            lifecycle: Mutex::new(()),
            quality_poke: Arc::new(Notify::new()),
            sleep_or_wake: watch::channel(()).0,
            retry_pair: Notify::new(),
            interrupted: std::sync::Mutex::default(),
            reclaim_on_start: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            limit_waits: AtomicBool::new(false),
            demo_changed_at: std::sync::Mutex::default(),
            demo_cache_bytes: AtomicU64::new(DEMO_CACHE_BYTES),
        }
    }

    /// Creates a simulated Soloist manager for `bside demo` so visitors can try
    /// the full setup, quality switch, and live signal-path stage without a real key.
    pub fn demo(db_path: PathBuf) -> Arc<Self> {
        Arc::new(Self::with(
            PathBuf::new(),
            db_path,
            reqwest::Client::new(),
            true,
            demo_state(),
        ))
    }

    pub fn is_demo(&self) -> bool {
        self.demo
    }

    pub fn client(&self) -> LocalClient {
        self.client.clone()
    }

    /// Only the running local player should pause. Never send a command to another
    /// Spotify Connect device, or replay a sleep event on the next launch.
    pub fn on_sleep_or_wake(&self) {
        self.sleep_or_wake.send_replace(());
    }

    pub async fn snapshot(&self) -> SoloistStateSnapshot {
        if self.demo && self.is_left_alone() {
            let fresh = demo_state();
            *self.state.write().await = fresh.clone();
            self.state_tx.send_replace(fresh);
        }
        self.state.read().await.clone()
    }

    /// Subscribes to Soloist state and playback transitions (used by OS media controls).
    pub fn subscribe(&self) -> watch::Receiver<SoloistStateSnapshot> {
        self.state_tx.subscribe()
    }

    pub async fn player_hub(&self) -> Option<Arc<PlayerHub>> {
        self.player_hub.read().await.clone()
    }

    /// Current playback state formatted for OS media controls, or `None` when Soloist is idle.
    pub async fn media_state(&self) -> Option<SystemMediaState> {
        let soloist = self.snapshot().await;
        let hub_snap = match self.player_hub.read().await.clone() {
            Some(hub) => Some(hub.snapshot().await),
            None => None,
        };
        SystemMediaState::from_snapshots(&soloist, hub_snap.as_ref())
    }

    /// Executes a playback command coming from OS media controls (media keys, Control Center,
    /// SMTC, MPRIS) against the built-in Soloist player.
    pub async fn handle_media_command(&self, cmd: MediaCommand) {
        if self.demo {
            return;
        }
        let snap = self.snapshot().await;
        if matches!(cmd, MediaCommand::SetVolume(101..)) {
            return;
        }
        let idle_volume = matches!(cmd, MediaCommand::SetVolume(_))
            && snap.phase == SoloistPhase::Ready && snap.playback.logged_in;
        if snap.playback.is_idle() && !idle_volume {
            return;
        }

        let resolved = match cmd {
            MediaCommand::TogglePlayPause => {
                if snap.playback.is_playing && !snap.playback.is_paused {
                    MediaCommand::Pause
                } else {
                    MediaCommand::Play
                }
            }
            MediaCommand::Stop => MediaCommand::Pause,
            MediaCommand::SeekBy(delta_ms) => {
                // What the system shows, which is right after a mix as well.
                let current = match self.media_state().await {
                    Some(shown) => shown.estimated_position_ms(now_ms()),
                    None => snap.playback.estimated_position_ms(now_ms()),
                };
                let raw = current.saturating_add(delta_ms).max(0);
                let target = if snap.playback.duration_ms > 0 {
                    raw.min(snap.playback.duration_ms)
                } else {
                    raw
                };
                MediaCommand::SeekTo(target)
            }
            other => other,
        };

        let hub = self.player_hub.read().await.clone();
        let dev_id = self.client.device_id().or(snap.device_id);

        // Pausing and the volume of one's own player are always allowed.
        let is_own = matches!(
            resolved,
            MediaCommand::SetVolume(_) | MediaCommand::Pause | MediaCommand::Play
        );
        // These keys belong to Soloist. They must never take playback back
        // from the shared speaker, or bypass a host's limits via the socket.
        let blocked = || {
            hub.as_ref().is_some_and(|hub| {
                hub.uses_shared_speaker() || (!is_own && !hub.can_control_playback())
            })
        };
        if blocked() {
            return;
        }
        if let (Some(hub), Some(dev_id)) = (hub.as_ref(), dev_id.as_deref()) {
            let res = match resolved {
                MediaCommand::Play => hub.resume(Some(dev_id)).await.map(drop),
                MediaCommand::Pause => hub.pause(Some(dev_id)).await.map(drop),
                MediaCommand::Next => hub.next(Some(dev_id)).await.map(drop),
                MediaCommand::Previous => hub.previous(Some(dev_id)).await.map(drop),
                MediaCommand::SeekTo(pos) => hub.seek(pos.max(0), Some(dev_id)).await.map(drop),
                MediaCommand::SetVolume(pct) => {
                    hub.set_volume(u16::from(pct), Some(dev_id)).await.map(drop)
                }
                MediaCommand::SetShuffle(on) => {
                    let mode = ShuffleMode::new(on, false);
                    hub.set_shuffle(mode, Some(dev_id)).await.map(drop)
                }
                MediaCommand::SetRepeat(mode) => hub.set_repeat(mode, Some(dev_id)).await.map(drop),
                MediaCommand::TogglePlayPause | MediaCommand::Stop | MediaCommand::SeekBy(_) => {
                    unreachable!("normalized above")
                }
            };
            // What a Jam did not take must not happen only here either.
            if res.is_ok() || blocked() || (!is_own && !hub.follows_library()) {
                return;
            }
        }

        // Direct fallback for remote-server desktop mode (no local PlayerHub) or when
        // PlayerHub has no active Spotify session yet.
        let res = match resolved {
            MediaCommand::Play => self.client.resume().await,
            MediaCommand::Pause => self.client.pause().await,
            MediaCommand::Next => self.client.skip_next().await,
            MediaCommand::Previous => self.client.skip_prev().await,
            MediaCommand::SeekTo(pos) => self.client.seek(pos.max(0)).await,
            MediaCommand::SetVolume(pct) => self.client.set_volume(pct).await,
            MediaCommand::SetShuffle(on) => self.client.set_shuffle(on).await,
            MediaCommand::SetRepeat(mode) => self.client.set_repeat(mode).await,
            MediaCommand::TogglePlayPause | MediaCommand::Stop | MediaCommand::SeekBy(_) => {
                unreachable!("normalized above")
            }
        };
        if let Err(err) = res {
            log::debug!("Soloist media command {resolved:?} failed: {err:#}");
        }
    }

    /// Whether a visitor of the demo changed something and is gone by now.
    fn is_left_alone(&self) -> bool {
        let mut changed_at = self.demo_changed_at.lock().unwrap_or_else(|e| e.into_inner());
        changed_at.take_if(|at| at.elapsed() > DEMO_STARTS_OVER_AFTER).is_some()
    }

    /// Writes down what happened to the player. The desktop app shows its own log to nobody.
    fn note(&self, text: &str) {
        log::info!("Soloist: {text}");
        if self.demo {
            return;
        }
        let path = self.root_dir.join("player.log");
        if std::fs::metadata(&path).is_ok_and(|file| file.len() > MAX_DIARY_BYTES) {
            let _ = std::fs::rename(&path, self.root_dir.join("player.old.log"));
        }
        let mut options = std::fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
        let _ = options.open(path).and_then(|mut file| {
            use std::io::Write;
            writeln!(file, "{now} {text}")
        });
    }

    pub async fn attach_player_hub(self: &Arc<Self>, player: Arc<PlayerHub>) {
        *self.player_hub.write().await = Some(player);
    }

    pub(crate) async fn attach_remote_pairer(
        &self,
        pairer: Arc<dyn pairing::RemotePairingClient>,
    ) {
        *self.remote_pairer.write().await = Some(pairer);
    }

    /// `None` while there is no connection to Spotify. Signing out is `sign_out`.
    pub async fn set_session(self: &Arc<Self>, session: Option<Session>) {
        let account = signed_in_as(session.as_ref());
        *self.session.write().await = session;
        if let Some(account) = account
            && !self.demo
        {
            // It can take seconds until a player has stopped, and the friends wait for this.
            let manager = Arc::clone(self);
            tokio::spawn(async move { manager.signed_in(&account).await });
        }
    }

    async fn signed_in(self: &Arc<Self>, account: &str) {
        let _guard = self.lifecycle.lock().await;
        if !self.state.read().await.has_key {
            return;
        }
        match read_account(&self.root_dir) {
            Some(before) if before != account => {
                self.note("Another account signed in. The player and the key of the last one are gone.");
                if let Err(err) = self.remove_key_locked().await {
                    self.note(&format!("Could not remove the player: {err:#}"));
                }
                return;
            }
            Some(_) => {}
            None => self.remember_account(account).await,
        }
        let is_worth_a_try = {
            let state = self.state.read().await;
            state.phase != SoloistPhase::Error || state.error_code.as_deref() == Some(NO_DOWNLOAD)
        };
        if is_worth_a_try {
            self.ensure_running_locked().await;
        }
        self.quality_poke.notify_one();
    }

    async fn remember_account(&self, account: &str) {
        let (path, account) = (account_path(&self.root_dir), account.to_string());
        let _ = tokio::task::spawn_blocking(move || {
            install::write_private_atomic(&path, account.as_bytes())
        })
        .await;
    }

    /// Stops the player and takes it out of the account. The key stays for the next sign-in.
    pub async fn sign_out(self: &Arc<Self>) {
        *self.session.write().await = None;
        if self.demo {
            return;
        }
        let _guard = self.lifecycle.lock().await;
        self.stop_supervisor_locked().await;
        self.forget_interrupted();
        let _ = tokio::fs::remove_dir_all(soloist_data_dir(&self.root_dir)).await;
        self.mutate(|s| {
            s.device_id = None;
            s.pairing_mode = None;
            s.pairing_attempt = 0;
            s.playback = SoloistPlaybackSnapshot::default();
            s.error = None;
            s.error_code = None;
            if s.supported {
                s.phase = SoloistPhase::Disabled;
            }
        })
        .await;
    }

    fn forget_interrupted(&self) {
        *self.interrupted.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.reclaim_on_start.store(false, Ordering::SeqCst);
    }

    fn has_pending_reclaim(&self) -> bool {
        self.reclaim_on_start.load(Ordering::SeqCst)
            || self
                .interrupted
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_some()
    }

    /// Starts Soloist automatically on app launch if it was previously enabled with a key.
    pub async fn start_if_enabled(self: &Arc<Self>) {
        if self.demo {
            return;
        }
        let snap = self.snapshot().await;
        if !snap.supported || !snap.settings.enabled || !snap.has_key {
            return;
        }
        // After signing out it knows no account, and gets one with the next sign-in. Only when the
        // app shows the bside of a server is there nobody here who signs in.
        let is_signed_out = self.player_hub.read().await.is_some()
            && !soloist_data_dir(&self.root_dir).exists();
        if is_signed_out {
            self.mutate(|s| s.phase = SoloistPhase::Disabled).await;
        } else {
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
            "Spotify has no player for {}.",
            install::platform_label()
        );

        let _guard = self.lifecycle.lock().await;
        let path = key_path(&self.root_dir);
        let key_bytes = key.into_bytes();
        tokio::task::spawn_blocking(move || install::write_private_atomic(&path, &key_bytes))
            .await??;
        // A wrong key can look like a broken build, so with a new one every build gets a new try.
        install::forget_trial(&builds_dir(&self.root_dir)).await;
        let account = signed_in_as(self.session.read().await.as_ref());
        if let Some(account) = account {
            self.remember_account(&account).await;
        }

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
            self.state_tx.send_replace(s.clone());
            s.settings.clone()
        };
        save_settings(&self.db_path, &next_settings)?;

        if next_settings.enabled {
            self.select_after_setup().await;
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
        let snap = self.remove_key_locked().await?;
        for dir in [builds_dir(&self.root_dir), soloist_cache_dir(&self.root_dir)] {
            let _ = tokio::fs::remove_dir_all(dir).await;
        }
        Ok(snap)
    }

    async fn remove_key_locked(self: &Arc<Self>) -> Result<SoloistStateSnapshot> {
        self.stop_supervisor_locked().await;
        self.forget_interrupted();
        for file in [key_path(&self.root_dir), account_path(&self.root_dir)] {
            let _ = tokio::fs::remove_file(file).await;
        }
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
            s.pairing_attempt = 0;
            s.playback = SoloistPlaybackSnapshot::default();
            s.error = None;
            s.error_code = None;
            self.state_tx.send_replace(s.clone());
            s.settings.clone()
        };
        save_settings(&self.db_path, &next_settings)?;
        Ok(self.snapshot().await)
    }

    pub async fn update_settings(
        self: &Arc<Self>,
        patch: SoloistSettingsPatch,
    ) -> Result<SoloistStateSnapshot> {
        ensure!(
            patch.initial_volume.is_none_or(|v| v <= 100),
            "Initial volume must be between 0 and 100"
        );
        let _guard = self.lifecycle.lock().await;
        let (prev, next, has_key, supported, attach_eq, retry) = {
            let mut s = self.state.write().await;
            let prev = s.settings.clone();
            if let Some(presets) = patch.equalizer_presets {
                ensure!(presets.len() <= 64 && presets.keys().all(|name|
                    !name.trim().is_empty() && name.chars().count() <= 48
                ), "Choose up to 64 presets with names of 1 to 48 characters.");
                s.settings.equalizer_presets = presets.into_iter()
                    .map(|(name, bands)| (name, bands.map(|gain| gain.clamp(-120, 120))))
                    .collect();
            }
            if let Some(mut eq) = patch.equalizer {
                eq.bands = eq.bands.map(|gain| gain.clamp(-120, 120));
                s.settings.equalizer = eq;
            }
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
                s.settings.initial_volume = vol;
            }
            if let Some(limit) = patch.cache_limit_mb
                && CACHE_LIMITS_MB.contains(&limit)
            {
                s.settings.cache_limit_mb = limit;
            }
            let attach_eq = cfg!(all(feature = "desktop-eq", target_os = "linux"))
                && !prev.equalizer.enabled
                && s.settings.equalizer.enabled
                && !s.settings.exclusive
                && matches!(s.eq_status, EqStatus::Direct | EqStatus::Failed);
            if attach_eq
                || prev.audio_device != s.settings.audio_device
                || prev.exclusive != s.settings.exclusive
                || !s.settings.enabled
            {
                s.eq_status = if self.demo { EqStatus::Routed } else { EqStatus::initial() };
            }
            self.state_tx.send_replace(s.clone());
            let retry = patch.enabled == Some(true)
                && (s.phase == SoloistPhase::Error || s.error_code.as_deref() == Some("no_listener"));
            (prev, s.settings.clone(), s.has_key, s.supported, attach_eq, retry)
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
            self.forget_interrupted();
            self.mutate(|s| {
                s.phase = SoloistPhase::Disabled;
                s.pairing_mode = None;
                s.pairing_attempt = 0;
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

        let needs_restart = attach_eq
            || retry
            || !prev.enabled
            || prev.device_name != next.device_name
            || prev.audio_device != next.audio_device
            || prev.exclusive != next.exclusive
            || prev.normalization != next.normalization;

        let quality_changed = prev.quality != next.quality;
        if prev.cache_limit_mb != next.cache_limit_mb {
            self.limit_waits.store(true, Ordering::SeqCst);
        }

        if !prev.enabled || retry {
            self.select_after_setup().await;
        }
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

    /// How many bytes the songs on the disk take.
    pub async fn cache_bytes(&self) -> u64 {
        if self.demo {
            return self.demo_cache_bytes.load(Ordering::SeqCst);
        }
        let cache = soloist_cache_dir(&self.root_dir);
        tokio::task::spawn_blocking(move || folder_size(&cache)).await.unwrap_or(0)
    }

    /// Deletes the songs on the disk. Music that plays here stops for a moment, because the player
    /// has to let go of them first.
    pub async fn clear_cache(self: &Arc<Self>) -> Result<()> {
        if self.demo {
            self.demo_cache_bytes.store(0, Ordering::SeqCst);
            return Ok(());
        }
        let _guard = self.lifecycle.lock().await;
        let was_running = self.is_running().await;
        self.stop_supervisor_locked().await;
        let cache = soloist_cache_dir(&self.root_dir);
        let cleared = tokio::task::spawn_blocking(move || empty_folder(&cache)).await?;
        if was_running {
            self.ensure_running_locked().await;
        }
        cleared.context("The songs could not be deleted")
    }

    async fn is_running(&self) -> bool {
        let slot = self.runtime.lock().await;
        slot.task.as_ref().is_some_and(|handle| !handle.is_finished())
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
        let hub = self.player_hub.read().await.clone();
        let check_target = || {
            anyhow::ensure!(
                !hub.as_ref().is_some_and(|hub| hub.uses_shared_speaker()),
                "Leave the shared speaker before switching playback devices."
            );
            Ok::<_, anyhow::Error>(())
        };
        check_target()?;
        if let Some(device_id) = self.client.device_id()
            && let Some(hub) = hub.as_ref()
            && hub.active_session().await.is_some()
        {
            let snap = hub.snapshot().await;
            if resume::another_device_is_active(&snap, &device_id) {
                match hub.transfer(&device_id, Some(true)).await {
                    Ok(_) => return Ok(self.snapshot().await),
                    Err(err) => self.note(&format!("Spotify did not move the music here: {err}")),
                }
            }
        }
        check_target()?;
        if let Err(err) = self.client.activate().await {
            self.note(&format!("The player did not take over: {err:#}"));
            let name = self.state.read().await.settings.device_name.clone();
            anyhow::bail!("The music did not move here. Try again, or pick “{name}” in Spotify.");
        }
        Ok(self.snapshot().await)
    }

    /// Never erase a freshly completed sign-in if a Retry click arrived late.
    pub async fn retry_pairing(&self) -> SoloistStateSnapshot {
        self.mutate(|s| {
            if s.phase == SoloistPhase::Pairing && s.pairing_mode.as_deref() == Some("manual")
                && !matches!(s.error_code.as_deref(), Some("remote_server" | "declined" | "rate_limited" | "no_listener"))
            {
                s.error_code = None;
                s.pairing_mode = Some("auto".into());
                s.pairing_attempt = 0;
                self.retry_pair.notify_one();
            }
        })
        .await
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
            "Spotify has no player for this computer."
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
            // While music is loaded here, the running supervisor takes `pending.json` later.
            let _guard = self.lifecycle.lock().await;
            let snap = self.snapshot().await;
            if snap.settings.enabled && snap.has_key && snap.playback.is_idle() {
                self.restart_supervisor_locked().await;
            }
        } else if let Some(mut cur) = current {
            cur.checked = install::now();
            let _ = install::remember(&builds_dir, "current.json", &cur).await;
        }
        Ok(self.snapshot().await)
    }

    pub async fn shutdown(&self) {
        self.closing.store(true, Ordering::SeqCst);
        // Whoever changes something right now may wait for Spotify, and bside should not stay open
        // for that. Nothing starts any more, so it is safe without the lock too.
        let _guard = tokio::time::timeout(Duration::from_secs(2), self.lifecycle.lock()).await;
        self.stop_supervisor_locked().await;
        self.mutate(|s| {
            s.playback = SoloistPlaybackSnapshot::default();
        })
        .await;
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
        let saving = quality::write_device_settings(&session, &self.http, &device_id, q, n);
        match tokio::time::timeout(SAVE_QUALITY_WITHIN, saving).await {
            Ok(Ok(())) => {
                self.note(&format!("Spotify saved the quality ({q:?}) and the loudness ({n:?})."));
                true
            }
            Ok(Err(err)) => {
                self.note(&format!("Spotify did not save the quality: {err:#}"));
                false
            }
            Err(_) => {
                self.note("Spotify did not answer when the quality was saved.");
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
        let is_running = slot.task.as_ref().is_some_and(|handle| !handle.is_finished());
        if is_running || self.closing.load(Ordering::SeqCst) {
            return;
        }
        // Publish the new attempt before returning the HTTP response, even if the
        // supervisor has not been scheduled yet.
        self.mutate(|s| {
            s.eq_status = EqStatus::initial();
            s.phase = SoloistPhase::Starting;
            s.playback = SoloistPlaybackSnapshot::default();
            s.pairing_mode = None;
            s.pairing_attempt = 0;
            s.error = None;
            s.error_code = None;
        })
        .await;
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
                self.note("The player did not stop in time and was ended.");
                abort.abort();
            }
        }
    }

    async fn restart_supervisor_locked(self: &Arc<Self>) {
        self.stop_supervisor_locked().await;
        self.ensure_running_locked().await;
    }

    async fn finish_starting(&self) {
        let snap = self.mutate(|s| {
            if s.playback.logged_in && s.phase == SoloistPhase::Starting {
                s.phase = SoloistPhase::Ready;
            }
        })
        .await;
        // The device ID can arrive after the initial state, with no further
        // playback event until Play. Make the volume available immediately.
        if snap.phase == SoloistPhase::Ready {
            self.push_to_player_hub(&snap).await;
        }
    }

    async fn mutate(&self, f: impl FnOnce(&mut SoloistStateSnapshot)) -> SoloistStateSnapshot {
        if self.demo {
            let mut changed_at = self.demo_changed_at.lock().unwrap_or_else(|e| e.into_inner());
            *changed_at = Some(Instant::now());
        }
        let mut guard = self.state.write().await;
        f(&mut guard);
        let snap = guard.clone();
        self.state_tx.send_replace(snap.clone());
        snap
    }

    /// Remembers what plays here, before the player goes away.
    /// Returns `true` if `device_id` was the active playback device in `PlayerHub`.
    async fn remember_music(
        &self,
        device_id: &str,
        playback: &SoloistPlaybackSnapshot,
    ) -> bool {
        let now = now_ms();
        let (hub_active, from_hub) = match self.player_hub.read().await.clone() {
            Some(hub) => {
                let snap = hub.snapshot().await;
                let active = snap.active_device_id.as_deref() == Some(device_id);
                (active, Interrupted::of(&snap, device_id, now))
            }
            None => (false, None),
        };
        let music = from_hub.or_else(|| Interrupted::of_soloist(playback, device_id, now));
        if let Some(music) = music {
            *self.interrupted.lock().unwrap_or_else(|e| e.into_inner()) = Some(music);
        }
        hub_active
    }

    // A missing active device can mean the shared speaker has not reported
    // yet. Reclaiming the local player then would take playback away from it.
    // A guest who listens here keeps this player, whatever the host lets them control.
    fn may_restore(hub: &PlayerHub) -> bool {
        !hub.uses_shared_speaker()
    }

    /// An explicit enable is a request to use this player. The same guard as on
    /// restart checks for another active device again immediately before activation.
    /// A remote server has no local hub to check, so leave that choice to the user.
    async fn select_after_setup(&self) {
        if let Some(hub) = self.player_hub.read().await.clone()
            && Self::may_restore(&hub)
            && hub.snapshot().await.active_device_id.is_none()
        {
            self.reclaim_on_start.store(true, Ordering::SeqCst);
        }
    }

    /// Select after setup or restore what played here before a restart. Never steal
    /// playback from another device or activate on an ordinary cold start.
    async fn select_after_login(self: Arc<Self>, device_id: String) {
        self.reclaim_on_login(&device_id, Duration::from_secs(2))
            .await;
    }

    async fn reclaim_on_login(&self, device_id: &str, active_wait: Duration) {
        let reclaim = self.reclaim_on_start.load(Ordering::SeqCst);
        let music = self
            .interrupted
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let hub = self.player_hub.read().await.clone();

        if hub.as_deref().is_some_and(|hub| !Self::may_restore(hub)) {
            self.forget_interrupted();
            self.finish_starting().await;
            return;
        }
        let (should_reclaim, wanted_music) = match &hub {
            Some(hub) => {
                let snap = hub.snapshot().await;
                let wanted = music.filter(|m| m.is_wanted(&snap, now_ms()));
                let want = reclaim || wanted.is_some();
                (
                    resume::should_reclaim_on_login(&snap, device_id, want),
                    wanted,
                )
            }
            // Remote-server desktop mode has no local PlayerHub: only reclaim if Soloist was
            // active right before this restart.
            None => (reclaim, music),
        };

        if !should_reclaim {
            self.reclaim_on_start.store(false, Ordering::SeqCst);
            if let Some(hub) = &hub
                && resume::another_device_is_active(&hub.snapshot().await, device_id)
            {
                *self.interrupted.lock().unwrap_or_else(|e| e.into_inner()) = None;
            }
            self.finish_starting().await;
            return;
        }

        // If a track was loaded before the restart, restore it BEFORE calling bare `activate`,
        // because `activate` alone may restore Soloist's last track paused and prevent resuming
        // playback at the right state and position.
        let resumed = match wanted_music {
            Some(mut music) => {
                self.resume_interrupted(hub.as_deref(), device_id, &mut music)
                    .await
            }
            None => false,
        };

        if !resumed && !self.client.is_active() {
            let another_took_over = match hub.as_ref() {
                Some(hub) => {
                    !Self::may_restore(hub)
                        || resume::another_device_is_active(&hub.snapshot().await, device_id)
                }
                None => false,
            };
            if !another_took_over {
                match self.client.activate().await {
                    Ok(()) => {
                        // Give the main WS a moment to apply `device_changed { is_active: true }`
                        // before flipping `phase` to `Ready`.
                        let mut rx = self.state_tx.subscribe();
                        let _ = tokio::time::timeout(active_wait, async {
                            let _ = rx
                                .wait_for(|s| s.playback.is_active || !s.playback.logged_in)
                                .await;
                        })
                        .await;
                    }
                    Err(err) => {
                        self.note(&format!(
                            "Could not re-select the player after restart: {err:#}"
                        ));
                    }
                }
            }
        }

        self.reclaim_on_start.store(false, Ordering::SeqCst);
        self.finish_starting().await;
    }

    /// Goes on with what played (or was paused) before the restart.
    /// Returns `true` once it goes on, or if there is nothing to do.
    async fn resume_interrupted(
        &self,
        hub: Option<&PlayerHub>,
        device_id: &str,
        music: &mut Interrupted,
    ) -> bool {
        music.play.device_id = Some(device_id.to_string());
        // Spotify has to know the player again before it can send it anything.
        for _ in 0..12 {
            tokio::time::sleep(Duration::from_millis(700)).await;
            let snap = match hub {
                Some(hub) => hub.snapshot().await,
                None => PlayerSnapshot::default(),
            };
            if hub.is_some_and(|hub| !Self::may_restore(hub)) || !music.is_wanted(&snap, now_ms()) {
                *self.interrupted.lock().unwrap_or_else(|e| e.into_inner()) = None;
                return false;
            }
            let step = music.step(&self.state.read().await.playback);
            match step {
                Step::Nothing => {
                    *self.interrupted.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    return true;
                }
                Step::Wait => continue,
                Step::PressPlay => {
                    if !self.client.is_active() {
                        let _ = self.client.activate().await;
                    }
                    if hub.is_some_and(|hub| !Self::may_restore(hub)) {
                        self.forget_interrupted();
                        return false;
                    }
                    if self.client.resume().await.is_err() {
                        continue;
                    }
                    *self.interrupted.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    self.note("The music goes on where it was.");
                    return true;
                }
                Step::Load => {}
            }
            // Without a PlayerHub only the player itself can load something.
            let Some(hub) = hub else { continue };
            // What plays in this Jam is up to the host. Being selected is enough to follow.
            if !hub.can_control_playback() {
                self.forget_interrupted();
                return false;
            }
            let is_known = snap.active_device_id.as_deref() == Some(device_id)
                || snap
                    .devices
                    .iter()
                    .any(|it| it.id == device_id && !it.is_offline);
            if !is_known || hub.play(music.play.clone()).await.is_err() {
                continue;
            }
            for _ in 0..8 {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if self.state.read().await.playback.track_uri.is_none() {
                    continue;
                }
                *self.interrupted.lock().unwrap_or_else(|e| e.into_inner()) = None;
                self.note("The music goes on where it was.");
                let here = Some(device_id);
                if music.shuffle.is_on() {
                    let _ = hub.set_shuffle(music.shuffle, here).await;
                }
                if music.repeat_mode != RepeatMode::Off {
                    let _ = hub.set_repeat(music.repeat_mode, here).await;
                }
                for uri in &music.queued {
                    let _ = hub.add_to_queue(uri, here).await;
                }
                return true;
            }
        }
        *self.interrupted.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.note("Could not go on with the music after the restart.");
        false
    }

    async fn keep_volume(&self, volume: u8) {
        let settings = {
            let mut state = self.state.write().await;
            if volume == state.settings.initial_volume {
                return;
            }
            state.settings.initial_volume = volume;
            state.settings.clone()
        };
        let db_path = self.db_path.clone();
        let _ = tokio::task::spawn_blocking(move || save_settings(&db_path, &settings)).await;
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
            self.note(&format!("The player stays off: {err:#}"));
            self.client.clear();
            self.mutate(|s| {
                s.phase = SoloistPhase::Error;
                s.error = Some(message);
                s.error_code = Some(code.to_string());
                s.playback = SoloistPlaybackSnapshot::default();
            })
            .await;
        }
    }

    async fn run_supervisor(self: &Arc<Self>, stopped: &mut watch::Receiver<bool>) -> Result<()> {
        ensure!(
            install::supported(),
            "Spotify has no player for {}.",
            install::platform_label()
        );

        let api_key = read_api_key(&self.root_dir)
            .context("The player needs your Soloist key.")?;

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
        let mut stops = 0;

        loop {
            if *stopped.borrow() {
                return Ok(());
            }

            let previous = install::saved(&builds, "current.json").await;
            let started = Instant::now();
            let mut outcome = self
                .run_child_once(&builds, &data, &cache, &api_key, &build, stopped.clone())
                .await;
            if started.elapsed() > STEADY {
                stops = 0;
                expired_retries = 0;
            }

            // A new build that does not even get going makes room for the last one. After that,
            // the problem is somewhere else.
            if let Err(err) = &outcome
                && let Some(old) = previous.filter(|old| old.digest != build.digest)
                && install::load_trial(&builds).await.on_trial(&build.digest)
            {
                self.note(&format!("Back from {} to {}: {err:#}", build.label(), old.label()));
                install::remember(&builds, "current.json", &old).await?;
                let _ = tokio::fs::remove_file(builds.join("pending.json")).await;
                self.mutate(|s| s.rolled_back = true).await;
                build = old;
                continue;
            }
            if matches!(outcome, Ok(ChildOutcome::Crashed { early: false })) {
                outcome = Err(anyhow::anyhow!("The player stopped by itself. Try to start it again."));
            }

            match outcome {
                Ok(ChildOutcome::Stopped) => return Ok(()),
                Ok(ChildOutcome::Restart) => continue,
                Ok(ChildOutcome::Update(next)) => {
                    self.mutate(|s| s.rolled_back = false).await;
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
                        "This version of the player is too old, and Spotify has no newer one yet. Try again tomorrow."
                    );
                }
                Ok(ChildOutcome::Refused(problem)) => return Err(problem.into()),
                Ok(ChildOutcome::Crashed { .. }) => {
                    let bad = record_early_crash(&builds, &build).await?;
                    if !bad {
                        // Brief pause before retrying an early crash.
                        tokio::select! {
                            _ = stopped.changed() => return Ok(()),
                            _ = tokio::time::sleep(Duration::from_secs(2)) => continue,
                        }
                    }
                    if let Some(fallback) = fallback_build(&builds, &build).await {
                        self.note(&format!("Back from {} to {}", build.label(), fallback.label()));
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
                                "The player from Spotify keeps crashing on this computer. Try again when Spotify has a newer version."
                            );
                        }
                    }
                }
                Err(err) => {
                    let Some(wait) = RETRY_AFTER.get(stops) else {
                        return Err(err);
                    };
                    stops += 1;
                    self.note(&format!("Starting again in {} s: {err:#}", wait.as_secs()));
                    self.mutate(|s| {
                        s.phase = SoloistPhase::Starting;
                        s.pairing_mode = None;
                        s.pairing_attempt = 0;
                        s.error_code = Some("restarting".into());
                        s.error = Some(format!(
                            "The player didn’t respond. Retrying in {} seconds (retry {stops} of {}).",
                            wait.as_secs(), RETRY_AFTER.len()
                        ));
                        s.playback = SoloistPlaybackSnapshot::default();
                    })
                    .await;
                    tokio::select! {
                        _ = stopped.changed() => return Ok(()),
                        _ = tokio::time::sleep(*wait) => {}
                    }
                }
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
            res = install::download(builds, &self.http, &progress) => res.map_err(|err| {
                self.note(&format!("Could not download the player: {err:#}"));
                StartProblem {
                    code: NO_DOWNLOAD,
                    message: "The player could not be downloaded from Spotify. Check your connection and try again.".to_string(),
                }
            })?,
        };
        let trial = install::load_trial(builds).await;
        ensure!(
            !trial.is_bad(&next.digest),
            "The player from Spotify keeps crashing on this computer, and Spotify has no newer version yet."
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
        self.limit_waits.store(false, Ordering::SeqCst);
        let settings = self.state.read().await.settings.clone();
        self.mutate(|s| {
            s.phase = SoloistPhase::Starting;
            s.playback = SoloistPlaybackSnapshot {
                volume_percent: Some(settings.initial_volume),
                ..Default::default()
            };
            s.pairing_mode = None;
            s.pairing_attempt = 0;
            s.device_id = None;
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

        {
            let cache = cache.to_path_buf();
            let limit = u64::from(settings.cache_limit_mb) * MB;
            let _ = tokio::task::spawn_blocking(move || keep_below(&cache, limit)).await;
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
        if let Some(problem) = setup_api_key_via_stdin(&build.path(builds), data, api_key).await? {
            return Ok(ChildOutcome::Refused(problem));
        }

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
                &settings.cache_limit_mb.to_string(),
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
        #[cfg(all(feature = "desktop-eq", any(target_os = "linux", target_os = "macos")))]
        let mut audio = {
            let failed = self.state.read().await.eq_status == EqStatus::Failed;
            equalizer::AudioRoute::prepare(&settings, failed).await
        };
        #[cfg(all(feature = "desktop-eq", any(target_os = "linux", target_os = "macos")))]
        audio.output(&mut command, &settings);
        #[cfg(not(all(feature = "desktop-eq", any(target_os = "linux", target_os = "macos"))))]
        if let Some(audio_dev) = settings.audio_device.as_deref() {
            command.args(["--audio-device", audio_dev]);
        }
        if settings.exclusive {
            command.arg("--exclusive");
        }

        let (mut child, bond) = owned::spawn(command)
            .await
            .context("The player could not start.")?;
        let started = Instant::now();

        // Spawn log reader tasks for stdout & stderr to parse stream quality & ZeroConf port,
        // and write redacted logs to `<data>/soloist-output.log`.
        let (zc_tx, zc_rx) = watch::channel::<Option<u16>>(None);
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
                    self.note(&format!("Stopped while starting, with code {:?}", exit.code()));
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
                            "The player can be reached from other computers, so bside ended it."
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
        .context("The player took too long to start.")??;

        let port = match startup {
            StartupWait::Port(port) => port,
            StartupWait::Stopped => {
                owned::stop(&mut child).await;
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
            .context("bside could not connect to the player.")??;

        install::adopt(builds, build).await?;
        self.client.set_port(Some(port));
        // An existing .device_id does not mean this process has signed in.
        // Do not route a song to it until Soloist confirms the account.
        let mut clock = ServerClock::default();
        let mut unproven = true;
        let mut played = false;
        let mut logged_in = false;
        let mut active = false;
        let mut player_idle = true;
        let mut volume_for_restart = None;
        let mut claim_spawned = false;
        let mut needs_pairing = false;
        let mut waiting_for_id = None;
        let name = &settings.device_name;
        let sign_in = |session: Session, port| async move {
            pairing::auto_pair(&self.http, &session, port, name).await
        };
        let remote_sign_in = |remote: Arc<dyn pairing::RemotePairingClient>, port| async move {
            pairing::auto_pair_remote(port, name, remote.as_ref()).await
        };
        let pairing = self.pair_player_with(&zc_rx, &sign_in, &remote_sign_in);
        tokio::pin!(pairing);
        let auth_started = Instant::now();
        let mut auth_poll = tokio::time::interval(Duration::from_secs(1));
        auth_poll.set_missed_tick_behavior(MissedTickBehavior::Skip);
        auth_poll.reset();
        let mut quality_synced = false;
        let mut quality_tries = 0;
        let mut quality_due = Instant::now();
        let mut saving_quality: Option<JoinHandle<bool>> = None;
        // What the log says about a song that is loaded, but not yet played.
        let mut heard: Option<LogStream> = None;
        // Ends with this player.
        let mut helpers = JoinSet::new();
        let mut checked = build.checked;
        let mut pending_update: Option<Build> = None;
        let mut update_task: Option<tokio::task::JoinHandle<Result<Build>>> = None;
        let mut last_reconnect: Option<Instant> = None;
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut device_poll = tokio::time::interval(Duration::from_millis(500));
        device_poll.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let quality_poke = Arc::clone(&self.quality_poke);
        let mut power = self.sleep_or_wake.subscribe();
        let mut check_after_wake = None;

        // A failed PipeWire graph needs a fresh child on the ordinary output.
        // On macOS dropping the tap restores the original output by itself.
        #[cfg(all(feature = "desktop-eq", any(target_os = "linux", target_os = "macos")))]
        let monitor_audio = {
            let pid = child.id().context("The player has already stopped.")?;
            let mut changes = self.subscribe();
            async move {
                loop {
                    let (status, restart, old) = {
                        let snap = changes.borrow_and_update();
                        let pb = &snap.playback;
                        let (status, restart) = audio.refresh(
                            pid,
                            &snap.settings,
                            pb.is_active && (pb.is_playing || pb.is_buffering),
                            pb.volume_percent,
                        );
                        (status, restart, snap.eq_status)
                    };
                    if old != status && old != EqStatus::Unsupported {
                        self.mutate(|s| s.eq_status = status).await;
                    }
                    if restart {
                        return;
                    }
                    tokio::select! {
                        _ = changes.changed() => {},
                        _ = tokio::time::sleep(Duration::from_millis(400)), if matches!(status, EqStatus::Routed | EqStatus::Waiting) => {},
                    }
                }
            }
        };
        #[cfg(not(all(feature = "desktop-eq", any(target_os = "linux", target_os = "macos"))))]
        let monitor_audio = std::future::pending::<()>();
        tokio::pin!(monitor_audio);

        // Request initial auth state right away.
        let _ = protocol::send_command(&mut socket, json!({"command": "get_auth_state"})).await;

        // As a block, so that what comes after it also happens when something in it fails.
        let outcome: Result<ChildOutcome> = async { loop {
            let mut reconnected = false;
            if logged_in
                && !quality_synced
                && saving_quality.is_none()
                && quality_tries < SAVE_QUALITY_TRIES
                && quality_due <= Instant::now()
                && self.client.device_id().is_some()
                && self.session.read().await.is_some()
            {
                quality_tries += 1;
                quality_due = Instant::now() + SAVE_QUALITY_AGAIN;
                let manager = Arc::clone(self);
                saving_quality = Some(tokio::spawn(async move {
                    manager.apply_quality_settings().await
                }));
            }
            tokio::select! {
                _ = stopped.changed() => break Ok(ChildOutcome::Stopped),
                _ = power.changed() => {
                    if logged_in {
                        check_after_wake = (!active).then(Instant::now);
                        reconnected |= protocol::pause_for_sleep(&mut socket, port, active).await?;
                    }
                }
                _ = &mut monitor_audio => break Ok(ChildOutcome::Restart),
                saved = async { saving_quality.as_mut().expect("checked").await }, if saving_quality.is_some() => {
                    saving_quality = None;
                    quality_synced = saved.unwrap_or(false);
                }
                exit = child.wait() => {
                    let early = !played && started.elapsed() < install::TRIAL;
                    break Ok(how_it_ended(exit?.code(), early, &last_words).await);
                }
                Some(log_stream) = log_stream_rx.recv() => {
                    // Soloist loads the next song while this one still plays.
                    if self.state.read().await.playback.is_playing_uri(&log_stream.uri) {
                        let snap = self.mutate(|s| s.playback.hear(&log_stream)).await;
                        self.push_to_player_hub(&snap).await;
                    } else {
                        heard = Some(log_stream);
                    }
                }
                // This future belongs to one signed-out interval. It is cancelled on login
                // or child exit, so an old timeout can never override a later success.
                _ = &mut pairing, if needs_pairing => unreachable!(),
                _ = auth_poll.tick(), if !logged_in => {
                    if !needs_pairing && auth_started.elapsed() >= PAIR_INPUT_WAIT {
                        break Err(anyhow::anyhow!("The player did not report its sign-in status."));
                    }
                    reconnected |= protocol::send_reconnecting(&mut socket, port, json!({"command": "get_auth_state"})).await?;
                }
                _ = quality_poke.notified() => {
                    quality_tries = 0;
                    quality_due = Instant::now();
                }
                _ = device_poll.tick(), if logged_in && self.client.device_id().is_none() => {
                    if let Some(dev_id) = read_device_id(data) {
                        waiting_for_id = None;
                        self.client.set_device_id(Some(dev_id.clone()));
                        self.mutate(|s| {
                            s.device_id = Some(dev_id.clone());
                        }).await;
                        if !claim_spawned && self.has_pending_reclaim() {
                            claim_spawned = true;
                            helpers.spawn(Arc::clone(self).select_after_login(dev_id));
                        } else {
                            self.finish_starting().await;
                        }
                    } else if waiting_for_id.is_some_and(|since: Instant| since.elapsed() >= PAIR_INPUT_WAIT) {
                        break Err(anyhow::anyhow!("The player signed in but did not report its device ID."));
                    }
                }
                _ = tick.tick() => {
                    if logged_in {
                        reconnected |= protocol::send_reconnecting(&mut socket, port, json!({"command": "get_auth_state"})).await?;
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
                                self.note(&format!("Could not look for a new version: {err:#}"));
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
                                .context("bside lost the connection to the player.")??;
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
                        let known_device_id = if kind == "auth_state"
                            && !logged_in
                            && ev["logged_in"].as_bool().unwrap_or(false)
                        {
                            read_device_id(data)
                        } else {
                            None
                        };

                        let will_reclaim =
                            known_device_id.is_some() && self.has_pending_reclaim();

                        let mut reached_maximum = false;
                        let snap = self.mutate(|s| {
                            let before = s.playback.volume_percent.unwrap_or(settings.initial_volume);
                            s.playback.apply_event(&ev, now);
                            reached_maximum = before < 100 && s.playback.volume_percent == Some(100);
                            if let Some(log) = heard.take_if(|log| s.playback.is_playing_uri(&log.uri)) {
                                s.playback.hear(&log);
                            }
                            active = s.playback.is_active;
                            if kind == "auth_state" {
                                let auth = ev["logged_in"].as_bool().unwrap_or(false);
                                if auth && !logged_in {
                                    logged_in = true;
                                    became_logged_in = true;
                                    if let Some(dev_id) = known_device_id.as_ref() {
                                        s.device_id = Some(dev_id.clone());
                                    }
                                    // Stay in `Starting` while reclaiming after a restart so the
                                    // UI transitions straight back to active without flickering.
                                    s.phase = if known_device_id.is_none() || (!active && will_reclaim) {
                                        SoloistPhase::Starting
                                    } else {
                                        SoloistPhase::Ready
                                    };
                                    s.pairing_mode = None;
                                    s.pairing_attempt = 0;
                                    s.error = None;
                                    s.error_code = None;
                                } else if !auth {
                                    if logged_in {
                                        logged_in = false;
                                        became_logged_out = true;
                                    }
                                    needs_pairing = true;
                                    s.device_id = None;
                                    if s.phase != SoloistPhase::Pairing {
                                        s.phase = SoloistPhase::Pairing;
                                        s.pairing_mode = Some("auto".into());
                                        s.pairing_attempt = 0;
                                    }
                                }
                            }
                            if logged_in && active && s.device_id.is_some() && s.phase == SoloistPhase::Starting {
                                s.phase = SoloistPhase::Ready;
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

                        if let Some(level) = protocol::volume_to_remember(&ev) {
                            volume_for_restart = Some(level);
                        }
                        if reached_maximum {
                            self.note(&format!("Soloist reported 100% volume ({kind}, active={active})."));
                        }

                        // The player may have become active during sleep. Only act on
                        // the immediate response, never on a later manual Play.
                        if kind == "playback_state"
                            && check_after_wake.take().is_some_and(|at| at.elapsed() < Duration::from_secs(2))
                            && snap.playback.is_active && snap.playback.is_playing
                        {
                            reconnected |= protocol::send_reconnecting(&mut socket, port, json!({"command": "pause"})).await?;
                        }

                        if became_logged_in {
                            needs_pairing = false;
                            waiting_for_id = known_device_id.is_none().then(Instant::now);
                            pairing.set(self.pair_player_with(&zc_rx, &sign_in, &remote_sign_in));
                            if let Some(dev_id) = known_device_id {
                                self.client.set_device_id(Some(dev_id.clone()));
                                if will_reclaim {
                                    claim_spawned = true;
                                    helpers.spawn(Arc::clone(self).select_after_login(dev_id));
                                }
                            }
                            reconnected |= protocol::send_reconnecting(&mut socket, port, json!({"command": "get_state"})).await?;
                        } else if became_logged_out {
                            claim_spawned = false;
                            self.client.set_device_id(None);
                            quality_synced = false;
                            quality_tries = 0;
                            quality_due = Instant::now();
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
                    break Err(anyhow::anyhow!("bside keeps losing the connection to the player."));
                }
                last_reconnect = Some(Instant::now());
            }

            if !active || player_idle {
                if self.limit_waits.load(Ordering::SeqCst) {
                    break Ok(ChildOutcome::Restart);
                }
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
        } }
        .await;

        // `client` is cleared by whoever stops the player.
        if !self.closing.load(Ordering::SeqCst) {
            let snap = self.state.read().await.clone();
            if snap.settings.enabled {
                let hub_active = match snap.device_id.as_deref() {
                    Some(device_id) => self.remember_music(device_id, &snap.playback).await,
                    None => false,
                };
                if active || hub_active {
                    self.reclaim_on_start.store(true, Ordering::SeqCst);
                }
            }
        }
        helpers.abort_all();
        if let Some(task) = update_task {
            task.abort();
        }
        if let Some(task) = saving_quality {
            task.abort();
        }
        self.client.clear();
        if let Some(volume) = volume_for_restart {
            self.keep_volume(volume).await;
        }
        if active && matches!(child.try_wait(), Ok(None)) {
            // Otherwise Spotify shows a player that is not there any more for a while.
            let _ = tokio::time::timeout(
                Duration::from_millis(700),
                protocol::let_go(&mut socket),
            )
            .await;
        }
        owned::stop(&mut child).await;
        bond.release();
        outcome
    }

    /// Polled alongside the socket only after an explicit signed-out auth_state.
    /// The local listener and the Spotify session can come up in either order.
    #[cfg(test)]
    async fn pair_player<F: Future<Output = Result<()>>>(
        &self,
        port: &watch::Receiver<Option<u16>>,
        sign_in: &impl Fn(Session, u16) -> F,
    ) -> ! {
        let remote_sign_in = |remote: Arc<dyn pairing::RemotePairingClient>, port| async move {
            pairing::auto_pair_remote(port, "bside", remote.as_ref()).await
        };
        self.pair_player_with(port, sign_in, &remote_sign_in).await
    }

    async fn pair_player_with<
        F: Future<Output = Result<()>>,
        RF: Future<Output = std::result::Result<(), pairing::RemotePairError>>,
    >(
        &self,
        port: &watch::Receiver<Option<u16>>,
        sign_in: &impl Fn(Session, u16) -> F,
        remote_sign_in: &impl Fn(Arc<dyn pairing::RemotePairingClient>, u16) -> RF,
    ) -> ! {
        loop {
            tokio::select! {
                biased;
                _ = self.retry_pair.notified() => {},
                _ = self.try_pairing_with(port, sign_in, remote_sign_in) => {
                    self.retry_pair.notified().await
                }
            }
            self.set_pairing(0, None).await;
        }
    }

    #[cfg(test)]
    async fn try_pairing<F: Future<Output = Result<()>>>(
        &self,
        port: &watch::Receiver<Option<u16>>,
        sign_in: &impl Fn(Session, u16) -> F,
    ) {
        let remote_sign_in = |remote: Arc<dyn pairing::RemotePairingClient>, port| async move {
            pairing::auto_pair_remote(port, "bside", remote.as_ref()).await
        };
        self.try_pairing_with(port, sign_in, &remote_sign_in).await;
    }

    async fn try_pairing_with<
        F: Future<Output = Result<()>>,
        RF: Future<Output = std::result::Result<(), pairing::RemotePairError>>,
    >(
        &self,
        port: &watch::Receiver<Option<u16>>,
        sign_in: &impl Fn(Session, u16) -> F,
        remote_sign_in: &impl Fn(Arc<dyn pairing::RemotePairingClient>, u16) -> RF,
    ) {
        if self.remote_server
            && let Some(remote) = self.remote_pairer.read().await.clone()
        {
            self.try_pairing_remote(port, remote, remote_sign_in).await;
            return;
        }

        let mut fallback = None;
        let mut waiting = tokio::time::Instant::now();
        let mut deadline = None;
        let mut tries = 0;
        loop {
            let session = self
                .session
                .read()
                .await
                .clone()
                .filter(|s| !s.is_invalid());
            let zc = *port.borrow();
            let (Some(port), Some(session)) = (zc, session) else {
                if self.remote_server && zc.is_some() {
                    // The Spotify session stays on the server and no remote pairer is attached.
                    self.set_pairing(0, Some("remote_server")).await;
                    return;
                }
                if waiting.elapsed() >= PAIR_INPUT_WAIT {
                    let reason = if zc.is_none() { "no_listener" } else { "no_session" };
                    if fallback != Some(reason) {
                        self.note(&format!("Waiting for player sign-in: {reason}"));
                        self.set_pairing(0, Some(reason)).await;
                        fallback = Some(reason);
                    }
                }
                // A late session or port can still finish setup without user intervention.
                tokio::time::sleep(Duration::from_millis(if fallback.is_some() { 1000 } else { 200 })).await;
                continue;
            };
            fallback = None;
            tries += 1;
            self.set_pairing(tries, None).await;
            let until =
                *deadline.get_or_insert_with(|| tokio::time::Instant::now() + PAIR_ATTEMPT_BUDGET);
            match tokio::time::timeout_at(until, sign_in(session, port)).await {
                Err(_) => {
                    self.note("Timed out signing the player in automatically.");
                    break;
                }
                Ok(Ok(())) => {
                    // addUser accepted the request. Only auth_state confirms the login.
                    tokio::time::sleep_until(
                        until.min(tokio::time::Instant::now() + PAIRED_WITHIN),
                    )
                    .await;
                    self.note("The player accepted sign-in but has not confirmed it.");
                }
                Ok(Err(err)) => {
                    self.note(&format!(
                        "Could not pair the player (attempt {tries}): {err:#}"
                    ));
                    if let Some(reason) = pairing::rejection(&err) {
                        self.set_pairing(0, Some(reason)).await;
                        return;
                    }
                }
            }
            let delay = Duration::from_secs(tries.into());
            if tries == 3 || tokio::time::Instant::now() + delay >= until {
                break;
            }
            tokio::time::sleep(delay).await;
            waiting = tokio::time::Instant::now();
        }
        self.set_pairing(0, Some("unconfirmed")).await;
    }

    async fn try_pairing_remote<
        RF: Future<Output = std::result::Result<(), pairing::RemotePairError>>,
    >(
        &self,
        port: &watch::Receiver<Option<u16>>,
        remote: Arc<dyn pairing::RemotePairingClient>,
        remote_sign_in: &impl Fn(Arc<dyn pairing::RemotePairingClient>, u16) -> RF,
    ) {
        let mut fallback: Option<&'static str> = None;
        let mut waiting = tokio::time::Instant::now();
        let mut deadline: Option<tokio::time::Instant> = None;
        let mut tries: u8 = 0;
        let mut no_session_poll = REMOTE_NO_SESSION_POLL_SLOW;
        let mut session_rx = remote.subscribe_session();

        loop {
            let Some(zc_port) = *port.borrow() else {
                if waiting.elapsed() >= PAIR_INPUT_WAIT && fallback != Some("no_listener") {
                    self.note("Waiting for player sign-in: no_listener");
                    self.set_pairing(0, Some("no_listener")).await;
                    fallback = Some("no_listener");
                }
                tokio::time::sleep(Duration::from_millis(if fallback.is_some() { 1000 } else { 200 })).await;
                continue;
            };

            if fallback == Some("no_listener") {
                fallback = None;
                waiting = tokio::time::Instant::now();
                self.set_pairing(0, None).await;
            }

            // Snapshot the remote dashboard session revision BEFORE sending the request so an
            // unlock arriving concurrently with a 401 response still wakes us immediately.
            let _ = *session_rx.borrow_and_update();

            if tries > 0 {
                self.set_pairing(tries + 1, None).await;
            }

            let started = tokio::time::Instant::now();
            let until = deadline.unwrap_or(started + PAIR_ATTEMPT_BUDGET);

            match tokio::time::timeout_at(until, remote_sign_in(Arc::clone(&remote), zc_port)).await {
                Err(_) => {
                    self.note("Timed out signing the player in automatically.");
                    break;
                }
                Ok(Ok(())) => {
                    fallback = None;
                    tries += 1;
                    let until = *deadline.get_or_insert(started + PAIR_ATTEMPT_BUDGET);
                    self.set_pairing(tries, None).await;
                    // addUser accepted the request. Only auth_state confirms the login.
                    tokio::time::sleep_until(
                        until.min(tokio::time::Instant::now() + PAIRED_WITHIN),
                    )
                    .await;
                    self.note("The player accepted sign-in but has not confirmed it.");
                }
                Ok(Err(pairing::RemotePairError::Unsupported)) => {
                    self.note("Remote server does not support automatic player pairing.");
                    self.set_pairing(0, Some("remote_server")).await;
                    return;
                }
                Ok(Err(pairing::RemotePairError::Rejected(reason))) => {
                    self.note(&format!("Remote pairing rejected by Spotify: {reason}"));
                    self.set_pairing(0, Some(reason)).await;
                    return;
                }
                Ok(Err(pairing::RemotePairError::Unauthorized)) => {
                    if tries > 0 {
                        tries = 0;
                        deadline = None;
                        waiting = tokio::time::Instant::now();
                        self.set_pairing(0, None).await;
                    }
                    let wait_until = waiting + PAIR_INPUT_WAIT;
                    if fallback.is_none() && tokio::time::Instant::now() < wait_until {
                        tokio::select! {
                            () = wait_for_session_change(&mut session_rx) => {
                                waiting = tokio::time::Instant::now();
                                continue;
                            }
                            _ = tokio::time::sleep_until(wait_until) => {}
                        }
                    }
                    if fallback != Some("no_session") && waiting.elapsed() >= PAIR_INPUT_WAIT {
                        self.note("Waiting for player sign-in: no_session");
                        self.set_pairing(0, Some("no_session")).await;
                        fallback = Some("no_session");
                    }
                    tokio::select! {
                        () = wait_for_session_change(&mut session_rx) => {
                            waiting = tokio::time::Instant::now();
                        }
                        _ = tokio::time::sleep(REMOTE_AUTH_RECHECK) => {}
                    }
                    continue;
                }
                Ok(Err(pairing::RemotePairError::NoSession)) => {
                    if tries > 0 {
                        tries = 0;
                        deadline = None;
                        waiting = tokio::time::Instant::now();
                        no_session_poll = REMOTE_NO_SESSION_POLL_SLOW;
                        self.set_pairing(0, None).await;
                    }
                    if waiting.elapsed() >= PAIR_INPUT_WAIT && fallback != Some("no_session") {
                        self.note("Waiting for player sign-in: no_session");
                        self.set_pairing(0, Some("no_session")).await;
                        fallback = Some("no_session");
                        no_session_poll = REMOTE_NO_SESSION_POLL_SLOW;
                    }
                    let poll = if fallback.is_some() {
                        let current = no_session_poll;
                        no_session_poll = (no_session_poll * 2).min(REMOTE_NO_SESSION_POLL_MAX);
                        current
                    } else {
                        REMOTE_NO_SESSION_POLL_FAST
                    };
                    tokio::time::sleep(poll).await;
                    continue;
                }
                Ok(Err(pairing::RemotePairError::Transient(err))) => {
                    fallback = None;
                    no_session_poll = REMOTE_NO_SESSION_POLL_SLOW;
                    tries += 1;
                    let until = *deadline.get_or_insert(started + PAIR_ATTEMPT_BUDGET);
                    self.set_pairing(tries, None).await;
                    self.note(&format!(
                        "Could not pair the player via remote server (attempt {tries}): {err:#}"
                    ));
                    let delay = Duration::from_secs(tries.into());
                    if tries == 3 || tokio::time::Instant::now() + delay >= until {
                        break;
                    }
                    tokio::time::sleep(delay).await;
                    waiting = tokio::time::Instant::now();
                    continue;
                }
            }

            let until = deadline.expect("set on Ok(Ok(()))");
            let delay = Duration::from_secs(tries.into());
            if tries == 3 || tokio::time::Instant::now() + delay >= until {
                break;
            }
            tokio::time::sleep(delay).await;
            waiting = tokio::time::Instant::now();
        }
        self.set_pairing(0, Some("unconfirmed")).await;
    }

    async fn set_pairing(&self, attempt: u8, reason: Option<&str>) {
        self.mutate(|s| {
            if s.phase == SoloistPhase::Pairing {
                s.pairing_mode = Some(if reason.is_some() { "manual" } else { "auto" }.into());
                s.error_code = reason.map(str::to_owned);
                s.pairing_attempt = attempt;
            }
        })
        .await;
    }

    async fn push_to_player_hub(&self, snap: &SoloistStateSnapshot) {
        let Some(hub) = self.player_hub.read().await.clone() else {
            return;
        };
        hub.apply_soloist_snapshot(snap).await;
    }
}

async fn wait_for_session_change(rx: &mut watch::Receiver<u64>) {
    if rx.changed().await.is_err() {
        std::future::pending::<()>().await;
    }
}

enum StartupWait {
    Port(u16),
    Stopped,
    Exited(Option<i32>),
}

enum ChildOutcome {
    Stopped,
    /// The same build again, with other settings.
    Restart,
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
        let mut reader = BufReader::new(reader);
        let mut raw = Vec::new();
        let mut stream_reader = StreamLogReader::default();
        let mut file = tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .await
            .ok();
        let mut written_bytes: usize = 0;
        // By bytes: names of songs and devices are not always valid UTF-8, and somebody has to go on
        // reading, or Soloist stops as soon as the pipe is full.
        while next_line(&mut reader, &mut raw).await {
            let text = String::from_utf8_lossy(&raw);
            let line = text.trim_end_matches(['\r', '\n']);
            if let Some(port) = pairing::parse_zeroconf_port(line) {
                let _ = zc_tx.send(Some(port));
            }
            if let Some(stream) = stream_reader.line(line) {
                let _ = stream_tx.send(stream);
            }
            let clean = redact_line(line, Some(&api_key));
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

/// Longer lines come in pieces.
const MAX_LINE_BYTES: u64 = 64 * 1024;

async fn next_line<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R, line: &mut Vec<u8>) -> bool {
    line.clear();
    matches!(reader.take(MAX_LINE_BYTES).read_until(b'\n', line).await, Ok(read) if read > 0)
}

/// Gives Soloist its key. `Some` if it does not want it.
async fn setup_api_key_via_stdin(
    bin: &Path,
    data_dir: &Path,
    api_key: &str,
) -> Result<Option<StartProblem>> {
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
    let mut child = cmd.spawn().context("The player could not start.")?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(api_key.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.shutdown().await?;
    }
    let output = tokio::time::timeout(Duration::from_secs(10), child.wait_with_output()).await??;
    if output.status.success() {
        return Ok(None);
    }
    let words = LastWords::default();
    for line in String::from_utf8_lossy(&output.stderr).lines() {
        words.push(redact_line(line, Some(api_key)));
    }
    Ok(Some(words.problem()))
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

/// The player keeps to its limit itself, but only for what it adds. Far too much is left from a
/// higher limit, and only the player knows which of its files belong together.
fn keep_below(cache: &Path, limit: u64) {
    if folder_size(cache) > limit + limit / 4
        && let Err(err) = empty_folder(cache)
    {
        log::warn!("Could not delete the songs of the player: {err:#}");
    }
}

fn key_path(root: &Path) -> PathBuf {
    root.join("api-key")
}

/// Whose key it is. A key belongs to one person, so nobody else on this computer gets it.
fn account_path(root: &Path) -> PathBuf {
    root.join("account")
}

fn read_text(path: PathBuf) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    Some(text.trim().to_string()).filter(|text| !text.is_empty())
}

fn read_api_key(root: &Path) -> Option<String> {
    read_text(key_path(root))
}

fn read_account(root: &Path) -> Option<String> {
    read_text(account_path(root))
}

fn read_device_id(data_dir: &Path) -> Option<String> {
    read_text(data_dir.join(".device_id"))
}

fn signed_in_as(session: Option<&Session>) -> Option<String> {
    let session = session.filter(|session| !session.is_invalid())?;
    Some(session.username()).filter(|name| !name.is_empty())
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

fn demo_state() -> SoloistStateSnapshot {
    let now = install::now();
    let expires_at = now + 87 * install::DAY;
    let settings = SoloistSettings {
        equalizer: EqSettings::default(),
        equalizer_presets: Default::default(),
        enabled: true,
        device_name: "bside (MacBook Pro)".to_string(),
        quality: AudioQuality::Lossless,
        normalization: LoudnessNormalization::Normal,
        audio_device: Some("BuiltInSpeakerDevice".to_string()),
        exclusive: false,
        initial_volume: 65,
        cache_limit_mb: DEFAULT_CACHE_LIMIT_MB,
    };
    let stream = demo_stream_for(settings.quality);
    SoloistStateSnapshot {
        available: true,
        supported: true,
        platform: "Apple Silicon Mac".to_string(),
        demo: true,
        has_key: true,
        phase: SoloistPhase::Ready,
        pairing_mode: None,
        pairing_attempt: 0,
        settings,
        eq_status: EqStatus::Routed,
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
    }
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
    async fn equalizer_settings_survive_reopening_and_old_settings_start_flat() {
        let old: SoloistSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(old.equalizer, EqSettings::default());
        let (dir, manager) = turned_off_with_a_key();
        let patch = serde_json::from_value(json!({
            "equalizer": {"enabled": true, "bands": [150,-130,0,0,0,0,0,0,0,0]},
            "equalizer_presets": {"Car": [10,0,0,0,0,0,0,0,0,0]}
        })).unwrap();
        manager.update_settings(patch).await.unwrap();
        let settings = load_settings(&dir.join("history.db"));
        assert!(settings.equalizer.enabled);
        assert_eq!(&settings.equalizer.bands[..2], &[120,-120]);
        assert_eq!(settings.equalizer_presets["Car"][0], 10);
        let _ = std::fs::remove_dir_all(dir);
    }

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

    /// A player that is turned off, so that nothing is downloaded or started.
    fn turned_off_with_a_key() -> (PathBuf, Arc<SoloistManager>) {
        let dir = std::env::temp_dir().join(format!("bside-soloist-{}", rand::random::<u64>()));
        let root = dir.join("soloist");
        install::write_private_atomic(&key_path(&root), b"key").unwrap();
        install::write_private_atomic(&soloist_data_dir(&root).join(".device_id"), b"id").unwrap();
        let manager = SoloistManager::new(dir.clone(), dir.join("history.db"));
        (dir, manager)
    }

    #[tokio::test(start_paused = true)]
    async fn pairing_waits_for_session_retries_then_stops_on_login() {
        let (dir, manager) = turned_off_with_a_key();
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Pairing;
                s.pairing_mode = Some("auto".into());
                s.pairing_attempt = 0;
            })
            .await;
        let (tx, rx) = watch::channel(None);
        let attempts = Arc::new(AtomicU64::new(0));
        let pairing = tokio::spawn({
            let manager = manager.clone();
            let attempts = attempts.clone();
            async move {
                manager
                    .pair_player(&rx, &|_, port| {
                        let attempts = &attempts;
                        async move {
                            assert_eq!(port, 1234);
                            let n = attempts.fetch_add(1, Ordering::SeqCst);
                            ensure!(n > 0, "temporary local failure");
                            Ok(())
                        }
                    })
                    .await;
            }
        });
        tokio::task::yield_now().await;
        tx.send(Some(1234)).unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(attempts.load(Ordering::SeqCst), 0);
        assert_eq!(manager.snapshot().await.pairing_attempt, 0);
        assert_eq!(
            manager.snapshot().await.pairing_mode.as_deref(),
            Some("auto")
        );
        *manager.session.write().await = Some(Session::new(Default::default(), None));
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert_eq!(manager.snapshot().await.pairing_attempt, 2);
        // The socket cancels this future as soon as it receives a signed-in auth_state.
        pairing.abort();
        let _ = pairing.await;
        tokio::time::sleep(PAIRED_WITHIN * 4).await;
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert_ne!(
            manager.snapshot().await.pairing_mode.as_deref(),
            Some("manual")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_sign_in_has_one_deadline_for_all_attempts() {
        let (dir, manager) = turned_off_with_a_key();
        manager.mutate(|s| s.phase = SoloistPhase::Pairing).await;
        *manager.session.write().await = Some(Session::new(Default::default(), None));
        let (_tx, rx) = watch::channel(Some(1234));
        let started = tokio::time::Instant::now();
        manager
            .try_pairing(&rx, &|_, _| async {
                tokio::time::sleep(Duration::from_secs(16)).await;
                anyhow::bail!("timed out")
            })
            .await;
        assert!(started.elapsed() <= PAIR_ATTEMPT_BUDGET + Duration::from_millis(5));
        assert_eq!(
            manager.snapshot().await.pairing_mode.as_deref(),
            Some("manual")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(start_paused = true)]
    async fn remote_pairing_waits_only_for_the_local_listener() {
        let (dir, _) = turned_off_with_a_key();
        let manager = SoloistManager::for_desktop(dir.clone(), dir.join("history.db"), true);
        manager.mutate(|s| s.phase = SoloistPhase::Pairing).await;
        let (_tx, rx) = watch::channel(Some(1234));
        let start = tokio::time::Instant::now();
        manager.try_pairing(&rx, &|_, _| async { panic!("no local session") }).await;
        assert!(start.elapsed() < Duration::from_secs(1));
        let state = manager.retry_pairing().await;
        assert_eq!(state.pairing_mode.as_deref(), Some("manual"));
        assert_eq!(state.error_code.as_deref(), Some("remote_server"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn retry_returns_starting_instead_of_the_previous_error() {
        let (dir, manager) = turned_off_with_a_key();
        manager.attach_player_hub(Arc::new(PlayerHub::new(false))).await;
        manager.mutate(|s| {
            s.supported = true;
            s.settings.enabled = true;
            s.phase = SoloistPhase::Error;
            s.error = Some("failed".into());
            s.error_code = Some(NO_DOWNLOAD.into());
        }).await;
        let state = manager.update_settings(SoloistSettingsPatch {
            enabled: Some(true),
            ..Default::default()
        }).await.unwrap();
        assert_eq!(state.phase, SoloistPhase::Starting);
        assert!(state.error.is_none() && state.error_code.is_none());
        assert!(manager.has_pending_reclaim());
        // Stop before yielding to the new supervisor. No real download in this test.
        manager.runtime.lock().await.task.take().unwrap().abort();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(start_paused = true)]
    async fn manual_pairing_is_a_fallback_and_retry_keeps_device_data() {
        let (dir, manager) = turned_off_with_a_key();
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Pairing;
                s.pairing_mode = Some("auto".into());
                s.pairing_attempt = 0;
            })
            .await;
        let (_tx, rx) = watch::channel(Some(1234));
        let worker = manager.clone();
        let task = tokio::spawn(async move {
            worker
                .pair_player(&rx, &|_, _| async { anyhow::bail!("temporary failure") })
                .await;
        });
        tokio::time::sleep(PAIR_INPUT_WAIT + Duration::from_secs(1)).await;
        assert_eq!(
            manager.snapshot().await.pairing_mode.as_deref(),
            Some("manual")
        );
        assert_eq!(manager.snapshot().await.error_code.as_deref(), Some("no_session"));
        let after = manager.retry_pairing().await;
        assert_eq!(after.pairing_mode.as_deref(), Some("auto"));
        assert_eq!(after.error_code, None);
        assert_eq!(
            read_device_id(&soloist_data_dir(&manager.root_dir)).as_deref(),
            Some("id")
        );
        *manager.session.write().await = Some(Session::new(Default::default(), None));
        tokio::time::sleep(Duration::from_secs(6)).await;
        assert_eq!(
            manager.snapshot().await.pairing_mode.as_deref(),
            Some("manual")
        );
        task.abort();
        let _ = task.await;
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Ready;
                s.playback.logged_in = true;
                s.pairing_mode = None;
                s.pairing_attempt = 0;
            })
            .await;
        assert!(manager.retry_pairing().await.playback.logged_in);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn signing_out_takes_the_player_out_of_the_account() {
        let (dir, manager) = turned_off_with_a_key();
        assert_eq!(manager.snapshot().await.device_id.as_deref(), Some("id"));
        manager.sign_out().await;
        let after = manager.snapshot().await;
        assert_eq!(after.device_id, None);
        assert!(after.has_key, "the key is still there for the next sign-in");
        assert!(!soloist_data_dir(&dir.join("soloist")).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_key_is_only_for_the_account_it_came_with() {
        let (dir, manager) = turned_off_with_a_key();
        for _ in 0..2 {
            manager.signed_in("robin").await;
            assert!(manager.snapshot().await.has_key);
        }
        manager.signed_in("maya").await;
        assert!(!manager.snapshot().await.has_key);
        assert!(!key_path(&dir.join("soloist")).exists());
        assert_eq!(read_account(&dir.join("soloist")), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn nothing_starts_once_bside_closes() {
        let (dir, manager) = turned_off_with_a_key();
        manager.shutdown().await;
        manager.mutate(|s| s.settings.enabled = true).await;
        manager.ensure_running().await;
        assert!(manager.runtime.lock().await.task.is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn the_demo_starts_over_when_nobody_is_there() {
        let manager = SoloistManager::demo(PathBuf::new());
        manager.remove_key().await.unwrap();
        assert!(!manager.snapshot().await.has_key);
        {
            let mut changed_at = manager.demo_changed_at.lock().unwrap();
            *changed_at = changed_at.and_then(|at| at.checked_sub(DEMO_STARTS_OVER_AFTER * 2));
            if changed_at.is_none() {
                return; // This computer has not been on for long enough.
            }
        }
        assert!(manager.snapshot().await.has_key);
    }

    #[tokio::test]
    async fn the_log_is_read_whatever_is_in_it() {
        let mut long = vec![b'x'; MAX_LINE_BYTES as usize + 5];
        long.extend_from_slice(b"\n\xff\xfe name\nlast");
        let mut reader = BufReader::new(&long[..]);
        let mut line = Vec::new();
        let mut lengths = Vec::new();
        while next_line(&mut reader, &mut line).await {
            lengths.push(line.len());
        }
        assert_eq!(lengths, [MAX_LINE_BYTES as usize, 6, 8, 4]);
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

    #[tokio::test]
    async fn media_commands_reach_local_soloist_and_state_notifies_subscribers() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (dir, manager) = turned_off_with_a_key();
        let mut rx = manager.subscribe();

        manager.client.set_port(Some(port));
        manager.client.set_active(true);
        manager
            .mutate(|s| {
                s.playback.is_active = true;
                s.playback.status = "playing".to_string();
                s.playback.is_playing = true;
                s.playback.track_uri = Some("spotify:track:test".to_string());
                s.playback.track_name = Some("Test Song".to_string());
                s.playback.duration_ms = 180_000;
                s.playback.position_ms = 30_000;
                s.playback.position_timestamp_ms = 0;
            })
            .await;

        assert!(rx.has_changed().unwrap());
        assert_eq!(
            rx.borrow_and_update().playback.track_name.as_deref(),
            Some("Test Song")
        );
        let media = manager.media_state().await.unwrap();
        assert_eq!(media.title, "Test Song");
        assert_eq!(media.status, MediaPlaybackStatus::Playing);

        let received = Arc::new(std::sync::Mutex::new(Vec::<serde_json::Value>::new()));
        let recorded = Arc::clone(&received);
        let server = tokio::spawn(async move {
            for _ in 0..3 {
                let (stream, _) = listener.accept().await.unwrap();
                let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                if let Some(Ok(Message::Text(txt))) = ws.next().await {
                    let val: serde_json::Value = serde_json::from_str(&txt).unwrap();
                    let cmd = val["command"].as_str().unwrap_or_default().to_string();
                    recorded.lock().unwrap().push(val);
                    let reply = json!({ "type": "command_result", "command": cmd });
                    ws.send(Message::Text(reply.to_string().into()))
                        .await
                        .unwrap();
                }
            }
        });

        // Toggle while playing -> sends "pause".
        manager
            .handle_media_command(MediaCommand::TogglePlayPause)
            .await;
        // Next -> sends "skip_next".
        manager.handle_media_command(MediaCommand::Next).await;
        // SeekBy(+10s) from 30s -> sends "seek" to 40_000 ms.
        manager
            .handle_media_command(MediaCommand::SeekBy(10_000))
            .await;

        server.await.unwrap();
        let cmds = received.lock().unwrap();
        assert_eq!(cmds[0]["command"], "pause");
        assert_eq!(cmds[1]["command"], "skip_next");
        assert_eq!(cmds[2]["command"], "seek");
        assert_eq!(cmds[2]["position_ms"], 40_000);

        let _ = std::fs::remove_dir_all(dir);
    }

    async fn spawn_mock_activate_server()
    -> (
        u16,
        Arc<std::sync::Mutex<Vec<String>>>,
        tokio::task::JoinHandle<()>,
    ) {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let commands = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let recorded = Arc::clone(&commands);
        let handle = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let recorded = Arc::clone(&recorded);
                tokio::spawn(async move {
                    let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else {
                        return;
                    };
                    if let Some(Ok(Message::Text(txt))) = ws.next().await
                        && let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt)
                    {
                        let cmd = val["command"].as_str().unwrap_or_default().to_string();
                        recorded.lock().unwrap().push(cmd.clone());
                        let reply = json!({ "type": "command_result", "command": cmd });
                        let _ = ws.send(Message::Text(reply.to_string().into())).await;
                    }
                });
            }
        });
        (port, commands, handle)
    }

    #[tokio::test]
    async fn jam_permissions_apply_to_media_keys_timers_and_direct_activation() {
        let (port, commands, server) = spawn_mock_activate_server().await;
        let (dir, manager) = turned_off_with_a_key();
        let hub = Arc::new(PlayerHub::new(false));
        manager.attach_player_hub(hub.clone()).await;
        let jam = Arc::new(crate::jam::spotify::SpotifyJam::default());
        hub.attach_spotify_jam(jam.clone());
        manager.client.set_port(Some(port));
        manager.client.set_device_id(Some("id".into()));
        manager
            .mutate(|s| {
                s.playback.is_active = true;
                s.playback.is_playing = true;
                s.playback.status = "playing".into();
            })
            .await;
        let mut session = crate::spotify::social_connect::SocialConnectSession {
            session_id: "one".into(),
            is_listening: Some(true),
            queue_only_mode: Some(true),
            ..Default::default()
        };
        jam.set_active(session.clone(), true, None);
        manager.handle_media_command(MediaCommand::Next).await;
        assert!(commands.lock().unwrap().is_empty());
        manager.handle_media_command(MediaCommand::Pause).await;
        assert_eq!(*commands.lock().unwrap(), ["pause"]);
        commands.lock().unwrap().clear();
        // Restarting the player of a guest who listens here brings it back.
        let playing = manager.snapshot().await.playback;
        manager
            .mutate(|s| s.playback = SoloistPlaybackSnapshot::default())
            .await;
        manager.reclaim_on_start.store(true, Ordering::SeqCst);
        let song = PlayerSnapshot {
            active_device_id: Some("id".into()),
            is_playing: true,
            track: Some(crate::spotify::PlayerTrack {
                uri: "spotify:track:1".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        *manager.interrupted.lock().unwrap() = Interrupted::of(&song, "id", now_ms());
        assert!(manager.has_pending_reclaim());
        manager
            .reclaim_on_login("id", Duration::from_millis(20))
            .await;
        assert!(!manager.has_pending_reclaim());
        assert_eq!(*commands.lock().unwrap(), ["activate"]);
        commands.lock().unwrap().clear();
        manager.mutate(|s| s.playback = playing).await;

        session.is_listening = Some(false);
        session.queue_only_mode = Some(false);
        jam.set_active(session, true, None);
        manager.select_after_setup().await;
        assert!(!manager.has_pending_reclaim());
        manager.reclaim_on_start.store(true, Ordering::SeqCst);
        manager
            .reclaim_on_login("id", Duration::from_millis(20))
            .await;
        assert!(!manager.has_pending_reclaim());
        assert!(manager.activate().await.is_err());
        assert!(hub.transfer("id", Some(true)).await.is_err());
        assert!(commands.lock().unwrap().is_empty());
        jam.take();
        manager.handle_media_command(MediaCommand::Pause).await;
        assert_eq!(*commands.lock().unwrap(), ["pause"]);
        server.abort();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn local_volume_before_play_and_one_press_to_pause_after_wake() {
        let (port, commands, server) = spawn_mock_activate_server().await;
        let (dir, manager) = turned_off_with_a_key();
        let hub = PlayerHub::new(false);
        hub.set_session(Some(Session::new(Default::default(), None))).await;
        hub.attach_soloist(manager.clone()).await;
        manager.client.set_port(Some(port));
        manager.client.set_device_id(Some("id".to_string()));
        manager.mutate(|s| {
            s.phase = SoloistPhase::Ready;
            s.playback.logged_in = true;
            s.playback.volume_percent = Some(61);
        }).await;
        let paused = PlayerSnapshot {
            connected: true,
            is_paused: true,
            track: Some(crate::spotify::PlayerTrack {
                uri: "spotify:track:1".to_string(),
                ..Default::default()
            }),
            ..Default::default()
        };
        hub.publish(paused.clone()).await;
        let ready = hub.snapshot().await;
        assert!(ready.active_device_id.is_none());
        assert!(ready.devices[0].supports_volume);
        assert_eq!(ready.devices[0].volume_percent, 61);
        let (_, target, quieter) = hub.set_volume(22, None).await.unwrap();
        assert_eq!(target, "id");
        assert_eq!(quieter.devices[0].volume_percent, 22);
        assert!(!quieter.is_playing);

        manager.client.set_active(true);
        manager.mutate(|s| {
            s.playback.is_active = true;
            s.playback.is_playing = true;
            s.playback.status = "playing".to_string();
            s.playback.track_uri = Some("spotify:track:1".to_string());
        }).await;
        // The dock still shows Play. The first click must stop the sound.
        assert_eq!(hub.toggle(None).await.unwrap().0, "paused");
        assert_eq!(*commands.lock().unwrap(), ["set_volume", "pause"]);

        // An older Connect report must not overwrite local playback in either direction.
        hub.publish(paused.clone()).await;
        let playing = hub.snapshot().await;
        assert!(playing.is_playing && !playing.is_paused);
        manager.mutate(|s| {
            s.playback.is_playing = false;
            s.playback.is_paused = true;
            s.playback.status = "paused".to_string();
        }).await;
        hub.publish(playing).await;
        assert!(!hub.snapshot().await.is_playing);
        server.abort();
        let _ = std::fs::remove_dir_all(dir);
    }

    fn mock_player_device(id: &str, is_active: bool) -> crate::spotify::PlayerDevice {
        crate::spotify::PlayerDevice {
            id: id.to_string(),
            name: id.to_string(),
            device_type: "computer".to_string(),
            is_active,
            is_private_session: false,
            is_social_connect: false,
            is_restricted: false,
            is_offline: false,
            supports_volume: true,
            volume_percent: 50,
            volume_raw: 32767,
            volume_steps: 64,
            is_soloist: false,
        }
    }

    #[tokio::test]
    async fn explicit_setup_can_activate_an_idle_player_but_cold_start_cannot() {
        let (port, commands, server) = spawn_mock_activate_server().await;
        let (dir, manager) = turned_off_with_a_key();
        let hub = Arc::new(PlayerHub::new(false));
        manager.attach_player_hub(Arc::clone(&hub)).await;
        manager.client.set_port(Some(port));
        manager.client.set_device_id(Some("here".to_string()));

        // 1. Cold start with no active device -> stays passive (no background stealing).
        hub.publish(crate::spotify::PlayerSnapshot {
            connected: true,
            active_device_id: None,
            devices: vec![mock_player_device("here", false)],
            ..Default::default()
        })
        .await;
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Starting;
                s.playback.logged_in = true;
                s.playback.is_active = false;
            })
            .await;

        manager
            .reclaim_on_login("here", Duration::from_millis(20))
            .await;
        assert!(commands.lock().unwrap().is_empty());
        assert_eq!(manager.snapshot().await.phase, SoloistPhase::Ready);

        // An explicit setup schedules activation, but another device can take over meanwhile.
        manager.select_after_setup().await;
        assert!(manager.has_pending_reclaim());

        // 2. Restart while another device took over -> must NOT steal playback.
        hub.publish(crate::spotify::PlayerSnapshot {
            connected: true,
            active_device_id: Some("phone".to_string()),
            devices: vec![
                mock_player_device("phone", true),
                mock_player_device("here", false),
            ],
            ..Default::default()
        })
        .await;
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Starting;
                s.playback.logged_in = true;
                s.playback.is_active = false;
            })
            .await;

        manager
            .reclaim_on_login("here", Duration::from_millis(20))
            .await;
        assert!(commands.lock().unwrap().is_empty());
        assert_eq!(manager.snapshot().await.phase, SoloistPhase::Ready);
        assert!(!manager.reclaim_on_start.load(Ordering::SeqCst));

        // 3. Explicit setup with no other active device -> activates cleanly.
        hub.publish(crate::spotify::PlayerSnapshot {
            connected: true,
            active_device_id: None,
            devices: vec![mock_player_device("here", false)],
            ..Default::default()
        })
        .await;
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Starting;
                s.playback.logged_in = true;
                s.playback.is_active = false;
            })
            .await;
        manager.select_after_setup().await;

        manager
            .reclaim_on_login("here", Duration::from_millis(20))
            .await;
        assert_eq!(*commands.lock().unwrap(), vec!["activate".to_string()]);
        assert!(!manager.reclaim_on_start.load(Ordering::SeqCst));
        assert_eq!(manager.snapshot().await.phase, SoloistPhase::Ready);

        server.abort();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn remote_mode_reclaims_only_when_active_before_restart() {
        let (port, commands, server) = spawn_mock_activate_server().await;
        let (dir, manager) = turned_off_with_a_key();
        // No PlayerHub attached (remote-server desktop mode).
        manager.client.set_port(Some(port));
        manager.client.set_device_id(Some("here".to_string()));
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Starting;
                s.playback.logged_in = true;
            })
            .await;

        // Cold start without PlayerHub -> stays passive.
        manager
            .reclaim_on_login("here", Duration::from_millis(20))
            .await;
        assert!(commands.lock().unwrap().is_empty());
        assert_eq!(manager.snapshot().await.phase, SoloistPhase::Ready);

        // Restart after settings change while Soloist was active -> reclaims automatically.
        manager.reclaim_on_start.store(true, Ordering::SeqCst);
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Starting;
            })
            .await;
        manager
            .reclaim_on_login("here", Duration::from_millis(20))
            .await;
        assert_eq!(*commands.lock().unwrap(), vec!["activate".to_string()]);
        assert!(!manager.reclaim_on_start.load(Ordering::SeqCst));
        assert_eq!(manager.snapshot().await.phase, SoloistPhase::Ready);

        server.abort();
        let _ = std::fs::remove_dir_all(dir);
    }

    fn holds_a_song(status: &str) -> SoloistPlaybackSnapshot {
        SoloistPlaybackSnapshot {
            logged_in: true,
            is_active: true,
            status: status.to_string(),
            is_playing: status == "playing",
            is_paused: status == "paused",
            track_uri: Some("spotify:track:1".to_string()),
            ..Default::default()
        }
    }

    fn dj_on_here(is_playing: bool) -> crate::spotify::PlayerSnapshot {
        crate::spotify::PlayerSnapshot {
            connected: true,
            active_device_id: Some("here".to_string()),
            is_playing,
            is_paused: !is_playing,
            position_ms: 100_000,
            duration_ms: 220_000,
            track: Some(crate::spotify::PlayerTrack {
                uri: "spotify:track:1".to_string(),
                name: String::new(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms: 220_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            context: Some(crate::spotify::PlayerContext {
                uri: "spotify:playlist:37i9dQZF1EYkqdzj48dyYq".to_string(),
                name: None,
                context_type: "dj".to_string(),
                image_url: None,
            }),
            ..Default::default()
        }
    }

    /// What happens when the songs on the disk are cleared while one plays: the player starts
    /// again, loads that song by itself and waits.
    #[tokio::test]
    async fn a_song_that_the_player_loads_paused_after_a_restart_goes_on() {
        for (was_playing, told) in [(true, &["play"][..]), (false, &[][..])] {
            let (port, commands, server) = spawn_mock_activate_server().await;
            let (dir, manager) = turned_off_with_a_key();
            let hub = Arc::new(PlayerHub::new(false));
            manager.attach_player_hub(Arc::clone(&hub)).await;
            manager.client.set_port(Some(port));
            manager.client.set_device_id(Some("here".to_string()));
            manager.client.set_active(true);
            hub.publish(dj_on_here(was_playing)).await;
            let before = holds_a_song(if was_playing { "playing" } else { "paused" });
            manager.remember_music("here", &before).await;
            manager.mutate(|s| s.playback = holds_a_song("paused")).await;

            manager
                .reclaim_on_login("here", Duration::from_millis(20))
                .await;
            assert_eq!(*commands.lock().unwrap(), told, "was playing: {was_playing}");

            server.abort();
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[tokio::test]
    async fn remote_mode_goes_on_with_a_song_that_is_loaded_paused() {
        let (port, commands, server) = spawn_mock_activate_server().await;
        let (dir, manager) = turned_off_with_a_key();
        manager.client.set_port(Some(port));
        manager.client.set_device_id(Some("here".to_string()));
        manager.client.set_active(true);
        manager.remember_music("here", &holds_a_song("playing")).await;
        manager.reclaim_on_start.store(true, Ordering::SeqCst);
        manager.mutate(|s| s.playback = holds_a_song("paused")).await;

        manager
            .reclaim_on_login("here", Duration::from_millis(20))
            .await;
        assert_eq!(*commands.lock().unwrap(), ["play"]);

        server.abort();
        let _ = std::fs::remove_dir_all(dir);
    }

    type RemotePairOutcome = std::result::Result<(), pairing::RemotePairError>;

    struct ScriptedRemotePairer {
        session_tx: watch::Sender<u64>,
        calls: AtomicU64,
        outcomes: std::sync::Mutex<VecDeque<RemotePairOutcome>>,
        default_outcome: std::sync::Mutex<Option<fn() -> RemotePairOutcome>>,
    }

    impl ScriptedRemotePairer {
        fn new(outcomes: Vec<RemotePairOutcome>) -> Arc<Self> {
            Arc::new(Self {
                session_tx: watch::channel(0).0,
                calls: AtomicU64::new(0),
                outcomes: std::sync::Mutex::new(outcomes.into()),
                default_outcome: std::sync::Mutex::new(None),
            })
        }

        fn with_default(
            outcomes: Vec<RemotePairOutcome>,
            default_outcome: fn() -> RemotePairOutcome,
        ) -> Arc<Self> {
            Arc::new(Self {
                session_tx: watch::channel(0).0,
                calls: AtomicU64::new(0),
                outcomes: std::sync::Mutex::new(outcomes.into()),
                default_outcome: std::sync::Mutex::new(Some(default_outcome)),
            })
        }

        fn push(&self, outcome: RemotePairOutcome) {
            self.outcomes.lock().unwrap().push_back(outcome);
        }

        fn set_default(&self, f: fn() -> RemotePairOutcome) {
            *self.default_outcome.lock().unwrap() = Some(f);
        }

        fn notify_session_changed(&self) {
            self.session_tx.send_modify(|v| *v += 1);
        }

        fn next(&self) -> RemotePairOutcome {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if let Some(next) = self.outcomes.lock().unwrap().pop_front() {
                return next;
            }
            if let Some(f) = *self.default_outcome.lock().unwrap() {
                return f();
            }
            Ok(())
        }
    }

    impl pairing::RemotePairingClient for ScriptedRemotePairer {
        fn mint_pair_code<'a>(
            &'a self,
            _client_id: &'a str,
            _jkt: &'a str,
            _challenge: &'a str,
        ) -> pairing::BoxFuture<'a, std::result::Result<pairing::MintedPairCode, pairing::RemotePairError>>
        {
            let res = self.next().map(|()| pairing::MintedPairCode {
                username: "alice".to_string(),
                code: "code-123".to_string(),
            });
            Box::pin(async move { res })
        }

        fn subscribe_session(&self) -> watch::Receiver<u64> {
            self.session_tx.subscribe()
        }
    }

    async fn remote_manager_in_pairing(
        pairer: Arc<ScriptedRemotePairer>,
    ) -> (PathBuf, Arc<SoloistManager>) {
        let (dir, _) = turned_off_with_a_key();
        let manager = SoloistManager::for_desktop(dir.clone(), dir.join("history.db"), true);
        manager
            .attach_remote_pairer(Arc::clone(&pairer) as Arc<dyn pairing::RemotePairingClient>)
            .await;
        manager
            .mutate(|s| {
                s.phase = SoloistPhase::Pairing;
                s.pairing_mode = Some("auto".into());
                s.pairing_attempt = 0;
            })
            .await;
        (dir, manager)
    }

    #[tokio::test(start_paused = true)]
    async fn remote_pairing_succeeds_after_transient_failure() {
        let pairer = ScriptedRemotePairer::new(vec![
            Err(pairing::RemotePairError::Transient(anyhow::anyhow!("network blip"))),
            Ok(()),
        ]);
        let (dir, manager) = remote_manager_in_pairing(Arc::clone(&pairer)).await;
        let (_tx, rx) = watch::channel(Some(1234));

        let task = tokio::spawn({
            let manager = Arc::clone(&manager);
            async move {
                manager
                    .pair_player_with(
                        &rx,
                        &|_, _| async { panic!("local session must not be used in remote mode") },
                        &|remote, port| async move {
                            assert_eq!(port, 1234);
                            remote.mint_pair_code("cid", "jkt", "chal").await.map(|_| ())
                        },
                    )
                    .await;
            }
        });

        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(pairer.calls.load(Ordering::SeqCst), 2);
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_attempt, 2);
        assert_eq!(snap.pairing_mode.as_deref(), Some("auto"));

        task.abort();
        let _ = task.await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(start_paused = true)]
    async fn remote_pairing_falls_back_immediately_on_404_unsupported() {
        let pairer = ScriptedRemotePairer::new(vec![Err(pairing::RemotePairError::Unsupported)]);
        let (dir, manager) = remote_manager_in_pairing(Arc::clone(&pairer)).await;
        let (_tx, rx) = watch::channel(Some(1234));
        let start = tokio::time::Instant::now();

        manager
            .try_pairing_with(
                &rx,
                &|_, _| async { panic!("local session") },
                &|remote, _| async move {
                    remote.mint_pair_code("cid", "jkt", "chal").await.map(|_| ())
                },
            )
            .await;

        assert!(start.elapsed() < Duration::from_secs(1));
        assert_eq!(pairer.calls.load(Ordering::SeqCst), 1);
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("manual"));
        assert_eq!(snap.error_code.as_deref(), Some("remote_server"));

        // Unsupported remote server stays non-retriable.
        let after_retry = manager.retry_pairing().await;
        assert_eq!(after_retry.pairing_mode.as_deref(), Some("manual"));
        assert_eq!(after_retry.error_code.as_deref(), Some("remote_server"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(start_paused = true)]
    async fn remote_pairing_waits_for_remote_no_session_and_recovers() {
        let pairer = ScriptedRemotePairer::with_default(vec![], || {
            Err(pairing::RemotePairError::NoSession)
        });
        let (dir, manager) = remote_manager_in_pairing(Arc::clone(&pairer)).await;
        let (_tx, rx) = watch::channel(Some(1234));

        let task = tokio::spawn({
            let manager = Arc::clone(&manager);
            async move {
                manager
                    .pair_player_with(
                        &rx,
                        &|_, _| async { panic!("local session") },
                        &|remote, _| async move {
                            remote.mint_pair_code("cid", "jkt", "chal").await.map(|_| ())
                        },
                    )
                    .await;
            }
        });

        // Before PAIR_INPUT_WAIT: still auto with attempt 0.
        tokio::time::sleep(Duration::from_secs(3)).await;
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("auto"));
        assert_eq!(snap.pairing_attempt, 0);

        // After PAIR_INPUT_WAIT: transitions to manual + no_session while still polling.
        tokio::time::sleep(PAIR_INPUT_WAIT).await;
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("manual"));
        assert_eq!(snap.error_code.as_deref(), Some("no_session"));
        assert_eq!(snap.pairing_attempt, 0);

        // Remote server connects to Spotify -> pairing recovers automatically without Retry.
        pairer.set_default(|| Ok(()));
        tokio::time::sleep(Duration::from_secs(2)).await;
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("auto"));
        assert_eq!(snap.error_code, None);
        assert_eq!(snap.pairing_attempt, 1);

        task.abort();
        let _ = task.await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(start_paused = true)]
    async fn remote_pairing_waits_for_dashboard_unlock_and_resumes_immediately() {
        let pairer = ScriptedRemotePairer::with_default(vec![], || {
            Err(pairing::RemotePairError::Unauthorized)
        });
        let (dir, manager) = remote_manager_in_pairing(Arc::clone(&pairer)).await;
        let (_tx, rx) = watch::channel(Some(1234));

        let task = tokio::spawn({
            let manager = Arc::clone(&manager);
            async move {
                manager
                    .pair_player_with(
                        &rx,
                        &|_, _| async { panic!("local session") },
                        &|remote, _| async move {
                            remote.mint_pair_code("cid", "jkt", "chal").await.map(|_| ())
                        },
                    )
                    .await;
            }
        });

        // One initial 401, then waits cleanly without spamming requests while locked.
        tokio::time::sleep(PAIR_INPUT_WAIT + Duration::from_secs(1)).await;
        assert_eq!(pairer.calls.load(Ordering::SeqCst), 1);
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("manual"));
        assert_eq!(snap.error_code.as_deref(), Some("no_session"));

        // User unlocks the remote dashboard -> session_changed wakes pairing immediately.
        pairer.set_default(|| Ok(()));
        pairer.notify_session_changed();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(pairer.calls.load(Ordering::SeqCst), 2);
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("auto"));
        assert_eq!(snap.error_code, None);
        assert_eq!(snap.pairing_attempt, 1);

        task.abort();
        let _ = task.await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(start_paused = true)]
    async fn remote_pairing_stops_on_rate_limited_and_declined() {
        for reason in ["rate_limited", "declined"] {
            let pairer =
                ScriptedRemotePairer::new(vec![Err(pairing::RemotePairError::Rejected(reason))]);
            let (dir, manager) = remote_manager_in_pairing(Arc::clone(&pairer)).await;
            let (_tx, rx) = watch::channel(Some(1234));

            manager
                .try_pairing_with(
                    &rx,
                    &|_, _| async { panic!("local session") },
                    &|remote, _| async move {
                        remote.mint_pair_code("cid", "jkt", "chal").await.map(|_| ())
                    },
                )
                .await;

            assert_eq!(pairer.calls.load(Ordering::SeqCst), 1);
            let snap = manager.snapshot().await;
            assert_eq!(snap.pairing_mode.as_deref(), Some("manual"));
            assert_eq!(snap.error_code.as_deref(), Some(reason));

            let after_retry = manager.retry_pairing().await;
            assert_eq!(after_retry.pairing_mode.as_deref(), Some("manual"));
            assert_eq!(after_retry.error_code.as_deref(), Some(reason));
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn remote_pairing_retries_transient_errors_and_supports_manual_retry() {
        let pairer = ScriptedRemotePairer::new(vec![
            Err(pairing::RemotePairError::Transient(anyhow::anyhow!("err 1"))),
            Err(pairing::RemotePairError::Transient(anyhow::anyhow!("err 2"))),
            Err(pairing::RemotePairError::Transient(anyhow::anyhow!("err 3"))),
        ]);
        let (dir, manager) = remote_manager_in_pairing(Arc::clone(&pairer)).await;
        let (_tx, rx) = watch::channel(Some(1234));

        let task = tokio::spawn({
            let manager = Arc::clone(&manager);
            async move {
                manager
                    .pair_player_with(
                        &rx,
                        &|_, _| async { panic!("local session") },
                        &|remote, _| async move {
                            remote.mint_pair_code("cid", "jkt", "chal").await.map(|_| ())
                        },
                    )
                    .await;
            }
        });

        // 3 attempts (0s, +1s, +2s) -> manual + unconfirmed.
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert_eq!(pairer.calls.load(Ordering::SeqCst), 3);
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("manual"));
        assert_eq!(snap.error_code.as_deref(), Some("unconfirmed"));

        // Clicking "Try again" works in remote mode when the error was transient.
        pairer.push(Ok(()));
        let after = manager.retry_pairing().await;
        assert_eq!(after.pairing_mode.as_deref(), Some("auto"));
        assert_eq!(after.error_code, None);

        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(pairer.calls.load(Ordering::SeqCst), 4);
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("auto"));
        assert_eq!(snap.pairing_attempt, 1);

        task.abort();
        let _ = task.await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(start_paused = true)]
    async fn remote_pairing_slow_request_respects_single_budget() {
        let pairer = ScriptedRemotePairer::new(vec![]);
        let (dir, manager) = remote_manager_in_pairing(pairer).await;
        let (_tx, rx) = watch::channel(Some(1234));
        let started = tokio::time::Instant::now();

        manager
            .try_pairing_with(
                &rx,
                &|_, _| async { panic!("local session") },
                &|_, _| async {
                    tokio::time::sleep(Duration::from_secs(16)).await;
                    Err(pairing::RemotePairError::Transient(anyhow::anyhow!(
                        "slow upstream"
                    )))
                },
            )
            .await;

        assert!(started.elapsed() <= PAIR_ATTEMPT_BUDGET + Duration::from_millis(5));
        let snap = manager.snapshot().await;
        assert_eq!(snap.pairing_mode.as_deref(), Some("manual"));
        assert_eq!(snap.error_code.as_deref(), Some("unconfirmed"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
