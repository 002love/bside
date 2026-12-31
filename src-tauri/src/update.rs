//! Lets the app replace itself with a newer release when the person asks for it.
//!
//! Only this code talks to the updater plugin. The page is served by the local web server, so to
//! Tauri it is a foreign site, and it gets no permission to install anything.

use std::sync::Arc;
use std::time::Duration;

use bside::update::{manifest_url, Distribution, InstallState, UpdateHub};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterBuilder, UpdaterExt};
use url::Url;

use crate::{open_window_after_restart, restart, shutdown_server, stop_server, AppState};

#[cfg(target_os = "macos")]
mod macos;

/// How long the page gets to show that the restart is coming.
const RESTART_NOTICE: Duration = Duration::from_secs(1);

/// Whether this copy can replace itself, or the person has to download the new one.
pub fn distribution() -> Distribution {
    // `cargo run` starts the program without a bundle around it.
    if !tauri::is_dev() && can_replace_itself() {
        Distribution::DesktopBundle
    } else {
        Distribution::DesktopArchive
    }
}

/// Whether this program will still be here, under the same path, the next time it is started.
#[cfg(target_os = "macos")]
pub fn keeps_its_place() -> bool {
    can_replace_itself()
}

#[cfg(target_os = "linux")]
pub fn keeps_its_place() -> bool {
    std::env::var_os("APPIMAGE").is_none()
        || tauri::utils::platform::current_exe().is_ok_and(|exe| own_appimage(&exe).is_some())
}

#[cfg(windows)]
pub fn keeps_its_place() -> bool {
    true
}

/// An AppImage unpacks itself first where FUSE is missing.
pub fn is_unpacked_appimage() -> bool {
    std::env::var_os("APPDIR")
        .is_some_and(|dir| dir.to_string_lossy().contains("/appimage_extracted_"))
}

#[cfg(target_os = "macos")]
fn can_replace_itself() -> bool {
    use rustix::{
        fs::{access, Access},
        io::Errno,
    };

    let Ok(bundle) = tauri::utils::platform::current_exe()
        .map_err(Error::from)
        .and_then(|exe| tauri_plugin_updater::extract_path_from_executable(&exe))
    else {
        return false;
    };
    // macOS runs an app that was never moved out of Downloads from a read-only copy.
    let is_copy = bundle.iter().any(|part| part == "AppTranslocation");
    // This is the disk image. A folder that only an administrator may change is fine: the updater
    // asks for the password.
    let is_read_only = bundle
        .parent()
        .is_none_or(|folder| access(folder, Access::WRITE_OK) == Err(Errno::ROFS));
    bundle.extension().is_some_and(|ext| ext == "app") && !is_copy && !is_read_only
}

/// The bundler writes into the program which package it is for, and the updater goes by that. The
/// plain archive holds the same program, so its surroundings have to match as well.
#[cfg(target_os = "linux")]
fn can_replace_itself() -> bool {
    use std::path::Path;
    use tauri::utils::{config::BundleType, platform};

    let Ok(exe) = platform::current_exe() else {
        return false;
    };
    match platform::bundle_type() {
        Some(BundleType::AppImage) => runs_from_own_appimage(&exe),
        Some(BundleType::Deb) => command_output("dpkg-query", &["-L".as_ref(), "bside".as_ref()])
            .is_some_and(|files| files.lines().any(|file| Path::new(file) == exe)),
        // On the image-based Fedora systems `rpm` knows the file but cannot replace it.
        Some(BundleType::Rpm) => {
            command_output("rpm", &["-qf".as_ref(), exe.as_os_str()]).is_some()
                && !Path::new("/run/ostree-booted").exists()
        }
        // The bundler has no mark for this one: it is made from the plain archive.
        _ => crate::arch::is_our_package(&exe),
    }
}

