use std::collections::HashMap;

use anyhow::Result;
use chrono::{Duration, Utc};
use rusqlite::{params_from_iter, types::Value as SqlValue};
use serde::Serialize;

use super::{Database, single_user_vec, spotify_uri_to_url};

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct ContextListener {
    pub user_uri: String,
    pub user_name: String,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct ContextSummary {
    pub user_uri: String,
    pub user_name: String,
    pub context_uri: String,
    pub context_name: String,
    pub context_type: String,
    pub context_owner: Option<String>,
    pub is_private: bool,
    pub image_url: Option<String>,
    pub listeners: Vec<ContextListener>,
    /// Skipped tracks included: they are part of the playlist all the same.
    pub unique_tracks: i64,
    /// Skips excluded.
    pub total_plays: i64,
    pub first_seen_ms: i64,
    pub last_seen_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct RebuiltTrack {
    pub track_uri: String,
    pub track_name: String,
    pub all_artists: String,
    pub artist_name: String,
    pub artist_uri: Option<String>,
    pub album_uri: Option<String>,
    pub album_name: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
    pub release_date: Option<String>,
    pub popularity: Option<i32>,
    /// Skips excluded, so 0 for a track that was only ever skipped.
    pub play_count: i64,
    pub first_seen_ms: i64,
    pub last_seen_ms: i64,
    pub spotify_url: String,
}

impl Database {
    #[allow(dead_code)]
    pub fn query_contexts(
        &self,
        friend_filter: Option<&str>,
        private_only: bool,
    ) -> Result<Vec<ContextSummary>> {
        let users = single_user_vec(friend_filter);
        self.query_contexts_for_users(&users, None, private_only)
    }

    #[allow(dead_code)]
    pub fn query_contexts_for_users(
        &self,
        users: &[String],
        days: Option<i64>,
        private_only: bool,
    ) -> Result<Vec<ContextSummary>> {
        let since_ms = days
            .map(|d| (Utc::now() - Duration::days(d)).timestamp_millis())
            .unwrap_or(0);
        let private_flag = if private_only { 1i64 } else { 0i64 };

        let mut bind_values: Vec<SqlValue> = vec![SqlValue::Integer(since_ms)];
        let user_clause = self.build_user_ids_filter_sql(users, "e.user_id", &mut bind_values)?;
        bind_values.push(SqlValue::Integer(private_flag));
        bind_values.push(SqlValue::Integer(since_ms));

        // Aggregate per `(context_id, user_id)` using the covering partial index without joining
        // `tracks` on every listen event; resolve fallback track artwork only for contexts that
        // lack both `context_image_url` and a matching public playlist cover.
        let events_join = if user_clause == "1=1" {
            "CROSS JOIN listen_events e INDEXED BY idx_listen_events_context_user_track_time"
        } else {
            "JOIN listen_events e"
        };
        let sql = format!(
            "
            WITH agg AS (
                SELECT
                    e.context_id,
                    e.user_id,
                    COUNT(DISTINCT e.track_id) AS unique_tracks,
                    COUNT(*) FILTER (WHERE COALESCE(e.was_skipped, 0) = 0) AS total_plays,
                    MIN(e.played_at_ms) AS first_seen_ms,
                    MAX(e.played_at_ms) AS last_seen_ms,
                    MAX(e.track_id) AS sample_track_id
                FROM contexts c
                {events_join} ON e.context_id = c.id
                WHERE e.played_at_ms >= ?
                  AND {user_clause}
                  AND (
                      (c.context_uri IS NOT NULL AND c.context_uri != '')
                      OR (c.context_name IS NOT NULL AND c.context_name != '')
                  )
                  AND LOWER(COALESCE(c.context_type, '')) NOT IN ('track', 'search')
                  AND LOWER(COALESCE(c.context_uri, '')) NOT LIKE 'spotify:track:%'
                  AND LOWER(COALESCE(c.context_uri, '')) NOT LIKE 'spotify:search:%'
                  AND NOT (
                      LOWER(COALESCE(c.context_type, '')) = 'other'
                      AND (c.context_name IS NULL OR c.context_name = '')
                  )
                  AND (
                      ? = 0
                      OR c.context_is_private = 1
                      OR LOWER(COALESCE(c.context_type, '')) IN ('liked_songs', 'collection', 'dj')
                  )
                GROUP BY e.context_id, e.user_id
            )
            SELECT
                u.user_uri,
                u.user_name,
                COALESCE(c.context_uri, '') AS ctx_uri,
                CASE
                    WHEN LOWER(COALESCE(NULLIF(c.context_type, ''), '')) IN ('liked_songs', 'collection')
                    THEN 'Liked Songs'
                    WHEN LOWER(COALESCE(NULLIF(c.context_type, ''), '')) = 'dj'
                    THEN 'DJ'
                    ELSE COALESCE(NULLIF(c.context_name, ''), '')
                END AS ctx_name,
                COALESCE(NULLIF(c.context_type, ''), 'other') AS ctx_type,
                CASE
                    WHEN LOWER(COALESCE(NULLIF(c.context_type, ''), '')) IN ('liked_songs', 'collection', 'dj')
                    THEN u.user_name
                    ELSE NULLIF(c.context_owner, '')
                END AS ctx_owner,
                CASE
                    WHEN LOWER(COALESCE(c.context_type, '')) IN ('liked_songs', 'collection', 'dj') THEN 1
                    ELSE c.context_is_private
                END AS is_priv,
                COALESCE(
                    NULLIF(c.context_image_url, ''),
                    (SELECT MAX(NULLIF(image_url, '')) FROM friend_public_playlists
                     WHERE playlist_uri = c.context_uri),
                    -- DJ and Liked Songs have artwork of their own in the UI.
                    CASE
                        WHEN LOWER(COALESCE(c.context_type, '')) NOT IN ('liked_songs', 'collection', 'dj')
                        THEN COALESCE(
                            NULLIF(t.cover_url, ''),
                            (SELECT NULLIF(t2.cover_url, '')
                             FROM listen_events e2 INDEXED BY idx_listen_events_context_user_track_time
                             JOIN tracks t2 ON t2.id = e2.track_id
                             WHERE e2.context_id = a.context_id
                               AND e2.user_id = a.user_id
                               AND e2.played_at_ms >= ?
                               AND t2.cover_url IS NOT NULL AND t2.cover_url != ''
                             LIMIT 1)
                        )
                    END
                ) AS image_url,
                a.unique_tracks,
                a.total_plays,
                a.first_seen_ms,
                a.last_seen_ms,
                COALESCE(NULLIF(c.context_uri, ''), c.context_name) AS ctx_key
            FROM agg a
            JOIN contexts c ON c.id = a.context_id
            JOIN users u ON u.id = a.user_id
            LEFT JOIN tracks t ON t.id = a.sample_track_id
                AND COALESCE(c.context_image_url, '') = ''
                AND LOWER(COALESCE(c.context_type, '')) NOT IN ('liked_songs', 'collection', 'dj')
            ORDER BY a.total_plays DESC, a.last_seen_ms DESC
            "
        );

        let mut stmt = self.conn.prepare(&sql)?;
        let mut rows = stmt
            .query_map(params_from_iter(bind_values.iter()), |row| {
                let is_priv: i64 = row.get(6)?;
                let ctx_key: String = row.get(12)?;
                Ok((
                    ctx_key,
                    ContextSummary {
                        user_uri: row.get(0)?,
                        user_name: row.get(1)?,
                        context_uri: row.get(2)?,
                        context_name: row.get(3)?,
                        context_type: row.get(4)?,
                        context_owner: row.get(5)?,
                        is_private: is_priv != 0,
                        image_url: row.get(7)?,
                        listeners: Vec::new(),
                        unique_tracks: row.get(8)?,
                        total_plays: row.get(9)?,
                        first_seen_ms: row.get(10)?,
                        last_seen_ms: row.get(11)?,
                    },
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let images = self
            .conn
            .prepare("SELECT user_uri, image_url FROM friend_profiles WHERE image_url != ''")?
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        let mut listeners_by_ctx: HashMap<String, Vec<(i64, ContextListener)>> = HashMap::new();
        for (key, summary) in &rows {
            listeners_by_ctx.entry(key.clone()).or_default().push((
                summary.last_seen_ms,
                ContextListener {
                    user_uri: summary.user_uri.clone(),
                    user_name: summary.user_name.clone(),
                    image_url: images.get(&summary.user_uri).cloned(),
                },
            ));
        }
        for listeners in listeners_by_ctx.values_mut() {
            listeners.sort_by_cached_key(|(last, listener)| {
                (
                    std::cmp::Reverse(*last),
                    listener.user_name.to_ascii_lowercase(),
                )
            });
        }
        for (key, summary) in &mut rows {
            summary.listeners = listeners_by_ctx[key]
                .iter()
                .map(|(_, l)| l.clone())
                .collect();
        }
        Ok(rows.into_iter().map(|(_, summary)| summary).collect())
    }

    #[allow(dead_code)]
    pub fn rebuild_playlist(
        &self,
        friend_filter: Option<&str>,
        context_query: &str,
    ) -> Result<Vec<RebuiltTrack>> {
        let users = single_user_vec(friend_filter);
        self.rebuild_playlist_for_users(&users, None, context_query)
    }

    #[allow(dead_code)]
    pub fn rebuild_playlist_for_users(
        &self,
        users: &[String],
        days: Option<i64>,
        context_query: &str,
    ) -> Result<Vec<RebuiltTrack>> {
        let (sql, bind_values) = self.rebuild_query(users, days, context_query)?;
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(bind_values.iter()), |row| {
                let track_uri: String = row.get(0)?;
                let spotify_url = spotify_uri_to_url(&track_uri);
                Ok(RebuiltTrack {
                    track_uri,
                    track_name: row.get(1)?,
                    all_artists: row.get(2)?,
                    album_name: row.get(3)?,
                    cover_url: row.get(4)?,
                    duration_ms: row.get(5)?,
                    release_date: row.get(6)?,
                    popularity: row.get(7)?,
                    play_count: row.get(8)?,
                    first_seen_ms: row.get(9)?,
                    last_seen_ms: row.get(10)?,
                    artist_name: row.get(11)?,
                    artist_uri: row.get(12)?,
                    album_uri: row.get(13)?,
                    spotify_url,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(rows)
    }

    pub(super) fn rebuild_query(
        &self,
        users: &[String],
        days: Option<i64>,
        context_query: &str,
    ) -> Result<(String, Vec<SqlValue>)> {
        let since_ms = days
            .map(|d| (Utc::now() - Duration::days(d)).timestamp_millis())
            .unwrap_or(0);
        let trimmed_query = context_query.trim().to_lowercase();
        let is_exact_uri = trimmed_query.starts_with("spotify:");

        let mut bind_values: Vec<SqlValue> = vec![SqlValue::Integer(since_ms)];
        let user_clause = self.build_user_ids_filter_sql(users, "e.user_id", &mut bind_values)?;
        let ctx_clause = if is_exact_uri {
            bind_values.push(SqlValue::Text(trimmed_query));
            "c.context_uri = ? COLLATE NOCASE"
        } else {
            let ctx_pattern = format!("%{trimmed_query}%");
            bind_values.push(SqlValue::Text(ctx_pattern.clone()));
            bind_values.push(SqlValue::Text(ctx_pattern.clone()));
            bind_values.push(SqlValue::Text(ctx_pattern));
            "(LOWER(COALESCE(c.context_uri, '')) LIKE ? OR LOWER(COALESCE(c.context_name, '')) LIKE ? OR LOWER(COALESCE(c.context_type, '')) LIKE ?)"
        };

        let sql = format!(
            "
            SELECT
                t.track_uri,
                t.track_name,
                COALESCE(NULLIF(t.all_artists, ''), t.artist_name) AS all_artists_display,
                t.album_name,
                NULLIF(t.cover_url, '') AS cover_url,
                t.duration_ms,
                t.release_date,
                MAX(e.popularity) AS popularity,
                COUNT(*) FILTER (WHERE COALESCE(e.was_skipped, 0) = 0) AS play_count,
                MIN(e.played_at_ms) AS first_seen_ms,
                MAX(e.played_at_ms) AS last_seen_ms,
                t.artist_name, t.artist_uri, t.album_uri
            FROM listen_events e INDEXED BY idx_listen_events_context_time
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {user_clause}
              AND e.context_id IN (SELECT c.id FROM contexts c WHERE {ctx_clause})
            GROUP BY e.track_id
            ORDER BY play_count DESC, last_seen_ms DESC
            "
        );

        Ok((sql, bind_values))
    }
}
