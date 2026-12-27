//! Plays taken over from the account's Spotify history: what it heard before bside recorded.
//!
//! They live among the recorded plays, marked `imported`, and never cover the time bside has
//! been recording itself: there the live record knows more (playlist, skips, time heard).

use std::collections::HashMap;

use anyhow::Result;
use chrono::Utc;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};

use super::Database;
use crate::spotify::{FriendActivity, FriendTrack, FriendUser, HistoryPlay};

/// A song left for the next one sooner than this is not a play; Spotify counts the same way.
const SHORTEST_PLAY_MS: i64 = 30_000;
/// How far the start bside worked out for a play may be from the one in the history.
const SAME_START_MS: i64 = 60_000;

fn done_key(user_uri: &str) -> String {
    format!("play_history_imported:{user_uri}")
}

/// Whether a history entry is a play from before bside recorded. `next` is the entry after it,
/// `first_recorded` the account's first play bside recorded itself.
fn is_past_play(
    play: &HistoryPlay,
    next: Option<&HistoryPlay>,
    first_recorded: Option<&HistoryPlay>,
) -> bool {
    if next.is_some_and(|next| next.started_at_ms - play.started_at_ms < SHORTEST_PLAY_MS) {
        return false;
    }
    let Some(first) = first_recorded else {
        return true;
    };
    if play.started_at_ms >= first.started_at_ms {
        return false;
    }
    if play.uri != first.uri {
        return true;
    }
    // A pause moves the start bside works out. With nothing in between, the last entry before
    // the recording and the first recorded play are the same one, unless the history has a
    // better match for the latter.
    next.is_some_and(|next| {
        next.started_at_ms < first.started_at_ms
            || (next.uri == first.uri
                && next.started_at_ms - first.started_at_ms <= SAME_START_MS)
    })
}

impl Database {
    /// Stores one page of the account's Spotify history, newest play first. `later` is the play
    /// that came right after the newest one, if it is known. Returns how many plays were added.
    ///
    /// Only plays from before the first one bside recorded itself are taken. Running it again
    /// with the same page adds nothing.
    pub fn import_history_plays(
        &self,
        user: &FriendUser,
        plays: &[HistoryPlay],
        later: Option<&HistoryPlay>,
        tracks: &HashMap<String, FriendTrack>,
    ) -> Result<usize> {
        // A play ahead of the clock would make the logger take what comes next for old news.
        let now_ms = Utc::now().timestamp_millis();
        // Taken before the first read, so a play cannot be recorded in between.
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let first_recorded = self.first_recorded_play(&user.uri)?;
        let mut added = 0;
        let mut next = later;
        for play in plays {
            let after = next.replace(play);
            let Some(track) = tracks.get(&play.uri) else {
                continue;
            };
            if play.started_at_ms > now_ms || !is_past_play(play, after, first_recorded.as_ref()) {
                continue;
            }
            // The same song coming back before it could end is one play that was interrupted.
            let could_not_end_ms = track.duration_ms.unwrap_or(0) * 85 / 100;
            if self.has_recent_listen_near(
                &user.uri,
                &play.uri,
                play.started_at_ms,
                could_not_end_ms,
            )? {
                continue;
            }
            let inserted = self.insert_listen(&FriendActivity {
                timestamp: play.started_at_ms,
                playing: false,
                user: user.clone(),
                track: track.clone(),
            })?;
            if !inserted {
                continue;
            }
            // Nobody hears more of a song than the time until the next one.
            let at_most_ms = after
                .map(|after| after.started_at_ms - play.started_at_ms)
                .filter(|&gap_ms| track.duration_ms.is_some_and(|duration| gap_ms < duration));
            tx.execute(
                "
                UPDATE listen_events
                SET imported = 1, listened_ms = ?1
                WHERE user_id = (SELECT id FROM users WHERE user_uri = ?2)
                  AND track_id = (SELECT id FROM tracks WHERE track_uri = ?3)
                  AND played_at_ms = ?4
                ",
                params![at_most_ms, user.uri, play.uri, play.started_at_ms],
            )?;
            added += 1;
        }
        tx.commit()?;
        Ok(added)
    }

