//! Direct, bounded downloads and immutable build management for Spotify Soloist.
//!
//! Builds are stored under `<builds_dir>/<sha256>/soloist[.exe]` with small JSON
//! pointers (`current.json`, `pending.json`, `previous.json`) and a crash/trial
//! record (`trial.json`) so bad builds automatically roll back to the previous
//! working build.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const CDN: &str = "soloist-builds.spotifycdn.com";
const ARCHIVE_LIMIT: usize = 80 * 1024 * 1024;
const EXPANDED_LIMIT: u64 = 160 * 1024 * 1024;
pub const DAY: u64 = 86_400;
pub const BUILD_LIFETIME_DAYS: u64 = 90;

/// How long an unproven build has to play or keep running before it counts as working.
pub const TRIAL: Duration = Duration::from_secs(5 * 60);
/// Early crashes in a row that mark an unproven build as bad on this machine.
pub const CRASH_LIMIT: u32 = 2;
/// Early crashes in a row that mark a previously proven build as bad.
pub const PROVEN_CRASH_LIMIT: u32 = 3;
/// Maximum bad builds remembered in `trial.json`.
const BAD_LIMIT: usize = 8;

/// Official Soloist archive filename for `(os, arch)`, or `None` if Spotify
/// does not publish Soloist for this platform.
pub fn artifact(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("linux", "x86_64") => Some("soloist_release_x86_64.tar.gz"),
        ("linux", "aarch64") => Some("soloist_release_arm64.tar.gz"),
        ("linux", "arm") => Some("soloist_release_arm32.tar.gz"),
        ("macos", "aarch64") => Some("soloist_release_osx_arm64.tar.gz"),
        ("windows", "x86_64") => Some("soloist_release_windows_x86_64.zip"),
        _ => None,
    }
}

pub fn supported() -> bool {
    artifact(std::env::consts::OS, std::env::consts::ARCH).is_some()
}

pub fn platform_label() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "Apple Silicon Mac",
        ("macos", "x86_64") => "Intel Mac",
        ("windows", "x86_64") => "Windows (x64)",
        ("windows", "aarch64") => "Windows (ARM)",
        ("linux", "x86_64") => "Linux (x64)",
        ("linux", "aarch64") => "Linux (ARM64)",
        ("linux", "arm") => "Linux (ARM32)",
        _ => std::env::consts::OS,
    }
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn executable() -> &'static str {
    if cfg!(windows) {
        "soloist.exe"
    } else {
        "soloist"
    }
}

