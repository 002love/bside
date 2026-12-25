//! Finds out whether a newer bside has been released, and passes on the wish to install it.
//!
//! The only server asked is GitHub, for the `latest.json` attached to the newest release. The
//! desktop app's updater reads the same file. Nothing is sent but the request itself.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use chrono::Utc;
use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, watch};

use crate::db::Database;

pub mod cli;

/// `releases/latest` skips prereleases, so it only moves once Windows and Linux have their files.
/// macOS joins later, see [`Manifest::is_for`].
const MANIFEST_URL: &str = "https://github.com/002love/bside/releases/latest/download/latest.json";
pub const RELEASES_URL: &str = "https://github.com/002love/bside/releases";

/// Set in the Docker image.
const DISTRIBUTION_ENV: &str = "BSIDE_DISTRIBUTION";
/// `app_settings` key holding [`Stored`].
const SETTINGS_KEY: &str = "updates";
const MAX_MANIFEST_BYTES: usize = 256 * 1024;

const FIRST_CHECK_DELAY: Duration = Duration::from_secs(20);
/// How often the loop looks at the clock. A laptop that slept for days notices within this time.
const TICK: Duration = Duration::from_secs(30 * 60);
const CHECK_EVERY_MS: i64 = 6 * 60 * 60 * 1000;
/// While somebody looks at the page. There can be several releases in a day, and the page has to
/// name the newest one, because that is the one the button installs.
const CHECK_IN_USE_EVERY_MS: i64 = 15 * 60 * 1000;
/// How long the page waits for that check before it gets the last result.
const PAGE_WAITS: Duration = Duration::from_secs(3);
/// Short, because bside often starts together with the computer, before there is a network.
const RETRY_AFTER_FAILURE_MS: i64 = 5 * 60 * 1000;

/// Where the manifest is. Debug builds can be pointed at another one to try an update out.
pub fn manifest_url() -> String {
    if cfg!(debug_assertions)
        && let Ok(url) = std::env::var("BSIDE_UPDATE_MANIFEST_URL")
    {
        return url;
    }
    MANIFEST_URL.to_string()
}

/// A released version. Anything but plain `X.Y.Z` is not one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(u64, u64, u64);

impl Version {
    pub fn parse(raw: &str) -> Option<Self> {
        let raw = raw.trim();
        let mut parts = raw.strip_prefix('v').unwrap_or(raw).split('.');
        let mut next = || {
            parts
                .next()
                .filter(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))?
                .parse()
                .ok()
        };
        let version = Self(next()?, next()?, next()?);
        parts.next().is_none().then_some(version)
    }

    pub fn current() -> Self {
        Self::parse(env!("CARGO_PKG_VERSION")).expect("the crate version is X.Y.Z")
    }
}

impl std::fmt::Display for Version {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

/// How this copy of bside got here, which decides how it can be replaced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Distribution {
    /// The `bside` program on its own.
    Cli,
    Docker,
    /// The desktop app from an installer. It can replace itself.
    DesktopBundle,
    /// The desktop app from the plain Linux archive. Only the person who unpacked it can.
    DesktopArchive,
}

impl Distribution {
    /// For the `bside` program; the desktop app knows its own kind.
    pub fn detect() -> Self {
        match std::env::var(DISTRIBUTION_ENV) {
            Ok(value) if value.eq_ignore_ascii_case("docker") => Self::Docker,
            _ => Self::Cli,
        }
    }

    fn method(self) -> Method {
        match self {
            Self::Cli | Self::Docker => Method::Command,
            Self::DesktopBundle => Method::App,
            Self::DesktopArchive => Method::Download,
        }
    }

    pub fn command(self) -> Option<&'static str> {
        match self {
            Self::Cli => Some("bside update"),
            Self::Docker => Some("docker compose pull && docker compose up -d"),
            Self::DesktopBundle | Self::DesktopArchive => None,
        }
    }
}

/// What the person has to do to get the new version.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Method {
    /// Press the button: `POST /api/update/install`.
    App,
    /// Run [`UpdateStatus::command`].
    Command,
    /// Download it from the release page.
    Download,
}

/// How far the desktop app is with replacing itself.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum InstallState {
    #[default]
    Idle,
    /// `progress` goes from 0 to 1, or is missing while the size is unknown.
    Downloading { progress: Option<f64> },
    /// Downloaded; bside restarts next.
    Installing,
    Failed { error: String },
}

