//! Plays synced from the account's Spotify history: both pre-bside listens and gaps when bside
//! was closed (e.g. listening on a phone or another device).
//!
//! They live among the recorded plays, marked `imported = 1`, and never duplicate or overwrite
//! live-recorded listens (`imported = 0`), which carry richer metadata (playlist context, skips,
//! and exact time listened).

use std::collections::HashMap;

use anyhow::Result;
use chrono::Utc;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};

use super::Database;
use super::listens::upsert_user_conn;
use crate::extended_history::{ExtendedHistoryPlay, ExtendedImportReport};
use crate::spotify::{FriendActivity, FriendTrack, FriendUser, HistoryPlay};

/// A song left for the next one sooner than this is not a play; Spotify counts the same way.
pub(crate) const SHORTEST_PLAY_MS: i64 = 30_000;
/// Fallback deduplication window when a track's duration is unknown.
pub(crate) const SAME_START_MS: i64 = 60_000;
/// Pure clock-drift / timestamp-jitter window that always deduplicates same-track starts.
const JITTER_DEDUPE_MS: i64 = 20_000;
/// Longest pause before resuming into a live-recorded play that still counts as the same listen.
const PAUSE_RESUME_MAX_MS: i64 = 2 * 60 * 60 * 1000;
/// Margin before a live play's `ended_at_ms` so a genuine back-to-back repeat is never absorbed.
pub(crate) const LIVE_SPAN_TAIL_GUARD_MS: i64 = 15_000;
/// Defer importing the very newest Herodotus revision until it is older than this, so an
/// in-progress track that may be skipped in 5 seconds (or logged live by PlayTracker) settles.
pub(crate) const SETTLE_WINDOW_MS: i64 = 60_000;

fn done_key(user_uri: &str) -> String {
    format!("play_history_imported:{user_uri}")
}

fn synced_ms_key(user_uri: &str) -> String {
    format!("play_history_synced_ms:{user_uri}")
}

const TRACK_ENRICH_CURSOR_KEY: &str = "track_metadata_enrich_cursor_id";

/// Same-track deduplication window around a play's start timestamp.
///
/// Uses 85% of the track's known duration so start-time jitter or mid-track restarts deduplicate,
/// while legitimate back-to-back repeats (even on short tracks like 45s interludes) are kept.
pub(crate) fn track_dedupe_window_ms(duration_ms: Option<i64>) -> i64 {
    match duration_ms.filter(|&d| d > 0) {
        Some(d) => (d.saturating_mul(85) / 100).max(1),
        None => SAME_START_MS,
    }
}

struct NextListen {
    track_uri: String,
    played_at_ms: i64,
    imported: bool,
}

impl Database {
    /// Stores one page of the account's Spotify history, newest play first. `later` is the play
    /// that came right after the newest one, if it is known. Returns how many plays were added.
    ///
    /// Backfills both pre-bside plays and listening gaps while bside was closed, while strictly
    /// preserving all live-recorded plays (`imported = 0`) and deduplicating against both live
    /// and previously imported plays. Running it again with the same page adds nothing.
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
        self.with_data_write_tx(|db| {
            let mut added = 0;
            let mut next = later;
            for play in plays {
                // Skip invalid/future timestamps BEFORE updating `next` so a future entry never
                // pollutes `after` or bypasses the settle window for the preceding play.
                if play.started_at_ms <= 0 || play.started_at_ms > now_ms {
                    continue;
                }
                let raw_after = next.replace(play);
                let Some(track) = tracks.get(&play.uri) else {
                    continue;
                };
                // Only treat `after` as chronologically following `play` when ordered properly.
                let after = raw_after.filter(|a| a.started_at_ms >= play.started_at_ms);
                if after
                    .is_some_and(|after| after.started_at_ms - play.started_at_ms < SHORTEST_PLAY_MS)
                {
                    continue;
                }
                // Defer brand-new unsettled newest revision so a quick skip or live PlayTracker
                // observation resolves first.
                if after.is_none() && now_ms.saturating_sub(play.started_at_ms) < SETTLE_WINDOW_MS
                {
                    continue;
                }

                // 1. Same track near this start time (respecting intervening plays of other songs).
                let window_ms = track_dedupe_window_ms(track.duration_ms);
                if db.has_same_track_duplicate_near(
                    &user.uri,
                    &play.uri,
                    play.started_at_ms,
                    window_ms,
                    after,
                )? {
                    continue;
                }

                // 2. Falls strictly inside an already-recorded live play's [played_at_ms, ended_at_ms)
                //    span (e.g. a live play that was paused and resumed, or is still actively playing).
                if db.has_live_play_spanning(&user.uri, &play.uri, play.started_at_ms, now_ms)? {
                    continue;
                }

                // 3. Paused before bside started/resumed watching: if the very next recorded play is
                //    a live listen of this exact song within PAUSE_RESUME_MAX_MS and nothing in the
                //    history separates or already accounts for it, treat them as one listen.
                let next_db = db.next_listen_after(&user.uri, play.started_at_ms)?;
                if let Some(ref next_listen) = next_db
                    && !next_listen.imported
                    && next_listen.track_uri == play.uri
                    && next_listen.played_at_ms - play.started_at_ms <= PAUSE_RESUME_MAX_MS
                {
                    let after_separates_or_accounts = after.is_some_and(|after| {
                        after.started_at_ms < next_listen.played_at_ms
                            || (after.uri == next_listen.track_uri
                                && (after.started_at_ms - next_listen.played_at_ms).abs()
                                    <= window_ms)
                    });
                    if !after_separates_or_accounts {
                        continue;
                    }
                }

                let inserted = db.insert_listen(&FriendActivity {
                    timestamp: play.started_at_ms,
                    playing: false,
                    user: user.clone(),
                    track: track.clone(),
                })?;
                if !inserted {
                    continue;
                }

                // Nobody hears more of a song than the time until the next one.
                let next_start_ms = match (
                    after.map(|a| a.started_at_ms),
                    next_db.as_ref().map(|n| n.played_at_ms),
                ) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (a, b) => a.or(b),
                };
                let at_most_ms = next_start_ms
                    .map(|next_ms| next_ms - play.started_at_ms)
                    .filter(|&gap_ms| {
                        gap_ms > 0 && track.duration_ms.is_some_and(|duration| gap_ms < duration)
                    });
                db.conn.execute(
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
            Ok(added)
        })
    }

