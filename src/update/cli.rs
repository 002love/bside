//! `bside update`: replaces the running program with the newest release.
//!
//! The new program is written next to the old one and renamed over it. Writing into the old file
//! would change it under a bside that is still running, and macOS then kills every later start.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};

use super::{Distribution, RELEASES_URL, Version, download, fetch_latest, manifest_url};

/// The program inside a release archive.
const PROGRAM_NAME: &str = if cfg!(windows) { "bside.exe" } else { "bside" };
const MAX_CHECKSUMS_BYTES: usize = 64 * 1024;
/// Several times what a release needs, so that only a wrong file is refused.
const MAX_ARCHIVE_BYTES: usize = 100 * 1024 * 1024;
const MAX_PROGRAM_BYTES: u64 = 300 * 1024 * 1024;

/// Where the files of a release are. Debug builds can be pointed at another place, like
/// [`manifest_url`].
fn download_url(version: Version) -> String {
    if cfg!(debug_assertions)
        && let Ok(base) = std::env::var("BSIDE_UPDATE_DOWNLOAD_URL")
    {
        return format!("{base}/v{version}");
    }
    format!("{RELEASES_URL}/download/v{version}")
}

pub async fn run(check_only: bool) -> Result<()> {
    let program = program_path()?;
    #[cfg(windows)]
    if !check_only {
        // Left by the last update, which could not delete the program it was running from.
        let _ = fs::remove_file(moved_aside(&program));
    }

    let current = Version::current();
    let latest = fetch_latest(&manifest_url())
        .await
        .context("Could not ask GitHub for the newest version")?;
    if latest <= current {
        println!("bside {current} is up to date.");
        return Ok(());
    }

    println!("bside {latest} is out, you have {current}.");
    println!("What is new: {RELEASES_URL}/tag/v{latest}");
    let distribution = Distribution::detect();
    if check_only {
        if let Some(command) = distribution.command() {
            println!("To update, run: {command}");
        }
        return Ok(());
    }

    let asset = replaceable_with(distribution, &program, latest)?;
    println!("Downloading...");
    install(&program, latest, &asset)
        .await
        .context("bside was not updated")?;
    println!("Updated bside to {latest}.");

    match crate::service::restart_if_running() {
        Ok(true) => println!("Restarted the background service."),
        Ok(false) => {}
        Err(err) => eprintln!(
            "The background service still runs the old version, because it could not be restarted: {err:#}\nTry: bside service restart"
        ),
    }
    println!(
        "If a bside dashboard is open in another terminal, restart it to use the new version."
    );
    Ok(())
}