    fn first_recorded_play(&self, user_uri: &str) -> Result<Option<HistoryPlay>> {
        Ok(self
            .conn
            .query_row(
                "
                SELECT t.track_uri, e.played_at_ms
                FROM listen_events e
                JOIN tracks t ON t.id = e.track_id
                WHERE e.user_id = (SELECT id FROM users WHERE user_uri = ?1)
                  AND e.imported = 0
                ORDER BY e.played_at_ms ASC, e.id ASC
                LIMIT 1
                ",
                params![user_uri],
                |row| {
                    Ok(HistoryPlay {
                        uri: row.get(0)?,
                        started_at_ms: row.get(1)?,
                    })
                },
            )
            .optional()?)
    }

    /// Whether the whole Spotify history of this account has been taken over already.
    pub fn history_import_done(&self, user_uri: &str) -> Result<bool> {
        Ok(self
            .get_setting_json::<i64>(&done_key(user_uri))?
            .is_some())
    }

    pub fn mark_history_import_done(&self, user_uri: &str, now_ms: i64) -> Result<()> {
        self.set_setting_json(&done_key(user_uri), &now_ms)
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;
    use crate::db::ListenRecord;
    use crate::spotify::{NamedUri, TrackContext};
    use crate::tracker::PlayTracker;

    const MINUTE: i64 = 60_000;
    /// Every test song is this long unless it says otherwise.
    const SONG: i64 = 3 * MINUTE;
    const T0: i64 = 1_790_000_000_000;

    struct TempDb {
        dir: PathBuf,
        db: Database,
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    impl std::ops::Deref for TempDb {
        type Target = Database;
        fn deref(&self) -> &Database {
            &self.db
        }
    }

    fn temp_db() -> TempDb {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "bside_history_import_{}_{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let db = Database::open(&dir.join("test.db")).expect("open db");
        TempDb { dir, db }
    }

    fn me() -> FriendUser {
        FriendUser {
            uri: "spotify:user:me".to_string(),
            name: "Mira".to_string(),
            image_url: None,
        }
    }

    fn uri(song: &str) -> String {
        format!("spotify:track:{song}")
    }

    fn track(song: &str) -> FriendTrack {
        let artist = NamedUri {
            uri: "spotify:artist:1".to_string(),
            name: "Artist".to_string(),
        };
        FriendTrack {
            uri: uri(song),
            name: format!("Song {song}"),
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
        }
    }

    fn live(song: &str, started_at_ms: i64) -> FriendActivity {
        FriendActivity {
            timestamp: started_at_ms,
            playing: true,
            user: me(),
            track: track(song),
        }
    }

    /// Plays in the order Spotify sends them, newest first, written here as `(song, started)`.
    fn history(plays: &[(&str, i64)]) -> Vec<HistoryPlay> {
        plays
            .iter()
            .map(|(song, started_at_ms)| HistoryPlay {
                uri: uri(song),
                started_at_ms: *started_at_ms,
            })
            .collect()
    }

    fn known_tracks() -> HashMap<String, FriendTrack> {
        ["a", "b", "c", "d"]
            .into_iter()
            .map(|song| (uri(song), track(song)))
            .collect()
    }

    fn import(db: &Database, plays: &[(&str, i64)]) -> usize {
        db.import_history_plays(&me(), &history(plays), None, &known_tracks())
            .expect("import")
    }

    /// Everything stored, oldest first.
    fn stored(db: &Database) -> Vec<ListenRecord> {
        let mut all = db.query_history(None, None, None).expect("history");
        all.reverse();
        all
    }

    fn songs(db: &Database) -> Vec<(String, i64, bool)> {
        stored(db)
            .into_iter()
            .map(|r| (r.track_uri.replace("spotify:track:", ""), r.played_at_ms, r.imported))
            .collect()
    }

    fn song(name: &str, at: i64, imported: bool) -> (String, i64, bool) {
        (name.to_string(), at, imported)
    }

    #[test]
    fn a_new_account_gets_its_past_plays() {
        let db = temp_db();

        let added = import(&db, &[("b", T0 + 4 * MINUTE), ("a", T0)]);

        assert_eq!(added, 2);
        assert_eq!(
            songs(&db),
            vec![song("a", T0, true), song("b", T0 + 4 * MINUTE, true)]
        );
        let first = &stored(&db)[0];
        assert_eq!(first.user_name, "Mira");
        assert_eq!(first.track_name, "Song a");
        assert_eq!(first.artist_name, "Artist");
    }

    #[test]
    fn a_second_run_adds_nothing() {
        let db = temp_db();
        let plays = [("c", T0 + 9 * MINUTE), ("b", T0 + 4 * MINUTE), ("a", T0)];
        assert_eq!(import(&db, &plays), 3);
        let before = songs(&db);

        assert_eq!(import(&db, &plays), 0);

        assert_eq!(songs(&db), before);
    }

    #[test]
    fn a_retry_does_not_add_a_song_that_was_started_over_meanwhile() {
        let db = temp_db();
        import(&db, &[("a", T0)]);

        import(&db, &[("a", T0 + MINUTE), ("a", T0)]);

        assert_eq!(songs(&db), vec![song("a", T0, true)]);
    }

    #[test]
    fn nothing_is_claimed_about_skips_or_playlists() {
        let db = temp_db();
        import(&db, &[("b", T0 + MINUTE), ("a", T0)]);

        for play in stored(&db) {
            assert_eq!(play.was_skipped, None);
            assert_eq!(play.context_uri, None);
            assert_eq!(play.context_type, None);
        }
        let stats = db.query_stats(None, None).expect("stats");
        assert_eq!((stats.total_plays, stats.skipped_plays, stats.completed_plays), (2, 0, 0));
    }

    #[test]
    fn a_song_cut_short_by_the_next_one_does_not_count_as_heard_to_the_end() {
        let db = temp_db();
        import(&db, &[("b", T0 + MINUTE), ("a", T0)]);

        let plays = stored(&db);
        assert_eq!(plays[0].listened_ms, Some(MINUTE));
        assert_eq!(plays[1].listened_ms, None, "nothing is known about the last one");
        let stats = db.query_stats(None, None).expect("stats");
        assert_eq!(stats.total_listened_ms, MINUTE + SONG);
    }

    #[test]
    fn songs_left_within_seconds_are_not_plays() {
        let db = temp_db();
        import(&db, &[("c", T0 + 20_000), ("b", T0 + 8_000), ("a", T0)]);

        assert_eq!(songs(&db), vec![song("c", T0 + 20_000, true)]);
    }

    #[test]
    fn the_play_after_a_page_is_known_from_the_page_before() {
        let db = temp_db();
        let later = &history(&[("b", T0 + 10_000)])[0];

        let added = db
            .import_history_plays(&me(), &history(&[("a", T0)]), Some(later), &known_tracks())
            .expect("import");

        assert_eq!(added, 0);
    }

    #[test]
    fn a_song_started_again_before_it_could_end_is_one_play() {
        let db = temp_db();
        import(&db, &[("a", T0 + MINUTE), ("a", T0)]);

        assert_eq!(songs(&db), vec![song("a", T0 + MINUTE, true)]);
    }

    #[test]
    fn a_song_on_repeat_keeps_every_play() {
        let db = temp_db();
        import(&db, &[("a", T0 + 2 * SONG), ("a", T0 + SONG), ("a", T0)]);

        assert_eq!(songs(&db).len(), 3);
    }

    #[test]
    fn songs_spotify_no_longer_knows_are_left_out() {
        let db = temp_db();
        import(&db, &[("b", T0 + 4 * MINUTE), ("gone", T0)]);

        assert_eq!(songs(&db), vec![song("b", T0 + 4 * MINUTE, true)]);
    }

    #[test]
    fn a_play_bside_recorded_itself_is_not_added_again() {
        for drift in [-9_000, -400, 0, 400, 9_000] {
            let db = temp_db();
            db.insert_listen(&live("b", T0 + 10 * MINUTE)).expect("live play");

            import(&db, &[("b", T0 + 10 * MINUTE + drift), ("a", T0)]);

            assert_eq!(
                songs(&db),
                vec![song("a", T0, true), song("b", T0 + 10 * MINUTE, false)],
                "history is {drift} ms off"
            );
        }
    }

    #[test]
    fn a_song_paused_before_bside_started_is_not_added_again() {
        let db = temp_db();
        // Started at T0, paused for ten minutes, went on with bside watching.
        db.insert_listen(&live("b", T0 + 10 * MINUTE)).expect("live play");

        import(&db, &[("b", T0), ("a", T0 - 5 * MINUTE)]);

        assert_eq!(
            songs(&db),
            vec![song("a", T0 - 5 * MINUTE, true), song("b", T0 + 10 * MINUTE, false)]
        );
    }

    #[test]
    fn an_earlier_play_of_the_first_recorded_song_is_kept() {
        let db = temp_db();
        db.insert_listen(&live("b", T0 + SONG)).expect("live play");

        import(&db, &[("b", T0 + SONG + 700), ("b", T0)]);

        assert_eq!(songs(&db), vec![song("b", T0, true), song("b", T0 + SONG, false)]);
    }

    #[test]
    fn the_time_bside_recorded_itself_is_left_alone() {
        let db = temp_db();
        db.insert_listen(&live("b", T0)).expect("live play");

        import(&db, &[("d", T0 + 20 * MINUTE), ("c", T0 + 10 * MINUTE), ("a", T0 - 5 * MINUTE)]);

        assert_eq!(songs(&db), vec![song("a", T0 - 5 * MINUTE, true), song("b", T0, false)]);
    }

    #[test]
    fn a_play_from_a_device_whose_clock_runs_ahead_is_left_out() {
        let db = temp_db();
        let tomorrow = Utc::now().timestamp_millis() + 24 * 60 * MINUTE;

        import(&db, &[("b", tomorrow), ("a", T0)]);

        assert_eq!(songs(&db), vec![song("a", T0, true)]);
    }

    #[test]
    fn a_friends_plays_do_not_hold_the_import_back() {
        let db = temp_db();
        let mut friend = live("c", T0 - 60 * MINUTE);
        friend.user.uri = "spotify:user:friend".to_string();
        db.insert_listen(&friend).expect("friend play");

        assert_eq!(import(&db, &[("a", T0)]), 1);
    }

    #[test]
    fn the_logger_goes_on_with_an_imported_song_instead_of_adding_it() {
        let db = temp_db();
        import(&db, &[("b", T0 + 5 * MINUTE), ("a", T0)]);
        let mut tracker = PlayTracker::new(Vec::new(), 0, 25_000);

        // The same song, still playing, with a start a few seconds off; then the next one.
        let now = T0 + 6 * MINUTE;
        tracker.process_activity(&db, live("b", T0 + 5 * MINUTE + 3_000), now);
        let next = T0 + 5 * MINUTE + SONG;
        tracker.process_activity(&db, live("c", next), next);

        assert_eq!(
            songs(&db),
            vec![
                song("a", T0, true),
                song("b", T0 + 5 * MINUTE, true),
                song("c", next, false),
            ]
        );
    }

    #[test]
    fn starting_a_new_song_does_not_judge_an_imported_one() {
        let db = temp_db();
        import(&db, &[("b", T0 + 20 * MINUTE), ("a", T0)]);
        let mut tracker = PlayTracker::new(Vec::new(), 0, 25_000);

        let start = T0 + 21 * MINUTE;
        tracker.process_activity(&db, live("c", start), start);

        assert!(stored(&db).iter().all(|play| play.was_skipped.is_none()));
    }

    #[test]
    fn the_repair_command_leaves_imported_plays_alone() {
        let db = temp_db();
        import(&db, &[("c", T0 + 2 * SONG), ("b", T0 + SONG), ("b", T0)]);
        let before = songs(&db);

        db.repair_duplicate_listens_and_skips().expect("repair");

        assert_eq!(songs(&db), before);
        assert!(stored(&db).iter().all(|play| play.was_skipped.is_none()));
    }

    #[test]
    fn stats_say_how_many_plays_came_from_spotify() {
        let db = temp_db();
        db.insert_listen(&live("c", T0 + 20 * MINUTE)).expect("live play");
        import(&db, &[("b", T0 + 5 * MINUTE), ("a", T0)]);

        let stats = db.query_stats(None, None).expect("stats");

        assert_eq!((stats.total_plays, stats.imported_plays), (3, 2));
    }

    #[test]
    fn knowing_your_past_does_not_make_you_the_first_to_play_a_song() {
        let db = temp_db();
        for (song, at) in [("a", T0 + 10 * MINUTE), ("b", T0 + 20 * MINUTE)] {
            let mut friend = live(song, at);
            friend.user = FriendUser {
                uri: "spotify:user:friend".to_string(),
                name: "Theo".to_string(),
                image_url: None,
            };
            db.insert_listen(&friend).expect("friend play");
        }
        db.insert_listen(&live("b", T0 + 30 * MINUTE)).expect("live play");
        import(&db, &[("a", T0)]);

        let report = db.query_overlap(None, &[]).expect("overlap");

        // Theo may have played "a" long before too; bside only knows it of its own account.
        let mut firsts: Vec<_> = report
            .shared_tracks
            .iter()
            .map(|t| (t.track_name.as_str(), t.first_player_name.as_deref()))
            .collect();
        firsts.sort();
        assert_eq!(firsts, vec![("Song a", None), ("Song b", Some("Theo"))]);
        assert_eq!(report.trendsetter_leaderboard, vec![("Theo".to_string(), 1)]);
    }

    #[test]
    fn listening_sources_leave_out_plays_without_a_known_one() {
        let db = temp_db();
        let mut from_album = live("c", T0 + 20 * MINUTE);
        from_album.track.context = Some(TrackContext {
            uri: "spotify:album:1".to_string(),
            name: "Album".to_string(),
            index: None,
            context_type: "album".to_string(),
            owner: None,
            is_private: false,
            image_url: None,
        });
        db.insert_listen(&from_album).expect("live play");
        import(&db, &[("b", T0 + 5 * MINUTE), ("a", T0)]);

        let stats = db.query_stats(None, None).expect("stats");

        assert_eq!(stats.context_breakdown, vec![("album".to_string(), 1)]);
    }

    #[test]
    fn the_import_is_done_once_per_account() {
        let db = temp_db();
        assert!(!db.history_import_done("spotify:user:me").expect("read"));

        db.mark_history_import_done("spotify:user:me", T0).expect("mark");

        assert!(db.history_import_done("spotify:user:me").expect("read"));
        assert!(!db.history_import_done("spotify:user:other").expect("read"));
    }

    #[test]
    fn a_database_from_an_older_bside_gets_the_new_column() {
        let db = temp_db();
        db.insert_listen(&live("a", T0)).expect("live play");
        let path = db.dir.join("test.db");
        db.conn
            .execute_batch(
                "DROP VIEW listens;
                 DROP INDEX IF EXISTS idx_listen_events_user_track_nonskipped_time;
                 DROP INDEX IF EXISTS idx_listen_events_completed_time;
                 ALTER TABLE listen_events DROP COLUMN imported;
                 DELETE FROM schema_meta WHERE key IN ('listen_events_imported', 'dashboard_read_indexes_v4', 'dashboard_read_indexes_v5');",
            )
            .expect("back to the old schema");

        let reopened = Database::open(&path).expect("reopen");

        assert_eq!(songs(&reopened), vec![song("a", T0, false)]);
        let in_view: i64 = reopened
            .conn
            .query_row("SELECT imported FROM listens", [], |row| row.get(0))
            .expect("column in the view");
        assert_eq!(in_view, 0);
    }
}