#[derive(Clone, Debug, Serialize)]
pub struct UpdateStatus {
    pub current: String,
    /// The newest release seen so far.
    pub latest: Option<String>,
    /// `latest` is newer than `current`.
    pub available: bool,
    /// The person has hidden the notice about `latest`.
    pub dismissed: bool,
    pub notes_url: Option<String>,
    pub checked_at_ms: Option<i64>,
    pub check_enabled: bool,
    /// This copy never checks (demo, offline, `--no-update-check`), whatever the setting says.
    pub check_locked: bool,
    pub method: Method,
    pub command: Option<&'static str>,
    pub install: InstallState,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct UpdateSettingsPatch {
    pub check_enabled: Option<bool>,
    /// Hides the notice about this version. The next one shows up again.
    pub dismissed_version: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InstallRefused {
    NothingNew,
    NotSupported,
    AlreadyRunning,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Stored {
    check_enabled: bool,
    dismissed_version: Option<String>,
    latest: Option<String>,
    checked_at_ms: Option<i64>,
}

impl Default for Stored {
    fn default() -> Self {
        Self {
            check_enabled: true,
            dismissed_version: None,
            latest: None,
            checked_at_ms: None,
        }
    }
}

/// The part of Tauri's update manifest that matters here.
#[derive(Deserialize)]
struct Manifest {
    version: String,
    /// One entry per computer and kind of installer.
    #[serde(default)]
    platforms: HashMap<String, IgnoredAny>,
}

impl Manifest {
    /// Whether the release already has files for this kind of computer. Only a Mac can be early:
    /// its files are built last and added to a release that is already out.
    fn is_for(&self, os: &str, arch: &str) -> bool {
        os != "macos" || self.platforms.contains_key(&format!("darwin-{arch}-app"))
    }
}

struct Inner {
    stored: Stored,
    /// Every start looks once, however fresh the stored result is.
    checked_since_start: bool,
    retry_at_ms: i64,
    install: InstallState,
}

/// Shared by the web API, the regular check and the desktop app.
pub struct UpdateHub {
    db_path: Option<PathBuf>,
    distribution: Distribution,
    check_locked: bool,
    manifest_url: String,
    inner: Mutex<Inner>,
    install_requested: Notify,
    settings_changed: Notify,
}

impl UpdateHub {
    /// Remembers its settings and the last result in the database, because the desktop app can get
    /// a new port, and with it an empty browser storage, on any start.
    pub fn load(db_path: PathBuf, distribution: Distribution, check_locked: bool) -> Self {
        let stored = Database::open(&db_path)
            .and_then(|db| db.get_setting_json(SETTINGS_KEY))
            .ok()
            .flatten()
            .unwrap_or_default();
        Self::new(Some(db_path), distribution, check_locked, stored)
    }

    /// Never checks and remembers nothing.
    pub fn disabled() -> Self {
        Self::new(None, Distribution::detect(), true, Stored::default())
    }

    fn new(
        db_path: Option<PathBuf>,
        distribution: Distribution,
        check_locked: bool,
        stored: Stored,
    ) -> Self {
        Self {
            db_path,
            distribution,
            check_locked,
            manifest_url: manifest_url(),
            inner: Mutex::new(Inner {
                stored,
                checked_since_start: false,
                retry_at_ms: 0,
                install: InstallState::Idle,
            }),
            install_requested: Notify::new(),
            settings_changed: Notify::new(),
        }
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|err| err.into_inner())
    }

    pub fn status(&self) -> UpdateStatus {
        let inner = self.inner();
        let current = Version::current();
        let latest = inner.stored.latest.as_deref().and_then(Version::parse);
        let available = !self.check_locked && latest.is_some_and(|latest| latest > current);
        UpdateStatus {
            current: current.to_string(),
            latest: latest.map(|v| v.to_string()),
            available,
            dismissed: available
                && inner.stored.dismissed_version.as_deref().and_then(Version::parse) == latest,
            notes_url: latest.map(|v| format!("{RELEASES_URL}/tag/v{v}")),
            checked_at_ms: inner.stored.checked_at_ms,
            check_enabled: inner.stored.check_enabled,
            check_locked: self.check_locked,
            method: self.distribution.method(),
            command: self.distribution.command(),
            install: inner.install.clone(),
        }
    }

    pub async fn apply(&self, patch: UpdateSettingsPatch) -> anyhow::Result<()> {
        let stored = {
            let mut inner = self.inner();
            if let Some(enabled) = patch.check_enabled {
                inner.stored.check_enabled = enabled;
            }
            if let Some(version) = patch.dismissed_version.as_deref().and_then(Version::parse) {
                inner.stored.dismissed_version = Some(version.to_string());
            }
            inner.stored.clone()
        };
        self.settings_changed.notify_one();
        self.save(stored).await
    }

    async fn save(&self, stored: Stored) -> anyhow::Result<()> {
        let Some(db_path) = self.db_path.clone() else {
            return Ok(());
        };
        tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.set_setting_json(SETTINGS_KEY, &stored)
        })
        .await?
    }

