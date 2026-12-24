//! Updates of the Arch Linux package, which the updater plugin does not know.

use std::{
    fmt, fs,
    path::{Path, PathBuf},
    process::Command,
};

use crate::update::command_output;

/// The entry for this package in `latest.json`.
pub const TARGET: &str = "linux-x86_64-pacman";
const PACKAGE: &str = "bside-bin";

/// Whether pacman installed this program, from our package and not from someone else's.
pub fn is_our_package(exe: &Path) -> bool {
    command_output("pacman", &["-Qqo".as_ref(), exe.as_os_str()])
        .is_some_and(|owner| owner.trim() == PACKAGE)
}

#[derive(Debug)]
pub enum Error {
    /// The person closed the question for the password.
    Refused,
    /// There was no way to ask, or pacman gave up. In a terminal both can be solved.
    ByHand(PathBuf),
    Io(std::io::Error),
}

impl From<std::io::Error> for Error {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

/// What the person gets to read.
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Refused => write!(f, "The package was not installed."),
            Self::ByHand(file) => {
                write!(
                    f,
                    "Run this in a terminal: sudo pacman -U {}",
                    file.display()
                )
            }
            Self::Io(err) => write!(f, "The new version could not be saved: {err}."),
        }
    }
}

/// Hands a package whose signature was checked to pacman. It stays in `folder` when that fails,
/// for the person to install it.
pub fn install(package: &[u8], folder: &Path) -> Result<(), Error> {
    fs::create_dir_all(folder)?;
    let file = folder.join("bside.pkg.tar.zst");
    fs::write(&file, package)?;

    let status = Command::new("pkexec")
        .args(["pacman", "-U", "--noconfirm"])
        .arg(&file)
        .status();
    match status.map(|status| status.code()) {
        Ok(Some(0)) => {
            let _ = fs::remove_file(file);
            Ok(())
        }
        // See "RETURN VALUE" in pkexec(1).
        Ok(Some(126)) => Err(Error::Refused),
        _ => Err(Error::ByHand(file)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_how_to_install_it_by_hand() {
        let err = Error::ByHand("/home/me/.cache/bside/bside.pkg.tar.zst".into());
        assert_eq!(
            err.to_string(),
            "Run this in a terminal: sudo pacman -U /home/me/.cache/bside/bside.pkg.tar.zst"
        );
    }
}
