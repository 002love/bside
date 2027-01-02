//! Covers and photos on the disk, so that a page that was open before has its pictures at once.
//!
//! The page asks this computer for a picture and gets it from here, or is sent on to Spotify while
//! it is fetched for the next time. Only Spotify's own picture servers are ever asked.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use anyhow::Result;
use reqwest::Client;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;
use url::Url;

use crate::db::Database;

pub const MB: u64 = 1024 * 1024;
/// How much room the pictures may take, in MB.
pub const LIMITS_MB: [u32; 4] = [128, 256, 512, 1024];
const DEFAULT_LIMIT_MB: u32 = 256;
const SETTINGS_KEY: &str = "picture_store";

const HOSTS: [&str; 2] = ["i.scdn.co", "mosaic.scdn.co"];
/// Photos of people and covers of playlists come from many servers below this name.
const HOSTS_BELOW: &str = ".spotifycdn.com";
const MAX_URL_LEN: usize = 300;
const MAX_PICTURE_BYTES: usize = 3 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_DOWNLOADS: usize = 6;
/// More than this are not worth waiting for: they come the next time the page asks.
const MAX_WAITING: usize = 200;
/// How exactly bside remembers when a picture was shown last. Writing it down each time costs more
/// than it is worth.
const SHOWN_AGAIN_AFTER: Duration = Duration::from_secs(12 * 60 * 60);

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct Settings {
    limit_mb: u32,
}

pub struct Picture {
    pub bytes: Vec<u8>,
    pub kind: &'static str,
}

pub struct PictureStore {
    dir: PathBuf,
    /// `false` in the demo, which never asks Spotify.
    fetches: bool,
    db_path: PathBuf,
    client: Client,
    downloads: Semaphore,
    /// Pictures on their way, by file name.
    waiting: Mutex<HashSet<String>>,
    limit_mb: Mutex<u32>,
    /// What the folder holds, once it was counted. Also held while files come or go.
    size: Mutex<Option<u64>>,
}

impl PictureStore {
    /// For the demo, whose pictures come with it: a number to look at and to clear.
    pub fn demo(db_path: &Path) -> Arc<Self> {
        Arc::new(Self {
            fetches: false,
            size: Mutex::new(Some(38 * MB)),
            ..Self::open(db_path, None)
        })
    }

    /// Keeps the pictures next to the database.
    pub fn beside(db_path: &Path) -> Arc<Self> {
        Arc::new(Self::open(db_path, None))
    }

    /// Keeps the pictures next to the database, reusing an already-opened database handle.
    pub fn beside_with_db(db: &Database, db_path: &Path) -> Arc<Self> {
        Arc::new(Self::open(db_path, Some(db)))
    }

    fn open(db_path: &Path, startup_db: Option<&Database>) -> Self {
        let settings = match startup_db {
            Some(db) => db.get_setting_json::<Settings>(SETTINGS_KEY).ok().flatten(),
            None => Database::open(db_path)
                .ok()
                .and_then(|db| db.get_setting_json::<Settings>(SETTINGS_KEY).ok().flatten()),
        };
        let limit_mb = settings
            .map(|settings| settings.limit_mb)
            .filter(|limit| LIMITS_MB.contains(limit))
            .unwrap_or(DEFAULT_LIMIT_MB);
        let dir = db_path.parent().unwrap_or(Path::new("")).join("pictures");
        Self {
            dir,
            fetches: true,
            db_path: db_path.to_path_buf(),
            client: Client::builder()
                // A redirect could lead anywhere, and these servers do not need one.
                .redirect(Policy::none())
                .timeout(TIMEOUT)
                .user_agent(concat!("bside/", env!("CARGO_PKG_VERSION")))
                .build()
                .unwrap_or_default(),
            downloads: Semaphore::new(MAX_DOWNLOADS),
            waiting: Mutex::default(),
            limit_mb: Mutex::new(limit_mb),
            size: Mutex::new(None),
        }
    }

