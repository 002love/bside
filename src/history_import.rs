//! Keeps the local archive in sync with the signed-in account's Spotify play history.
//!
//! Spotify's internal Herodotus service holds recent plays across all devices (phones, smart
//! speakers, desktop) even while bside was closed. On first run (or upgrade from the legacy
//! one-time flag), bside backfills every available page newest-first. Subsequent runs on startup,
//! reconnect, and a gentle periodic interval stop paginating as soon as they reach already-synced
//! history, so gap-filling stays fast and lightweight without touching the public Web API.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Result;
use chrono::Utc;
use librespot_core::session::Session;

use crate::background::AbortOnDrop;
use crate::db::{Database, SETTLE_WINDOW_MS};
use crate::spotify::{
    FetchedHistoryTracks, FriendUser, HistoryPage, HistoryPlay, fetch_history_tracks_checked,
    fetch_play_history_page, fetch_user_profile,
};

/// A page holds 500 plays. The cap only stops a listing that would never end.
const MAX_PAGES: usize = 40;
/// Pauses before each initial attempt on transient errors.
const ATTEMPTS: [Duration; 4] = [
    Duration::ZERO,
    Duration::from_secs(30),
    Duration::from_secs(2 * 60),
    Duration::from_secs(10 * 60),
];
/// Gentle periodic gap-fill interval once the initial sync has settled.
const PERIODIC_SYNC_INTERVAL: Duration = Duration::from_secs(30 * 60);
/// Overlap window kept before the last synced timestamp so late revisions or clock skew
/// right around the boundary are never missed during incremental syncs.
const SYNC_OVERLAP_MS: i64 = 15 * 60 * 1000;
const PROFILE_TIMEOUT: Duration = Duration::from_secs(10);

/// Where the history comes from, so tests can stand in for Spotify.
trait HistorySource {
    async fn page(&self, page_token: Option<&str>) -> Result<HistoryPage>;
    async fn tracks(&self, uris: &[String]) -> Result<FetchedHistoryTracks>;
}

struct SpotifyHistory<'a>(&'a Session);

impl HistorySource for SpotifyHistory<'_> {
    async fn page(&self, page_token: Option<&str>) -> Result<HistoryPage> {
        fetch_play_history_page(self.0, page_token).await
    }

    async fn tracks(&self, uris: &[String]) -> Result<FetchedHistoryTracks> {
        fetch_history_tracks_checked(self.0, uris).await
    }
}

