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
const NOTES_API_URL: &str = "https://api.github.com/repos/002love/bside/releases?per_page=20";
pub const RELEASES_URL: &str = "https://github.com/002love/bside/releases";

/// Set in the Docker image.
const DISTRIBUTION_ENV: &str = "BSIDE_DISTRIBUTION";
/// `app_settings` key holding [`Stored`].
const SETTINGS_KEY: &str = "updates";
/// `app_settings` key holding [`NotesCache`].
const NOTES_CACHE_KEY: &str = "update_notes_cache";
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_NOTES_BYTES: usize = 2 * 1024 * 1024;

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
/// How long the quiet "New in X.Y.Z" line stays after an update if nobody opens or hides it.
const NOTES_NOTICE_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// How long cached release notes stay fresh when the needed version already has notes.
const NOTES_CACHE_TTL_MS: i64 = 6 * 60 * 60 * 1000;
/// Shorter cooldown when the needed version is missing or only has a generated PR list so far.
const NOTES_INCOMPLETE_RETRY_MS: i64 = 2 * 60 * 1000;

/// Where the manifest is. Debug builds can be pointed at another one to try an update out.
pub fn manifest_url() -> String {
    if cfg!(debug_assertions)
        && let Ok(url) = std::env::var("BSIDE_UPDATE_MANIFEST_URL")
    {
        return url;
    }
    MANIFEST_URL.to_string()
}