    /// Checks whether an existing listen of `(user_uri, track_uri)` within `window_ms` represents
    /// the same play. Beyond `JITTER_DEDUPE_MS`, an intervening play of a *different* song
    /// strictly between the two starts proves they are two separate listens.
    fn has_same_track_duplicate_near(
        &self,
        user_uri: &str,
        track_uri: &str,
        played_at_ms: i64,
        window_ms: i64,
        after: Option<&HistoryPlay>,
    ) -> Result<bool> {
        let w = window_ms.unsigned_abs().min(i64::MAX as u64) as i64;
        let lo = played_at_ms.saturating_sub(w);
        let hi = played_at_ms.saturating_add(w);
        let mut stmt = self.conn.prepare_cached(
            "
            SELECT e.played_at_ms
            FROM listen_events e
            WHERE e.user_id = (SELECT id FROM users WHERE user_uri = ?1)
              AND e.track_id = (SELECT id FROM tracks WHERE track_uri = ?2)
              AND e.played_at_ms BETWEEN ?3 AND ?4
            ",
        )?;
        let matches: Vec<i64> = stmt
            .query_map(params![user_uri, track_uri, lo, hi], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        for existing_ms in matches {
            let diff = (existing_ms - played_at_ms).abs();
            if diff <= JITTER_DEDUPE_MS {
                return Ok(true);
            }
            // Check if another song intervened between the two starts.
            let (earlier, later) = if existing_ms < played_at_ms {
                (existing_ms, played_at_ms)
            } else {
                (played_at_ms, existing_ms)
            };
            let separated_by_history = after.is_some_and(|a| {
                a.uri != track_uri && a.started_at_ms > earlier && a.started_at_ms < later
            });
            if separated_by_history {
                continue;
            }
            if !self.has_other_track_between(user_uri, track_uri, earlier, later)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn has_other_track_between(
        &self,
        user_uri: &str,
        track_uri: &str,
        earlier_ms: i64,
        later_ms: i64,
    ) -> Result<bool> {
        let found: Option<i64> = self
            .conn
            .prepare_cached(
                "
                SELECT 1
                FROM listen_events e
                JOIN tracks t ON t.id = e.track_id
                WHERE e.user_id = (SELECT id FROM users WHERE user_uri = ?1)
                  AND e.played_at_ms > ?2
                  AND e.played_at_ms < ?3
                  AND t.track_uri <> ?4
                LIMIT 1
                ",
            )?
            .query_row(params![user_uri, earlier_ms, later_ms, track_uri], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(found.is_some())
    }

    /// Atomically inserts a live listen (`activity.playing == true`), replacing any provisional
    /// `imported = 1` duplicate of the same listen that a background sync may have recorded just
    /// before `PlayTracker` observed it.
    ///
    /// Respects short-track repeat windows (`track_dedupe_window_ms`) and intervening songs so
    /// legitimate earlier plays of short tracks or quick replays separated by another track are
    /// never deleted. If `insert_listen` fails, the transaction rolls back and preserves any
    /// imported row.
    pub fn insert_live_listen_replacing_imported(&self, activity: &FriendActivity) -> Result<bool> {
        if activity.track.uri.starts_with(crate::spotify::SPOTIFY_VOICE_CLIP_PREFIX) {
            return Ok(false);
        }
        if !activity.playing {
            return self.insert_listen(activity);
        }

        self.with_data_write_tx(|db| {
            let window_ms = track_dedupe_window_ms(activity.duration_ms()).min(SAME_START_MS);
            let lo = activity.timestamp.saturating_sub(window_ms);
            let hi = activity.timestamp.saturating_add(window_ms);

            let candidates: Vec<(i64, i64)> = {
                let mut stmt = db.conn.prepare_cached(
                    "
                    SELECT e.id, e.played_at_ms
                    FROM listen_events e
                    WHERE e.user_id = (SELECT id FROM users WHERE user_uri = ?1)
                      AND e.track_id = (SELECT id FROM tracks WHERE track_uri = ?2)
                      AND e.imported = 1
                      AND e.played_at_ms BETWEEN ?3 AND ?4
                    ",
                )?;
                stmt.query_map(
                    params![&activity.user.uri, &activity.track.uri, lo, hi],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?
            };

            let mut ids_to_delete = Vec::new();
            for (id, existing_ms) in candidates {
                let diff = (existing_ms - activity.timestamp).abs();
                if diff <= JITTER_DEDUPE_MS {
                    ids_to_delete.push(id);
                    continue;
                }
                let (earlier, later) = if existing_ms < activity.timestamp {
                    (existing_ms, activity.timestamp)
                } else {
                    (activity.timestamp, existing_ms)
                };
                if !db.has_other_track_between(
                    &activity.user.uri,
                    &activity.track.uri,
                    earlier,
                    later,
                )? {
                    ids_to_delete.push(id);
                }
            }

            if !ids_to_delete.is_empty() {
                let mut del = db
                    .conn
                    .prepare_cached("DELETE FROM listen_events WHERE id = ?1")?;
                for id in ids_to_delete {
                    del.execute(params![id])?;
                }
            }

            db.insert_listen(activity)
        })
    }

    /// True if a live-recorded listen (`imported = 0`) of this track covers `started_at_ms`
    /// well before its `ended_at_ms` (or is an active live play still in progress).
    fn has_live_play_spanning(
        &self,
        user_uri: &str,
        track_uri: &str,
        started_at_ms: i64,
        now_ms: i64,
    ) -> Result<bool> {
        let lo = started_at_ms.saturating_sub(PAUSE_RESUME_MAX_MS);
        let min_end = started_at_ms.saturating_add(LIVE_SPAN_TAIL_GUARD_MS);
        let active_floor = now_ms.saturating_sub(PAUSE_RESUME_MAX_MS);
        let found: Option<i64> = self
            .conn
            .query_row(
                "
                SELECT 1
                FROM listen_events
                WHERE user_id = (SELECT id FROM users WHERE user_uri = ?1)
                  AND track_id = (SELECT id FROM tracks WHERE track_uri = ?2)
                  AND imported = 0
                  AND played_at_ms BETWEEN ?3 AND ?4
                  AND (
                        (ended_at_ms IS NOT NULL AND ended_at_ms > ?5)
                     OR (ended_at_ms IS NULL AND is_playing_seen = 1 AND played_at_ms >= ?6)
                  )
                LIMIT 1
                ",
                params![user_uri, track_uri, lo, started_at_ms, min_end, active_floor],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    fn next_listen_after(&self, user_uri: &str, after_ms: i64) -> Result<Option<NextListen>> {
        Ok(self
            .conn
            .query_row(
                "
                SELECT t.track_uri, e.played_at_ms, e.imported
                FROM listen_events e
                JOIN tracks t ON t.id = e.track_id
                WHERE e.user_id = (SELECT id FROM users WHERE user_uri = ?1)
                  AND e.played_at_ms > ?2
                ORDER BY e.played_at_ms ASC, e.id ASC
                LIMIT 1
                ",
                params![user_uri, after_ms],
                |row| {
                    let imported_int: i64 = row.get(2)?;
                    Ok(NextListen {
                        track_uri: row.get(0)?,
                        played_at_ms: row.get(1)?,
                        imported: imported_int != 0,
                    })
                },
            )
            .optional()?)
    }

    /// Whether the initial Spotify history backfill has been marked done for this account.
    #[allow(dead_code)]
    pub fn history_import_done(&self, user_uri: &str) -> Result<bool> {
        Ok(self
            .get_setting_json::<i64>(&done_key(user_uri))?
            .is_some())
    }

    #[allow(dead_code)]
    pub fn mark_history_import_done(&self, user_uri: &str, now_ms: i64) -> Result<()> {
        self.set_setting_json(&done_key(user_uri), &now_ms)
    }

    /// Timestamp (ms) of the newest Spotify history entry already synced for this account.
    ///
    /// Returns `None` for new accounts, for legacy accounts upgrading from the one-time
    /// `play_history_imported` flag, or if a previously stored cursor was corrupted into the
    /// future (self-healing).
    pub fn history_synced_ms(&self, user_uri: &str) -> Result<Option<i64>> {
        let now_ms = Utc::now().timestamp_millis();
        Ok(self
            .get_setting_json::<i64>(&synced_ms_key(user_uri))?
            .filter(|&ms| ms > 0 && ms <= now_ms.saturating_add(SETTLE_WINDOW_MS)))
    }

    /// Records a completed sync pass, advancing the synced-play cursor monotonically while
    /// clamping out future timestamps and keeping the legacy flag populated.
    pub fn mark_history_sync_complete(
        &self,
        user_uri: &str,
        now_ms: i64,
        newest_play_ms: i64,
    ) -> Result<()> {
        let done = done_key(user_uri);
        let synced = synced_ms_key(user_uri);
        let safe_newest = newest_play_ms.min(now_ms);
        let wall_now_ms = Utc::now().timestamp_millis();
        self.with_disjoint_write(super::cache_sync::DisjointTable::Auxiliary, |conn| {
            let run = |c: &rusqlite::Connection| -> Result<()> {
                let raw_prev: Option<String> = c
                    .query_row(
                        "SELECT value FROM app_settings WHERE key = ?1",
                        params![&synced],
                        |row| row.get(0),
                    )
                    .optional()?;
                let prev_synced = raw_prev
                    .and_then(|s| serde_json::from_str::<i64>(&s).ok())
                    .filter(|&ms| ms > 0 && ms <= wall_now_ms.saturating_add(SETTLE_WINDOW_MS));
                let next_synced = prev_synced.map_or(safe_newest, |prev| prev.max(safe_newest));
                let done_json = serde_json::to_string(&now_ms)?;
                let synced_json = serde_json::to_string(&next_synced)?;
                for (key, json) in [(&done, done_json), (&synced, synced_json)] {
                    c.execute(
                        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value
                         WHERE value <> excluded.value",
                        params![key, json],
                    )?;
                }
                Ok(())
            };
            if conn.is_autocommit() {
                let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
                run(&tx)?;
                tx.commit()?;
            } else {
                run(conn)?;
            }
            Ok(())
        })
    }

    /// Imports plays parsed from a local Spotify Extended Streaming History export in chunked
    /// SQLite transactions (releasing the write lock every chunk so playback and UI reads stay
    /// responsive even for 50k–200k plays).
    ///
    /// Uses an O(N log N) sorted merge (no O(N^2) shifts), respects intervening songs between
    /// short plays, and revalidates inside each write transaction against any concurrent live
    /// writes that arrived after the initial snapshot.
    pub fn import_extended_history_plays(
        &self,
        user: &FriendUser,
        mut plays: Vec<ExtendedHistoryPlay>,
        mut report: ExtendedImportReport,
    ) -> Result<ExtendedImportReport> {
        const CHUNK_SIZE: usize = 2_000;

        if plays.is_empty() {
            return Ok(report);
        }

        #[derive(Clone, Copy)]
        struct ExistingPlay {
            played_at_ms: i64,
            ended_at_ms: Option<i64>,
            duration_ms: Option<i64>,
            imported: bool,
        }

        // Snapshot existing plays + max event id for this user once for O(log N) dedupe.
        let mut existing_by_track: HashMap<String, Vec<ExistingPlay>> = HashMap::new();
        let mut timeline_all: Vec<(i64, String)> = Vec::new();
        let mut snapshot_max_id: i64 = 0;
        {
            let mut stmt = self.conn.prepare(
                "
                SELECT e.id, t.track_uri, e.played_at_ms, e.ended_at_ms, t.duration_ms, e.imported
                FROM listen_events e
                JOIN tracks t ON t.id = e.track_id
                WHERE e.user_id = (SELECT id FROM users WHERE user_uri = ?1)
                ORDER BY t.track_uri ASC, e.played_at_ms ASC
                ",
            )?;
            let mut rows = stmt.query(params![user.uri])?;
            while let Some(row) = rows.next()? {
                let id: i64 = row.get(0)?;
                if id > snapshot_max_id {
                    snapshot_max_id = id;
                }
                let track_uri: String = row.get(1)?;
                let played_at_ms: i64 = row.get(2)?;
                let ended_at_ms: Option<i64> = row.get(3)?;
                let duration_ms: Option<i64> = row.get(4)?;
                let imported: i64 = row.get(5)?;
                timeline_all.push((played_at_ms, track_uri.clone()));
                existing_by_track
                    .entry(track_uri)
                    .or_default()
                    .push(ExistingPlay {
                        played_at_ms,
                        ended_at_ms,
                        duration_ms,
                        imported: imported != 0,
                    });
            }
        }

        // Build global timeline (existing + uploaded) so intervening songs separate quick replays.
        for play in &plays {
            timeline_all.push((play.played_at_ms, play.track_uri.clone()));
        }
        timeline_all.sort_by_key(|a| a.0);

        fn has_other_track_in_timeline(
            timeline: &[(i64, String)],
            track_uri: &str,
            earlier_ms: i64,
            later_ms: i64,
        ) -> bool {
            let start = timeline.partition_point(|(ts, _)| *ts <= earlier_ms);
            for (ts, uri) in &timeline[start..] {
                if *ts >= later_ms {
                    break;
                }
                if uri != track_uri {
                    return true;
                }
            }
            false
        }

        fn is_duplicate_of(
            cand: &ExtendedHistoryPlay,
            existing: &ExistingPlay,
            timeline: &[(i64, String)],
        ) -> bool {
            let diff = (cand.played_at_ms - existing.played_at_ms).abs();
            if diff <= JITTER_DEDUPE_MS {
                return true;
            }
            let (earlier, later) = if existing.played_at_ms < cand.played_at_ms {
                (existing.played_at_ms, cand.played_at_ms)
            } else {
                (cand.played_at_ms, existing.played_at_ms)
            };
            if !existing.imported {
                // Compare against a live-recorded play: use real duration if known, else 60s.
                let window = track_dedupe_window_ms(existing.duration_ms);
                if diff <= window
                    && !has_other_track_in_timeline(timeline, &cand.track_uri, earlier, later)
                {
                    return true;
                }
                // Check live play span (e.g. paused/resumed live play).
                if let Some(end_ms) = existing.ended_at_ms
                    && cand.played_at_ms >= existing.played_at_ms
                    && cand.played_at_ms.saturating_add(LIVE_SPAN_TAIL_GUARD_MS) < end_ms
                {
                    return true;
                }
                existing.played_at_ms >= cand.played_at_ms
                    && existing.played_at_ms.saturating_add(LIVE_SPAN_TAIL_GUARD_MS)
                        < cand.ended_at_ms
            } else {
                let window = match existing.duration_ms.filter(|&d| d > 0) {
                    Some(d) => track_dedupe_window_ms(Some(d)),
                    None => {
                        let existing_span = existing
                            .ended_at_ms
                            .map(|end| (end - existing.played_at_ms).max(0))
                            .unwrap_or(0);
                        let effective = existing_span.max(cand.listened_ms);
                        track_dedupe_window_ms(Some(effective)).min(SAME_START_MS)
                    }
                };
                diff <= window
                    && !has_other_track_in_timeline(timeline, &cand.track_uri, earlier, later)
            }
        }

        // Process chronologically per track using append-only per-track accepted vecs (O(N log N)).
        plays.sort_by(|a, b| {
            a.track_uri
                .cmp(&b.track_uri)
                .then_with(|| a.played_at_ms.cmp(&b.played_at_ms))
        });

        let mut accepted: Vec<ExtendedHistoryPlay> = Vec::with_capacity(plays.len());
        let mut current_track = String::new();
        let mut current_track_has_live = false;
        let mut accepted_for_track: Vec<ExistingPlay> = Vec::new();

        for play in plays {
            if play.track_uri != current_track {
                current_track.clone_from(&play.track_uri);
                current_track_has_live = existing_by_track
                    .get(&play.track_uri)
                    .is_some_and(|list| list.iter().any(|e| !e.imported));
                accepted_for_track.clear();
            }

            let mut dup = false;

            // 1. Check against immutable pre-existing DB listens for this track via binary search.
            // Use the live-play scan bound whenever the track has any live (`imported = 0`) row
            // so an interleaved imported row never terminates the scan before an overlapping live play.
            if let Some(existing_list) = existing_by_track.get(&play.track_uri) {
                let max_lookback = if current_track_has_live {
                    PAUSE_RESUME_MAX_MS
                } else {
                    SAME_START_MS
                };
                let max_lookahead = if current_track_has_live {
                    play.listened_ms.max(PAUSE_RESUME_MAX_MS)
                } else {
                    SAME_START_MS
                };

                let pos = existing_list.partition_point(|e| e.played_at_ms < play.played_at_ms);
                let mut back = pos;
                while back > 0 {
                    back -= 1;
                    let prev = &existing_list[back];
                    if is_duplicate_of(&play, prev, &timeline_all) {
                        dup = true;
                        break;
                    }
                    if play.played_at_ms - prev.played_at_ms > max_lookback {
                        break;
                    }
                }
                if !dup {
                    for next in &existing_list[pos..] {
                        if is_duplicate_of(&play, next, &timeline_all) {
                            dup = true;
                            break;
                        }
                        if next.played_at_ms - play.played_at_ms > max_lookahead {
                            break;
                        }
                    }
                }
            }

            // 2. Check against already-accepted entries from this same upload (sorted ASC -> O(1) tail scan).
            if !dup {
                for prev in accepted_for_track.iter().rev() {
                    if is_duplicate_of(&play, prev, &timeline_all) {
                        dup = true;
                        break;
                    }
                    if play.played_at_ms - prev.played_at_ms > SAME_START_MS {
                        break;
                    }
                }
            }

            if dup {
                report.skipped_duplicates += 1;
                continue;
            }

            accepted_for_track.push(ExistingPlay {
                played_at_ms: play.played_at_ms,
                ended_at_ms: Some(play.ended_at_ms),
                duration_ms: None,
                imported: true,
            });
            accepted.push(play);
        }

        if accepted.is_empty() {
            return Ok(report);
        }

        // Sort accepted plays chronologically before writing in chunks so WAL locality is crisp.
        accepted.sort_by_key(|p| p.played_at_ms);
        let now_ms = Utc::now().timestamp_millis();
        let mut concurrent_by_track: HashMap<String, Vec<ExistingPlay>> = HashMap::new();
        let mut last_checked_id = snapshot_max_id;

        for chunk in accepted.chunks(CHUNK_SIZE) {
            self.with_data_write_tx(|db| {
                let tx = &db.conn;
                let user_id = upsert_user_conn(tx, &user.uri, &user.name)?;

                // Revalidate inside the write transaction against any concurrent live plays or
                // background syncs that committed after the initial snapshot.
                {
                    let mut stmt = tx.prepare_cached(
                        "
                        SELECT e.id, t.track_uri, e.played_at_ms, e.ended_at_ms, t.duration_ms, e.imported
                        FROM listen_events e
                        JOIN tracks t ON t.id = e.track_id
                        WHERE e.user_id = ?1 AND e.id > ?2
                        ORDER BY e.id ASC
                        ",
                    )?;
                    let mut rows = stmt.query(params![user_id, last_checked_id])?;
                    while let Some(row) = rows.next()? {
                        let id: i64 = row.get(0)?;
                        if id > last_checked_id {
                            last_checked_id = id;
                        }
                        let track_uri: String = row.get(1)?;
                        let played_at_ms: i64 = row.get(2)?;
                        let ended_at_ms: Option<i64> = row.get(3)?;
                        let duration_ms: Option<i64> = row.get(4)?;
                        let imported: i64 = row.get(5)?;
                        concurrent_by_track
                            .entry(track_uri)
                            .or_default()
                            .push(ExistingPlay {
                                played_at_ms,
                                ended_at_ms,
                                duration_ms,
                                imported: imported != 0,
                            });
                    }
                }

                let mut track_ids: HashMap<&str, i64> = HashMap::with_capacity(chunk.len());

                for play in chunk {
                    if let Some(fresh) = concurrent_by_track.get(&play.track_uri)
                        && fresh
                            .iter()
                            .any(|e| is_duplicate_of(play, e, &timeline_all))
                    {
                        report.skipped_duplicates += 1;
                        continue;
                    }

                    let track_id = if let Some(&id) = track_ids.get(play.track_uri.as_str()) {
                        id
                    } else {
                        let id = upsert_extended_track_conn(
                            tx,
                            &play.track_uri,
                            &play.track_name,
                            &play.artist_name,
                            play.album_name.as_deref(),
                        )?;
                        track_ids.insert(play.track_uri.as_str(), id);
                        id
                    };

                    let was_skipped_val = play.was_skipped.map(|b| if b { 1i64 } else { 0i64 });
                    let rows = tx
                        .prepare_cached(
                            "
                            INSERT OR IGNORE INTO listen_events (
                                played_at_ms, logged_at_ms,
                                user_id, track_id, context_id,
                                popularity, is_playing_seen,
                                ended_at_ms, listened_ms, was_skipped,
                                inferred_repeat, imported
                            ) VALUES (?1, ?2, ?3, ?4, NULL, NULL, 0, ?5, ?6, ?7, 0, 1)
                            ",
                        )?
                        .execute(params![
                            play.played_at_ms,
                            now_ms,
                            user_id,
                            track_id,
                            play.ended_at_ms,
                            play.listened_ms,
                            was_skipped_val,
                        ])?;
                    if rows > 0 {
                        report.imported += 1;
                    } else {
                        report.skipped_duplicates += 1;
                    }
                }

                // Advance last_checked_id past rows we just inserted so the next chunk only sees
                // external concurrent writers.
                let max_id_now: i64 = tx.query_row(
                    "SELECT COALESCE(MAX(id), 0) FROM listen_events WHERE user_id = ?1",
                    params![user_id],
                    |row| row.get(0),
                )?;
                if max_id_now > last_checked_id {
                    last_checked_id = max_id_now;
                }

                Ok(())
            })?;
        }

        // Reset metadata enrichment cursor so the background worker picks up newly imported tracks.
        if report.imported > 0 {
            let _ = self.reset_track_enrich_cursor();
        }

        Ok(report)
    }

    pub fn track_enrich_cursor(&self) -> Result<i64> {
        Ok(self
            .get_setting_json::<i64>(TRACK_ENRICH_CURSOR_KEY)?
            .unwrap_or(0)
            .max(0))
    }

    pub fn set_track_enrich_cursor(&self, cursor_id: i64) -> Result<()> {
        self.set_setting_json(TRACK_ENRICH_CURSOR_KEY, &cursor_id.max(0))
    }

    pub fn reset_track_enrich_cursor(&self) -> Result<()> {
        self.set_setting_json(TRACK_ENRICH_CURSOR_KEY, &0i64)
    }

    /// Keyset-paginated track URIs missing Spotify metadata (`artist_uri`, `cover_url`, or
    /// `duration_ms`), prioritizing missing `artist_uri` and advancing deterministically by `id`
    /// so tracks permanently lacking artwork never stall enrichment for 20k+ track imports.
    pub fn tracks_missing_metadata_after(
        &self,
        after_id: i64,
        limit: usize,
    ) -> Result<Vec<(i64, String)>> {
        let mut stmt = self.conn.prepare(
            "
            SELECT t.id, t.track_uri
            FROM tracks t
            WHERE t.id > ?1
              AND t.item_type = 'track'
              AND t.track_uri LIKE 'spotify:track:%'
              AND (
                    t.artist_uri IS NULL OR t.artist_uri = ''
                 OR t.cover_url IS NULL OR t.cover_url = ''
                 OR t.duration_ms IS NULL OR t.duration_ms <= 0
              )
            ORDER BY t.id ASC
            LIMIT ?2
            ",
        )?;
        let rows = stmt.query_map(params![after_id, limit as i64], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(Into::into)
    }

    /// Enriches existing `tracks` rows with Spotify-verified metadata without ever overwriting
    /// real names/durations with placeholders (`track_uri`, `"Unknown Artist"`, or `<= 0` ms).
    pub fn update_track_metadata_batch(
        &self,
        tracks: &HashMap<String, FriendTrack>,
    ) -> Result<usize> {
        if tracks.is_empty() {
            return Ok(0);
        }
        self.with_data_write_tx(|db| {
            let tx = &db.conn;
            let mut updated = 0usize;
            for track in tracks.values() {
                let clean_name = {
                    let n = track.name.trim();
                    (!n.is_empty() && n != track.uri).then_some(n)
                };
                let all_artists = if !track.artists.is_empty() {
                    track
                        .artists
                        .iter()
                        .map(|a| a.name.trim())
                        .filter(|s| !s.is_empty() && *s != "Unknown Artist")
                        .collect::<Vec<_>>()
                        .join(", ")
                } else {
                    track
                        .artist
                        .as_ref()
                        .map(|a| a.name.trim())
                        .filter(|s| !s.is_empty() && *s != "Unknown Artist")
                        .unwrap_or("")
                        .to_string()
                };
                let artist_name = track
                    .artist
                    .as_ref()
                    .map(|a| a.name.trim())
                    .filter(|s| !s.is_empty() && *s != "Unknown Artist")
                    .or_else(|| {
                        track
                            .artists
                            .first()
                            .map(|a| a.name.trim())
                            .filter(|s| !s.is_empty() && *s != "Unknown Artist")
                    });
                let artist_uri = track
                    .artist
                    .as_ref()
                    .map(|a| a.uri.trim())
                    .filter(|s| s.starts_with("spotify:artist:"))
                    .or_else(|| {
                        track
                            .artists
                            .first()
                            .map(|a| a.uri.trim())
                            .filter(|s| s.starts_with("spotify:artist:"))
                    });
                let album_name = track
                    .album
                    .as_ref()
                    .map(|a| a.name.trim())
                    .filter(|s| !s.is_empty());
                let album_uri = track
                    .album
                    .as_ref()
                    .map(|a| a.uri.trim())
                    .filter(|s| s.starts_with("spotify:album:"));
                let duration_ms = track.duration_ms.filter(|&d| d > 0);
                let explicit_val = track.explicit.map(|b| if b { 1i64 } else { 0i64 });
                let cover_url = track
                    .cover_url
                    .as_deref()
                    .or(track.image_url.as_deref())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let all_artists_opt = (!all_artists.is_empty()).then_some(all_artists.as_str());

                let changed = tx
                    .prepare_cached(
                        "
                        UPDATE tracks SET
                            track_name = COALESCE(?2, track_name),
                            artist_name = COALESCE(?3, artist_name),
                            artist_uri = COALESCE(?4, artist_uri),
                            album_name = COALESCE(?5, album_name),
                            album_uri = COALESCE(?6, album_uri),
                            all_artists = COALESCE(?7, all_artists),
                            duration_ms = COALESCE(?8, duration_ms),
                            explicit = COALESCE(?9, explicit),
                            track_number = COALESCE(?10, track_number),
                            disc_number = COALESCE(?11, disc_number),
                            isrc = COALESCE(NULLIF(?12, ''), isrc),
                            album_type = COALESCE(NULLIF(?13, ''), album_type),
                            release_date = COALESCE(NULLIF(?14, ''), release_date),
                            album_label = COALESCE(NULLIF(?15, ''), album_label),
                            cover_url = COALESCE(?16, cover_url)
                        WHERE track_uri = ?1
                        ",
                    )?
                    .execute(params![
                        track.uri,
                        clean_name,
                        artist_name,
                        artist_uri,
                        album_name,
                        album_uri,
                        all_artists_opt,
                        duration_ms,
                        explicit_val,
                        track.track_number,
                        track.disc_number,
                        track.isrc.as_deref(),
                        track.album_type.as_deref(),
                        track.release_date.as_deref(),
                        track.album_label.as_deref(),
                        cover_url,
                    ])?;
                if changed > 0 {
                    updated += 1;
                }
            }
            Ok(updated)
        })
    }
}

/// Inserts a track from Extended Streaming History without ever overwriting richer existing
/// Spotify-verified fields on conflict.
fn upsert_extended_track_conn(
    conn: &rusqlite::Connection,
    track_uri: &str,
    track_name: &str,
    artist_name: &str,
    album_name: Option<&str>,
) -> Result<i64> {
    let mut stmt = conn.prepare_cached(
        "
        INSERT INTO tracks (
            track_uri, track_name, artist_name, album_name, item_type, all_artists
        ) VALUES (?1, ?2, ?3, ?4, 'track', ?3)
        ON CONFLICT(track_uri) DO UPDATE SET
            track_name = COALESCE(NULLIF(tracks.track_name, ''), excluded.track_name),
            artist_name = CASE
                WHEN tracks.artist_name IS NULL OR tracks.artist_name = '' OR tracks.artist_name = 'Unknown Artist'
                THEN excluded.artist_name
                ELSE tracks.artist_name
            END,
            album_name = COALESCE(NULLIF(tracks.album_name, ''), excluded.album_name),
            all_artists = COALESCE(NULLIF(tracks.all_artists, ''), excluded.all_artists)
        RETURNING id
        ",
    )?;
    let id: i64 = stmt.query_row(params![track_uri, track_name, artist_name, album_name], |row| {
        row.get(0)
    })?;
    Ok(id)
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
    fn gaps_after_live_recording_are_filled_without_touching_live_plays() {
        let db = temp_db();
        let mut live_b = live("b", T0);
        live_b.track.context = Some(TrackContext {
            uri: "spotify:playlist:1".to_string(),
            name: "Late Night".to_string(),
            index: None,
            context_type: "playlist".to_string(),
            owner: Some("Mira".to_string()),
            is_private: false,
            image_url: None,
        });
        db.insert_listen(&live_b).expect("live play");
        db.finalize_play(
            &me().uri,
            &uri("b"),
            T0,
            T0 + 40_000,
            Some(SONG),
            true,
        )
        .expect("finalize live play");

        // History includes a pre-bside play (a), the live play itself (b, drifted 800ms),
        // and two plays made on phone while bside was closed (c, d).
        let added = import(
            &db,
            &[
                ("d", T0 + 20 * MINUTE),
                ("c", T0 + 10 * MINUTE),
                ("b", T0 + 800),
                ("a", T0 - 5 * MINUTE),
            ],
        );

        assert_eq!(added, 3);
        assert_eq!(
            songs(&db),
            vec![
                song("a", T0 - 5 * MINUTE, true),
                song("b", T0, false),
                song("c", T0 + 10 * MINUTE, true),
                song("d", T0 + 20 * MINUTE, true),
            ]
        );
        // Live play retains its richer fields untouched.
        let live_row = stored(&db)
            .into_iter()
            .find(|r| r.track_uri == uri("b"))
            .unwrap();
        assert!(!live_row.imported);
        assert_eq!(live_row.listened_ms, Some(40_000));
        assert_eq!(live_row.was_skipped, Some(true));
        assert_eq!(live_row.context_uri.as_deref(), Some("spotify:playlist:1"));
    }

    #[test]
    fn gaps_between_two_live_sessions_are_filled_cleanly() {
        let db = temp_db();
        db.insert_listen(&live("a", T0)).expect("live a");
        db.insert_listen(&live("d", T0 + 30 * MINUTE)).expect("live d");

        let added = import(
            &db,
            &[
                ("d", T0 + 30 * MINUTE - 600),
                ("c", T0 + 20 * MINUTE),
                ("b", T0 + 10 * MINUTE),
                ("a", T0 + 400),
            ],
        );

        assert_eq!(added, 2);
        assert_eq!(
            songs(&db),
            vec![
                song("a", T0, false),
                song("b", T0 + 10 * MINUTE, true),
                song("c", T0 + 20 * MINUTE, true),
                song("d", T0 + 30 * MINUTE, false),
            ]
        );
    }

    #[test]
    fn short_track_back_to_back_repeats_are_kept() {
        let db = temp_db();
        let mut tracks = known_tracks();
        let mut short = track("a");
        short.duration_ms = Some(45_000);
        tracks.insert(uri("a"), short);

        let added = db
            .import_history_plays(
                &me(),
                &history(&[("a", T0 + 45_000), ("a", T0)]),
                None,
                &tracks,
            )
            .expect("import");

        assert_eq!(added, 2);
        assert_eq!(
            songs(&db),
            vec![song("a", T0, true), song("a", T0 + 45_000, true)]
        );
    }

    #[test]
    fn live_play_spanning_a_pause_is_not_duplicated_by_mid_span_history_entry() {
        let db = temp_db();
        db.insert_listen(&live("b", T0)).expect("live b");
        // Live play started at T0, paused 10 minutes, resumed, and ended at T0 + 13m.
        db.finalize_play_with_listened(
            &me().uri,
            &uri("b"),
            T0,
            T0 + 13 * MINUTE,
            SONG,
            Some(SONG),
            false,
        )
        .expect("finalize");

        // History entry at T0 + 10m falls strictly inside the live play's span.
        let added = import(&db, &[("b", T0 + 10 * MINUTE)]);
        assert_eq!(added, 0);
        assert_eq!(songs(&db), vec![song("b", T0, false)]);
    }

    #[test]
    fn sync_cursor_advances_monotonically_and_upgrades_legacy_flag() {
        let db = temp_db();
        // Legacy user had only play_history_imported set.
        db.mark_history_import_done("spotify:user:me", T0).expect("legacy mark");
        assert!(db.history_import_done("spotify:user:me").expect("done"));
        assert_eq!(db.history_synced_ms("spotify:user:me").expect("cursor"), None);

        db.mark_history_sync_complete("spotify:user:me", T0 + 1000, T0 + 500)
            .expect("complete 1");
        assert_eq!(
            db.history_synced_ms("spotify:user:me").expect("cursor"),
            Some(T0 + 500)
        );
        // Never rewinds.
        db.mark_history_sync_complete("spotify:user:me", T0 + 2000, T0 + 100)
            .expect("complete 2");
        assert_eq!(
            db.history_synced_ms("spotify:user:me").expect("cursor"),
            Some(T0 + 500)
        );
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

    #[test]
    fn extended_history_import_is_idempotent_preserves_live_plays_and_keeps_repeats() {
        let db = temp_db();
        // Existing live play with rich metadata.
        let mut live_b = live("b", T0 + 10 * MINUTE);
        live_b.track.cover_url = Some("https://i.scdn.co/image/realcover".to_string());
        live_b.track.context = Some(TrackContext {
            uri: "spotify:playlist:fav".to_string(),
            name: "Favorites".to_string(),
            index: None,
            context_type: "playlist".to_string(),
            owner: Some("Mira".to_string()),
            is_private: false,
            image_url: None,
        });
        db.insert_listen(&live_b).expect("live play");
        db.finalize_play(
            &me().uri,
            &uri("b"),
            T0 + 10 * MINUTE,
            T0 + 10 * MINUTE + SONG,
            Some(SONG),
            false,
        )
        .expect("finalize");

        let plays = vec![
            // Earlier play of "a"
            ExtendedHistoryPlay {
                track_uri: uri("a"),
                track_name: "Song a".to_string(),
                artist_name: "Artist".to_string(),
                album_name: Some("Album A".to_string()),
                played_at_ms: T0,
                ended_at_ms: T0 + SONG,
                listened_ms: SONG,
                was_skipped: Some(false),
            },
            // Back-to-back repeat of short track "s" (45s each)
            ExtendedHistoryPlay {
                track_uri: uri("s"),
                track_name: "Short Interlude".to_string(),
                artist_name: "Artist".to_string(),
                album_name: None,
                played_at_ms: T0 + 4 * MINUTE,
                ended_at_ms: T0 + 4 * MINUTE + 45_000,
                listened_ms: 45_000,
                was_skipped: Some(false),
            },
            ExtendedHistoryPlay {
                track_uri: uri("s"),
                track_name: "Short Interlude".to_string(),
                artist_name: "Artist".to_string(),
                album_name: None,
                played_at_ms: T0 + 4 * MINUTE + 45_000,
                ended_at_ms: T0 + 4 * MINUTE + 90_000,
                listened_ms: 45_000,
                was_skipped: Some(false),
            },
            // Overlapping live play "b" with 2s drift -> must be deduplicated, live preserved
            ExtendedHistoryPlay {
                track_uri: uri("b"),
                track_name: "Song b".to_string(),
                artist_name: "Artist".to_string(),
                album_name: None,
                played_at_ms: T0 + 10 * MINUTE + 2_000,
                ended_at_ms: T0 + 10 * MINUTE + 2_000 + SONG,
                listened_ms: SONG,
                was_skipped: Some(true),
            },
            // Duplicate within the same upload batch
            ExtendedHistoryPlay {
                track_uri: uri("a"),
                track_name: "Song a".to_string(),
                artist_name: "Artist".to_string(),
                album_name: Some("Album A".to_string()),
                played_at_ms: T0 + 1_000,
                ended_at_ms: T0 + 1_000 + SONG,
                listened_ms: SONG,
                was_skipped: Some(false),
            },
        ];

        let first = db
            .import_extended_history_plays(&me(), plays.clone(), ExtendedImportReport::default())
            .expect("first import");
        assert_eq!(first.imported, 3);
        assert_eq!(first.skipped_duplicates, 2);

        // Live play metadata & cover must remain untouched.
        let live_row = stored(&db)
            .into_iter()
            .find(|r| r.track_uri == uri("b"))
            .unwrap();
        assert!(!live_row.imported);
        assert_eq!(live_row.was_skipped, Some(false));
        assert_eq!(live_row.context_uri.as_deref(), Some("spotify:playlist:fav"));
        assert_eq!(
            live_row.cover_url.as_deref(),
            Some("https://i.scdn.co/image/realcover")
        );

        // Re-importing the exact same batch adds 0 duplicates (100% idempotent).
        let second = db
            .import_extended_history_plays(&me(), plays, ExtendedImportReport::default())
            .expect("second import");
        assert_eq!(second.imported, 0);
        assert_eq!(second.skipped_duplicates, 5);
    }

    #[test]
    fn extended_history_handles_large_chunked_batch_smoothly() {
        let db = temp_db();
        let count = 5_000usize;
        let plays: Vec<ExtendedHistoryPlay> = (0..count)
            .map(|i| {
                let start = T0 - (count as i64 - i as i64) * 4 * MINUTE;
                ExtendedHistoryPlay {
                    track_uri: format!("spotify:track:{:022}", i % 250),
                    track_name: format!("Track {}", i % 250),
                    artist_name: format!("Artist {}", i % 50),
                    album_name: Some(format!("Album {}", i % 80)),
                    played_at_ms: start,
                    ended_at_ms: start + SONG,
                    listened_ms: SONG,
                    was_skipped: Some(false),
                }
            })
            .collect();

        let report = db
            .import_extended_history_plays(&me(), plays.clone(), ExtendedImportReport::default())
            .expect("chunked import");
        assert_eq!(report.imported, count);
        assert_eq!(report.skipped_duplicates, 0);

        let rerun = db
            .import_extended_history_plays(&me(), plays, ExtendedImportReport::default())
            .expect("idempotent rerun");
        assert_eq!(rerun.imported, 0);
        assert_eq!(rerun.skipped_duplicates, count);
    }

    #[test]
    fn intervening_song_separates_quick_replays_of_same_track() {
        let db = temp_db();
        // A (40s) -> B (40s) -> A (40s): starts of A are 80s apart (< 85% of 3m),
        // but B clearly intervened, so both plays of A must be kept.
        let added = import(&db, &[("a", T0 + 80_000), ("b", T0 + 40_000), ("a", T0)]);
        assert_eq!(added, 3);
        assert_eq!(
            songs(&db),
            vec![
                song("a", T0, true),
                song("b", T0 + 40_000, true),
                song("a", T0 + 80_000, true),
            ]
        );
    }

    #[test]
    fn unsettled_newest_play_is_deferred_until_settled() {
        let db = temp_db();
        let just_now = Utc::now().timestamp_millis() - 5_000;
        let added = import(&db, &[("a", just_now)]);
        assert_eq!(added, 0, "brand-new newest revision waits to settle");
    }

    #[test]
    fn running_tracker_replaces_provisional_imported_stub_with_live_play() {
        let db = temp_db();
        let mut tracker = PlayTracker::new(Vec::new(), 0, 25_000);
        // Tracker already has an active song "a".
        tracker.process_activity(&db, live("a", T0), T0);
        // Background sync imports "b" slightly before tracker observes the transition.
        import(&db, &[("b", T0 + SONG)]);

        // Now live tracker observes "b" starting 1.5s later with playlist context.
        let mut live_b = live("b", T0 + SONG + 1_500);
        live_b.track.context = Some(TrackContext {
            uri: "spotify:playlist:live".to_string(),
            name: "Live List".to_string(),
            index: None,
            context_type: "playlist".to_string(),
            owner: None,
            is_private: false,
            image_url: None,
        });
        tracker.process_activity(&db, live_b, T0 + SONG + 2_000);

        let b_rows: Vec<_> = stored(&db)
            .into_iter()
            .filter(|r| r.track_uri == uri("b"))
            .collect();
        assert_eq!(b_rows.len(), 1, "no duplicate when live play overtakes imported stub");
        assert!(!b_rows[0].imported);
        assert_eq!(b_rows[0].context_uri.as_deref(), Some("spotify:playlist:live"));
    }

    #[test]
    fn enrichment_never_overwrites_real_names_or_duration_with_placeholders() {
        let db = temp_db();
        let plays = vec![ExtendedHistoryPlay {
            track_uri: uri("a"),
            track_name: "Real Song Title".to_string(),
            artist_name: "Real Artist".to_string(),
            album_name: Some("Real Album".to_string()),
            played_at_ms: T0,
            ended_at_ms: T0 + SONG,
            listened_ms: SONG,
            was_skipped: Some(false),
        }];
        db.import_extended_history_plays(&me(), plays, ExtendedImportReport::default())
            .expect("import");

        // Partial/placeholder metadata update (title == uri, artist == Unknown Artist, duration == 0)
        // must NOT clobber real strings while still filling valid artist_uri and cover_url.
        let mut placeholder = track("a");
        placeholder.name = uri("a");
        placeholder.artist = Some(NamedUri {
            uri: "spotify:artist:1111111111111111111111".to_string(),
            name: "Unknown Artist".to_string(),
        });
        placeholder.artists = placeholder.artist.clone().into_iter().collect();
        placeholder.duration_ms = Some(0);
        placeholder.cover_url = Some("https://i.scdn.co/image/cover".to_string());

        let mut map = HashMap::new();
        map.insert(uri("a"), placeholder);
        db.update_track_metadata_batch(&map).expect("enrich");

        let row = &stored(&db)[0];
        assert_eq!(row.track_name, "Real Song Title");
        assert_eq!(row.artist_name, "Real Artist");
        assert_eq!(row.duration_ms, None);
        assert_eq!(
            row.artist_uri.as_deref(),
            Some("spotify:artist:1111111111111111111111")
        );
        assert_eq!(row.cover_url.as_deref(), Some("https://i.scdn.co/image/cover"));
    }

    #[test]
    fn poisoned_future_sync_cursor_self_heals() {
        let db = temp_db();
        let future = Utc::now().timestamp_millis() + 7 * 24 * 60 * 60 * 1000;
        db.set_setting_json(&synced_ms_key(&me().uri), &future)
            .expect("poison");
        assert_eq!(
            db.history_synced_ms(&me().uri).expect("read"),
            None,
            "future cursor must self-heal to None"
        );
    }

    #[test]
    fn single_track_heavy_backfill_merges_cleanly_across_chunks() {
        let db = temp_db();
        // Seed 500 newer plays of the same track, then import 3,000 older plays + 100 overlapping.
        let base = T0 - 20_000 * MINUTE;
        let existing: Vec<ExtendedHistoryPlay> = (0..500)
            .map(|i| {
                let ts = base + (3_000 + i) * 5 * MINUTE;
                ExtendedHistoryPlay {
                    track_uri: uri("a"),
                    track_name: "Repeat Song".to_string(),
                    artist_name: "Repeat Artist".to_string(),
                    album_name: Some("Album".to_string()),
                    played_at_ms: ts,
                    ended_at_ms: ts + SONG,
                    listened_ms: SONG,
                    was_skipped: Some(false),
                }
            })
            .collect();
        let first = db
            .import_extended_history_plays(&me(), existing, ExtendedImportReport::default())
            .expect("seed existing");
        assert_eq!(first.imported, 500);

        let backfill: Vec<ExtendedHistoryPlay> = (0..3_100)
            .map(|i| {
                let ts = base + i * 5 * MINUTE;
                ExtendedHistoryPlay {
                    track_uri: uri("a"),
                    track_name: "Repeat Song".to_string(),
                    artist_name: "Repeat Artist".to_string(),
                    album_name: Some("Album".to_string()),
                    played_at_ms: ts,
                    ended_at_ms: ts + SONG,
                    listened_ms: SONG,
                    was_skipped: Some(false),
                }
            })
            .collect();
        let second = db
            .import_extended_history_plays(&me(), backfill, ExtendedImportReport::default())
            .expect("backfill");
        assert_eq!(second.imported, 3_000);
        assert_eq!(second.skipped_duplicates, 100);
        assert_eq!(stored(&db).len(), 3_500);
    }

    #[test]
    fn short_track_back_to_back_live_play_preserves_earlier_imported_play() {
        let db = temp_db();
        // 45-second interlude imported at T0; live tracker then observes a back-to-back repeat
        // at T0 + 45s. Clamped dedupe window is 30s, so the T0 imported play MUST be kept.
        let mut short_track = track("short");
        short_track.duration_ms = Some(45_000);
        let mut tracks_map = HashMap::new();
        tracks_map.insert(short_track.uri.clone(), short_track.clone());
        db.import_history_plays(
            &me(),
            &[HistoryPlay {
                uri: short_track.uri.clone(),
                started_at_ms: T0,
            }],
            None,
            &tracks_map,
        )
        .expect("import short");

        let live_repeat = FriendActivity {
            timestamp: T0 + 45_000,
            playing: true,
            user: me(),
            track: short_track,
        };
        let inserted = db
            .insert_live_listen_replacing_imported(&live_repeat)
            .expect("insert live repeat");
        assert!(inserted);

        assert_eq!(
            songs(&db),
            vec![
                song("short", T0, true),
                song("short", T0 + 45_000, false),
            ]
        );
    }

    #[test]
    fn intervening_song_preserves_earlier_imported_play_on_live_replay() {
        let db = temp_db();
        // Track A imported at T0, Track B imported at T0 + 35s, then Track A played live at
        // T0 + 55s (within 60s of T0, but separated by Track B). Both A plays MUST survive.
        import(&db, &[("b", T0 + 35_000), ("a", T0)]);

        let mut tracker = PlayTracker::new(Vec::new(), 0, 25_000);
        tracker.process_activity(&db, live("a", T0 + 55_000), T0 + 56_000);

        assert_eq!(
            songs(&db),
            vec![
                song("a", T0, true),
                song("b", T0 + 35_000, true),
                song("a", T0 + 55_000, false),
            ]
        );
    }

    #[test]
    fn settle_play_before_does_not_overwrite_imported_play_was_skipped() {
        let db = temp_db();
        // Imported legacy endsong play has listened_ms set (40s < half of 3m) and was_skipped = None.
        let plays = vec![ExtendedHistoryPlay {
            track_uri: uri("a"),
            track_name: "Song A".to_string(),
            artist_name: "Artist".to_string(),
            album_name: Some("Album".to_string()),
            played_at_ms: T0,
            ended_at_ms: T0 + 40_000,
            listened_ms: 40_000,
            was_skipped: None,
        }];
        db.import_extended_history_plays(&me(), plays, ExtendedImportReport::default())
            .expect("import");
        // Enrich duration_ms >= 30_000 so settle_play_before would otherwise consider it.
        let mut map = HashMap::new();
        map.insert(uri("a"), track("a"));
        db.update_track_metadata_batch(&map).expect("enrich");

        db.settle_play_before(&me().uri, T0 + 5 * MINUTE)
            .expect("settle");

        let row = &stored(&db)[0];
        assert!(row.imported);
        assert_eq!(row.listened_ms, Some(40_000));
        assert_eq!(
            row.was_skipped, None,
            "settle_play_before must never synthesize was_skipped on imported plays"
        );
    }

    #[test]
    fn extended_import_detects_overlapping_live_play_past_interleaved_imported_row() {
        let db = temp_db();
        // Live play starts at T0 and spans 10 minutes (paused & resumed) until T0 + 10 min.
        db.insert_listen(&live("a", T0)).expect("live play");
        db.finalize_play(
            &me().uri,
            &uri("a"),
            T0,
            T0 + 10 * MINUTE,
            Some(SONG),
            false,
        )
        .expect("finalize live span");

        // An earlier imported row exists at T0 + 2 min (outside 60s of candidate at T0 + 5 min),
        // sitting between the live play at T0 and the candidate at T0 + 5 min.
        let seed_imported = db
            .insert_listen(&FriendActivity {
                timestamp: T0 + 2 * MINUTE,
                playing: false,
                user: me(),
                track: track("a"),
            })
            .expect("seed");
        assert!(seed_imported);
        db.conn
            .execute(
                "UPDATE listen_events SET imported = 1 WHERE played_at_ms = ?1",
                params![T0 + 2 * MINUTE],
            )
            .expect("mark imported");

        // Candidate at T0 + 5 min falls strictly inside the live play's [T0, T0 + 10 min) span.
        // The interleaved imported row at T0 + 2 min must NOT stop the scan before reaching T0.
        let plays = vec![ExtendedHistoryPlay {
            track_uri: uri("a"),
            track_name: "Song a".to_string(),
            artist_name: "Artist".to_string(),
            album_name: Some("Album".to_string()),
            played_at_ms: T0 + 5 * MINUTE,
            ended_at_ms: T0 + 5 * MINUTE + SONG,
            listened_ms: SONG,
            was_skipped: Some(false),
        }];
        let report = db
            .import_extended_history_plays(&me(), plays, ExtendedImportReport::default())
            .expect("import");
        assert_eq!(report.imported, 0);
        assert_eq!(report.skipped_duplicates, 1);
    }
}