    pub fn limit_mb(&self) -> u32 {
        *self.limit_mb.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn limit(&self) -> u64 {
        u64::from(self.limit_mb()) * MB
    }

    /// Blocks: call it where that is fine.
    pub fn size(&self) -> u64 {
        let mut size = self.size.lock().unwrap_or_else(|err| err.into_inner());
        *size.get_or_insert_with(|| folder_size(&self.dir))
    }

    /// Blocks: call it where that is fine.
    pub fn set_limit_mb(&self, limit_mb: u32) -> Result<()> {
        Database::open(&self.db_path)?.set_setting_json(SETTINGS_KEY, &Settings { limit_mb })?;
        *self.limit_mb.lock().unwrap_or_else(|err| err.into_inner()) = limit_mb;
        self.make_room(0);
        Ok(())
    }

    /// Blocks: call it where that is fine.
    pub fn clear(&self) -> Result<()> {
        let mut size = self.size.lock().unwrap_or_else(|err| err.into_inner());
        let result = empty_folder(&self.dir);
        *size = result.is_ok().then_some(0);
        result
    }

    /// The picture, if it is here already.
    pub async fn get(&self, url: &Url) -> Option<Picture> {
        let path = self.dir.join(file_name(url));
        tokio::task::spawn_blocking(move || {
            let bytes = std::fs::read(&path).ok()?;
            let kind = kind_of(&bytes)?;
            note_shown(&path);
            Some(Picture { bytes, kind })
        })
        .await
        .ok()?
    }

    /// Returns the cached picture or downloads and caches it from Spotify's image servers.
    pub async fn get_or_fetch(self: &Arc<Self>, url: &Url) -> Option<Picture> {
        if let Some(picture) = self.get(url).await {
            return Some(picture);
        }
        if !self.fetches {
            return None;
        }
        let bytes = self.download(url.clone()).await?;
        let kind = kind_of(&bytes)?;
        let store = Arc::clone(self);
        let name = file_name(url);
        let to_keep = bytes.clone();
        let _ = tokio::task::spawn_blocking(move || store.keep(&name, &to_keep)).await;
        Some(Picture { bytes, kind })
    }

    /// Gets the picture for the next time somebody asks.
    pub fn fetch(self: &Arc<Self>, url: Url) {
        if !self.fetches {
            return;
        }
        let name = file_name(&url);
        {
            let mut waiting = self.waiting.lock().unwrap_or_else(|err| err.into_inner());
            if waiting.len() >= MAX_WAITING || !waiting.insert(name.clone()) {
                return;
            }
        }
        let store = Arc::clone(self);
        tokio::spawn(async move {
            if let Some(bytes) = store.download(url).await {
                let (store, name) = (Arc::clone(&store), name.clone());
                let _ = tokio::task::spawn_blocking(move || store.keep(&name, &bytes)).await;
            }
            store.waiting.lock().unwrap_or_else(|err| err.into_inner()).remove(&name);
        });
    }

    async fn download(&self, url: Url) -> Option<Vec<u8>> {
        let _turn = self.downloads.acquire().await.ok()?;
        let response = self.client.get(url).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let bytes = crate::web::read_capped(response, MAX_PICTURE_BYTES).await?;
        kind_of(&bytes).is_some().then_some(bytes)
    }

    fn keep(&self, name: &str, bytes: &[u8]) {
        let added = bytes.len() as u64;
        self.make_room(added);
        let mut size = self.size.lock().unwrap_or_else(|err| err.into_inner());
        let before = *size.get_or_insert_with(|| folder_size(&self.dir));
        // Whole or not at all: a page must never get half of a picture.
        let half = self.dir.join(format!("{name}.part"));
        let kept = std::fs::create_dir_all(&self.dir)
            .and_then(|()| std::fs::write(&half, bytes))
            .and_then(|()| std::fs::rename(&half, self.dir.join(name)));
        match kept {
            Ok(()) => *size = Some(before + added),
            Err(err) => {
                let _ = std::fs::remove_file(&half);
                log::debug!("Could not keep a picture: {err}");
            }
        }
    }

    /// Lets go of what was not shown for the longest time.
    fn make_room(&self, needed: u64) {
        let limit = self.limit();
        let mut size = self.size.lock().unwrap_or_else(|err| err.into_inner());
        let held = *size.get_or_insert_with(|| folder_size(&self.dir));
        if held + needed <= limit {
            return;
        }
        // A bit more than needed, so that this does not happen for every single picture.
        *size = Some(trim_folder(&self.dir, limit.saturating_sub(needed) / 10 * 9));
    }
}

/// Accepts plain `https` addresses on Spotify's picture servers and nothing else.
pub fn picture_url(raw: &str) -> Option<Url> {
    if raw.len() > MAX_URL_LEN {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let plain = url.scheme() == "https"
        && url
            .host_str()
            .is_some_and(|host| HOSTS.contains(&host) || host.ends_with(HOSTS_BELOW))
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none();
    plain.then_some(url)
}

fn file_name(url: &Url) -> String {
    format!("{:x}", Sha256::digest(url.as_str()))
}

/// By what is in it, whatever the server calls it.
fn kind_of(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

fn note_shown(path: &Path) {
    let Ok(file) = std::fs::File::options().append(true).open(path) else {
        return;
    };
    let is_recent = file
        .metadata()
        .and_then(|about| about.modified())
        .is_ok_and(|shown| shown.elapsed().is_ok_and(|ago| ago < SHOWN_AGAIN_AFTER));
    if !is_recent {
        let _ = file.set_modified(SystemTime::now());
    }
}

struct FoundFile {
    path: PathBuf,
    size: u64,
    used: SystemTime,
}

/// Every file in the folder and below. Links are not followed.
fn files_in(dir: &Path) -> Vec<FoundFile> {
    let mut found = Vec::new();
    let mut folders = vec![dir.to_path_buf()];
    while let Some(folder) = folders.pop() {
        let Ok(entries) = std::fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(about) = entry.metadata() else {
                continue;
            };
            if about.is_dir() {
                folders.push(entry.path());
            } else if about.is_file() {
                found.push(FoundFile {
                    path: entry.path(),
                    size: about.len(),
                    used: about.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                });
            }
        }
    }
    found
}

/// How many bytes the files in the folder and below have.
pub fn folder_size(dir: &Path) -> u64 {
    files_in(dir).iter().map(|file| file.size).sum()
}

/// Takes out the files that were used last the longest time ago, until the rest fits. Returns what
/// is left.
pub fn trim_folder(dir: &Path, limit: u64) -> u64 {
    let mut files = files_in(dir);
    let mut left: u64 = files.iter().map(|file| file.size).sum();
    files.sort_by_key(|file| file.used);
    for file in files {
        if left <= limit {
            break;
        }
        if std::fs::remove_file(&file.path).is_ok() {
            left -= file.size;
        }
    }
    left
}

/// Takes out everything, but leaves the folder.
pub fn empty_folder(dir: &Path) -> Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            std::fs::remove_dir_all(entry.path())?;
        } else {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const JPEG: [u8; 4] = [0xff, 0xd8, 0xff, 0xe0];

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bside-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn picture(bytes: usize) -> Vec<u8> {
        let mut picture = JPEG.to_vec();
        picture.resize(bytes, 0);
        picture
    }

    #[test]
    fn only_spotifys_picture_servers_are_asked() {
        for good in [
            "https://i.scdn.co/image/ab67616d0000b273aa",
            "https://mosaic.scdn.co/640/ab67",
            "https://image-cdn-fa.spotifycdn.com/image/ab67",
        ] {
            assert!(picture_url(good).is_some(), "{good}");
        }
        for bad in [
            "http://i.scdn.co/image/ab67",
            "https://i.scdn.co:8443/image/ab67",
            "https://user@i.scdn.co/image/ab67",
            "https://i.scdn.co.example.org/image/ab67",
            "https://evilspotifycdn.com/image/ab67",
            "https://127.0.0.1/image/ab67",
            "file:///etc/passwd",
            "/demo-art/covers/a.jpg",
        ] {
            assert!(picture_url(bad).is_none(), "{bad}");
        }
    }

    #[tokio::test]
    async fn what_was_kept_is_there_until_it_is_cleared() {
        let dir = folder("pictures-kept");
        let store = PictureStore::beside(&dir.join("history.db"));
        let url = picture_url("https://i.scdn.co/image/ab67").unwrap();
        assert!(store.get(&url).await.is_none());

        store.keep(&file_name(&url), &picture(2_000));
        assert_eq!(store.size(), 2_000);
        let found = store.get(&url).await.unwrap();
        assert_eq!((found.bytes.len(), found.kind), (2_000, "image/jpeg"));

        store.clear().unwrap();
        assert_eq!(store.size(), 0);
        assert!(store.get(&url).await.is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_limit_is_kept_and_remembered() {
        let dir = folder("pictures-limit");
        let db_path = dir.join("history.db");
        let store = PictureStore::beside(&db_path);
        assert_eq!(store.limit_mb(), DEFAULT_LIMIT_MB);
        store.set_limit_mb(512).unwrap();
        assert_eq!(PictureStore::beside(&db_path).limit_mb(), 512);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn what_was_used_last_stays_the_longest() {
        let dir = folder("pictures-trim");
        let now = SystemTime::now();
        std::fs::create_dir_all(dir.join("below")).unwrap();
        for (name, days_ago) in [("old", 9), ("below/older", 20), ("new", 1)] {
            let path = dir.join(name);
            std::fs::write(&path, picture(1_000)).unwrap();
            std::fs::File::options()
                .append(true)
                .open(&path)
                .unwrap()
                .set_modified(now - Duration::from_secs(days_ago * 24 * 60 * 60))
                .unwrap();
        }
        assert_eq!(folder_size(&dir), 3_000);
        assert_eq!(trim_folder(&dir, 2_500), 2_000);
        assert!(!dir.join("below/older").exists());
        assert_eq!(trim_folder(&dir, 1_000), 1_000);
        assert!(dir.join("new").exists());
        empty_folder(&dir).unwrap();
        assert_eq!(folder_size(&dir), 0);
        assert!(dir.exists());
        let _ = std::fs::remove_dir_all(dir);
    }
}
