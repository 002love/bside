use std::collections::HashMap;

use anyhow::Result;
use rusqlite::params;

use super::Database;
use crate::spotify::ArtistGenres;

/// Genres drift slowly; refresh successfully fetched artists every 60 days.
pub const GENRE_REFRESH_AFTER_MS: i64 = 60 * 24 * 60 * 60 * 1000;
/// Artists Spotify did not return are retried weekly.
pub const GENRE_MISSING_RETRY_AFTER_MS: i64 = 7 * 24 * 60 * 60 * 1000;

const STATUS_OK: &str = "ok";
const STATUS_MISSING: &str = "missing";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingGenreArtist {
    pub artist_uri: String,
    pub artist_name: String,
    pub plays: i64,
}

/// Cached genre lookup state for one artist.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArtistGenreState {
    /// Fetched; may be empty when Spotify has no genres for the artist.
    Known(Vec<String>),
    /// Spotify did not return the artist.
    Missing,
}

fn parse_genres_json(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

impl Database {
    /// Artists from logged track listens whose genres were never fetched or are stale,
    /// never-fetched first, then by play count so the most influential artists resolve first.
    pub fn pending_genre_artists(
        &self,
        now_ms: i64,
        limit: usize,
    ) -> Result<Vec<PendingGenreArtist>> {
        let ok_before = now_ms - GENRE_REFRESH_AFTER_MS;
        let missing_before = now_ms - GENRE_MISSING_RETRY_AFTER_MS;
        let mut stmt = self.conn.prepare(
            "
            SELECT t.artist_uri, MAX(t.artist_name), COUNT(*) AS plays,
                   MAX(CASE WHEN g.artist_uri IS NULL THEN 1 ELSE 0 END) AS never_fetched
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            LEFT JOIN artist_genres g ON g.artist_uri = t.artist_uri
            WHERE t.artist_uri LIKE 'spotify:artist:%'
              AND t.item_type = 'track'
              AND (
                    g.artist_uri IS NULL
                 OR (g.status = ?1 AND g.fetched_at_ms < ?2)
                 OR (g.status <> ?1 AND g.fetched_at_ms < ?3)
              )
            GROUP BY t.artist_uri
            ORDER BY never_fetched DESC, plays DESC, t.artist_uri ASC
            LIMIT ?4
            ",
        )?;
        let rows = stmt.query_map(
            params![STATUS_OK, ok_before, missing_before, limit as i64],
            |row| {
                Ok(PendingGenreArtist {
                    artist_uri: row.get(0)?,
                    artist_name: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    plays: row.get(2)?,
                })
            },
        )?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(Into::into)
    }

    /// Persists one genre sync batch atomically.
    pub fn store_artist_genres(
        &self,
        found: &[ArtistGenres],
        missing: &[String],
        now_ms: i64,
    ) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut upsert = tx.prepare(
                "
                INSERT INTO artist_genres (artist_uri, artist_name, genres_json, status, fetched_at_ms)
                VALUES (?1, ?2, ?3, ?4, ?5)
                ON CONFLICT(artist_uri) DO UPDATE SET
                    artist_name = COALESCE(excluded.artist_name, artist_genres.artist_name),
                    genres_json = excluded.genres_json,
                    status = excluded.status,
                    fetched_at_ms = excluded.fetched_at_ms
                ",
            )?;
            for artist in found {
                let genres_json = serde_json::to_string(&artist.genres)?;
                upsert.execute(params![
                    artist.artist_uri,
                    artist.artist_name,
                    genres_json,
                    STATUS_OK,
                    now_ms
                ])?;
            }

            // Keep previously known genres if a refresh transiently misses the artist.
            let mut mark_missing = tx.prepare(
                "
                INSERT INTO artist_genres (artist_uri, artist_name, genres_json, status, fetched_at_ms)
                VALUES (?1, NULL, '[]', ?2, ?3)
                ON CONFLICT(artist_uri) DO UPDATE SET
                    status = CASE WHEN artist_genres.status = ?4 THEN artist_genres.status ELSE ?2 END,
                    fetched_at_ms = ?3
                ",
            )?;
            for uri in missing {
                mark_missing.execute(params![uri, STATUS_MISSING, now_ms, STATUS_OK])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Cached genre state for every artist with a track listen since `since_ms`.
    pub fn artist_genre_states_since(
        &self,
        since_ms: i64,
    ) -> Result<HashMap<String, ArtistGenreState>> {
        // Standalone callers still get the requested date filter. Start at
        // cached artists and stop at the first qualifying indexed listen.
        self.read_genre_states(Some(since_ms))
    }

    /// Overlap already has the artists for its window. Read the small cache
    /// directly and look up only those names while building the vectors.
    pub(super) fn read_genre_states(
        &self,
        since_ms: Option<i64>,
    ) -> Result<HashMap<String, ArtistGenreState>> {
        let sql = if since_ms.is_some() {
            "SELECT g.artist_uri, g.genres_json, g.status
             FROM artist_genres g
             WHERE EXISTS (
                 SELECT 1 FROM tracks t INDEXED BY idx_tracks_artist_uri
                 CROSS JOIN listen_events e INDEXED BY idx_listen_events_track ON e.track_id = t.id
                 WHERE t.artist_uri = g.artist_uri AND e.played_at_ms >= ?1
             )"
        } else {
            "SELECT artist_uri, genres_json, status FROM artist_genres"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(since_ms), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;

        let mut out = HashMap::new();
        for row in rows {
            let (uri, genres_json, status) = row?;
            let state = if status == STATUS_OK {
                ArtistGenreState::Known(parse_genres_json(&genres_json))
            } else {
                ArtistGenreState::Missing
            };
            out.insert(uri, state);
        }
        Ok(out)
    }

    /// Reads cached genre states only for the requested artist URIs, avoiding scanning and
    /// deserializing the entire `artist_genres` table for narrow time windows.
    pub(super) fn read_genre_states_for_uris<'a>(
        &self,
        uris: impl IntoIterator<Item = &'a str>,
    ) -> Result<HashMap<String, ArtistGenreState>> {
        let mut unique: Vec<&'a str> = uris
            .into_iter()
            .filter(|u| u.starts_with("spotify:artist:"))
            .collect();
        unique.sort_unstable();
        unique.dedup();
        let mut out = HashMap::with_capacity(unique.len());
        for chunk in unique.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(",");
            let sql = format!(
                "SELECT artist_uri, genres_json, status FROM artist_genres WHERE artist_uri IN ({placeholders})"
            );
            let mut stmt = self.conn.prepare(&sql)?;
            let mut rows = stmt.query(rusqlite::params_from_iter(chunk.iter().copied()))?;
            while let Some(row) = rows.next()? {
                let uri: String = row.get(0)?;
                let genres_json: String = row.get(1)?;
                let status: String = row.get(2)?;
                let state = if status == STATUS_OK {
                    ArtistGenreState::Known(parse_genres_json(&genres_json))
                } else {
                    ArtistGenreState::Missing
                };
                out.insert(uri, state);
            }
        }
        Ok(out)
    }
}
