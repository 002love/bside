//! Fills a new archive with what the account listened to before bside was there.
//!
//! Spotify keeps a play history for every account. Once per account it is read page by page,
//! newest first, and stored next to the recorded plays, so the first pages a person opens show
//! their own listening. It runs in the background: signing in never waits for it, and when
//! Spotify refuses, bside goes on without it and tries again later.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Result;
use chrono::Utc;
use librespot_core::session::Session;

use crate::background::AbortOnDrop;
use crate::db::Database;
use crate::spotify::{
    FriendTrack, FriendUser, HistoryPage, HistoryPlay, fetch_history_tracks,
    fetch_play_history_page, fetch_user_profile,
};

/// A page holds 500 plays. The cap only stops a listing that would never end.
const MAX_PAGES: usize = 40;
/// Pauses before each attempt. After the last one the next session tries again.
const ATTEMPTS: [Duration; 4] = [
    Duration::ZERO,
    Duration::from_secs(30),
    Duration::from_secs(2 * 60),
    Duration::from_secs(10 * 60),
];
const PROFILE_TIMEOUT: Duration = Duration::from_secs(10);

/// Where the history comes from, so tests can stand in for Spotify.
trait HistorySource {
    async fn page(&self, page_token: Option<&str>) -> Result<HistoryPage>;
    async fn tracks(&self, uris: &[String]) -> Result<HashMap<String, FriendTrack>>;
}

struct SpotifyHistory<'a>(&'a Session);

impl HistorySource for SpotifyHistory<'_> {
    async fn page(&self, page_token: Option<&str>) -> Result<HistoryPage> {
        fetch_play_history_page(self.0, page_token).await
    }

    async fn tracks(&self, uris: &[String]) -> Result<HashMap<String, FriendTrack>> {
        fetch_history_tracks(self.0, uris).await
    }
}

/// Starts the import for the account `session` belongs to and returns at once. Does nothing if
/// that account's history is in the archive already. `on_added` is told how many plays each
/// page brought.
pub fn spawn_history_import(
    session: Session,
    db_path: PathBuf,
    on_added: impl Fn(usize) + Send + Sync + 'static,
) -> AbortOnDrop {
    AbortOnDrop(tokio::spawn(async move {
        let username = session.username();
        if username.is_empty() {
            return;
        }
        let user_uri = format!("spotify:user:{username}");
        if matches!(is_done(&db_path, &user_uri).await, Ok(true)) {
            return;
        }
        let user = FriendUser {
            name: own_name(&session, &db_path, &user_uri).await.unwrap_or(username),
            uri: user_uri,
            image_url: None,
        };
        for pause in ATTEMPTS {
            tokio::time::sleep(pause).await;
            if session.is_invalid() {
                return;
            }
            match import_history(&SpotifyHistory(&session), &db_path, &user, &on_added).await {
                Ok(_) => return,
                Err(err) => eprintln!("[warn] Could not read your Spotify history: {err:#}"),
            }
        }
    }))
}

/// The account's display name: from Spotify, or the one stored last.
async fn own_name(session: &Session, db_path: &Path, user_uri: &str) -> Option<String> {
    let fetched = tokio::time::timeout(PROFILE_TIMEOUT, fetch_user_profile(session, user_uri)).await;
    let name = match fetched {
        Ok(Ok(profile)) => Some(profile.user_name),
        _ => {
            let uri = user_uri.to_string();
            with_db(db_path, move |db| db.get_profile_by_uri(&uri))
                .await
                .ok()
                .flatten()
                .map(|profile| profile.user_name)
        }
    };
    name.filter(|name| !name.trim().is_empty())
}

/// Takes over the whole history. `on_added` is told after every page that brought plays.
/// Returns how many plays were added.
///
/// An attempt that fails halfway keeps the pages it has; the next one goes through all of them
/// again and only adds what is missing.
async fn import_history<S: HistorySource>(
    source: &S,
    db_path: &Path,
    user: &FriendUser,
    on_added: &(dyn Fn(usize) + Send + Sync),
) -> Result<usize> {
    if is_done(db_path, &user.uri).await? {
        return Ok(0);
    }

    let mut total = 0;
    let mut page_token: Option<String> = None;
    let mut tokens = HashSet::new();
    let mut later: Option<HistoryPlay> = None;
    for _ in 0..MAX_PAGES {
        let HistoryPage {
            mut plays,
            next_page,
        } = source.page(page_token.as_deref()).await?;
        plays.sort_by_key(|play| std::cmp::Reverse(play.started_at_ms));

        if let Some(oldest) = plays.last().cloned() {
            let songs: BTreeSet<&String> = plays.iter().map(|play| &play.uri).collect();
            let songs: Vec<String> = songs.into_iter().cloned().collect();
            let tracks = source.tracks(&songs).await?;
            let user = user.clone();
            let after = later.replace(oldest);
            let added = with_db(db_path, move |db| {
                db.import_history_plays(&user, &plays, after.as_ref(), &tracks)
            })
            .await?;
            if added > 0 {
                total += added;
                on_added(added);
            }
        }

        page_token = next_page.filter(|token| tokens.insert(token.clone()));
        if page_token.is_none() {
            break;
        }
    }

    // An account with nothing in it yet is asked again next time.
    if later.is_some() {
        let uri = user.uri.clone();
        with_db(db_path, move |db| {
            db.mark_history_import_done(&uri, Utc::now().timestamp_millis())
        })
        .await?;
    }
    Ok(total)
}