    /// [`Self::status`] for somebody who looks at the page, after another check if the last one is
    /// no longer fresh.
    pub async fn fresh_status(&self) -> UpdateStatus {
        let is_installing = matches!(
            self.inner().install,
            InstallState::Downloading { .. } | InstallState::Installing
        );
        if !self.check_locked
            && !is_installing
            && self.check_is_due(Utc::now().timestamp_millis(), CHECK_IN_USE_EVERY_MS)
        {
            let _ = tokio::time::timeout(PAGE_WAITS, self.check_now()).await;
        }
        self.status()
    }

    /// Asks GitHub now. The person pressed a button, so this ignores the setting, not the lock.
    pub async fn check_now(&self) -> anyhow::Result<()> {
        anyhow::ensure!(!self.check_locked, "This bside does not look for updates");
        // Before the answer is there, so that a check that hangs or is given up counts as failed,
        // and two pages do not ask at the same time.
        self.inner().retry_at_ms = Utc::now().timestamp_millis() + RETRY_AFTER_FAILURE_MS;
        match fetch_latest(&self.manifest_url).await {
            Ok(latest) => {
                let stored = {
                    let mut inner = self.inner();
                    inner.stored.latest = Some(latest.to_string());
                    inner.stored.checked_at_ms = Some(Utc::now().timestamp_millis());
                    inner.checked_since_start = true;
                    inner.retry_at_ms = 0;
                    inner.stored.clone()
                };
                self.save(stored).await
            }
            Err(err) => Err(err),
        }
    }

    fn check_is_due(&self, now_ms: i64, every_ms: i64) -> bool {
        let inner = self.inner();
        inner.stored.check_enabled
            && now_ms >= inner.retry_at_ms
            && (!inner.checked_since_start
                || inner.stored.checked_at_ms.is_none_or(|at| {
                    // A clock that was set back must not switch the check off.
                    now_ms < at || now_ms - at >= every_ms
                }))
    }

    /// Checks soon after the start and then every [`CHECK_EVERY_MS`] until `shutdown` turns `true`.
    /// Failures stay silent: being offline is normal, and nobody asked.
    pub async fn check_regularly(self: Arc<Self>, mut shutdown: watch::Receiver<bool>) {
        if self.check_locked {
            return;
        }
        let mut wait = FIRST_CHECK_DELAY;
        while !*shutdown.borrow() {
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = self.settings_changed.notified() => {}
                changed = shutdown.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    continue;
                }
            }
            if self.check_is_due(Utc::now().timestamp_millis(), CHECK_EVERY_MS) {
                let _ = self.check_now().await;
            }
            wait = TICK;
        }
    }

    // --- Installing (desktop app) ----------------------------------------------------------------

    /// The person pressed "Update". Wakes up [`Self::install_requested`].
    pub fn request_install(&self) -> Result<(), InstallRefused> {
        if self.distribution.method() != Method::App {
            return Err(InstallRefused::NotSupported);
        }
        if !self.status().available {
            return Err(InstallRefused::NothingNew);
        }
        let mut inner = self.inner();
        if matches!(
            inner.install,
            InstallState::Downloading { .. } | InstallState::Installing
        ) {
            return Err(InstallRefused::AlreadyRunning);
        }
        inner.install = InstallState::Downloading { progress: None };
        self.install_requested.notify_one();
        Ok(())
    }

    /// Resolves each time an install was requested. For the desktop app.
    pub async fn install_requested(&self) {
        self.install_requested.notified().await;
    }

    /// The desktop app reports which version it is about to install. It asks GitHub itself, so this
    /// can be newer than the last check here.
    pub fn set_latest(&self, version: &str) {
        if let Some(version) = Version::parse(version) {
            self.inner().stored.latest = Some(version.to_string());
        }
    }

    /// The desktop app reports how far it is.
    pub fn set_install_state(&self, state: InstallState) {
        self.inner().install = state;
    }
}

/// The version in the manifest at `url`, or the running one while that has no files for this
/// computer yet.
pub async fn fetch_latest(url: &str) -> anyhow::Result<Version> {
    let body = download(url, MAX_MANIFEST_BYTES).await?;
    let manifest: Manifest = serde_json::from_slice(&body)?;
    let version = Version::parse(&manifest.version)
        .ok_or_else(|| anyhow::anyhow!("'{}' is not a version", manifest.version))?;
    if manifest.is_for(std::env::consts::OS, std::env::consts::ARCH) {
        Ok(version)
    } else {
        Ok(Version::current())
    }
}

/// Everything at `url`, unless it is larger than `max_bytes`.
async fn download(url: &str, max_bytes: usize) -> anyhow::Result<Vec<u8>> {
    let mut response = client()?.get(url).send().await?.error_for_status()?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        anyhow::ensure!(
            body.len() + chunk.len() <= max_bytes,
            "The answer from {url} is too large"
        );
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

pub(crate) fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .user_agent(concat!("bside/", env!("CARGO_PKG_VERSION")))
        .build()
}

#[cfg(test)]
mod tests;
