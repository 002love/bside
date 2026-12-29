mod activity;
mod app_settings;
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

use std::path::Path;

use anyhow::{Context, Result};
use chrono::{DateTime, Local, TimeZone};
use rusqlite::{
    Connection, OpenFlags, Transaction, TransactionBehavior, types::Value as SqlValue,
};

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
}

impl Database {
    /// The router initializes the schema before opening any pooled readers.
    pub fn open_read_only(path: &Path) -> Result<Self> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .with_context(|| format!("Failed to open SQLite reader at {}", path.display()))?;
        schema::configure_connection(&conn)?;
        Ok(Self { conn })
    }

    /// Versions are comparable only on the same connection, across read transactions.
    pub fn data_version(&self) -> Result<i64> {
        Ok(self
            .conn
            .query_row("PRAGMA data_version", [], |row| row.get(0))?)
    }

    /// Puts everything written until the commit into one transaction. It takes the write lock at
    /// once: one that starts by reading fails if somebody else writes before its own first write.
    pub fn begin_write(&self) -> Result<Transaction<'_>> {
        Ok(Transaction::new_unchecked(
            &self.conn,
            TransactionBehavior::Immediate,
        )?)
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

        Ok(Self { conn })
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
