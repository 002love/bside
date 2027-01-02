mod activity;
mod app_settings;
pub(crate) mod cache_sync;
mod contexts;
mod dj;
mod feed;
mod genres;
mod library_pages;
mod listeners;
mod listens;
mod overlap;
mod play_history;
mod profiles;
mod schema;
mod social;
mod stats;
mod taste_map;

#[cfg(test)]
mod tests;

use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::{Context, Result};
use chrono::{DateTime, Local, TimeZone};
use rusqlite::{
    Connection, OpenFlags, Transaction, TransactionBehavior, types::Value as SqlValue,
};

use cache_sync::DisjointTable;

#[allow(unused_imports)]
pub use activity::{ActivityTotals, ArtistActivity, ListenActivity};
pub use contexts::{ContextListener, ContextSummary, RebuiltTrack};
#[allow(unused_imports)]
pub use feed::{FeedItem, FeedKind};
#[allow(unused_imports)]
pub use genres::{
    ArtistGenreState, GENRE_MISSING_RETRY_AFTER_MS, GENRE_REFRESH_AFTER_MS, PendingGenreArtist,
    PendingGenreArtistTracks,
};
pub use listeners::{FriendsSong, ListenedSong, ListenedTo, Listener};
#[allow(unused_imports)]
pub use listens::{FriendSummary, LatestUserListen, ListenKind, ListenRecord, PaginatedHistory, RepairReport};
#[allow(unused_imports)]
pub use overlap::{
    BridgeArtistRecommendation, BridgeTrackRecommendation, FriendPairOverlap, OverlapOptions,
    OverlapReport, PairBridge, PairNotFound, SharedItem, TasteBridge, TrendsetterTrack,
};
pub(crate) use play_history::{SETTLE_WINDOW_MS, SHORTEST_PLAY_MS};
#[allow(unused_imports)]
pub use profiles::{ProfileDiff, ProfileEvent, StoredProfile};
#[allow(unused_imports)]
pub use social::{
    SocialCounts, SocialDiff, SocialEdgeItem, SocialNetworkEdge, SocialNetworkSummary,
    UserSocialReport,
};
#[allow(unused_imports)]
pub use stats::{
    DailyHourlyRow, DailyPlayCount, PreviousPeriodSummary, StatsSummary, TopTrackStat,
};
#[allow(unused_imports)]
pub use taste_map::{FriendGenreProfile, GenreCoverage, GenreMap, GenreShare, PairGenreShare};

pub struct Database {
    pub(super) conn: Connection,
    path: Option<PathBuf>,
    commit_lock: Option<Arc<Mutex<()>>>,
    presence_tx_changes: Cell<u64>,
}

/// A `BEGIN IMMEDIATE` write transaction that tracks whether every modified row belonged to
/// `presence_sessions`, allowing presence-only heartbeat commits to avoid flushing unrelated
/// analytics caches while any listen/track/user/context write invalidates everything via
/// `PRAGMA data_version` and direct observer notification under the per-DB commit lock.
pub struct WriteTransaction<'a> {
    // Field order matters: `tx` drops (releasing SQLite's write lock) before `_commit_guard`.
    tx: Option<Transaction<'a>>,
    db: &'a Database,
    start_changes: u64,
    _commit_guard: Option<MutexGuard<'a, ()>>,
}

impl WriteTransaction<'_> {
    pub fn commit(mut self) -> Result<()> {
        let Some(tx) = self.tx.take() else {
            return Ok(());
        };
        let total_delta = tx.total_changes().saturating_sub(self.start_changes);
        let presence_delta = self.db.presence_tx_changes.replace(0);
        let only_presence = total_delta > 0 && total_delta == presence_delta;
        if only_presence
            && let Some(path) = self.db.path.as_deref()
            && cache_sync::has_observers(path)
        {
            cache_sync::with_observers(path, |obs| obs.sync_before_disjoint_commit());
            tx.commit()?;
            cache_sync::with_observers(path, |obs| {
                obs.note_disjoint_commit(DisjointTable::PresenceSessions)
            });
            return Ok(());
        }
        tx.commit()?;
        if total_delta > 0
            && let Some(path) = self.db.path.as_deref()
            && cache_sync::has_observers(path)
        {
            cache_sync::with_observers(path, |obs| obs.invalidate_all());
        }
        Ok(())
    }
}

impl Drop for WriteTransaction<'_> {
    fn drop(&mut self) {
        self.db.presence_tx_changes.set(0);
    }
}

impl Database {
    fn lock_commit(&self) -> Option<MutexGuard<'_, ()>> {
        self.commit_lock
            .as_ref()
            .map(|lock| lock.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// The router initializes the schema before opening any pooled readers.
    pub fn open_read_only(path: &Path) -> Result<Self> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .with_context(|| format!("Failed to open SQLite reader at {}", path.display()))?;
        schema::configure_connection(&conn)?;
        Ok(Self {
            conn,
            path: Some(cache_sync::canonical_db_key(path)),
            commit_lock: None,
            presence_tx_changes: Cell::new(0),
        })
    }