pub fn private_dir(path: &Path) -> Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub fn write_private_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        private_dir(parent)?;
    }
    let tmp = path.with_extension(format!("tmp-{:016x}", rand::random::<u64>()));
    {
        use std::io::Write;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Build {
    pub version: String,
    pub built: u64,
    pub checked: u64,
    pub digest: String,
}

impl Build {
    pub fn path(&self, root: &Path) -> PathBuf {
        root.join(&self.digest).join(executable())
    }

    pub fn expires_at(&self) -> u64 {
        self.built.saturating_add(BUILD_LIFETIME_DAYS * DAY)
    }

    pub fn days_remaining(&self, at: u64) -> i64 {
        let diff = self.expires_at() as i64 - at as i64;
        if diff <= 0 {
            0
        } else {
            (diff + DAY as i64 - 1) / DAY as i64
        }
    }

    pub fn usable(&self, at: u64) -> bool {
        self.built <= at.saturating_add(DAY)
            && at < self.expires_at()
            && self.digest.len() == 64
            && self.digest.bytes().all(|b| b.is_ascii_hexdigit())
    }

    /// Weekly normally; daily in the build's final 30 days or while waiting for
    /// Spotify to replace a newer build that kept crashing here.
    pub fn due(&self, at: u64, waiting: bool) -> bool {
        let daily = waiting || at.saturating_sub(self.built) >= 60 * DAY;
        at.saturating_sub(self.checked) >= if daily { DAY } else { 7 * DAY }
    }

    pub fn label(&self) -> String {
        format!(
            "{} ({})",
            self.version,
            self.digest.get(..12).unwrap_or(&self.digest)
        )
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct Trial {
    #[serde(default)]
    pub proven: Option<String>,
    #[serde(default)]
    pub crashed: Option<String>,
    #[serde(default)]
    pub crashes: u32,
    #[serde(default)]
    pub bad: Vec<Bad>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Bad {
    pub digest: String,
    pub version: String,
    pub built: u64,
}

impl Trial {
    pub fn on_trial(&self, digest: &str) -> bool {
        self.proven.as_deref() != Some(digest)
    }

    pub fn is_bad(&self, digest: &str) -> bool {
        self.bad.iter().any(|bad| bad.digest == digest)
    }

    pub fn waiting(&self, build: &Build) -> bool {
        self.bad.iter().any(|bad| bad.built > build.built)
    }

    pub fn proved(&mut self, build: &Build) -> bool {
        if self.crashed.as_deref() == Some(build.digest.as_str()) {
            self.crashed = None;
            self.crashes = 0;
        }
        let ended = self.on_trial(&build.digest);
        self.proven = Some(build.digest.clone());
        ended
    }

    pub fn limit(&self, digest: &str) -> u32 {
        if self.on_trial(digest) {
            CRASH_LIMIT
        } else {
            PROVEN_CRASH_LIMIT
        }
    }

    pub fn crashed(&mut self, build: &Build) -> bool {
        if self.crashed.as_deref() == Some(build.digest.as_str()) {
            self.crashes += 1;
        } else {
            self.crashed = Some(build.digest.clone());
            self.crashes = 1;
        }
        if self.crashes < self.limit(&build.digest) {
            return false;
        }
        self.crashed = None;
        self.crashes = 0;
        if !self.is_bad(&build.digest) {
            self.bad.push(Bad {
                digest: build.digest.clone(),
                version: build.version.clone(),
                built: build.built,
            });
            let extra = self.bad.len().saturating_sub(BAD_LIMIT);
            self.bad.drain(..extra);
        }
        true
    }
}

pub async fn load_trial(root: &Path) -> Trial {
    tokio::fs::read(root.join("trial.json"))
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub async fn save_trial(root: &Path, trial: &Trial) -> Result<()> {
    let path = root.join("trial.json");
    let bytes = serde_json::to_vec(trial)?;
    tokio::task::spawn_blocking(move || write_private_atomic(&path, &bytes)).await??;
    Ok(())
}

/// Forgets which builds crashed.
pub async fn forget_trial(root: &Path) {
    let _ = tokio::fs::remove_file(root.join("trial.json")).await;
}

pub async fn saved(root: &Path, name: &str) -> Option<Build> {
    let build: Build =
        serde_json::from_slice(&tokio::fs::read(root.join(name)).await.ok()?).ok()?;
    if !build.usable(now()) {
        return None;
    }
    let bytes = tokio::fs::read(build.path(root)).await.ok()?;
    (format!("{:x}", Sha256::digest(&bytes)) == build.digest).then_some(build)
}

pub async fn remember(root: &Path, name: &str, build: &Build) -> Result<()> {
    let path = root.join(name);
    let bytes = serde_json::to_vec(build)?;
    tokio::task::spawn_blocking(move || write_private_atomic(&path, &bytes)).await??;
    Ok(())
}

async fn pointer(root: &Path, name: &str) -> Option<Build> {
    serde_json::from_slice(&tokio::fs::read(root.join(name)).await.ok()?).ok()
}

pub async fn adopt(root: &Path, build: &Build) -> Result<()> {
    if let Some(current) = pointer(root, "current.json").await
        && current.digest != build.digest
    {
        if load_trial(root).await.is_bad(&current.digest) {
            let _ = tokio::fs::remove_file(root.join("previous.json")).await;
        } else {
            log::info!(
                "Soloist {} replaces {}, kept for automatic rollback",
                build.label(),
                current.label()
            );
            remember(root, "previous.json", &current).await?;
        }
    }
    remember(root, "current.json", build).await?;
    let _ = tokio::fs::remove_file(root.join("pending.json")).await;
    Ok(())
}

pub async fn kept(root: &Path, running: &Build) -> Vec<String> {
    let trial = load_trial(root).await;
    let mut keep = vec![running.digest.clone()];
    for name in ["current.json", "pending.json", "previous.json"] {
        if let Some(build) = pointer(root, name).await
            && !trial.is_bad(&build.digest)
            && !keep.contains(&build.digest)
        {
            keep.push(build.digest);
        }
    }
    keep
}

pub async fn collect(root: &Path, keep: &[String]) -> Result<()> {
    let Ok(mut entries) = tokio::fs::read_dir(root).await else {
        return Ok(());
    };
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name().to_string_lossy().into_owned();
        let old_build = name.len() == 64
            && name.bytes().all(|b| b.is_ascii_hexdigit())
            && !keep.contains(&name);
        let old_stage = name.starts_with("staging-")
            && entry
                .metadata()
                .await
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > Duration::from_secs(DAY));
        if (old_build || old_stage) && entry.file_type().await?.is_dir() {
            let _ = tokio::fs::remove_dir_all(entry.path()).await;
        }
    }
    Ok(())
}

/// Parses `soloist 2.1.1.15 build 1798200080 (20261225) ...` into `(version, built_unix_secs)`.
pub fn parse_version(text: &str, at: u64) -> Result<(String, u64)> {
    let words: Vec<_> = text.split_whitespace().collect();
    ensure!(
        words.first() == Some(&"soloist"),
        "Unexpected Soloist version response"
    );
    let version = words.get(1).context("Missing Soloist version")?.to_string();
    let index = words
        .iter()
        .position(|word| *word == "build")
        .context("Missing Soloist build date")?;
    let built: u64 = words
        .get(index + 1)
        .context("Missing Soloist build date")?
        .parse()?;
    ensure!(
        built <= at.saturating_add(DAY) && at < built.saturating_add(BUILD_LIFETIME_DAYS * DAY),
        "Spotify's downloaded Soloist build has expired. Check this computer's clock and try again later."
    );
    Ok((version, built))
}

fn accepted(path: &Path, exe: &str) -> Result<Option<String>> {
    ensure!(
        path.components()
            .all(|p| matches!(p, Component::Normal(_) | Component::CurDir)),
        "Unsafe path in Soloist archive"
    );
    if let Some(raw) = path.to_str() {
        ensure!(!raw.contains('\\'), "Unsafe path in Soloist archive");
    }
    let Some(name) = path.file_name().and_then(|p| p.to_str()) else {
        // Standard archive root directory entries like `.` or `./` have no file_name.
        return Ok(None);
    };
    ensure!(!name.contains('\\'), "Unsafe path in Soloist archive");
    Ok([exe, "THIRD_PARTY_LICENSES.txt", "CHANGELOG.md"]
        .contains(&name)
        .then(|| name.to_string()))
}

#[cfg(any(windows, test))]
fn extract_zip(bytes: &[u8], destination: &Path, exe: &str) -> Result<()> {
    private_dir(destination)?;
    let mut seen = HashSet::new();
    let mut total = 0u64;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))?;
    ensure!(archive.len() <= 64, "Too many Soloist archive entries");
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        ensure!(!entry.is_symlink(), "Link in Soloist archive");
        let name = accepted(Path::new(entry.name()), exe)?;
        if entry.is_file()
            && let Some(name) = name
        {
            let size = entry.size();
            total = total.checked_add(size).context("Archive too large")?;
            ensure!(
                total <= EXPANDED_LIMIT && seen.insert(name.clone()),
                "Invalid Soloist archive size or duplicate entry"
            );
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(destination.join(&name))?;
            let written = std::io::copy(&mut (&mut entry).take(size + 1), &mut file)?;
            ensure!(written == size, "Truncated Soloist archive");
            file.sync_all()?;
        }
    }
    ensure!(
        seen.contains(exe),
        "Soloist executable missing from archive"
    );
    Ok(())
}