/// The file behind any symlinks, because that is the one to replace.
fn program_path() -> Result<PathBuf> {
    let path = std::env::current_exe()
        .and_then(fs::canonicalize)
        .context("Could not find out where the bside program is")?;
    // Windows puts `\\?\` in front of the drive, which is correct but reads badly.
    if cfg!(windows)
        && let Some(plain) = path.to_str().and_then(|path| path.strip_prefix(r"\\?\"))
        && !plain.starts_with("UNC\\")
    {
        return Ok(plain.into());
    }
    Ok(path)
}

/// The release file that can take the place of `program`, or the reason why none can.
fn replaceable_with(
    distribution: Distribution,
    program: &Path,
    version: Version,
) -> Result<String> {
    if distribution == Distribution::Docker {
        bail!(
            "This bside runs in Docker, so update the image instead: {}",
            distribution.command().unwrap_or_default()
        );
    }
    if built_from_source(program) {
        bail!(
            "{} was built from source. Get the new source and build it again.",
            program.display()
        );
    }
    let (os, arch) = (std::env::consts::OS, std::env::consts::ARCH);
    let asset = asset_name(version, os, arch).with_context(|| {
        format!(
            "There is no ready-made bside for {os} on {arch}. Build the new version from source."
        )
    })?;
    if let Err(err) = NewProgram::create(program) {
        let retry = if cfg!(windows) {
            "run `bside update` as administrator"
        } else {
            "try `sudo bside update`, then `bside service restart`"
        };
        bail!(
            "bside cannot replace {}: {err}.\nIf a package manager installed it, update it there. Otherwise {retry}.",
            program.display()
        );
    }
    Ok(asset)
}

/// `target/debug/bside`, or `target/<platform>/release/bside` after a cross build.
fn built_from_source(program: &Path) -> bool {
    let mut parents = program.ancestors().skip(1).filter_map(Path::file_name);
    parents
        .next()
        .is_some_and(|name| name == "debug" || name == "release")
        && parents.take(2).any(|name| name == "target")
}

/// Named as in `.github/workflows/release.yml`.
fn asset_name(version: Version, os: &str, arch: &str) -> Option<String> {
    let platform = match (os, arch) {
        ("linux" | "macos", "x86_64" | "aarch64") => format!("{arch}-{os}.tar.gz"),
        ("windows", "x86_64") => "x86_64-windows.zip".to_string(),
        _ => return None,
    };
    Some(format!("bside-v{version}-{platform}"))
}

async fn install(program: &Path, version: Version, asset: &str) -> Result<()> {
    let base = download_url(version);
    let checksums = download(&format!("{base}/SHA256SUMS.txt"), MAX_CHECKSUMS_BYTES)
        .await
        .context("Could not download the checksums")?;
    let archive = download(&format!("{base}/{asset}"), MAX_ARCHIVE_BYTES)
        .await
        .with_context(|| format!("Could not download {asset}"))?;
    verify_checksum(&archive, asset, &String::from_utf8_lossy(&checksums))?;

    // Ctrl-C must not end bside between here and the end, or the new file would stay behind.
    tokio::spawn(tokio::signal::ctrl_c());
    replace(program, &archive, version)
}

/// `checksums` has one `<sha256>  <file>` line per file of the release.
fn verify_checksum(archive: &[u8], asset: &str, checksums: &str) -> Result<()> {
    let expected = checksums
        .lines()
        .filter_map(|line| line.trim().split_once(char::is_whitespace))
        .find(|(_, file)| file.trim_start().trim_start_matches('*') == asset)
        .map(|(sum, _)| sum)
        .with_context(|| format!("There is no checksum for {asset}"))?;
    let actual = format!("{:x}", Sha256::digest(archive));
    ensure!(
        actual.eq_ignore_ascii_case(expected),
        "The checksum of {asset} is wrong: expected {expected}, got {actual}"
    );
    Ok(())
}

/// Puts the program from `archive` in the place of `program`.
fn replace(program: &Path, archive: &[u8], version: Version) -> Result<()> {
    let (new, mut file) = NewProgram::create(program)
        .with_context(|| format!("Could not write next to {}", program.display()))?;
    #[cfg(not(windows))]
    unpack_tar_gz(archive, PROGRAM_NAME, &mut file)?;
    #[cfg(windows)]
    unpack_zip(archive, PROGRAM_NAME, &mut file)?;
    file.sync_all()?;
    drop(file);
    fs::set_permissions(&new.path, fs::metadata(program)?.permissions())?;
    check_runs(&new.path, version)?;

    #[cfg(not(windows))]
    fs::rename(&new.path, program)
        .with_context(|| format!("Could not replace {}", program.display()))?;
    #[cfg(windows)]
    move_aside_and_replace(&new.path, program)?;
    Ok(())
}

/// The new program while it waits next to the old one. The file goes away with this value, unless
/// it has been renamed by then.
struct NewProgram {
    path: PathBuf,
}

impl NewProgram {
    fn create(program: &Path) -> io::Result<(Self, File)> {
        let path = program.with_file_name(format!(
            ".bside-update-{}{}",
            std::process::id(),
            std::env::consts::EXE_SUFFIX
        ));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        Ok((Self { path }, file))
    }
}

impl Drop for NewProgram {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[cfg(not(windows))]
fn unpack_tar_gz(archive: &[u8], name: &str, out: &mut impl Write) -> Result<()> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(archive));
    for entry in archive.entries()? {
        let entry = entry?;
        if entry.header().entry_type().is_file() && *entry.path()? == *Path::new(name) {
            return copy_program(entry, out);
        }
    }
    bail!("There is no {name} in the download")
}

#[cfg(any(windows, test))]
fn unpack_zip(archive: &[u8], name: &str, out: &mut impl Write) -> Result<()> {
    let mut archive = zip::ZipArchive::new(io::Cursor::new(archive))?;
    let entry = archive
        .by_name(name)
        .with_context(|| format!("There is no {name} in the download"))?;
    copy_program(entry, out)
}

fn copy_program(entry: impl Read, out: &mut impl Write) -> Result<()> {
    let copied = io::copy(&mut entry.take(MAX_PROGRAM_BYTES + 1), out)?;
    ensure!(copied <= MAX_PROGRAM_BYTES, "The new program is too large");
    Ok(())
}

/// Starts the new program once. It may need a newer system than this one, and then the old one has
/// to stay.
fn check_runs(program: &Path, version: Version) -> Result<()> {
    let output = Command::new(program)
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .context("The new version does not start on this computer")?;
    if !output.status.success() {
        let reason = String::from_utf8_lossy(&output.stderr);
        let reason = match reason.trim() {
            "" => output.status.to_string(),
            reason => reason.to_string(),
        };
        bail!("The new version does not run on this computer: {reason}");
    }
    let reported = String::from_utf8_lossy(&output.stdout);
    ensure!(
        reported.trim() == format!("bside {version}"),
        "Expected bside {version} in the download, but it says it is '{}'",
        reported.trim()
    );
    Ok(())
}

/// Windows can neither overwrite nor delete a program that is running, but it can rename it.
#[cfg(any(windows, test))]
fn move_aside_and_replace(new: &Path, program: &Path) -> Result<()> {
    let old = moved_aside(program);
    fs::rename(program, &old).with_context(|| {
        format!(
            "Could not move {} out of the way. If an older bside is still running, close it first",
            program.display()
        )
    })?;
    if let Err(err) = fs::rename(new, program) {
        fs::rename(&old, program).with_context(|| {
            format!(
                "Could not put the new program in place ({err}) or the old one back. Rename {} to {} yourself",
                old.display(),
                program.display()
            )
        })?;
        return Err(err).with_context(|| format!("Could not replace {}", program.display()));
    }
    Ok(())
}

/// `bside.exe.old`
#[cfg(any(windows, test))]
fn moved_aside(program: &Path) -> PathBuf {
    let mut name = program.file_name().unwrap_or_default().to_os_string();
    name.push(".old");
    program.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ASSET: &str = "bside-v9.9.9-x86_64-linux.tar.gz";

    fn version(raw: &str) -> Version {
        Version::parse(raw).unwrap()
    }

    /// An empty directory that goes away with the test.
    struct TestDir(PathBuf);

    impl TestDir {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("bside-update-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self, name: &str, content: &str) -> PathBuf {
            let path = self.0.join(name);
            fs::write(&path, content).unwrap();
            path
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(&self.0)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn assets_are_named_like_the_release_files() {
        let name = |os, arch| asset_name(version("0.19.0"), os, arch);
        assert_eq!(
            name("macos", "aarch64").as_deref(),
            Some("bside-v0.19.0-aarch64-macos.tar.gz")
        );
        assert_eq!(
            name("linux", "x86_64").as_deref(),
            Some("bside-v0.19.0-x86_64-linux.tar.gz")
        );
        assert_eq!(
            name("windows", "x86_64").as_deref(),
            Some("bside-v0.19.0-x86_64-windows.zip")
        );
        assert_eq!(name("windows", "aarch64"), None);
        assert_eq!(name("freebsd", "x86_64"), None);
    }

    #[test]
    fn the_checksum_has_to_be_there_and_match() {
        // sha256("abc")
        let sum = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let other = format!("{}  {ASSET}.sha256\n", "0".repeat(64));
        for line in [
            format!("{sum}  {ASSET}\n"),
            format!("{} *{ASSET}\r\n", sum.to_uppercase()),
        ] {
            verify_checksum(b"abc", ASSET, &format!("{other}{line}")).unwrap();
        }

        let wrong = verify_checksum(b"abd", ASSET, &format!("{sum}  {ASSET}")).unwrap_err();
        assert!(wrong.to_string().contains("is wrong"), "{wrong}");
        for missing in ["", "not a list", other.as_str()] {
            let err = verify_checksum(b"abc", ASSET, missing).unwrap_err();
            assert!(err.to_string().contains("no checksum"), "{err}");
        }
    }

    #[test]
    fn docker_and_source_builds_are_not_replaced() {
        let dir = TestDir::new("refusals");
        let program = dir.file("bside", "old");
        let refusal = |distribution, program: &Path| {
            replaceable_with(distribution, program, version("9.9.9"))
                .unwrap_err()
                .to_string()
        };
        assert!(
            refusal(Distribution::Docker, &program)
                .ends_with("docker compose pull && docker compose up -d")
        );
        assert!(
            refusal(
                Distribution::Cli,
                Path::new("/src/bside/target/release/bside")
            )
            .contains("built from source")
        );
        assert!(
            refusal(Distribution::Cli, &dir.0.join("missing").join("bside"))
                .contains("cannot replace")
        );

        assert!(replaceable_with(Distribution::Cli, &program, version("9.9.9")).is_ok());
        assert_eq!(dir.names(), ["bside"], "asking leaves nothing behind");
    }

    #[test]
    fn only_cargo_output_counts_as_built_from_source() {
        for path in [
            "/src/bside/target/debug/bside",
            "/src/bside/target/release/bside",
            "/src/bside/target/aarch64-apple-darwin/release/bside",
        ] {
            assert!(built_from_source(Path::new(path)), "{path}");
        }
        for path in [
            "/home/me/.local/bin/bside",
            "/home/me/target/bside",
            "/opt/release/bside",
            "/target/apps/bside/v1/release/bside",
        ] {
            assert!(!built_from_source(Path::new(path)), "{path}");
        }
    }

    #[test]
    fn a_program_is_unpacked_from_a_zip() {
        let mut archive = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        archive.start_file("bside.exe", options).unwrap();
        archive.write_all(b"new program").unwrap();
        let archive = archive.finish().unwrap().into_inner();

        let mut out = Vec::new();
        unpack_zip(&archive, "bside.exe", &mut out).unwrap();
        assert_eq!(out, b"new program");
        assert!(unpack_zip(&archive, "other.exe", &mut Vec::new()).is_err());
        assert!(unpack_zip(b"not a zip", "bside.exe", &mut Vec::new()).is_err());
    }

    #[test]
    fn a_running_program_is_moved_aside_and_comes_back_on_failure() {
        let dir = TestDir::new("aside");
        let program = dir.file("bside.exe", "old");

        let missing = dir.0.join("missing.exe");
        assert!(move_aside_and_replace(&missing, &program).is_err());
        assert_eq!(dir.names(), ["bside.exe"]);
        assert_eq!(fs::read_to_string(&program).unwrap(), "old");

        let new = dir.file("new.exe", "new");
        move_aside_and_replace(&new, &program).unwrap();
        assert_eq!(dir.names(), ["bside.exe", "bside.exe.old"]);
        assert_eq!(fs::read_to_string(&program).unwrap(), "new");
        assert_eq!(fs::read_to_string(moved_aside(&program)).unwrap(), "old");
    }

    #[cfg(unix)]
    mod unix {
        use std::os::unix::fs::PermissionsExt;

        use super::*;

        fn tar_gz(name: &str, content: &str) -> Vec<u8> {
            let gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
            let mut archive = tar::Builder::new(gz);
            let mut header = tar::Header::new_gnu();
            header.set_size(content.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            archive
                .append_data(&mut header, name, content.as_bytes())
                .unwrap();
            archive.into_inner().unwrap().finish().unwrap()
        }

        /// One test, not four: Linux does not start a program that is open for writing, and a child
        /// process of a test running at the same time could hold it open for a moment.
        #[test]
        fn the_program_is_replaced_only_by_one_that_runs() {
            let dir = TestDir::new("replace");
            let program = dir.file("bside", "old");
            fs::set_permissions(&program, fs::Permissions::from_mode(0o750)).unwrap();
            let latest = version("9.9.9");

            for (archive, reason) in [
                (b"not an archive".to_vec(), ""),
                (tar_gz("README", "#!/bin/sh\n"), "no bside in the download"),
                (
                    tar_gz("bside", "#!/bin/sh\necho bside 9.9.8\n"),
                    "it says it is 'bside 9.9.8'",
                ),
                (
                    tar_gz(
                        "bside",
                        "#!/bin/sh\necho GLIBC_2.99 not found >&2\nexit 1\n",
                    ),
                    "GLIBC_2.99 not found",
                ),
            ] {
                let err = format!("{:#}", replace(&program, &archive, latest).unwrap_err());
                assert!(err.contains(reason), "{err}");
                assert_eq!(fs::read_to_string(&program).unwrap(), "old");
                assert_eq!(dir.names(), ["bside"], "{reason}");
            }

            let new = "#!/bin/sh\necho bside 9.9.9\n";
            replace(&program, &tar_gz("bside", new), latest).unwrap();
            assert_eq!(fs::read_to_string(&program).unwrap(), new);
            assert_eq!(dir.names(), ["bside"]);
            assert_eq!(
                fs::metadata(&program).unwrap().permissions().mode() & 0o777,
                0o750
            );
        }

        #[test]
        fn a_read_only_directory_is_noticed_before_the_download() {
            let dir = TestDir::new("read-only");
            let program = dir.file("bside", "old");
            fs::set_permissions(&dir.0, fs::Permissions::from_mode(0o555)).unwrap();
            // Root may write anywhere, for example in a container that runs the tests.
            let writable = File::create(dir.0.join("probe")).is_ok();
            let refused = replaceable_with(Distribution::Cli, &program, version("9.9.9"));
            fs::set_permissions(&dir.0, fs::Permissions::from_mode(0o755)).unwrap();
            assert_eq!(refused.is_ok(), writable, "{refused:?}");
        }
    }
}