/// Starts the background history sync for the account `session` belongs to and returns at once.
///
/// Runs immediately on startup/reconnect (backfilling all pages once, then incrementally) and
/// repeats on a gentle periodic interval while the session remains valid. `on_added` is called
/// with the number of newly inserted plays per page.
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
        let user = FriendUser {
            name: own_name(&session, &db_path, &user_uri)
                .await
                .unwrap_or(username),
            uri: user_uri,
            image_url: None,
        };

        // Initial startup / reconnect sync with retry backoff on transient errors.
        for pause in ATTEMPTS {
            if !pause.is_zero() {
                tokio::time::sleep(pause).await;
            }
            if session.is_invalid() {
                return;
            }
            match import_history(&SpotifyHistory(&session), &db_path, &user, &on_added).await {
                Ok(_) => break,
                Err(err) => eprintln!("[warn] Could not read your Spotify history: {err:#}"),
            }
        }

        // Gentle periodic gap-fill while bside stays connected.
        loop {
            tokio::time::sleep(PERIODIC_SYNC_INTERVAL).await;
            if session.is_invalid() {
                return;
            }
            if let Err(err) =
                import_history(&SpotifyHistory(&session), &db_path, &user, &on_added).await
            {
                eprintln!("[warn] Could not refresh your Spotify history: {err:#}");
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

/// Syncs missing plays from Spotify's history into SQLite. `on_added` is told after every page
/// that brought new plays. Returns the total number of plays added.
///
/// - On first run (or upgrade from the legacy one-time flag), walks every page so both pre-bside
///   history and any earlier gaps are recovered.
/// - On subsequent runs, stops paginating early once reaching already-synced history (minus
///   `SYNC_OVERLAP_MS`) and skips track metadata lookups for already-synced tail entries.
/// - An attempt that fails halfway keeps committed pages without advancing the sync cursor, so
///   the next attempt cleanly fills whatever remained.
async fn import_history<S: HistorySource>(
    source: &S,
    db_path: &Path,
    user: &FriendUser,
    on_added: &(dyn Fn(usize) + Send + Sync),
) -> Result<usize> {
    let synced_ms = {
        let uri = user.uri.clone();
        with_db(db_path, move |db| db.history_synced_ms(&uri)).await?
    };
    let stop_before_ms = synced_ms.map(|ms| ms.saturating_sub(SYNC_OVERLAP_MS));
    let now_ms = Utc::now().timestamp_millis();

    let mut total = 0;
    let mut page_token: Option<String> = None;
    let mut tokens = HashSet::new();
    let mut later: Option<HistoryPlay> = None;
    let mut max_settled_ms: Option<i64> = None;
    let mut completed_cleanly = false;
    let mut had_incomplete_metadata = false;

    for page_idx in 0..MAX_PAGES {
        let HistoryPage { plays, next_page } = source.page(page_token.as_deref()).await?;

        // Filter out invalid/future timestamps before computing cursors, cutoffs, and adjacency.
        let mut valid_plays: Vec<HistoryPlay> = plays
            .into_iter()
            .filter(|play| play.started_at_ms > 0 && play.started_at_ms <= now_ms)
            .collect();
        valid_plays.sort_by_key(|play| std::cmp::Reverse(play.started_at_ms));

        // Track the newest *settled* valid timestamp across all pages so future/unsettled
        // entries can never poison the cursor.
        for (idx, play) in valid_plays.iter().enumerate() {
            let is_unsettled_newest = page_idx == 0
                && idx == 0
                && now_ms.saturating_sub(play.started_at_ms) < SETTLE_WINDOW_MS;
            if !is_unsettled_newest {
                max_settled_ms = Some(
                    max_settled_ms.map_or(play.started_at_ms, |prev| prev.max(play.started_at_ms)),
                );
                break;
            }
        }

        // Guard against a single clock-skewed outlier prematurely ending pagination: stop early
        // when at least 3 plays (or every valid play on a short page) are older than the cutoff.
        let reached_synced = stop_before_ms.is_some_and(|cutoff| {
            let below = valid_plays
                .iter()
                .filter(|play| play.started_at_ms < cutoff)
                .count();
            below >= 3 || (!valid_plays.is_empty() && below == valid_plays.len())
        });

        let relevant_plays: Vec<HistoryPlay> = match stop_before_ms {
            Some(cutoff) => valid_plays
                .into_iter()
                .filter(|play| play.started_at_ms >= cutoff)
                .collect(),
            None => valid_plays,
        };

        if let Some(oldest) = relevant_plays.last().cloned() {
            let songs: BTreeSet<&String> = relevant_plays.iter().map(|play| &play.uri).collect();
            let songs: Vec<String> = songs.into_iter().cloned().collect();
            let fetched = source.tracks(&songs).await?;
            if fetched.incomplete {
                had_incomplete_metadata = true;
            }
            let rate_limited = fetched.rate_limited;
            let user = user.clone();
            let after = later.replace(oldest);
            let tracks = fetched.tracks;
            let added = with_db(db_path, move |db| {
                db.import_history_plays(&user, &relevant_plays, after.as_ref(), &tracks)
            })
            .await?;
            if added > 0 {
                total += added;
                on_added(added);
            }
            if rate_limited {
                // Halt pagination immediately so we do not hammer Spotify into an active 429
                // and so `spawn_history_import` backs off via `ATTEMPTS` without advancing cursor.
                anyhow::bail!("Spotify rate-limited song details lookup (429)");
            }
        }

        if reached_synced {
            completed_cleanly = true;
            break;
        }

        match next_page {
            None => {
                completed_cleanly = true;
                break;
            }
            Some(token) => {
                if !tokens.insert(token.clone()) {
                    // Repeated token indicates a server pagination loop; stop without advancing
                    // the cursor so we don't mistakenly treat truncation as complete.
                    break;
                }
                page_token = Some(token);
            }
        }
    }

    // Only advance the sync cursor when pagination ended cleanly and no metadata batch had
    // transient omissions. Partial pages stay committed in SQLite regardless.
    if completed_cleanly
        && !had_incomplete_metadata
        && let Some(newest_ms) = max_settled_ms
    {
        let uri = user.uri.clone();
        with_db(db_path, move |db| {
            db.mark_history_sync_complete(&uri, Utc::now().timestamp_millis(), newest_ms)
        })
        .await?;
    }
    Ok(total)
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
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicU64, Ordering};

    use anyhow::anyhow;

    use super::*;
    use crate::spotify::{FriendTrack, NamedUri};

    const T0: i64 = 1_790_000_000_000;
    const SONG: i64 = 180_000;

    /// Spotify with a fixed history; page `n` may be told to fail.
    #[derive(Default)]
    struct FakeSpotify {
        pages: Vec<Vec<HistoryPlay>>,
        failing_page: Option<usize>,
        /// Track URIs temporarily omitted from metadata (simulating item-level 503).
        incomplete_tracks: HashSet<String>,
        /// Track URIs that trigger an explicit 429 rate-limit response.
        rate_limited_tracks: HashSet<String>,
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

        async fn tracks(&self, uris: &[String]) -> Result<FetchedHistoryTracks> {
            self.songs_asked.lock().unwrap().extend_from_slice(uris);
            let mut incomplete = false;
            let mut rate_limited = false;
            let mut tracks = HashMap::new();
            for uri in uris {
                if self.rate_limited_tracks.contains(uri) {
                    incomplete = true;
                    rate_limited = true;
                    continue;
                }
                if self.incomplete_tracks.contains(uri) {
                    incomplete = true;
                    continue;
                }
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
                tracks.insert(uri.clone(), track);
            }
            Ok(FetchedHistoryTracks {
                tracks,
                incomplete,
                rate_limited,
            })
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
    async fn incremental_sync_stops_early_and_fills_new_gaps() {
        let db = TempDb::new();
        // Initial backfill across 2 pages (oldest plays far in the past).
        let hour = 60 * 60 * 1000;
        let first_run = FakeSpotify::with_pages(&[
            &[("c", T0 - hour), ("b", T0 - 2 * hour)],
            &[("a", T0 - 3 * hour)],
        ]);
        assert_eq!(
            import_history(&first_run, &db.path(), &me(), &quiet)
                .await
                .expect("first run"),
            3
        );
        assert_eq!(*first_run.asked.lock().unwrap(), vec![0, 1]);

        // Second run: new play "d" happened on phone; page 0 contains "d" plus 3 older plays
        // beyond the 15-min overlap window. Page 1 must NOT be fetched.
        let second_run = FakeSpotify::with_pages(&[
            &[
                ("d", T0),
                ("c", T0 - hour),
                ("b", T0 - 2 * hour),
                ("b0", T0 - 2 * hour - SONG),
                ("b1", T0 - 2 * hour - 2 * SONG),
            ],
            &[("a", T0 - 3 * hour)],
        ]);
        let added = import_history(&second_run, &db.path(), &me(), &quiet)
            .await
            .expect("second run");

        assert_eq!(added, 1);
        assert_eq!(*second_run.asked.lock().unwrap(), vec![0], "stopped paginating early");
        assert_eq!(
            *second_run.songs_asked.lock().unwrap(),
            vec!["spotify:track:c".to_string(), "spotify:track:d".to_string()],
            "skipped metadata lookup for old tail beyond overlap window"
        );
        assert_eq!(
            db.songs(),
            vec![
                song("a", T0 - 3 * hour),
                song("b", T0 - 2 * hour),
                song("c", T0 - hour),
                song("d", T0),
            ]
        );
    }

    #[tokio::test]
    async fn future_timestamp_never_poisons_sync_cursor() {
        let db = TempDb::new();
        let tomorrow = Utc::now().timestamp_millis() + 24 * 60 * 60 * 1000;
        let spotify = FakeSpotify::with_pages(&[&[("future", tomorrow), ("a", T0)]]);

        let added = import_history(&spotify, &db.path(), &me(), &quiet)
            .await
            .expect("sync");
        assert_eq!(added, 1);

        let cursor = Database::open(&db.path())
            .unwrap()
            .history_synced_ms(&me().uri)
            .unwrap();
        assert_eq!(cursor, Some(T0), "cursor must ignore future timestamp");
    }

    #[tokio::test]
    async fn incomplete_metadata_commits_available_plays_without_advancing_cursor() {
        let db = TempDb::new();
        let mut first = FakeSpotify::with_pages(&[&[("b", T0 + SONG), ("a", T0)]]);
        first.incomplete_tracks.insert("spotify:track:a".to_string());

        let added = import_history(&first, &db.path(), &me(), &quiet)
            .await
            .expect("partial sync");
        assert_eq!(added, 1);
        assert_eq!(
            Database::open(&db.path())
                .unwrap()
                .history_synced_ms(&me().uri)
                .unwrap(),
            None,
            "cursor must not advance while metadata was transiently incomplete"
        );

        // Next sync recovers the omitted play and advances the cursor.
        let second = FakeSpotify::with_pages(&[&[("b", T0 + SONG), ("a", T0)]]);
        let added = import_history(&second, &db.path(), &me(), &quiet)
            .await
            .expect("recovery sync");
        assert_eq!(added, 1);
        assert_eq!(db.songs(), vec![song("a", T0), song("b", T0 + SONG)]);
        assert_eq!(
            Database::open(&db.path())
                .unwrap()
                .history_synced_ms(&me().uri)
                .unwrap(),
            Some(T0 + SONG)
        );
    }

    #[tokio::test]
    async fn rate_limited_metadata_stops_immediately_without_advancing_cursor() {
        let db = TempDb::new();
        let mut spotify = FakeSpotify::with_pages(&[
            &[("c", T0 + 2 * SONG), ("b", T0 + SONG)],
            &[("a", T0)],
        ]);
        spotify
            .rate_limited_tracks
            .insert("spotify:track:b".to_string());

        let err = import_history(&spotify, &db.path(), &me(), &quiet)
            .await
            .expect_err("rate-limited metadata must abort sync so startup backoff runs");
        assert!(err.to_string().contains("429"));
        // Must NOT paginate to page 1 after page 0 hit 429.
        assert_eq!(*spotify.asked.lock().unwrap(), vec![0]);
        // Partial track from page 0 ("c") is still committed, and cursor stays unadvanced.
        assert_eq!(db.songs(), vec![song("c", T0 + 2 * SONG)]);
        assert_eq!(
            Database::open(&db.path())
                .unwrap()
                .history_synced_ms(&me().uri)
                .unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn repeated_page_token_stops_without_advancing_cursor() {
        let db = TempDb::new();
        let mut spotify = FakeSpotify::with_pages(&[&[("a", T0)]]);
        spotify.endless = true;

        import_history(&spotify, &db.path(), &me(), &quiet)
            .await
            .expect("import");

        assert!(spotify.asked.lock().unwrap().len() <= 2);
        assert_eq!(
            Database::open(&db.path())
                .unwrap()
                .history_synced_ms(&me().uri)
                .unwrap(),
            None,
            "truncated loop must not mark sync complete"
        );
    }

    #[tokio::test]
    async fn upgrading_from_legacy_done_flag_backfills_all_pages() {
        let db = TempDb::new();
        {
            let opened = Database::open(&db.path()).expect("open");
            opened
                .mark_history_import_done(&me().uri, T0)
                .expect("legacy done");
        }
        let spotify = FakeSpotify::with_pages(&[
            &[("b", T0 + SONG)],
            &[("a", T0)],
        ]);

        let added = import_history(&spotify, &db.path(), &me(), &quiet)
            .await
            .expect("upgrade backfill");

        assert_eq!(added, 2);
        assert_eq!(*spotify.asked.lock().unwrap(), vec![0, 1]);
        assert_eq!(db.songs(), vec![song("a", T0), song("b", T0 + SONG)]);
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