#[cfg(not(windows))]
fn extract_tar_gz(bytes: &[u8], destination: &Path, exe: &str) -> Result<()> {
    private_dir(destination)?;
    let mut seen = HashSet::new();
    let mut total = 0u64;
    let decoded = flate2::read::GzDecoder::new(bytes).take(EXPANDED_LIMIT + 1);
    let mut archive = tar::Archive::new(decoded);
    for (i, entry) in archive.entries()?.enumerate() {
        ensure!(i < 64, "Too many Soloist archive entries");
        let mut entry = entry?;
        let kind = entry.header().entry_type();
        ensure!(
            kind.is_file() || kind.is_dir(),
            "Link or special file in Soloist archive"
        );
        let name = accepted(&entry.path()?, exe)?;
        if kind.is_file()
            && let Some(name) = name
        {
            let size = entry.size();
            total = total.checked_add(size).context("Archive too large")?;
            ensure!(
                total <= EXPANDED_LIMIT && seen.insert(name.clone()),
                "Invalid Soloist archive size or duplicate entry"
            );
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(destination.join(&name))?;
            let written = std::io::copy(&mut (&mut entry).take(size + 1), &mut file)?;
            ensure!(written == size, "Truncated Soloist archive");
            file.sync_all()?;
        }
    }
    ensure!(
        seen.contains(exe),
        "Soloist executable missing from archive"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            destination.join(exe),
            std::fs::Permissions::from_mode(0o700),
        )?;
    }
    Ok(())
}