/// The AppImage this program runs from. `APPIMAGE` alone proves nothing: a terminal that is an
/// AppImage hands its own on to every program started in it, and the updater would overwrite that
/// one.
#[cfg(target_os = "linux")]
pub fn own_appimage(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    use std::path::PathBuf;

    let path_in = |name| std::env::var_os(name).map(PathBuf::from);
    let (image, mounted_at) = (path_in("APPIMAGE")?, path_in("APPDIR")?);
    let is_own = mounted_at
        .canonicalize()
        .is_ok_and(|mounted_at| exe.starts_with(mounted_at));
    is_own.then_some(image)
}

#[cfg(target_os = "linux")]
fn runs_from_own_appimage(exe: &std::path::Path) -> bool {
    use rustix::fs::{access, Access};

    own_appimage(exe).is_some_and(|image| {
        image
            .parent()
            .is_some_and(|folder| access(folder, Access::WRITE_OK).is_ok())
    })
}

/// What a command prints, if it exists and succeeds.
#[cfg(target_os = "linux")]
pub fn command_output(program: &str, args: &[&std::ffi::OsStr]) -> Option<String> {
    let output = std::process::Command::new(program)
        .args(args)
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Windows has no plain archive of the desktop app, so the bundler's mark is enough.
#[cfg(windows)]
fn can_replace_itself() -> bool {
    use tauri::utils::{config::BundleType, platform::bundle_type};

    matches!(bundle_type(), Some(BundleType::Nsis | BundleType::Msi))
}

/// Installs the newest release each time someone presses "Update".
pub fn spawn_installer(app: AppHandle, updates: Arc<UpdateHub>) {
    tauri::async_runtime::spawn(async move {
        loop {
            updates.install_requested().await;
            match install(&app, &updates).await {
                Ok(()) => stop_server(&app).await,
                Err(err) => {
                    eprintln!("[error] Could not install the update: {err:?}");
                    updates.set_install_state(InstallState::Failed {
                        error: err.explain(),
                    });
                    if app.state::<AppState>().is_serving() {
                        continue;
                    }
                    // Windows: everything was shut down for an installer that then did not start.
                }
            }
            restart(&app);
        }
    });
}

#[derive(Debug)]
enum Failure {
    Updater(Error),
    #[cfg(target_os = "linux")]
    Arch(crate::arch::Error),
}

impl From<Error> for Failure {
    fn from(err: Error) -> Self {
        Self::Updater(err)
    }
}

impl Failure {
    /// What the person gets to read. The details go to stderr.
    fn explain(&self) -> String {
        match self {
            Self::Updater(err) => explain(err),
            #[cfg(target_os = "linux")]
            Self::Arch(err) => err.to_string(),
        }
    }
}

/// Returns once the new version is on disk. On Windows it does not return at all then: the
/// installer closes the app and starts the new one.
async fn install(app: &AppHandle, updates: &UpdateHub) -> Result<(), Failure> {
    #[cfg(target_os = "linux")]
    let is_arch_package = tauri::utils::platform::bundle_type().is_none()
        && tauri::utils::platform::current_exe().is_ok_and(|exe| crate::arch::is_our_package(&exe));

    let builder = app.updater_builder();
    #[cfg(target_os = "linux")]
    let builder = if is_arch_package {
        builder.target(crate::arch::TARGET)
    } else {
        builder
    };
    let (update, package) = download(app, builder, updates).await?;

    updates.set_install_state(InstallState::Installing);
    tokio::time::sleep(RESTART_NOTICE).await;
    #[cfg(target_os = "linux")]
    if is_arch_package {
        let folder = app.path().cache_dir().map_err(Error::from)?.join("bside");
        return tauri::async_runtime::spawn_blocking(move || {
            crate::arch::install(&package, &folder).map_err(Failure::Arch)
        })
        .await
        .map_err(Error::from)?;
    }
    // Not on the main thread: the updater needs that one free to ask for a password.
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        if macos::install(&package)? {
            return Ok(());
        }
        update.install(package)
    })
    .await
    .map_err(Error::from)?
    .map_err(Failure::from)
}