async fn is_done(db_path: &Path, user_uri: &str) -> Result<bool> {
    let uri = user_uri.to_string();
    with_db(db_path, move |db| db.history_import_done(&uri)).await
}

/// Database work happens off the async threads.
async fn with_db<T: Send + 'static>(
    db_path: &Path,
    work: impl FnOnce(&Database) -> Result<T> + Send + 'static,
) -> Result<T> {
    let db_path = db_path.to_path_buf();
    tokio::task::spawn_blocking(move || work(&Database::open(&db_path)?)).await?
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicU64, Ordering};

    use anyhow::anyhow;

    use super::*;
    use crate::spotify::NamedUri;

    const T0: i64 = 1_790_000_000_000;
    const SONG: i64 = 180_000;

    /// Spotify with a fixed history; page `n` may be told to fail.
    #[derive(Default)]
    struct FakeSpotify {
        pages: Vec<Vec<HistoryPlay>>,
        failing_page: Option<usize>,
        /// Every page points at itself as the next one.
        endless: bool,
        asked: Mutex<Vec<usize>>,
        songs_asked: Mutex<Vec<String>>,
    }

    impl FakeSpotify {
        fn with_pages(pages: &[&[(&str, i64)]]) -> Self {
            Self {
                pages: pages
                    .iter()
                    .map(|plays| {
                        plays
                            .iter()
                            .map(|(song, started_at_ms)| HistoryPlay {
                                uri: format!("spotify:track:{song}"),
                                started_at_ms: *started_at_ms,
                            })
                            .collect()
                    })
                    .collect(),
                ..Default::default()
            }
        }
    }

    impl HistorySource for FakeSpotify {
        async fn page(&self, page_token: Option<&str>) -> Result<HistoryPage> {
            let index = page_token.map_or(0, |token| token.parse().expect("page token"));
            self.asked.lock().unwrap().push(index);
            if self.failing_page == Some(index) {
                return Err(anyhow!("429 Too Many Requests"));
            }
            let next = if self.endless { index } else { index + 1 };
            Ok(HistoryPage {
                plays: self.pages.get(index).cloned().unwrap_or_default(),
                next_page: (next < self.pages.len()).then(|| next.to_string()),
            })
        }

        async fn tracks(&self, uris: &[String]) -> Result<HashMap<String, FriendTrack>> {
            self.songs_asked.lock().unwrap().extend_from_slice(uris);
            Ok(uris
                .iter()
                .map(|uri| {
                    let artist = NamedUri {
                        uri: "spotify:artist:1".to_string(),
                        name: "Artist".to_string(),
                    };
                    let track = FriendTrack {
                        uri: uri.clone(),
                        name: uri.replace("spotify:track:", "Song "),
                        image_url: None,
                        album: None,
                        artist: Some(artist.clone()),
                        context: None,
                        item_type: "track".to_string(),
                        artists: vec![artist],
                        duration_ms: Some(SONG),
                        popularity: None,
                        explicit: None,
                        track_number: None,
                        disc_number: None,
                        isrc: None,
                        album_type: None,
                        release_date: None,
                        album_label: None,
                        cover_url: None,
                        skipped_intro_ms: 0,
                    };
                    (uri.clone(), track)
                })
                .collect())
        }
    }

    struct TempDb(PathBuf);

    impl TempDb {
        fn new() -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let dir = std::env::temp_dir().join(format!(
                "bside_history_run_{}_{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = std::fs::remove_dir_all(&dir);
            Self(dir)
        }

        fn path(&self) -> PathBuf {
            self.0.join("history.db")
        }

        /// Song and start of everything stored, oldest first.
        fn songs(&self) -> Vec<(String, i64)> {
            let db = Database::open(&self.path()).expect("open db");
            let mut all: Vec<_> = db
                .query_history(None, None, None)
                .expect("history")
                .into_iter()
                .map(|r| (r.track_uri.replace("spotify:track:", ""), r.played_at_ms))
                .collect();
            all.reverse();
            all
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn me() -> FriendUser {
        FriendUser {
            uri: "spotify:user:me".to_string(),
            name: "Mira".to_string(),
            image_url: None,
        }
    }

    fn quiet(_: usize) {}

    fn song(name: &str, at: i64) -> (String, i64) {
        (name.to_string(), at)
    }

    #[tokio::test]
    async fn every_page_ends_up_in_the_archive() {
        let db = TempDb::new();
        let spotify = FakeSpotify::with_pages(&[
            &[("d", T0 + 3 * SONG), ("c", T0 + 2 * SONG)],
            &[("b", T0 + SONG), ("a", T0)],
        ]);
        let told = Mutex::new(Vec::new());

        let added = import_history(&spotify, &db.path(), &me(), &|added| {
            told.lock().unwrap().push(added);
        })
        .await
        .expect("import");

        assert_eq!(added, 4);
        assert_eq!(*told.lock().unwrap(), vec![2, 2], "the dashboard hears about every page");
        assert_eq!(
            db.songs(),
            vec![
                song("a", T0),
                song("b", T0 + SONG),
                song("c", T0 + 2 * SONG),
                song("d", T0 + 3 * SONG),
            ]
        );
    }

    #[tokio::test]
    async fn the_next_start_does_not_ask_spotify_again() {
        let db = TempDb::new();
        let spotify = FakeSpotify::with_pages(&[&[("a", T0)]]);
        import_history(&spotify, &db.path(), &me(), &quiet).await.expect("first run");

        let added = import_history(&spotify, &db.path(), &me(), &quiet).await.expect("second run");

        assert_eq!(added, 0);
        assert_eq!(*spotify.asked.lock().unwrap(), vec![0]);
        assert_eq!(db.songs(), vec![song("a", T0)]);
    }

    #[tokio::test]
    async fn a_failed_page_keeps_what_came_before_and_the_retry_completes_it() {
        let db = TempDb::new();
        let mut spotify = FakeSpotify::with_pages(&[
            &[("c", T0 + 2 * SONG), ("b", T0 + SONG)],
            &[("a", T0)],
        ]);
        spotify.failing_page = Some(1);
        import_history(&spotify, &db.path(), &me(), &quiet)
            .await
            .expect_err("the second page is refused");
        assert_eq!(db.songs(), vec![song("b", T0 + SONG), song("c", T0 + 2 * SONG)]);

        spotify.failing_page = None;
        let added = import_history(&spotify, &db.path(), &me(), &quiet).await.expect("retry");

        assert_eq!(added, 1);
        assert_eq!(
            db.songs(),
            vec![song("a", T0), song("b", T0 + SONG), song("c", T0 + 2 * SONG)]
        );
    }

    #[tokio::test]
    async fn a_song_left_at_once_is_noticed_across_pages() {
        let db = TempDb::new();
        let spotify = FakeSpotify::with_pages(&[&[("b", T0 + 5_000)], &[("a", T0)]]);

        import_history(&spotify, &db.path(), &me(), &quiet).await.expect("import");

        assert_eq!(db.songs(), vec![song("b", T0 + 5_000)]);
    }

    #[tokio::test]
    async fn the_order_inside_a_page_does_not_matter() {
        let db = TempDb::new();
        let spotify =
            FakeSpotify::with_pages(&[&[("a", T0), ("c", T0 + 2 * SONG), ("b", T0 + SONG)]]);

        import_history(&spotify, &db.path(), &me(), &quiet).await.expect("import");

        assert_eq!(db.songs().len(), 3);
    }

    #[tokio::test]
    async fn an_empty_history_is_asked_for_again_next_time() {
        let db = TempDb::new();
        import_history(&FakeSpotify::with_pages(&[&[]]), &db.path(), &me(), &quiet)
            .await
            .expect("empty");

        let spotify = FakeSpotify::with_pages(&[&[("a", T0)]]);
        let added = import_history(&spotify, &db.path(), &me(), &quiet).await.expect("later");

        assert_eq!(added, 1);
    }

    #[tokio::test]
    async fn a_listing_that_repeats_itself_ends() {
        let db = TempDb::new();
        let mut spotify = FakeSpotify::with_pages(&[&[("a", T0)]]);
        spotify.endless = true;

        import_history(&spotify, &db.path(), &me(), &quiet).await.expect("import");

        assert!(spotify.asked.lock().unwrap().len() <= 2);
    }

    #[tokio::test]
    async fn a_song_played_often_is_looked_up_once_per_page() {
        let db = TempDb::new();
        let spotify = FakeSpotify::with_pages(&[&[("a", T0 + 2 * SONG), ("a", T0 + SONG), ("a", T0)]]);

        import_history(&spotify, &db.path(), &me(), &quiet).await.expect("import");

        assert_eq!(*spotify.songs_asked.lock().unwrap(), vec!["spotify:track:a".to_string()]);
        assert_eq!(db.songs().len(), 3);
    }
}