fn extract_platform(bytes: &[u8], destination: &Path, exe: &str) -> Result<()> {
    #[cfg(windows)]
    {
        extract_zip(bytes, destination, exe)
    }
    #[cfg(not(windows))]
    {
        extract_tar_gz(bytes, destination, exe)
    }
}

/// Downloads Spotify's Soloist archive directly from Spotify's CDN, verifies it runs
/// and is unexpired, and installs it under `<root>/<sha256>/`.
pub async fn download(
    root: &Path,
    http: &reqwest::Client,
    progress: &(dyn Fn(u64, u64) + Send + Sync),
) -> Result<Build> {
    let artifact = artifact(std::env::consts::OS, std::env::consts::ARCH)
        .context("Spotify does not publish Soloist for this platform")?;
    let mut response = http
        .get(format!("https://{CDN}/{artifact}"))
        .timeout(Duration::from_secs(180))
        .send()
        .await?
        .error_for_status()?;
    ensure!(
        response.url().scheme() == "https" && response.url().host_str() == Some(CDN),
        "Soloist download left Spotify's download server"
    );
    let total = response.content_length().unwrap_or(0);
    ensure!(
        total <= ARCHIVE_LIMIT as u64,
        "Soloist download is too large"
    );
    let mut bytes = Vec::new();
    let mut reported = std::time::Instant::now();
    progress(0, total);
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len().saturating_add(chunk.len()) <= ARCHIVE_LIMIT,
            "Soloist download is too large"
        );
        bytes.extend_from_slice(&chunk);
        if reported.elapsed() >= Duration::from_millis(120) {
            progress(bytes.len() as u64, total);
            reported = std::time::Instant::now();
        }
    }
    progress(bytes.len() as u64, total.max(bytes.len() as u64));

    private_dir(root)?;
    let stage = root.join(format!("staging-{:016x}", rand::random::<u64>()));
    let extracting = stage.clone();
    let result = tokio::task::spawn_blocking(move || {
        extract_platform(&bytes, &extracting, executable())
    })
    .await?;
    if let Err(error) = result {
        let _ = patiently(|| tokio::fs::remove_dir_all(&stage)).await;
        return Err(error);
    }

    let result = async {
        let mut command = tokio::process::Command::new(stage.join(executable()));
        command.arg("--version").kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let output = tokio::time::timeout(Duration::from_secs(10), command.output()).await??;
        ensure!(
            output.status.success(),
            "Downloaded Soloist could not run on this computer"
        );
        let (version, built) = parse_version(std::str::from_utf8(&output.stdout)?, now())?;
        let digest = format!(
            "{:x}",
            Sha256::digest(tokio::fs::read(stage.join(executable())).await?)
        );
        let build = Build {
            version,
            built,
            checked: now(),
            digest,
        };
        put_in_place(&stage, &build, root).await?;
        Ok(build)
    }
    .await;
    let _ = patiently(|| tokio::fs::remove_dir_all(&stage)).await;
    result
}

/// Moves a build to where it belongs, also if a damaged copy of it is there.
async fn put_in_place(stage: &Path, build: &Build, root: &Path) -> Result<()> {
    let destination = root.join(&build.digest);
    if destination.exists() {
        if saved_build_matches(build, root).await {
            return Ok(());
        }
        patiently(|| tokio::fs::remove_dir_all(&destination))
            .await
            .context("A damaged copy of the player is in the way and cannot be removed.")?;
    }
    patiently(|| tokio::fs::rename(stage, &destination)).await?;
    Ok(())
}

const BUSY_WAITS: [Duration; 6] = [
    Duration::from_millis(50),
    Duration::from_millis(100),
    Duration::from_millis(200),
    Duration::from_millis(400),
    Duration::from_millis(800),
    Duration::from_millis(1200),
];

async fn patiently<T, F, Fut>(mut attempt: F) -> std::io::Result<T>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = std::io::Result<T>>,
{
    let mut waits = BUSY_WAITS.iter();
    loop {
        match attempt().await {
            Err(error) if cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33)) => {
                match waits.next() {
                    Some(wait) => tokio::time::sleep(*wait).await,
                    None => return Err(error),
                }
            }
            result => return result,
        }
    }
}