    /// Versions are comparable only on the same connection, across read transactions.
    pub fn data_version(&self) -> Result<i64> {
        Ok(self
            .conn
            .query_row("PRAGMA data_version", [], |row| row.get(0))?)
    }

    /// Puts everything written until the commit into one transaction. It takes the write lock at
    /// once: one that starts by reading fails if somebody else writes before its own first write.
    pub fn begin_write(&self) -> Result<WriteTransaction<'_>> {
        let commit_guard = self.lock_commit();
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let start_changes = tx.total_changes();
        self.presence_tx_changes.set(0);
        Ok(WriteTransaction {
            tx: Some(tx),
            db: self,
            start_changes,
            _commit_guard: commit_guard,
        })
    }

    /// Runs a non-disjoint write while holding the per-database commit mutex (when not already
    /// inside an enclosing transaction) and invalidates any in-process `ResponseCache` observers
    /// before releasing the lock.
    pub(super) fn with_data_write<T>(&self, work: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        if !self.conn.is_autocommit() {
            return work(self);
        }
        let _commit_guard = self.lock_commit();
        let before_changes = self.conn.total_changes();
        struct InvalidateOnDrop<'a> {
            db: &'a Database,
            before_changes: u64,
        }
        impl Drop for InvalidateOnDrop<'_> {
            fn drop(&mut self) {
                if self.db.conn.total_changes() != self.before_changes
                    && let Some(path) = self.db.path.as_deref()
                    && cache_sync::has_observers(path)
                {
                    cache_sync::with_observers(path, |obs| obs.invalidate_all());
                }
            }
        }
        // Declared after `_commit_guard` so invalidation runs while the commit lock is still held.
        let _invalidate = InvalidateOnDrop {
            db: self,
            before_changes,
        };
        work(self)
    }

    /// Like [`with_data_write`], wrapping the body in a `BEGIN IMMEDIATE` transaction when in
    /// autocommit mode so multi-statement non-disjoint writes commit atomically under the commit
    /// lock.
    pub(super) fn with_data_write_tx<T>(&self, work: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        self.with_data_write(|db| {
            if !db.conn.is_autocommit() {
                return work(db);
            }
            let tx = Transaction::new_unchecked(&db.conn, TransactionBehavior::Immediate)?;
            let result = work(db)?;
            tx.commit()?;
            Ok(result)
        })
    }

    /// Runs a write touching ONLY `table`. When executing standalone (autocommit), coordinates with
    /// in-process `ResponseCache` observers under both the per-DB commit mutex and SQLite's
    /// `BEGIN IMMEDIATE` write lock so proven disjoint writes don't flush unrelated analytics
    /// caches, while concurrent in-process and external non-disjoint writes still invalidate
    /// reliably.
    pub(super) fn with_disjoint_write<T>(
        &self,
        table: DisjointTable,
        work: impl FnOnce(&Connection) -> Result<T>,
    ) -> Result<T> {
        let Some(path) = self.path.as_deref() else {
            return work(&self.conn);
        };
        if !self.conn.is_autocommit() {
            let before = self.conn.total_changes();
            let result = work(&self.conn)?;
            if table == DisjointTable::PresenceSessions {
                let delta = self.conn.total_changes().saturating_sub(before);
                self.presence_tx_changes
                    .set(self.presence_tx_changes.get().saturating_add(delta));
            }
            return Ok(result);
        }
        let _commit_guard = self.lock_commit();
        if !cache_sync::has_observers(path) {
            return work(&self.conn);
        }
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let before_changes = tx.total_changes();
        let result = work(&tx)?;
        let changed = tx.total_changes() != before_changes;
        if changed {
            cache_sync::with_observers(path, |obs| obs.sync_before_disjoint_commit());
            tx.commit()?;
            cache_sync::with_observers(path, |obs| obs.note_disjoint_commit(table));
        } else {
            tx.commit()?;
        }
        Ok(result)
    }

    /// Opens a read-write connection to a database whose schema has already been initialized in
    /// this process, skipping redundant schema-check queries. Falls back to [`Database::open`] if
    /// the database file does not exist yet.
    pub fn open_existing(path: &Path) -> Result<Self> {
        let conn = match Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE,
        ) {
            Ok(conn) => conn,
            Err(_) => return Self::open(path),
        };
        schema::configure_connection(&conn)?;
        let key = cache_sync::canonical_db_key(path);
        let commit_lock = Some(cache_sync::commit_lock(&key));
        Ok(Self {
            conn,
            path: Some(key),
            commit_lock,
            presence_tx_changes: Cell::new(0),
        })
    }

    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("Failed to create directory {}", parent.display()))?;
        }

        let conn = Connection::open(path)
            .with_context(|| format!("Failed to open SQLite database at {}", path.display()))?;

        schema::initialize_schema(&conn)?;

        let key = cache_sync::canonical_db_key(path);
        let commit_lock = Some(cache_sync::commit_lock(&key));
        Ok(Self {
            conn,
            path: Some(key),
            commit_lock,
            presence_tx_changes: Cell::new(0),
        })
    }
}

