use std::collections::{HashMap, HashSet};

use anyhow::Result;
use chrono::{Duration, Utc};
use rusqlite::{OptionalExtension, params, params_from_iter, types::Value as SqlValue};
use serde::Serialize;

use crate::spotify::{NamedUri, PublicPlaylist, UserProfileSnapshot};

use super::{Database, build_users_filter_sql, format_timestamp_local, single_user_vec};

#[derive(Debug, Clone, Default, Serialize)]
#[allow(dead_code)]
pub struct ProfileDiff {
    pub renamed_from: Option<String>,
    pub new_playlists: Vec<String>,
    pub removed_playlists: Vec<String>,
    pub new_recent_artists: Vec<String>,
    pub followers_delta: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct ProfileEvent {
    pub id: i64,
    pub detected_at_ms: i64,
    pub detected_at_local: String,
    pub user_uri: String,
    pub user_name: String,
    pub event_type: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct StoredProfile {
    pub user_uri: String,
    pub user_name: String,
    pub image_url: Option<String>,
    pub color: Option<i64>,
    pub followers_count: Option<i64>,
    pub following_count: Option<i64>,
    pub recently_played_artists: Vec<NamedUri>,
    pub public_playlists: Vec<PublicPlaylist>,
    pub first_seen_ms: i64,
    pub updated_at_ms: i64,
}

impl Database {
    #[allow(dead_code)]
    pub fn upsert_profile(&self, snapshot: &UserProfileSnapshot) -> Result<ProfileDiff> {
        self.with_data_write_tx(|db| db.upsert_profile_inner(snapshot))
    }

    fn upsert_profile_inner(&self, snapshot: &UserProfileSnapshot) -> Result<ProfileDiff> {
        let now_ms = Utc::now().timestamp_millis();
        let existing: Option<(String, Option<i64>, Option<String>)> = self
            .conn
            .query_row(
                "SELECT user_name, followers_count, recently_played_artists_json FROM friend_profiles WHERE user_uri = ?1",
                params![snapshot.user_uri],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;

        let mut diff = ProfileDiff::default();
        let mut preserve_existing_artists = false;
        if let Some((old_name, old_followers, old_artists_json)) = &existing {
            if !old_name.is_empty() && old_name != &snapshot.user_name {
                diff.renamed_from = Some(old_name.clone());
            }
            if let (Some(old_f), Some(new_f)) = (*old_followers, snapshot.followers_count)
                && old_f != new_f
            {
                diff.followers_delta = Some(new_f - old_f);
            }

            let old_artists: Vec<NamedUri> = old_artists_json
                .as_deref()
                .and_then(|s| serde_json::from_str::<Vec<NamedUri>>(s).ok())
                .unwrap_or_default();
            let skip_recent_artists = !snapshot.recently_played_artists_present
                || (snapshot.recently_played_artists.is_empty() && !old_artists.is_empty());
            if skip_recent_artists {
                preserve_existing_artists = true;
            } else {
                let old_artist_keys: HashSet<String> = old_artists
                    .iter()
                    .map(|a| {
                        if !a.uri.is_empty() {
                            a.uri.clone()
                        } else {
                            a.name.to_lowercase()
                        }
                    })
                    .collect();
                let mut seen_new_artists: HashSet<String> = HashSet::new();
                for artist in &snapshot.recently_played_artists {
                    let key = if !artist.uri.is_empty() {
                        artist.uri.clone()
                    } else {
                        artist.name.to_lowercase()
                    };
                    if !key.is_empty()
                        && !old_artist_keys.contains(&key)
                        && seen_new_artists.insert(key)
                    {
                        let label = if !artist.name.is_empty() {
                            artist.name.clone()
                        } else {
                            artist.uri.clone()
                        };
                        diff.new_recent_artists.push(label);
                    }
                }
            }
        }

        let artists_json: Option<String> = if preserve_existing_artists {
            None
        } else if snapshot.recently_played_artists_present || existing.is_none() {
            Some(serde_json::to_string(&snapshot.recently_played_artists)?)
        } else {
            None
        };

        self.conn.execute(
            "
            INSERT INTO friend_profiles (
                user_uri, user_name, image_url, color,
                followers_count, following_count,
                recently_played_artists_json, first_seen_ms, updated_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
            ON CONFLICT(user_uri) DO UPDATE SET
                user_name = excluded.user_name,
                image_url = COALESCE(excluded.image_url, friend_profiles.image_url),
                color = COALESCE(excluded.color, friend_profiles.color),
                followers_count = COALESCE(excluded.followers_count, friend_profiles.followers_count),
                following_count = COALESCE(excluded.following_count, friend_profiles.following_count),
                recently_played_artists_json = COALESCE(excluded.recently_played_artists_json, friend_profiles.recently_played_artists_json),
                updated_at_ms = excluded.updated_at_ms
            ",
            params![
                snapshot.user_uri,
                snapshot.user_name,
                snapshot.image_url,
                snapshot.color,
                snapshot.followers_count,
                snapshot.following_count,
                artists_json,
                now_ms,
            ],
        )?;

        let skip_playlists = !snapshot.public_playlists_present
            || (snapshot.total_public_playlists_count.is_some_and(|c| c > 0)
                && snapshot.public_playlists.is_empty());

        if !skip_playlists {
            let mut existing_playlists: HashMap<String, (String, i64)> = HashMap::new();
            {
                let mut stmt = self.conn.prepare(
                    "SELECT playlist_uri, name, missed_polls FROM friend_public_playlists WHERE user_uri = ?1",
                )?;
                let rows = stmt.query_map(params![snapshot.user_uri], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })?;
                for r in rows {
                    let (uri, name, missed_polls) = r?;
                    existing_playlists.insert(uri, (name, missed_polls));
                }
            }

            let mut incoming_playlist_uris: HashSet<String> = HashSet::new();
            for pl in &snapshot.public_playlists {
                if pl.uri.is_empty() {
                    continue;
                }
                incoming_playlist_uris.insert(pl.uri.clone());
                if existing.is_some() && !existing_playlists.contains_key(&pl.uri) {
                    diff.new_playlists.push(pl.name.clone());
                }

                self.conn.execute(
                    "
                    INSERT INTO friend_public_playlists (
                        user_uri, playlist_uri, name, owner_name, owner_uri,
                        followers_count, image_url, first_seen_ms, last_seen_ms, missed_polls
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, 0)
                    ON CONFLICT(user_uri, playlist_uri) DO UPDATE SET
                        name = excluded.name,
                        owner_name = COALESCE(excluded.owner_name, friend_public_playlists.owner_name),
                        owner_uri = COALESCE(excluded.owner_uri, friend_public_playlists.owner_uri),
                        followers_count = COALESCE(excluded.followers_count, friend_public_playlists.followers_count),
                        image_url = COALESCE(excluded.image_url, friend_public_playlists.image_url),
                        last_seen_ms = excluded.last_seen_ms,
                        missed_polls = 0
                    ",
                    params![
                        snapshot.user_uri,
                        pl.uri,
                        pl.name,
                        pl.owner_name,
                        pl.owner_uri,
                        pl.followers_count,
                        pl.image_url,
                        now_ms,
                    ],
                )?;
            }

            if existing.is_some() {
                let is_total_wipeout =
                    incoming_playlist_uris.is_empty() && !existing_playlists.is_empty();
                let miss_threshold: i64 = if is_total_wipeout { 3 } else { 2 };

                let mut missing: Vec<(String, String, i64)> = existing_playlists
                    .into_iter()
                    .filter(|(uri, _)| !incoming_playlist_uris.contains(uri))
                    .map(|(uri, (name, missed_polls))| (uri, name, missed_polls))
                    .collect();
                missing.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

                for (uri, name, missed_polls) in missing {
                    if missed_polls + 1 >= miss_threshold {
                        let label = if !name.is_empty() { name } else { uri.clone() };
                        diff.removed_playlists.push(label);
                        self.conn.execute(
                            "DELETE FROM friend_public_playlists WHERE user_uri = ?1 AND playlist_uri = ?2",
                            params![snapshot.user_uri, uri],
                        )?;
                    } else {
                        self.conn.execute(
                            "UPDATE friend_public_playlists SET missed_polls = missed_polls + 1 WHERE user_uri = ?1 AND playlist_uri = ?2",
                            params![snapshot.user_uri, uri],
                        )?;
                    }
                }
            }
        }

        if existing.is_some() {
            // Record profile changelog events for already-seen users.
            if let Some(old_name) = &diff.renamed_from {
                self.insert_profile_event(
                    now_ms,
                    &snapshot.user_uri,
                    &snapshot.user_name,
                    "rename",
                    &format!("Renamed from '{}' to '{}'", old_name, snapshot.user_name),
                )?;
            }
            if let Some(delta) = diff.followers_delta
                && delta != 0
            {
                let summary = match snapshot.followers_count {
                    Some(total) => format!("Followers {delta:+} (now {total})"),
                    None => format!("Followers {delta:+}"),
                };
                self.insert_profile_event(
                    now_ms,
                    &snapshot.user_uri,
                    &snapshot.user_name,
                    "followers",
                    &summary,
                )?;
            }
            for pl_name in &diff.new_playlists {
                self.insert_profile_event(
                    now_ms,
                    &snapshot.user_uri,
                    &snapshot.user_name,
                    "playlist_added",
                    &format!("Added public playlist '{pl_name}'"),
                )?;
            }
            for pl_name in &diff.removed_playlists {
                self.insert_profile_event(
                    now_ms,
                    &snapshot.user_uri,
                    &snapshot.user_name,
                    "playlist_removed",
                    &format!("Removed public playlist '{pl_name}'"),
                )?;
            }
            for artist in &diff.new_recent_artists {
                self.insert_profile_event(
                    now_ms,
                    &snapshot.user_uri,
                    &snapshot.user_name,
                    "recent_artist",
                    &format!("New recently played artist: {artist}"),
                )?;
            }
        }

        Ok(diff)
    }

    pub(super) fn insert_profile_event(
        &self,
        detected_at_ms: i64,
        user_uri: &str,
        user_name: &str,
        event_type: &str,
        summary: &str,
    ) -> Result<()> {
        self.with_data_write(|db| {
            db.conn.execute(
                "
                INSERT INTO profile_events (
                    detected_at_ms, user_uri, user_name, event_type, summary
                ) VALUES (?1, ?2, ?3, ?4, ?5)
                ",
                params![detected_at_ms, user_uri, user_name, event_type, summary],
            )?;
            Ok(())
        })
    }

    #[allow(dead_code)]
    pub fn query_profile_events(
        &self,
        friend_filter: Option<&str>,
        days: Option<i64>,
        limit: Option<usize>,
    ) -> Result<Vec<ProfileEvent>> {
        let users = single_user_vec(friend_filter);
        self.query_profile_events_internal(&users, days, limit)
    }

    #[allow(dead_code)]
    pub fn query_profile_events_for_users(
        &self,
        users: &[String],
        days: Option<i64>,
        limit: usize,
    ) -> Result<Vec<ProfileEvent>> {
        self.query_profile_events_internal(users, days, Some(limit))
    }

    fn query_profile_events_internal(
        &self,
        users: &[String],
        days: Option<i64>,
        limit: Option<usize>,
    ) -> Result<Vec<ProfileEvent>> {
        let since_ms = days
            .map(|d| (Utc::now() - Duration::days(d)).timestamp_millis())
            .unwrap_or(0);
        let limit_val = limit.map(|l| l as i64).unwrap_or(-1);

        let mut bind_values: Vec<SqlValue> = vec![SqlValue::Integer(since_ms)];
        let user_clause =
            build_users_filter_sql(users, "user_uri", "user_name", &mut bind_values);
        bind_values.push(SqlValue::Integer(limit_val));

        let sql = format!(
            "
            SELECT id, detected_at_ms, user_uri, user_name, event_type, summary
            FROM profile_events
            WHERE detected_at_ms >= ?
              AND {user_clause}
            ORDER BY detected_at_ms DESC, id DESC
            LIMIT ?
            "
        );
        let mut stmt = self.conn.prepare(&sql)?;

        let rows = stmt
            .query_map(params_from_iter(bind_values.iter()), |row| {
                let detected_at_ms: i64 = row.get(1)?;
                Ok(ProfileEvent {
                    id: row.get(0)?,
                    detected_at_ms,
                    detected_at_local: format_timestamp_local(detected_at_ms),
                    user_uri: row.get(2)?,
                    user_name: row.get(3)?,
                    event_type: row.get(4)?,
                    summary: row.get(5)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(rows)
    }

    #[allow(dead_code)]
    pub fn query_profiles(&self, friend_filter: Option<&str>) -> Result<Vec<StoredProfile>> {
        let users = single_user_vec(friend_filter);
        self.query_profiles_for_users(&users)
    }

    #[allow(dead_code)]
    pub fn query_profiles_for_users(&self, users: &[String]) -> Result<Vec<StoredProfile>> {
        let mut bind_values: Vec<SqlValue> = Vec::new();
        let user_clause =
            build_users_filter_sql(users, "user_uri", "user_name", &mut bind_values);

        let sql = format!(
            "
            SELECT
                user_uri, user_name, image_url, color,
                followers_count, following_count,
                recently_played_artists_json, first_seen_ms, updated_at_ms
            FROM friend_profiles
            WHERE {user_clause}
            ORDER BY user_name COLLATE NOCASE ASC
            "
        );
        let mut stmt = self.conn.prepare(&sql)?;

        let raw_profiles = stmt
            .query_map(params_from_iter(bind_values.iter()), row_to_stored_profile)?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        self.attach_public_playlists(raw_profiles)
    }

    #[allow(dead_code)]
    pub fn get_profile_by_uri(&self, user_uri: &str) -> Result<Option<StoredProfile>> {
        let profile = self
            .conn
            .query_row(
                "
                SELECT
                    user_uri, user_name, image_url, color,
                    followers_count, following_count,
                    recently_played_artists_json, first_seen_ms, updated_at_ms
                FROM friend_profiles
                WHERE LOWER(user_uri) = LOWER(?1)
                LIMIT 1
                ",
                params![user_uri],
                row_to_stored_profile,
            )
            .optional()?;

        match profile {
            Some(p) => Ok(self.attach_public_playlists(vec![p])?.into_iter().next()),
            None => Ok(None),
        }
    }

    /// Point-lookup of a stored public playlist by URI (case-insensitive) via `idx_public_playlists_uri_nocase`.
    #[allow(clippy::type_complexity)]
    pub fn lookup_public_playlist_by_uri(
        &self,
        playlist_uri: &str,
    ) -> Result<Option<(String, Option<String>, Option<String>)>> {
        let row = self
            .conn
            .query_row(
                "
                SELECT name, owner_name, NULLIF(image_url, '')
                FROM friend_public_playlists
                WHERE playlist_uri = ?1 COLLATE NOCASE
                ORDER BY last_seen_ms DESC
                LIMIT 1
                ",
                params![playlist_uri],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        Ok(row)
    }

    fn attach_public_playlists(
        &self,
        mut raw_profiles: Vec<StoredProfile>,
    ) -> Result<Vec<StoredProfile>> {
        if raw_profiles.is_empty() {
            return Ok(raw_profiles);
        }

        const CHUNK_SIZE: usize = 500;
        let mut by_user: HashMap<String, Vec<PublicPlaylist>> =
            HashMap::with_capacity(raw_profiles.len());

        let user_uris: Vec<&str> = raw_profiles.iter().map(|p| p.user_uri.as_str()).collect();
        for chunk in user_uris.chunks(CHUNK_SIZE) {
            let placeholders = vec!["?"; chunk.len()].join(", ");
            let sql = format!(
                "
                SELECT user_uri, playlist_uri, name, owner_name, owner_uri, followers_count, image_url
                FROM friend_public_playlists
                WHERE user_uri IN ({placeholders})
                ORDER BY last_seen_ms DESC, name COLLATE NOCASE ASC
                "
            );
            let mut pl_stmt = self.conn.prepare(&sql)?;
            let rows = pl_stmt.query_map(params_from_iter(chunk.iter().copied()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    PublicPlaylist {
                        uri: row.get(1)?,
                        name: row.get(2)?,
                        owner_name: row.get(3)?,
                        owner_uri: row.get(4)?,
                        followers_count: row.get(5)?,
                        image_url: row.get(6)?,
                    },
                ))
            })?;
            for row in rows {
                let (user_uri, playlist) = row?;
                by_user.entry(user_uri).or_default().push(playlist);
            }
        }

        for profile in &mut raw_profiles {
            if let Some(playlists) = by_user.remove(&profile.user_uri) {
                profile.public_playlists = playlists;
            }
        }

        Ok(raw_profiles)
    }
}

pub(super) fn extract_quoted_playlist_name(summary: &str) -> Option<&str> {
    let start = summary.find('\'')?;
    let end = summary.rfind('\'')?;
    if end > start + 1 {
        Some(&summary[start + 1..end])
    } else {
        None
    }
}

pub(super) fn repair_v6_phantom_playlist_churn(conn: &rusqlite::Connection) -> Result<usize> {
    const SIX_HOURS_MS: i64 = 6 * 60 * 60 * 1000;

    struct RawPlaylistEvent {
        id: i64,
        detected_at_ms: i64,
        event_type: String,
    }

    let mut groups: HashMap<(String, String), Vec<RawPlaylistEvent>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "
            SELECT id, detected_at_ms, user_uri, event_type, summary
            FROM profile_events
            WHERE event_type IN ('playlist_removed', 'playlist_added')
            ORDER BY detected_at_ms ASC, id ASC
            ",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?;
        for r in rows {
            let (id, detected_at_ms, user_uri, event_type, summary) = r?;
            if let Some(pl_name) = extract_quoted_playlist_name(&summary) {
                groups
                    .entry((user_uri.to_lowercase(), pl_name.to_string()))
                    .or_default()
                    .push(RawPlaylistEvent {
                        id,
                        detected_at_ms,
                        event_type,
                    });
            }
        }
    }

    let mut ids_to_delete: Vec<i64> = Vec::new();
    for events in groups.values() {
        let mut removed_events: Vec<(i64, i64)> = Vec::new();
        let mut added_events: Vec<(i64, i64)> = Vec::new();
        for ev in events {
            if ev.event_type == "playlist_removed" {
                removed_events.push((ev.id, ev.detected_at_ms));
            } else if ev.event_type == "playlist_added" {
                added_events.push((ev.id, ev.detected_at_ms));
            }
        }

        let mut used_added: HashSet<i64> = HashSet::new();
        for (rem_id, rem_ts) in removed_events {
            // Prefer an unmatched playlist_added at or after the removal within 6h,
            // falling back to any unmatched playlist_added within +/- 6h.
            let matched = added_events
                .iter()
                .find(|(add_id, add_ts)| {
                    !used_added.contains(add_id)
                        && *add_ts >= rem_ts
                        && (*add_ts - rem_ts) <= SIX_HOURS_MS
                })
                .or_else(|| {
                    added_events.iter().find(|(add_id, add_ts)| {
                        !used_added.contains(add_id) && (*add_ts - rem_ts).abs() <= SIX_HOURS_MS
                    })
                });

            if let Some(&(add_id, _)) = matched {
                used_added.insert(add_id);
                ids_to_delete.push(rem_id);
                ids_to_delete.push(add_id);
            }
        }
    }

    if ids_to_delete.is_empty() {
        return Ok(0);
    }

    let mut deleted = 0usize;
    let mut del_stmt = conn.prepare("DELETE FROM profile_events WHERE id = ?1")?;
    for id in ids_to_delete {
        deleted += del_stmt.execute(params![id])?;
    }

    Ok(deleted)
}

fn row_to_stored_profile(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredProfile> {
    let artists_json: Option<String> = row.get(6)?;
    let recently_played_artists = artists_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<Vec<NamedUri>>(s).ok())
        .unwrap_or_default();
    Ok(StoredProfile {
        user_uri: row.get(0)?,
        user_name: row.get(1)?,
        image_url: row.get(2)?,
        color: row.get(3)?,
        followers_count: row.get(4)?,
        following_count: row.get(5)?,
        recently_played_artists,
        public_playlists: Vec::new(),
        first_seen_ms: row.get(7)?,
        updated_at_ms: row.get(8)?,
    })
}