async fn saved_build_matches(build: &Build, root: &Path) -> bool {
    tokio::fs::read(build.path(root))
        .await
        .is_ok_and(|bytes| format!("{:x}", Sha256::digest(bytes)) == build.digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_matrix_and_version_expiry() {
        assert!(artifact("macos", "aarch64").is_some());
        assert!(artifact("macos", "x86_64").is_none());
        assert!(artifact("windows", "x86_64").unwrap().ends_with(".zip"));
        assert!(artifact("windows", "aarch64").is_none());
        for arch in ["x86_64", "aarch64", "arm"] {
            assert!(artifact("linux", arch).is_some());
        }
        let at = 1_800_000_000;
        let (ver, built) = parse_version(
            &format!(
                "soloist 2.1.1.15 build {} (20261225) (gf827bc67b2) (macos/aarch64)",
                at - 10 * DAY
            ),
            at,
        )
        .unwrap();
        assert_eq!(ver, "2.1.1.15");
        assert_eq!(built, at - 10 * DAY);
        assert!(parse_version(&format!("soloist 2.1 build {}", at - 90 * DAY), at).is_err());
        assert!(parse_version(&format!("soloist 2.1 build {}", at + 2 * DAY), at).is_err());
    }

    #[test]
    fn rejects_traversal_and_unsafe_paths() {
        for path in ["../soloist", "/soloist", "C:\\soloist", "a/../../soloist"] {
            assert!(accepted(Path::new(path), "soloist").is_err());
        }
        assert_eq!(
            accepted(Path::new("./soloist"), "soloist")
                .unwrap()
                .as_deref(),
            Some("soloist")
        );
        assert_eq!(accepted(Path::new("./"), "soloist").unwrap(), None);
        assert_eq!(accepted(Path::new("."), "soloist").unwrap(), None);
        assert_eq!(accepted(Path::new("README.md"), "soloist").unwrap(), None);
    }

    #[test]
    fn trial_tracks_early_crashes_and_marks_bad_builds() {
        let mut trial = Trial::default();
        let build = Build {
            version: "2.1.1".into(),
            built: 1_798_000_000,
            checked: 1_798_000_000,
            digest: "a".repeat(64),
        };
        assert!(trial.on_trial(&build.digest));
        assert!(!trial.crashed(&build));
        assert!(trial.crashed(&build));
        assert!(trial.is_bad(&build.digest));

        let build2 = Build {
            digest: "b".repeat(64),
            ..build
        };
        assert!(trial.proved(&build2));
        assert!(!trial.on_trial(&build2.digest));
        assert!(!trial.crashed(&build2));
        assert!(!trial.crashed(&build2));
        assert!(trial.crashed(&build2));
        assert!(trial.is_bad(&build2.digest));
    }

    #[tokio::test]
    async fn a_damaged_build_is_replaced() {
        let root = std::env::temp_dir().join(format!("bside-builds-{}", rand::random::<u64>()));
        let build = Build {
            version: "1".into(),
            built: 1,
            checked: 1,
            digest: format!("{:x}", Sha256::digest(b"player")),
        };
        for before in [None, Some("damaged"), Some("player")] {
            let _ = std::fs::remove_dir_all(&root);
            let stage = root.join("staging-1");
            std::fs::create_dir_all(&stage).unwrap();
            std::fs::write(stage.join(executable()), "player").unwrap();
            if let Some(text) = before {
                std::fs::create_dir_all(root.join(&build.digest)).unwrap();
                std::fs::write(build.path(&root), text).unwrap();
            }
            put_in_place(&stage, &build, &root).await.unwrap();
            assert!(saved_build_matches(&build, &root).await, "{before:?}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn zip_extraction_accepts_valid_archive() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("bside-soloist-zip-{}", rand::random::<u64>()));
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut archive = zip::ZipWriter::new(&mut cursor);
            archive
                .start_file(
                    "soloist.exe",
                    zip::write::SimpleFileOptions::default()
                        .compression_method(zip::CompressionMethod::Stored),
                )
                .unwrap();
            archive.write_all(b"fake-exe").unwrap();
            archive.finish().unwrap();
        }
        extract_zip(&cursor.into_inner(), &dir, "soloist.exe").unwrap();
        assert_eq!(std::fs::read(dir.join("soloist.exe")).unwrap(), b"fake-exe");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
