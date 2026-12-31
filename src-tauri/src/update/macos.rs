//! Dock bookmarks include the file ID of the .app directory. Replacing that directory
//! makes the updated app appear in Recents even when the same path is already pinned.

use std::{io, os::unix::fs::MetadataExt, path::Path};

use flate2::read::GzDecoder;
use rustix::fs::{renameat_with, RenameFlags, CWD};
use rustix::io::Errno;
use tauri_plugin_updater::Error;

/// The updater has verified the signature and version in Update::download.
/// Leave privileged installs and volumes without atomic exchange to the plugin.
pub(super) fn install(package: &[u8]) -> Result<bool, Error> {
    let exe = tauri::utils::platform::current_exe()?;
    let bundle = tauri_plugin_updater::extract_path_from_executable(&exe)?;
    Ok(replace_contents(&bundle, package)?)
}

fn replace_contents(bundle: &Path, package: &[u8]) -> io::Result<bool> {
    // The exchange must stay on one volume, including for apps on external drives.
    let temp = std::env::temp_dir();
    let staging = if temp.metadata()?.dev() == bundle.metadata()?.dev() {
        tempfile::tempdir_in(temp)?
    } else {
        tempfile::tempdir_in(bundle.parent().ok_or(io::ErrorKind::InvalidInput)?)?
    };
    tar::Archive::new(GzDecoder::new(package)).unpack(staging.path())?;
    let new = staging.path().join("bside.app/Contents");
    if !new.join("Info.plist").is_file() || !new.join("MacOS/bside-desktop").is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Incomplete bside.app",
        ));
    }

    // The old Contents goes into staging and is removed when the temp dir drops.
    match renameat_with(
        CWD,
        new,
        CWD,
        bundle.join("Contents"),
        RenameFlags::EXCHANGE,
    ) {
        Ok(()) => Ok(true),
        Err(
            Errno::ACCESS
            | Errno::PERM
            | Errno::NOTSUP
            | Errno::OPNOTSUPP
            | Errno::NOSYS
            | Errno::INVAL,
        ) => Ok(false),
        Err(err) => Err(err.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn keeps_the_pinned_directory_and_replaces_all_contents() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let app = dir.path().join("Renamed.app");
        fs::create_dir_all(app.join("Contents"))?;
        fs::write(app.join("Contents/obsolete"), b"old")?;
        let id = app.metadata()?.ino();

        let source = dir.path().join("bside.app");
        fs::create_dir_all(source.join("Contents/MacOS"))?;
        fs::write(source.join("Contents/Info.plist"), b"info")?;
        let package = || -> io::Result<Vec<u8>> {
            let gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
            let mut archive = tar::Builder::new(gzip);
            archive.append_dir_all("bside.app", &source)?;
            archive.into_inner()?.finish()
        };

        assert!(replace_contents(&app, &package()?).is_err());
        assert_eq!(fs::read(app.join("Contents/obsolete"))?, b"old");

        fs::write(source.join("Contents/MacOS/bside-desktop"), b"new")?;
        assert!(replace_contents(&app, &package()?)?);
        assert_eq!(app.metadata()?.ino(), id);
        assert!(!app.join("Contents/obsolete").exists());
        assert_eq!(fs::read(app.join("Contents/MacOS/bside-desktop"))?, b"new");
        Ok(())
    }
}