/// Where release notes come from. Debug builds can override it to test against a local server.
pub fn notes_api_url() -> String {
    if cfg!(debug_assertions)
        && let Ok(url) = std::env::var("BSIDE_UPDATE_NOTES_URL")
    {
        return url;
    }
    NOTES_API_URL.to_string()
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
    /// The version this copy updated from, if known.
    pub updated_from: Option<String>,
    /// When this copy noticed it had updated.
    pub updated_at_ms: Option<i64>,
    /// True if this copy updated within the last 7 days and the notes were not opened or hidden.
    pub has_unseen_notes: bool,
    /// True if `has_unseen_notes` and the update was started by pressing Update in the desktop app.
    pub auto_open_notes: bool,
    /// The newest version whose release notes were opened or hidden.
    pub seen_notes_version: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct UpdateSettingsPatch {
    pub check_enabled: Option<bool>,
    /// Hides the notice about this version. The next one shows up again.
    pub dismissed_version: Option<String>,
    /// Marks the release notes of this version as seen or hidden.
    pub seen_notes_version: Option<String>,
}

/// One published release from GitHub, stripped to what the page renders.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReleaseNote {
    pub version: String,
    pub name: String,
    pub body: String,
    pub published_at: Option<String>,
    pub url: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct UpdateNotesResponse {
    pub releases: Vec<ReleaseNote>,
    pub fetched_at_ms: Option<i64>,
    /// True when asking GitHub failed on this request.
    pub failed: bool,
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
    last_run_version: Option<String>,
    updated_from: Option<String>,
    updated_at_ms: Option<i64>,
    update_pressed: bool,
    updated_by_app: bool,
    seen_notes_version: Option<String>,
}

impl Default for Stored {
    fn default() -> Self {
        Self {
            check_enabled: true,
            dismissed_version: None,
            latest: None,
            checked_at_ms: None,
            last_run_version: None,
            updated_from: None,
            updated_at_ms: None,
            update_pressed: false,
            updated_by_app: false,
            seen_notes_version: None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct NotesCache {
    fetched_at_ms: Option<i64>,
    releases: Vec<ReleaseNote>,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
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
    notes_cache: NotesCache,
    /// Every start looks once, however fresh the stored result is.
    checked_since_start: bool,
    retry_at_ms: i64,
    notes_retry_at_ms: i64,
    install: InstallState,
}

/// Shared by the web API, the regular check and the desktop app.
pub struct UpdateHub {
    db_path: Option<PathBuf>,
    distribution: Distribution,
    check_locked: bool,
    manifest_url: String,
    notes_api_url: String,
    inner: Mutex<Inner>,
    install_requested: Notify,
    settings_changed: Notify,
}

impl UpdateHub {
    /// Remembers its settings and the last result in the database, because the desktop app can get
    /// a new port, and with it an empty browser storage, on any start.
    pub fn load(db_path: PathBuf, distribution: Distribution, check_locked: bool) -> Self {
        match Database::open(&db_path) {
            Ok(db) => Self::load_from_db(&db, db_path, distribution, check_locked),
            Err(_) => Self::with_cache(
                Some(db_path),
                distribution,
                check_locked,
                Stored::default(),
                NotesCache::default(),
            ),
        }
    }

    pub fn load_from_db(
        db: &Database,
        db_path: PathBuf,
        distribution: Distribution,
        check_locked: bool,
    ) -> Self {
        let mut stored = db
            .get_setting_json::<Stored>(SETTINGS_KEY)
            .ok()
            .flatten()
            .unwrap_or_default();
        let notes_cache = db
            .get_setting_json::<NotesCache>(NOTES_CACHE_KEY)
            .ok()
            .flatten()
            .unwrap_or_default();

        if !check_locked
            && reconcile_startup(&mut stored, Version::current(), Utc::now().timestamp_millis())
        {
            let _ = db.set_setting_json(SETTINGS_KEY, &stored);
        }

        Self::with_cache(Some(db_path), distribution, check_locked, stored, notes_cache)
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
        Self::with_cache(db_path, distribution, check_locked, stored, NotesCache::default())
    }

    fn with_cache(
        db_path: Option<PathBuf>,
        distribution: Distribution,
        check_locked: bool,
        stored: Stored,
        notes_cache: NotesCache,
    ) -> Self {
        Self {
            db_path,
            distribution,
            check_locked,
            manifest_url: manifest_url(),
            notes_api_url: notes_api_url(),
            inner: Mutex::new(Inner {
                stored,
                notes_cache,
                checked_since_start: false,
                retry_at_ms: 0,
                notes_retry_at_ms: 0,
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
        self.status_at(Utc::now().timestamp_millis())
    }

    fn status_at(&self, now_ms: i64) -> UpdateStatus {
        let inner = self.inner();
        let current = Version::current();
        let latest = inner.stored.latest.as_deref().and_then(Version::parse);
        let available = !self.check_locked && latest.is_some_and(|latest| latest > current);
        let seen = inner
            .stored
            .seen_notes_version
            .as_deref()
            .and_then(Version::parse);
        let notes_seen = seen.is_some_and(|v| v >= current);
        let recent_update = inner
            .stored
            .updated_at_ms
            .is_some_and(|at| now_ms.saturating_sub(at) < NOTES_NOTICE_TTL_MS);
        let has_unseen_notes = !self.check_locked && recent_update && !notes_seen;
        let auto_open_notes = has_unseen_notes && inner.stored.updated_by_app;
        UpdateStatus {
            current: current.to_string(),
            latest: latest.map(|v| v.to_string()),
            available,
            dismissed: available
                && inner
                    .stored
                    .dismissed_version
                    .as_deref()
                    .and_then(Version::parse)
                    == latest,
            notes_url: latest.map(|v| format!("{RELEASES_URL}/tag/v{v}")),
            checked_at_ms: inner.stored.checked_at_ms,
            check_enabled: inner.stored.check_enabled,
            check_locked: self.check_locked,
            method: self.distribution.method(),
            command: self.distribution.command(),
            install: inner.install.clone(),
            updated_from: inner.stored.updated_from.clone(),
            updated_at_ms: inner.stored.updated_at_ms,
            has_unseen_notes,
            auto_open_notes,
            seen_notes_version: inner.stored.seen_notes_version.clone(),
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
            if let Some(version) = patch.seen_notes_version.as_deref().and_then(Version::parse) {
                let keep = inner
                    .stored
                    .seen_notes_version
                    .as_deref()
                    .and_then(Version::parse)
                    .is_none_or(|prev| version >= prev);
                if keep {
                    inner.stored.seen_notes_version = Some(version.to_string());
                }
                if version >= Version::current() {
                    inner.stored.updated_by_app = false;
                }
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

    async fn save_notes_cache(&self, cache: NotesCache) -> anyhow::Result<()> {
        let Some(db_path) = self.db_path.clone() else {
            return Ok(());
        };
        tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.set_setting_json(NOTES_CACHE_KEY, &cache)
        })
        .await?
    }

    /// Release notes from GitHub, cached in the database.
    ///
    /// When `passive` is true (background check after an update), automatic-check settings and
    /// retry cooldowns are respected. When `passive` is false (the person opened the page), GitHub
    /// is asked whenever the cache is stale or incomplete unless this copy is locked.
    pub async fn notes(&self, passive: bool, force: bool) -> UpdateNotesResponse {
        let now_ms = Utc::now().timestamp_millis();
        let current = Version::current();
        let (cached, check_enabled, latest, retry_at_ms) = {
            let inner = self.inner();
            (
                inner.notes_cache.clone(),
                inner.stored.check_enabled,
                inner.stored.latest.as_deref().and_then(Version::parse),
                inner.notes_retry_at_ms,
            )
        };

        let target = latest.filter(|v| *v > current).unwrap_or(current);
        let has_current = has_handwritten_notes(&cached.releases, current);
        let has_target = has_handwritten_notes(&cached.releases, target);
        let cache_fresh = cached
            .fetched_at_ms
            .is_some_and(|at| now_ms >= at && now_ms - at < NOTES_CACHE_TTL_MS);
        let recently_fetched = cached
            .fetched_at_ms
            .is_some_and(|at| now_ms >= at && now_ms - at < NOTES_INCOMPLETE_RETRY_MS);

        if !force && cache_fresh && has_current && has_target {
            return UpdateNotesResponse {
                releases: cached.releases,
                fetched_at_ms: cached.fetched_at_ms,
                failed: false,
            };
        }

        if self.check_locked {
            return UpdateNotesResponse {
                failed: cached.releases.is_empty(),
                releases: cached.releases,
                fetched_at_ms: cached.fetched_at_ms,
            };
        }

        if passive && (!check_enabled || now_ms < retry_at_ms) {
            return UpdateNotesResponse {
                releases: cached.releases,
                fetched_at_ms: cached.fetched_at_ms,
                failed: false,
            };
        }

        if !force && !cached.releases.is_empty() && recently_fetched {
            return UpdateNotesResponse {
                releases: cached.releases,
                fetched_at_ms: cached.fetched_at_ms,
                failed: false,
            };
        }

        match fetch_notes(&self.notes_api_url).await {
            Ok(releases) => {
                let next_cache = NotesCache {
                    fetched_at_ms: Some(now_ms),
                    releases: releases.clone(),
                };
                {
                    let mut inner = self.inner();
                    inner.notes_cache = next_cache.clone();
                    inner.notes_retry_at_ms = 0;
                }
                if let Err(err) = self.save_notes_cache(next_cache).await {
                    eprintln!("[warn] Could not save release notes cache: {err:#}");
                }
                UpdateNotesResponse {
                    releases,
                    fetched_at_ms: Some(now_ms),
                    failed: false,
                }
            }
            Err(err) => {
                eprintln!("[warn] Could not fetch release notes: {err:#}");
                self.inner().notes_retry_at_ms = now_ms + RETRY_AFTER_FAILURE_MS;
                UpdateNotesResponse {
                    releases: cached.releases,
                    fetched_at_ms: cached.fetched_at_ms,
                    failed: true,
                }
            }
        }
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
        self.prepare_install()?;
        self.install_requested.notify_one();
        Ok(())
    }

    /// Like [`Self::request_install`], persisting `update_pressed` before the installer runs.
    pub async fn begin_install(&self) -> Result<(), InstallRefused> {
        let stored = self.prepare_install()?;
        if let Err(err) = self.save(stored).await {
            eprintln!("[warn] Could not save update state before install: {err:#}");
        }
        self.install_requested.notify_one();
        Ok(())
    }

    fn prepare_install(&self) -> Result<Stored, InstallRefused> {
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
        inner.stored.update_pressed = true;
        Ok(inner.stored.clone())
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
        let clear_pressed = matches!(state, InstallState::Failed { .. });
        let stored = {
            let mut inner = self.inner();
            inner.install = state;
            if clear_pressed && inner.stored.update_pressed {
                inner.stored.update_pressed = false;
                Some(inner.stored.clone())
            } else {
                None
            }
        };
        if let (Some(stored), Some(db_path)) = (stored, self.db_path.clone()) {
            let _ = Database::open(&db_path)
                .and_then(|db| db.set_setting_json(SETTINGS_KEY, &stored));
        }
    }
}

/// Detects whether this start is an update, a downgrade, or a fresh install.
fn reconcile_startup(stored: &mut Stored, current: Version, now_ms: i64) -> bool {
    match stored.last_run_version.as_deref().and_then(Version::parse) {
        Some(prev) if prev < current => {
            stored.updated_from = Some(prev.to_string());
            stored.updated_at_ms = Some(now_ms);
            stored.updated_by_app = stored.update_pressed;
            stored.update_pressed = false;
            stored.last_run_version = Some(current.to_string());
            true
        }
        Some(prev) if prev > current => {
            stored.updated_from = None;
            stored.updated_at_ms = None;
            stored.updated_by_app = false;
            stored.update_pressed = false;
            stored.last_run_version = Some(current.to_string());
            true
        }
        Some(_) => {
            if stored.update_pressed {
                stored.update_pressed = false;
                true
            } else {
                false
            }
        }
        None => {
            let had_earlier_check = stored.checked_at_ms.is_some()
                || stored.latest.is_some()
                || stored.dismissed_version.is_some();
            stored.last_run_version = Some(current.to_string());
            stored.update_pressed = false;
            stored.updated_by_app = false;
            if had_earlier_check {
                stored.updated_from = None;
                stored.updated_at_ms = Some(now_ms);
            } else {
                stored.updated_from = None;
                stored.updated_at_ms = None;
                stored.seen_notes_version = Some(current.to_string());
            }
            true
        }
    }
}

/// Whether `releases` has handwritten notes (not just GitHub's generated PR list) for `version`.
fn has_handwritten_notes(releases: &[ReleaseNote], version: Version) -> bool {
    let target = version.to_string();
    releases
        .iter()
        .find(|r| r.version == target)
        .is_some_and(|r| !is_only_pr_list(&r.body))
}

/// True when the release body is empty or only GitHub's auto-generated `## What's Changed` list.
fn is_only_pr_list(body: &str) -> bool {
    let mut kept = String::new();
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("## what's changed")
            || trimmed.eq_ignore_ascii_case("## what’s changed")
        {
            break;
        }
        if trimmed.starts_with("**Full Changelog**:") {
            continue;
        }
        kept.push_str(trimmed);
    }
    kept.is_empty()
}

/// Published releases from GitHub, newest first, skipping drafts and prereleases.
async fn fetch_notes(url: &str) -> anyhow::Result<Vec<ReleaseNote>> {
    let body = download_with_accept(url, MAX_NOTES_BYTES, Some("application/vnd.github+json")).await?;
    let raw: Vec<GitHubRelease> = serde_json::from_slice(&body)?;
    let mut parsed: Vec<(Version, ReleaseNote)> = Vec::new();
    for item in raw {
        if item.draft || item.prerelease {
            continue;
        }
        let Some(version) = Version::parse(&item.tag_name) else {
            continue;
        };
        if parsed.iter().any(|(v, _)| *v == version) {
            continue;
        }
        let version_str = version.to_string();
        let url = item
            .html_url
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| format!("{RELEASES_URL}/tag/v{version_str}"));
        let name = item
            .name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| format!("bside v{version_str}"));
        parsed.push((
            version,
            ReleaseNote {
                version: version_str,
                name,
                body: item.body.unwrap_or_default(),
                published_at: item.published_at,
                url,
            },
        ));
    }
    parsed.sort_by(|(a, _), (b, _)| b.cmp(a));
    Ok(parsed.into_iter().map(|(_, note)| note).collect())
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
    download_with_accept(url, max_bytes, None).await
}

async fn download_with_accept(
    url: &str,
    max_bytes: usize,
    accept: Option<&str>,
) -> anyhow::Result<Vec<u8>> {
    let mut request = client()?.get(url);
    if let Some(accept) = accept {
        request = request.header(reqwest::header::ACCEPT, accept);
    }
    let mut response = request.send().await?.error_for_status()?;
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