/// The newest release and its package, which has the right signature.
async fn download(
    app: &AppHandle,
    builder: UpdaterBuilder,
    updates: &UpdateHub,
) -> Result<(Update, Vec<u8>), Error> {
    let app_for_exit = app.clone();
    let update = builder
        .endpoints(vec![Url::parse(&manifest_url())?])?
        // Without these a dead connection would keep the download waiting forever.
        .configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(10))
                .read_timeout(Duration::from_secs(30))
        })
        // Only runs on Windows. This replaces the plugin's own hook, so it has to do that work too.
        .on_before_exit(move || {
            open_window_after_restart(&app_for_exit);
            shutdown_server(&app_for_exit);
            app_for_exit.cleanup_before_exit();
        })
        .build()?
        .check()
        .await?
        // The release was withdrawn after the last check.
        .ok_or(Error::ReleaseNotFound)?;
    updates.set_latest(&update.version);

    let mut progress = Progress::default();
    let on_chunk = |size: usize, total: Option<u64>| {
        if let Some(done) = progress.add(size as u64, total) {
            updates.set_install_state(InstallState::Downloading {
                progress: Some(done),
            });
        }
    };
    let package = update.download(on_chunk, || {}).await?;
    Ok((update, package))
}

/// Follows the download in whole percents. A chunk is only a few kilobytes.
#[derive(Default)]
struct Progress {
    received: u64,
    percent: u64,
}

impl Progress {
    /// How much is done, from 0 to 1, each time another percent is complete.
    fn add(&mut self, size: u64, total: Option<u64>) -> Option<f64> {
        self.received += size;
        let total = total.filter(|total| *total > 0)?;
        let percent = (self.received * 100 / total).min(100);
        if percent <= self.percent {
            return None;
        }
        self.percent = percent;
        Some(percent as f64 / 100.0)
    }
}

fn explain(err: &Error) -> String {
    let message = match err {
        Error::ReleaseNotFound
        | Error::Reqwest(_)
        | Error::Network(_)
        | Error::TargetNotFound(_)
        | Error::TargetsNotFound(_) => "The new version could not be downloaded.",
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => {
            "The download is damaged or not from bside, so it was not installed."
        }
        Error::AuthenticationFailed | Error::PackageInstallFailed | Error::DebInstallFailed => {
            "The package was not installed."
        }
        Error::Io(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
            "bside was not allowed to replace itself."
        }
        Error::PreviousAppNotRestored(path) => {
            return format!(
                "The new version could not be installed. The app is now at {}.",
                path.display()
            );
        }
        _ => "The new version could not be installed.",
    };
    message.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_each_percent_once() {
        let mut progress = Progress::default();
        let reported: Vec<f64> = (0..1000)
            .filter_map(|_| progress.add(7, Some(7000)))
            .collect();
        assert_eq!(reported.len(), 100);
        assert_eq!(reported.first(), Some(&0.01));
        assert_eq!(reported.last(), Some(&1.0));
    }

    #[test]
    fn says_nothing_while_the_size_is_unknown() {
        let mut progress = Progress::default();
        assert_eq!(progress.add(500, None), None);
        assert_eq!(progress.add(500, Some(0)), None);
    }

    #[test]
    fn never_goes_past_the_end() {
        let mut progress = Progress::default();
        assert_eq!(progress.add(300, Some(200)), Some(1.0));
        assert_eq!(progress.add(300, Some(200)), None);
    }

    #[test]
    fn tells_a_bad_signature_from_a_bad_connection() {
        let damaged = explain(&Error::MissingSignedVersion);
        let offline = explain(&Error::Network("503".to_string()));
        assert!(damaged.contains("not installed"));
        assert!(offline.contains("not be downloaded"));
    }
}
