use std::collections::{HashMap, HashSet};

use anyhow::Result;
use chrono::{Duration, Utc};
use rusqlite::{OptionalExtension, params, params_from_iter, types::Value as SqlValue};
use serde::Serialize;

use crate::spotify::SocialRelationSnapshot;

use super::{Database, ProfileEvent, build_users_filter_sql, format_timestamp_local};

#[derive(Debug, Clone, Default, Serialize)]
pub struct SocialDiff {
    pub is_baseline: bool,
    pub added: Vec<String>,
    pub removed: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SocialEdgeItem {
    pub target_uri: String,
    pub target_name: String,
    pub target_image_url: Option<String>,
    pub target_type: String,
    pub status: String,
    pub first_seen_ms: i64,
    pub last_seen_ms: i64,
    pub removed_at_ms: Option<i64>,
    pub is_mutual: bool,
    pub is_new: bool,
    pub is_tracked_friend: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SocialCounts {
    pub followers_active: i64,
    pub following_active: i64,
    pub mutuals: i64,
    pub new_followers: i64,
    pub lost_followers: i64,
    pub new_following: i64,
    pub unfollowed: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct UserSocialReport {
    pub user_uri: String,
    pub user_name: String,
    pub followers_synced_at_ms: Option<i64>,
    pub following_synced_at_ms: Option<i64>,
    pub initial_followers_sync_ms: Option<i64>,
    pub initial_following_sync_ms: Option<i64>,
    pub followers: Vec<SocialEdgeItem>,
    pub following: Vec<SocialEdgeItem>,
    pub recent_changes: Vec<ProfileEvent>,
    pub counts: SocialCounts,
}

#[derive(Debug, Clone, Serialize)]
pub struct SocialNetworkEdge {
    pub from_uri: String,
    pub from_name: String,
    pub from_image_url: Option<String>,
    pub to_uri: String,
    pub to_name: String,
    pub to_image_url: Option<String>,
    pub is_mutual: bool,
    pub first_seen_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SocialNetworkSummary {
    pub connections: Vec<SocialNetworkEdge>,
    pub recent_changes: Vec<ProfileEvent>,
    pub tracked_user_count: i64,
}

impl Database {
    pub fn upsert_social_relations(
        &self,
        owner_name: &str,
        snapshot: &SocialRelationSnapshot,
    ) -> Result<SocialDiff> {
        if !snapshot.list_present {
            return Ok(SocialDiff::default());
        }
        self.with_data_write_tx(|db| db.upsert_social_relations_inner(owner_name, snapshot))
    }

    fn upsert_social_relations_inner(
        &self,
        owner_name: &str,
        snapshot: &SocialRelationSnapshot,
    ) -> Result<SocialDiff> {

        let now_ms = Utc::now().timestamp_millis();
        let display_owner_name = if owner_name.trim().is_empty() {
            snapshot
                .user_uri
                .rsplit(':')
                .next()
                .unwrap_or(&snapshot.user_uri)
        } else {
            owner_name
        };

        let existing_sync: Option<i64> = self
            .conn
            .query_row(
                "SELECT initial_sync_ms FROM user_social_sync_state WHERE owner_uri = ?1 AND relation_type = ?2",
                params![snapshot.user_uri, snapshot.relation_type],
                |row| row.get(0),
            )
            .optional()?;
        let is_baseline = existing_sync.is_none();

        if is_baseline {
            let mut seen_uris: HashSet<String> = HashSet::new();
            for item in &snapshot.items {
                if item.uri.is_empty() || !seen_uris.insert(item.uri.clone()) {
                    continue;
                }
                self.conn.execute(
                    "
                    INSERT INTO user_social_edges (
                        owner_uri, relation_type, target_uri, target_name,
                        target_image_url, target_type, status,
                        first_seen_ms, last_seen_ms, removed_at_ms, missed_polls
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?7, NULL, 0)
                    ON CONFLICT(owner_uri, relation_type, target_uri) DO UPDATE SET
                        target_name = excluded.target_name,
                        target_image_url = COALESCE(excluded.target_image_url, user_social_edges.target_image_url),
                        target_type = excluded.target_type,
                        status = 'active',
                        last_seen_ms = excluded.last_seen_ms,
                        removed_at_ms = NULL,
                        missed_polls = 0
                    ",
                    params![
                        snapshot.user_uri,
                        snapshot.relation_type,
                        item.uri,
                        item.name,
                        item.image_url,
                        item.target_type,
                        now_ms,
                    ],
                )?;
            }

            self.conn.execute(
                "
                INSERT INTO user_social_sync_state (
                    owner_uri, relation_type, initial_sync_ms, last_sync_ms, sync_count
                ) VALUES (?1, ?2, ?3, ?3, 1)
                ",
                params![snapshot.user_uri, snapshot.relation_type, now_ms],
            )?;

            return Ok(SocialDiff {
                is_baseline: true,
                added: Vec::new(),
                removed: Vec::new(),
            });
        }

        // Subsequent sync: load existing edges for diffing.
        struct ExistingEdge {
            target_name: String,
            target_type: String,
            status: String,
            missed_polls: i64,
        }

        let mut existing_edges: HashMap<String, ExistingEdge> = HashMap::new();
        {
            let mut stmt = self.conn.prepare(
                "
                SELECT target_uri, target_name, target_type, status, missed_polls
                FROM user_social_edges
                WHERE owner_uri = ?1 AND relation_type = ?2
                ",
            )?;
            let rows = stmt.query_map(
                params![snapshot.user_uri, snapshot.relation_type],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        ExistingEdge {
                            target_name: row.get(1)?,
                            target_type: row.get(2)?,
                            status: row.get(3)?,
                            missed_polls: row.get(4)?,
                        },
                    ))
                },
            )?;
            for r in rows {
                let (uri, edge) = r?;
                existing_edges.insert(uri, edge);
            }
        }

        let prev_active_count = existing_edges
            .values()
            .filter(|e| e.status == "active")
            .count();

        let mut diff = SocialDiff::default();
        let mut incoming_uris: HashSet<String> = HashSet::new();

        for item in &snapshot.items {
            if item.uri.is_empty() || !incoming_uris.insert(item.uri.clone()) {
                continue;
            }

            let was_active = existing_edges
                .get(&item.uri)
                .is_some_and(|e| e.status == "active");

            if was_active {
                self.conn.execute(
                    "
                    UPDATE user_social_edges
                    SET target_name = ?4,
                        target_image_url = COALESCE(?5, target_image_url),
                        target_type = ?6,
                        last_seen_ms = ?7,
                        missed_polls = 0
                    WHERE owner_uri = ?1 AND relation_type = ?2 AND target_uri = ?3
                    ",
                    params![
                        snapshot.user_uri,
                        snapshot.relation_type,
                        item.uri,
                        item.name,
                        item.image_url,
                        item.target_type,
                        now_ms,
                    ],
                )?;
            } else {
                self.conn.execute(
                    "
                    INSERT INTO user_social_edges (
                        owner_uri, relation_type, target_uri, target_name,
                        target_image_url, target_type, status,
                        first_seen_ms, last_seen_ms, removed_at_ms, missed_polls
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?7, NULL, 0)
                    ON CONFLICT(owner_uri, relation_type, target_uri) DO UPDATE SET
                        target_name = excluded.target_name,
                        target_image_url = COALESCE(excluded.target_image_url, user_social_edges.target_image_url),
                        target_type = excluded.target_type,
                        status = 'active',
                        first_seen_ms = excluded.first_seen_ms,
                        last_seen_ms = excluded.last_seen_ms,
                        removed_at_ms = NULL,
                        missed_polls = 0
                    ",
                    params![
                        snapshot.user_uri,
                        snapshot.relation_type,
                        item.uri,
                        item.name,
                        item.image_url,
                        item.target_type,
                        now_ms,
                    ],
                )?;

                if item.target_type == "user" {
                    let label = if !item.name.is_empty() {
                        item.name.clone()
                    } else {
                        item.uri.clone()
                    };
                    diff.added.push(label.clone());
                    let (event_type, summary) = if snapshot.relation_type == "follower" {
                        ("follower_added", format!("New follower: {label}"))
                    } else {
                        ("following_added", format!("Started following {label}"))
                    };
                    self.insert_profile_event(
                        now_ms,
                        &snapshot.user_uri,
                        display_owner_name,
                        event_type,
                        &summary,
                    )?;
                }
            }
        }

        let is_total_wipeout = incoming_uris.is_empty() && prev_active_count > 0;
        let miss_threshold: i64 = if is_total_wipeout { 3 } else { 2 };

        let mut missing_active: Vec<(String, ExistingEdge)> = existing_edges
            .into_iter()
            .filter(|(uri, edge)| edge.status == "active" && !incoming_uris.contains(uri))
            .collect();
        missing_active.sort_by(|a, b| {
            a.1.target_name
                .cmp(&b.1.target_name)
                .then_with(|| a.0.cmp(&b.0))
        });

        for (target_uri, edge) in missing_active {
            if edge.missed_polls + 1 >= miss_threshold {
                self.conn.execute(
                    "
                    UPDATE user_social_edges
                    SET status = 'removed',
                        removed_at_ms = ?4,
                        missed_polls = missed_polls + 1
                    WHERE owner_uri = ?1 AND relation_type = ?2 AND target_uri = ?3
                    ",
                    params![snapshot.user_uri, snapshot.relation_type, target_uri, now_ms],
                )?;

                if edge.target_type == "user" {
                    let label = if !edge.target_name.is_empty() {
                        edge.target_name
                    } else {
                        target_uri
                    };
                    diff.removed.push(label.clone());
                    let (event_type, summary) = if snapshot.relation_type == "follower" {
                        ("follower_removed", format!("Lost follower: {label}"))
                    } else {
                        ("following_removed", format!("Unfollowed {label}"))
                    };
                    self.insert_profile_event(
                        now_ms,
                        &snapshot.user_uri,
                        display_owner_name,
                        event_type,
                        &summary,
                    )?;
                }
            } else {
                self.conn.execute(
                    "
                    UPDATE user_social_edges
                    SET missed_polls = missed_polls + 1
                    WHERE owner_uri = ?1 AND relation_type = ?2 AND target_uri = ?3
                    ",
                    params![snapshot.user_uri, snapshot.relation_type, target_uri],
                )?;
            }
        }

        self.conn.execute(
            "
            UPDATE user_social_sync_state
            SET last_sync_ms = ?3,
                sync_count = sync_count + 1
            WHERE owner_uri = ?1 AND relation_type = ?2
            ",
            params![snapshot.user_uri, snapshot.relation_type, now_ms],
        )?;

        Ok(diff)
    }

    pub fn query_user_social(
        &self,
        user_uri: &str,
        days: Option<i64>,
        include_artists: bool,
    ) -> Result<UserSocialReport> {
        let trimmed = user_uri.trim();
        let resolved: Option<(String, String)> = self
            .conn
            .query_row(
                "
                SELECT user_uri, user_name
                FROM friend_profiles
                WHERE LOWER(user_uri) = LOWER(?1) OR LOWER(user_name) = LOWER(?1)
                LIMIT 1
                ",
                params![trimmed],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;

        let (canonical_uri, user_name) = match resolved {
            Some((u, n)) => (u, n),
            None => {
                let fallback_name = trimmed.rsplit(':').next().unwrap_or(trimmed).to_string();
                (trimmed.to_string(), fallback_name)
            }
        };

        let mut followers_synced_at_ms: Option<i64> = None;
        let mut following_synced_at_ms: Option<i64> = None;
        let mut initial_followers_sync_ms: Option<i64> = None;
        let mut initial_following_sync_ms: Option<i64> = None;
        {
            let mut stmt = self.conn.prepare(
                "
                SELECT relation_type, initial_sync_ms, last_sync_ms
                FROM user_social_sync_state
                WHERE LOWER(owner_uri) = LOWER(?1)
                ",
            )?;
            let rows = stmt.query_map(params![canonical_uri], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })?;
            for r in rows {
                let (rel, init_ms, last_ms) = r?;
                if rel == "follower" {
                    initial_followers_sync_ms = Some(init_ms);
                    followers_synced_at_ms = Some(last_ms);
                } else if rel == "following" {
                    initial_following_sync_ms = Some(init_ms);
                    following_synced_at_ms = Some(last_ms);
                }
            }
        }

        let mut tracked_friends: HashSet<String> = HashSet::new();
        {
            let mut stmt = self.conn.prepare("SELECT LOWER(user_uri) FROM friend_profiles")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            for r in rows {
                tracked_friends.insert(r?);
            }
        }

        struct RawEdge {
            relation_type: String,
            target_uri: String,
            target_name: String,
            target_image_url: Option<String>,
            target_type: String,
            status: String,
            first_seen_ms: i64,
            last_seen_ms: i64,
            removed_at_ms: Option<i64>,
        }

        let mut raw_edges: Vec<RawEdge> = Vec::new();
        {
            let mut stmt = self.conn.prepare(
                "
                SELECT
                    relation_type, target_uri, target_name, target_image_url,
                    target_type, status, first_seen_ms, last_seen_ms, removed_at_ms
                FROM user_social_edges
                WHERE LOWER(owner_uri) = LOWER(?1)
                ",
            )?;
            let rows = stmt.query_map(params![canonical_uri], |row| {
                Ok(RawEdge {
                    relation_type: row.get(0)?,
                    target_uri: row.get(1)?,
                    target_name: row.get(2)?,
                    target_image_url: row.get(3)?,
                    target_type: row.get(4)?,
                    status: row.get(5)?,
                    first_seen_ms: row.get(6)?,
                    last_seen_ms: row.get(7)?,
                    removed_at_ms: row.get(8)?,
                })
            })?;
            for r in rows {
                raw_edges.push(r?);
            }
        }

        let mut active_follower_uris: HashSet<String> = HashSet::new();
        let mut active_following_uris: HashSet<String> = HashSet::new();
        for e in &raw_edges {
            if e.status == "active" {
                let lc = e.target_uri.to_lowercase();
                if e.relation_type == "follower" {
                    active_follower_uris.insert(lc);
                } else if e.relation_type == "following" {
                    active_following_uris.insert(lc);
                }
            }
        }

        let since_ms = days.map(|d| (Utc::now() - Duration::days(d)).timestamp_millis());
        let mut followers: Vec<SocialEdgeItem> = Vec::new();
        let mut following: Vec<SocialEdgeItem> = Vec::new();
        let mut counts = SocialCounts::default();

        for e in raw_edges {
            if !include_artists && e.target_type != "user" {
                continue;
            }
            let target_lc = e.target_uri.to_lowercase();
            let is_mutual =
                active_follower_uris.contains(&target_lc) && active_following_uris.contains(&target_lc);
            let is_tracked_friend = tracked_friends.contains(&target_lc);
            let initial_sync_ms = if e.relation_type == "follower" {
                initial_followers_sync_ms
            } else {
                initial_following_sync_ms
            };
            let is_new = e.status == "active"
                && initial_sync_ms.is_some_and(|init| e.first_seen_ms > init)
                && since_ms.is_none_or(|s| e.first_seen_ms >= s);

            let is_removed_in_window = e.status == "removed"
                && since_ms.is_none_or(|s| e.removed_at_ms.is_some_and(|r| r >= s));

            if e.relation_type == "follower" {
                if e.status == "active" {
                    counts.followers_active += 1;
                    if is_new {
                        counts.new_followers += 1;
                    }
                    if is_mutual {
                        counts.mutuals += 1;
                    }
                } else if is_removed_in_window {
                    counts.lost_followers += 1;
                }
            } else if e.relation_type == "following" {
                if e.status == "active" {
                    counts.following_active += 1;
                    if is_new {
                        counts.new_following += 1;
                    }
                } else if is_removed_in_window {
                    counts.unfollowed += 1;
                }
            }

            let item = SocialEdgeItem {
                target_uri: e.target_uri,
                target_name: e.target_name,
                target_image_url: e.target_image_url,
                target_type: e.target_type,
                status: e.status,
                first_seen_ms: e.first_seen_ms,
                last_seen_ms: e.last_seen_ms,
                removed_at_ms: e.removed_at_ms,
                is_mutual,
                is_new,
                is_tracked_friend,
            };

            if e.relation_type == "follower" {
                followers.push(item);
            } else if e.relation_type == "following" {
                following.push(item);
            }
        }

        let sort_edges = |list: &mut Vec<SocialEdgeItem>| {
            list.sort_by(|a, b| {
                let a_active = a.status == "active";
                let b_active = b.status == "active";
                b_active
                    .cmp(&a_active)
                    .then_with(|| b.is_new.cmp(&a.is_new))
                    .then_with(|| b.is_mutual.cmp(&a.is_mutual))
                    .then_with(|| a.target_name.to_lowercase().cmp(&b.target_name.to_lowercase()))
            });
        };
        sort_edges(&mut followers);
        sort_edges(&mut following);

        let changes_since_ms = since_ms.unwrap_or(0);
        let mut recent_changes: Vec<ProfileEvent> = Vec::new();
        {
            let mut stmt = self.conn.prepare(
                "
                SELECT id, detected_at_ms, user_uri, user_name, event_type, summary
                FROM profile_events
                WHERE LOWER(user_uri) = LOWER(?1)
                  AND detected_at_ms >= ?2
                  AND event_type IN ('follower_added', 'follower_removed', 'following_added', 'following_removed')
                ORDER BY detected_at_ms DESC, id DESC
                LIMIT 100
                ",
            )?;
            let rows = stmt.query_map(params![canonical_uri, changes_since_ms], |row| {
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
            })?;
            for r in rows {
                recent_changes.push(r?);
            }
        }

        Ok(UserSocialReport {
            user_uri: canonical_uri,
            user_name,
            followers_synced_at_ms,
            following_synced_at_ms,
            initial_followers_sync_ms,
            initial_following_sync_ms,
            followers,
            following,
            recent_changes,
            counts,
        })
    }

    pub fn query_social_network(
        &self,
        users: &[String],
        days: Option<i64>,
    ) -> Result<SocialNetworkSummary> {
        struct TrackedUser {
            uri: String,
            name: String,
            image_url: Option<String>,
        }

        let mut tracked: HashMap<String, TrackedUser> = HashMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT user_uri, user_name, image_url FROM friend_profiles")?;
            let rows = stmt.query_map([], |row| {
                Ok(TrackedUser {
                    uri: row.get(0)?,
                    name: row.get(1)?,
                    image_url: row.get(2)?,
                })
            })?;
            for r in rows {
                let u = r?;
                tracked.insert(u.uri.to_lowercase(), u);
            }
        }
        let tracked_user_count = tracked.len() as i64;

        let mut raw_following: Vec<(String, String, i64)> = Vec::new();
        {
            let mut stmt = self.conn.prepare(
                "
                SELECT owner_uri, target_uri, first_seen_ms
                FROM user_social_edges
                WHERE relation_type = 'following' AND status = 'active'
                ",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })?;
            for r in rows {
                let (owner_uri, target_uri, first_seen_ms) = r?;
                let o_lc = owner_uri.to_lowercase();
                let t_lc = target_uri.to_lowercase();
                if tracked.contains_key(&o_lc) && tracked.contains_key(&t_lc) {
                    raw_following.push((o_lc, t_lc, first_seen_ms));
                }
            }
        }

        let pair_set: HashSet<(String, String)> = raw_following
            .iter()
            .map(|(o, t, _)| (o.clone(), t.clone()))
            .collect();

        let clean_users: Vec<String> = users
            .iter()
            .map(|u| u.trim().to_lowercase())
            .filter(|u| !u.is_empty())
            .collect();
        let matches_any = |uri_lc: &str, name: &str| -> bool {
            if clean_users.is_empty() {
                return true;
            }
            let name_lc = name.to_lowercase();
            clean_users.iter().any(|needle| {
                uri_lc == needle || name_lc.contains(needle) || uri_lc.contains(needle)
            })
        };

        let mut edges: Vec<SocialNetworkEdge> = Vec::new();
        for (o_lc, t_lc, first_seen_ms) in raw_following {
            let from = &tracked[&o_lc];
            let to = &tracked[&t_lc];
            if !clean_users.is_empty()
                && !matches_any(&o_lc, &from.name)
                && !matches_any(&t_lc, &to.name)
            {
                continue;
            }
            let is_mutual = pair_set.contains(&(t_lc.clone(), o_lc.clone()));
            edges.push(SocialNetworkEdge {
                from_uri: from.uri.clone(),
                from_name: from.name.clone(),
                from_image_url: from.image_url.clone(),
                to_uri: to.uri.clone(),
                to_name: to.name.clone(),
                to_image_url: to.image_url.clone(),
                is_mutual,
                first_seen_ms,
            });
        }
        edges.sort_by(|a, b| {
            a.from_name
                .to_lowercase()
                .cmp(&b.from_name.to_lowercase())
                .then_with(|| a.to_name.to_lowercase().cmp(&b.to_name.to_lowercase()))
        });

        let since_ms = days
            .map(|d| (Utc::now() - Duration::days(d)).timestamp_millis())
            .unwrap_or(0);
        let mut bind_values: Vec<SqlValue> = vec![SqlValue::Integer(since_ms)];
        let user_clause =
            build_users_filter_sql(users, "user_uri", "user_name", &mut bind_values);

        let changes_sql = format!(
            "
            SELECT id, detected_at_ms, user_uri, user_name, event_type, summary
            FROM profile_events
            WHERE detected_at_ms >= ?
              AND event_type IN ('follower_added', 'follower_removed', 'following_added', 'following_removed')
              AND {user_clause}
            ORDER BY detected_at_ms DESC, id DESC
            LIMIT 100
            "
        );
        let mut stmt = self.conn.prepare(&changes_sql)?;
        let recent_changes = stmt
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

        Ok(SocialNetworkSummary {
            connections: edges,
            recent_changes,
            tracked_user_count,
        })
    }
}