pub fn spotify_uri_to_url(uri: &str) -> String {
    let parts: Vec<&str> = uri.split(':').collect();
    if parts.len() == 3 && parts[0] == "spotify" && !parts[2].is_empty() {
        match parts[1] {
            "track" | "episode" | "album" | "artist" | "playlist" | "show" => {
                return format!("https://open.spotify.com/{}/{}", parts[1], parts[2]);
            }
            _ => {}
        }
    }
    uri.to_string()
}

pub fn millis_to_local(ms: i64) -> Option<DateTime<Local>> {
    Local.timestamp_millis_opt(ms).single()
}

pub fn format_timestamp_local(ms: i64) -> String {
    millis_to_local(ms)
        .map(|dt| dt.format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_else(|| ms.to_string())
}

pub fn escape_csv(value: &str) -> String {
    if value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

/// SQL key of the recording behind a `tracks` row `t`, for counting different tracks.
///
/// Spotify gives a single and its album version separate URIs but the same ISRC. The artist is
/// part of the key because labels sometimes reuse a code for an unrelated song.
pub(super) const RECORDING_KEY: &str = "
    CASE WHEN LENGTH(REPLACE(t.isrc, '-', '')) = 12
         THEN UPPER(REPLACE(t.isrc, '-', '')) || ' ' || t.artist_name
         ELSE t.track_uri
    END";

pub(super) fn single_user_vec(friend_filter: Option<&str>) -> Vec<String> {
    friend_filter
        .map(|f| f.trim().to_string())
        .filter(|f| !f.is_empty())
        .map(|f| vec![f])
        .unwrap_or_default()
}

/// Builds a parameterized SQL predicate matching any of `users` against `uri_col` or `name_col`,
/// appending bound values to `bind_values`. Returns `"1=1"` when `users` has no non-empty entries.
///
/// Names and bare ids match in part, as typed on the command line. A full `spotify:` URI names one
/// person and must match exactly: `spotify:user:anna` is not `spotify:user:anna123`.
pub(super) fn build_users_filter_sql(
    users: &[String],
    uri_col: &str,
    name_col: &str,
    bind_values: &mut Vec<SqlValue>,
) -> String {
    let clean_users: Vec<String> = users
        .iter()
        .map(|u| u.trim().to_lowercase())
        .filter(|u| !u.is_empty())
        .collect();

    if clean_users.is_empty() {
        return "1=1".to_string();
    }

    let mut parts = Vec::with_capacity(clean_users.len());
    for u in clean_users {
        if u.starts_with("spotify:") {
            parts.push(format!("{uri_col} = ? COLLATE NOCASE"));
            bind_values.push(SqlValue::Text(u));
            continue;
        }
        parts.push(format!(
            "(LOWER({uri_col}) = ? OR LOWER({name_col}) LIKE ? OR LOWER({uri_col}) LIKE ?)"
        ));
        let like = format!("%{u}%");
        bind_values.push(SqlValue::Text(u));
        bind_values.push(SqlValue::Text(like.clone()));
        bind_values.push(SqlValue::Text(like));
    }

    format!("({})", parts.join(" OR "))
}

pub(super) fn compute_context_key(
    context_uri: Option<&str>,
    context_name: Option<&str>,
    context_type: Option<&str>,
) -> Option<String> {
    if let Some(uri) = context_uri.filter(|s| !s.trim().is_empty()) {
        return Some(uri.to_string());
    }
    if let Some(name) = context_name.filter(|s| !s.trim().is_empty()) {
        return Some(format!("name:{name}"));
    }
    if let Some(ctx_type) = context_type.filter(|s| !s.trim().is_empty()) {
        return Some(format!("type:{ctx_type}"));
    }
    None
}

impl Database {
    /// Resolves user filter strings against the small `users` table into an indexed
    /// `user_id IN (...)` predicate for `listen_events`.
    pub(super) fn build_user_ids_filter_sql(
        &self,
        users: &[String],
        user_id_col: &str,
        bind_values: &mut Vec<SqlValue>,
    ) -> Result<String> {
        let mut lookup_params: Vec<SqlValue> = Vec::new();
        let where_clause =
            build_users_filter_sql(users, "user_uri", "user_name", &mut lookup_params);
        if where_clause == "1=1" {
            return Ok("1=1".to_string());
        }

        let sql = format!("SELECT id FROM users WHERE {where_clause}");
        let mut stmt = self.conn.prepare(&sql)?;
        let ids: Vec<i64> = stmt
            .query_map(rusqlite::params_from_iter(lookup_params.iter()), |row| {
                row.get(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        if ids.is_empty() {
            return Ok("0=1".to_string());
        }

        let placeholders = vec!["?"; ids.len()].join(", ");
        for id in ids {
            bind_values.push(SqlValue::Integer(id));
        }
        Ok(format!("{user_id_col} IN ({placeholders})"))
    }
}
