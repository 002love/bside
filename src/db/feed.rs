//! Short, human-interesting facts about the circle for the home screen
//! ("maya has played Mitski three days in a row").
//!
//! Each kind has its own threshold and time window; [`pick_facts`] then keeps the list short
//! and varied. Skipped plays and podcasts never count towards a fact, except for the taste
//! match, which repeats the number shown by the overlap report.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use anyhow::Result;
use chrono::{Duration, NaiveDate};
use rusqlite::{params, params_from_iter};
use serde::Serialize;

use super::profiles::extract_quoted_playlist_name;
use super::{Database, millis_to_local};

const HOUR_MS: i64 = 60 * 60 * 1000;
const DAY_MS: i64 = 24 * HOUR_MS;

const STREAK_MIN_DAYS: i64 = 3;
const STREAK_MAX_DAYS: i64 = 30;
const REPEAT_MIN_PLAYS: i64 = 4;
const REPEAT_WINDOW_MS: i64 = 48 * HOUR_MS;
const NEW_ARTIST_MIN_PLAYS: i64 = 3;
const NEW_ARTIST_MIN_HISTORY_MS: i64 = 14 * DAY_MS;
/// One play each is the least two people can share.
const SHARED_MIN_PLAYS: i64 = 2;
/// Window for new artists, shared tracks and added playlists.
const WEEK_MS: i64 = 7 * DAY_MS;
const TASTE_WINDOW_MS: i64 = 30 * DAY_MS;

const MAX_FACTS_PER_FRIEND: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedKind {
    /// `count` consecutive local days with the same primary artist.
    ArtistStreak,
    /// `count` plays of one track within 48 hours.
    OnRepeat,
    /// `count` plays of an artist first heard this week.
    NewArtist,
    /// `count` combined plays of a track both the account owner and the friend played.
    SharedTrack,
    PlaylistAdded,
    /// Closest taste to the account owner; `count` is the match in percent.
    TasteMatch,
}

/// The order kinds take turns in; the taste match is placed separately.
const KIND_TURNS: [FeedKind; 5] = [
    FeedKind::NewArtist,
    FeedKind::OnRepeat,
    FeedKind::SharedTrack,
    FeedKind::PlaylistAdded,
    FeedKind::ArtistStreak,
];

#[derive(Debug, Clone, Serialize)]
pub struct FeedItem {
    pub kind: FeedKind,
    pub user_uri: String,
    pub user_name: String,
    pub user_image_url: Option<String>,
    /// Last play behind the fact, or when the playlist was noticed. 0 for the taste match.
    pub at_ms: i64,
    pub artist_name: Option<String>,
    /// For artist facts, the artist's track the friend played last.
    pub track_name: Option<String>,
    pub track_uri: Option<String>,
    pub cover_url: Option<String>,
    pub context_uri: Option<String>,
    pub context_name: Option<String>,
    pub count: i64,
}

impl FeedItem {
    fn about(friend: &Friend, kind: FeedKind, at_ms: i64, count: i64) -> Self {
        Self {
            kind,
            user_uri: friend.uri.clone(),
            user_name: friend.name.clone(),
            user_image_url: friend.image_url.clone(),
            at_ms,
            artist_name: None,
            track_name: None,
            track_uri: None,
            cover_url: None,
            context_uri: None,
            context_name: None,
            count,
        }
    }

    /// How far past its own threshold the fact is, so days and plays can be compared.
    fn strength(&self) -> f64 {
        let threshold = match self.kind {
            FeedKind::ArtistStreak => STREAK_MIN_DAYS,
            FeedKind::OnRepeat => REPEAT_MIN_PLAYS,
            FeedKind::NewArtist => NEW_ARTIST_MIN_PLAYS,
            FeedKind::SharedTrack => SHARED_MIN_PLAYS,
            FeedKind::PlaylistAdded | FeedKind::TasteMatch => 1,
        };
        self.count as f64 / threshold as f64
    }
}

struct Friend {
    uri: String,
    name: String,
    image_url: Option<String>,
}

/// A fact about one user's plays; `track_id` is the track behind it or the latest one.
#[derive(Clone, Copy)]
struct PlayFact {
    user_id: i64,
    track_id: i64,
    count: i64,
    at_ms: i64,
}

impl PlayFact {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            user_id: row.get(0)?,
            track_id: row.get(1)?,
            count: row.get(2)?,
            at_ms: row.get(3)?,
        })
    }
}

fn strongest_per_user(facts: impl IntoIterator<Item = PlayFact>) -> Vec<PlayFact> {
    let mut best: HashMap<i64, PlayFact> = HashMap::new();
    for fact in facts {
        let rank = |f: &PlayFact| (f.count, f.at_ms, f.track_id);
        best.entry(fact.user_id)
            .and_modify(|current| {
                if rank(&fact) > rank(current) {
                    *current = fact;
                }
            })
            .or_insert(fact);
    }
    best.into_values().collect()
}

/// Picks at most `limit` facts, newest first.
///
/// Per friend and artist only the strongest fact stays. Kinds then take turns, each offering
/// the friend featured least so far, so neither one busy friend nor one common kind fills the
/// list. The taste match always gets a place unless there is room for a single fact.
fn pick_facts(mut facts: Vec<FeedItem>, limit: usize) -> Vec<FeedItem> {
    facts.sort_by(|a, b| {
        b.strength()
            .total_cmp(&a.strength())
            .then_with(|| b.at_ms.cmp(&a.at_ms))
            .then_with(|| a.user_uri.cmp(&b.user_uri))
    });
    let mut told: HashSet<(String, String)> = HashSet::new();
    facts.retain(|fact| match &fact.artist_name {
        Some(artist) => told.insert((fact.user_uri.clone(), artist.clone())),
        None => true,
    });

    let (taste, mut pool): (Vec<FeedItem>, Vec<FeedItem>) = facts
        .into_iter()
        .partition(|fact| fact.kind == FeedKind::TasteMatch);
    let mut picked: Vec<FeedItem> = if limit > 1 || pool.is_empty() {
        taste.into_iter().take(limit).collect()
    } else {
        Vec::new()
    };

    loop {
        let before = picked.len();
        for kind in KIND_TURNS {
            if picked.len() >= limit {
                break;
            }
            let featured = |fact: &FeedItem| {
                picked
                    .iter()
                    .filter(|p| p.user_uri == fact.user_uri)
                    .count()
            };
            let next = pool
                .iter()
                .enumerate()
                .filter(|(_, fact)| fact.kind == kind)
                .map(|(idx, fact)| (idx, featured(fact)))
                .filter(|&(_, times)| times < MAX_FACTS_PER_FRIEND)
                .min_by_key(|&(_, times)| times);
            if let Some((idx, _)) = next {
                picked.push(pool.remove(idx));
            }
        }
        if picked.len() == before {
            break;
        }
    }

    picked.sort_by_key(|fact| Reverse(fact.at_ms));
    picked
}

impl Database {
    /// The most telling facts about everyone but the account owner (`self_uri`), newest first.
    pub fn query_feed(
        &self,
        now_ms: i64,
        self_uri: Option<&str>,
        limit: usize,
    ) -> Result<Vec<FeedItem>> {
        let is_self = |uri: &str| self_uri.is_some_and(|own| own.eq_ignore_ascii_case(uri));
        let mut friends = self.feed_users()?;
        let self_id = friends
            .iter()
            .find(|(_, user)| is_self(&user.uri))
            .map(|(&id, _)| id);
        friends.retain(|_, user| !is_self(&user.uri));

        let mut play_facts = vec![
            (FeedKind::ArtistStreak, self.artist_streaks(now_ms)?),
            (FeedKind::OnRepeat, self.tracks_on_repeat(now_ms)?),
            (FeedKind::NewArtist, self.new_artists(now_ms)?),
        ];
        let mut facts = self.playlists_added(now_ms)?;
        facts.retain(|fact| !is_self(&fact.user_uri));

        if let Some(self_id) = self_id {
            play_facts.push((FeedKind::SharedTrack, self.shared_tracks(now_ms, self_id)?));

            let closest = self
                .compatibility_with(self_id, now_ms - TASTE_WINDOW_MS)?
                .into_iter()
                .filter_map(|(id, score)| Some((friends.get(&id)?, score)))
                .max_by(|(a, x), (b, y)| x.total_cmp(y).then_with(|| b.uri.cmp(&a.uri)));
            if let Some((friend, score)) = closest {
                let percent = (score * 100.0).round() as i64;
                if percent > 0 {
                    facts.push(FeedItem::about(friend, FeedKind::TasteMatch, 0, percent));
                }
            }
        }

        let track_ids: Vec<i64> = play_facts
            .iter()
            .flat_map(|(_, found)| found.iter())
            .filter(|fact| friends.contains_key(&fact.user_id))
            .map(|fact| fact.track_id)
            .collect();
        let track_meta = self.load_feed_tracks(&track_ids)?;

        for (kind, found) in play_facts {
            for fact in found {
                if let (Some(friend), Some(meta)) =
                    (friends.get(&fact.user_id), track_meta.get(&fact.track_id))
                {
                    let mut item = FeedItem::about(friend, kind, fact.at_ms, fact.count);
                    item.artist_name = Some(meta.0.clone());
                    item.track_name = Some(meta.1.clone());
                    item.track_uri = Some(meta.2.clone());
                    item.cover_url = meta.3.clone();
                    facts.push(item);
                }
            }
        }

        Ok(pick_facts(facts, limit))
    }

    fn feed_users(&self) -> Result<HashMap<i64, Friend>> {
        let mut stmt = self.conn.prepare(
            "
            SELECT u.id, u.user_uri, u.user_name, NULLIF(p.image_url, '')
            FROM users u
            LEFT JOIN friend_profiles p ON p.user_uri = u.user_uri
            ",
        )?;
        let users = stmt
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    Friend {
                        uri: row.get(1)?,
                        name: row.get(2)?,
                        image_url: row.get(3)?,
                    },
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(users)
    }

    #[allow(clippy::type_complexity)]
    fn load_feed_tracks(
        &self,
        track_ids: &[i64],
    ) -> Result<HashMap<i64, (String, String, String, Option<String>)>> {
        let mut unique: Vec<i64> = track_ids.to_vec();
        unique.sort_unstable();
        unique.dedup();
        let mut out = HashMap::with_capacity(unique.len());
        for chunk in unique.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(",");
            let sql = format!(
                "SELECT id, artist_name, track_name, track_uri, NULLIF(cover_url, '') FROM tracks WHERE id IN ({placeholders})"
            );
            let mut stmt = self.conn.prepare(&sql)?;
            let mut rows = stmt.query(params_from_iter(chunk.iter().copied()))?;
            while let Some(row) = rows.next()? {
                out.insert(
                    row.get(0)?,
                    (row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?),
                );
            }
        }
        Ok(out)
    }

    /// Longest run of local days with the same artist per user, still alive today or yesterday.
    fn artist_streaks(&self, now_ms: i64) -> Result<Vec<PlayFact>> {
        struct Run {
            fact: PlayFact,
            first_day: NaiveDate,
        }

        let Some(today) = millis_to_local(now_ms).map(|dt| dt.date_naive()) else {
            return Ok(Vec::new());
        };
        let yesterday = today - Duration::days(1);

        // Collapse plays of the same artist within the same 15-minute UTC bucket in SQLite
        // (matching `MAX(e.played_at_ms)` so bare `e.track_id` is the latest play in that bucket).
        let mut stmt = self.conn.prepare(
            "
            SELECT e.user_id, e.track_id, MAX(e.played_at_ms) AS last_ms, t.artist_uri
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms BETWEEN ?1 AND ?2
              AND COALESCE(e.was_skipped, 0) = 0
              AND t.item_type = 'track'
              AND t.artist_uri LIKE 'spotify:artist:%'
            GROUP BY e.user_id, t.artist_uri, e.played_at_ms / 900000
            ORDER BY last_ms DESC
            ",
        )?;
        let mut rows = stmt.query(params![now_ms - STREAK_MAX_DAYS * DAY_MS, now_ms])?;

        // Rows go back in time, so a run only ever grows by the day before its first one.
        let mut runs: HashMap<i64, HashMap<String, Run>> = HashMap::new();
        while let Some(row) = rows.next()? {
            let user_id: i64 = row.get(0)?;
            let at_ms: i64 = row.get(2)?;
            let artist_uri = row.get_ref(3)?.as_str()?;
            let Some(day) = millis_to_local(at_ms).map(|dt| dt.date_naive()) else {
                continue;
            };

            let user_runs = runs.entry(user_id).or_default();
            if let Some(run) = user_runs.get_mut(artist_uri) {
                if day == run.first_day - Duration::days(1) && run.fact.count < STREAK_MAX_DAYS {
                    run.first_day = day;
                    run.fact.count += 1;
                }
            } else if day >= yesterday {
                let fact = PlayFact {
                    user_id,
                    track_id: row.get(1)?,
                    count: 1,
                    at_ms,
                };
                user_runs.insert(
                    artist_uri.to_string(),
                    Run {
                        fact,
                        first_day: day,
                    },
                );
            }
        }

        Ok(strongest_per_user(
            runs.into_values()
                .flat_map(HashMap::into_values)
                .map(|run| run.fact)
                .filter(|fact| fact.count >= STREAK_MIN_DAYS),
        ))
    }

    fn tracks_on_repeat(&self, now_ms: i64) -> Result<Vec<PlayFact>> {
        let mut stmt = self.conn.prepare(
            "
            SELECT e.user_id, e.track_id, COUNT(*), MAX(e.played_at_ms)
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms BETWEEN ?1 AND ?2
              AND COALESCE(e.was_skipped, 0) = 0
              AND t.item_type = 'track'
            GROUP BY e.user_id, e.track_id
            HAVING COUNT(*) >= ?3
            ",
        )?;
        let facts = stmt
            .query_map(
                params![now_ms - REPEAT_WINDOW_MS, now_ms, REPEAT_MIN_PLAYS],
                PlayFact::from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(strongest_per_user(facts))
    }

    /// Per user, the most played artist among those never logged for them before this week.
    fn new_artists(&self, now_ms: i64) -> Result<Vec<PlayFact>> {
        let since_ms = now_ms - WEEK_MS;
        // Materialize this week's candidates once, then compute each user's history start and
        // each (user, artist) first encounter in SQL (avoiding the N+1 query loop).
        // CROSS JOIN keeps the artist's few tracks as the outer loop; otherwise SQLite walks
        // the user's whole history. A skipped play is still a first encounter.
        // SQLite takes the bare track_id from the row holding the MAX(), i.e. the latest play.
        let mut stmt = self.conn.prepare(
            "
            WITH candidates AS MATERIALIZED (
                SELECT e.user_id, e.track_id, COUNT(*) AS plays, MAX(e.played_at_ms) AS last_ms,
                       t.artist_uri
                FROM listen_events e
                JOIN tracks t ON t.id = e.track_id
                WHERE e.played_at_ms BETWEEN ?1 AND ?2
                  AND COALESCE(e.was_skipped, 0) = 0
                  AND t.item_type = 'track'
                  AND t.artist_uri LIKE 'spotify:artist:%'
                GROUP BY e.user_id, t.artist_uri
                HAVING COUNT(*) >= ?3
            ),
            user_first AS (
                SELECT u.user_id,
                       (SELECT MIN(e.played_at_ms)
                        FROM listen_events e
                        WHERE e.user_id = u.user_id) AS logged_since_ms
                FROM (SELECT DISTINCT user_id FROM candidates) u
            ),
            artist_first AS (
                SELECT c.user_id, c.artist_uri, MIN(e.played_at_ms) AS discovered_ms
                FROM candidates c
                JOIN tracks t ON t.artist_uri = c.artist_uri
                CROSS JOIN listen_events e ON e.track_id = t.id AND e.user_id = c.user_id
                GROUP BY c.user_id, c.artist_uri
            )
            SELECT c.user_id, c.track_id, c.plays, c.last_ms
            FROM candidates c
            JOIN user_first u ON u.user_id = c.user_id
            JOIN artist_first a ON a.user_id = c.user_id AND a.artist_uri = c.artist_uri
            WHERE a.discovered_ms >= ?1
              AND a.discovered_ms - u.logged_since_ms >= ?4
            ORDER BY c.plays DESC, c.last_ms DESC, c.artist_uri ASC
            ",
        )?;
        let rows = stmt
            .query_map(
                params![
                    since_ms,
                    now_ms,
                    NEW_ARTIST_MIN_PLAYS,
                    NEW_ARTIST_MIN_HISTORY_MS
                ],
                PlayFact::from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut found: HashMap<i64, PlayFact> = HashMap::new();
        for fact in rows {
            found.entry(fact.user_id).or_insert(fact);
        }
        Ok(found.into_values().collect())
    }

    /// Per user, the track with the most plays shared with `self_id` this week.
    fn shared_tracks(&self, now_ms: i64, self_id: i64) -> Result<Vec<PlayFact>> {
        // Both hints keep this to one pass over the week; left alone, SQLite reads every play
        // ever logged of each of the owner's tracks, or walks the whole table for the GROUP BY.
        let mut stmt = self.conn.prepare(
            "
            WITH own AS (
                SELECT track_id, COUNT(*) AS plays, MAX(played_at_ms) AS last_ms
                FROM listen_events
                WHERE user_id = ?3
                  AND played_at_ms BETWEEN ?1 AND ?2
                  AND COALESCE(was_skipped, 0) = 0
                GROUP BY track_id
            )
            SELECT e.user_id, e.track_id,
                   COUNT(*) + own.plays,
                   MAX(MAX(e.played_at_ms), own.last_ms)
            FROM listen_events e INDEXED BY idx_listen_events_time_id
            CROSS JOIN own ON own.track_id = e.track_id
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms BETWEEN ?1 AND ?2
              AND e.user_id <> ?3
              AND COALESCE(e.was_skipped, 0) = 0
              AND t.item_type = 'track'
            GROUP BY e.user_id, e.track_id
            ",
        )?;
        let facts = stmt
            .query_map(
                params![now_ms - WEEK_MS, now_ms, self_id],
                PlayFact::from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(strongest_per_user(facts))
    }

    /// Public playlists added this week and not removed again since.
    fn playlists_added(&self, now_ms: i64) -> Result<Vec<FeedItem>> {
        let mut stmt = self.conn.prepare(
            "
            SELECT ev.event_type, ev.summary, ev.detected_at_ms, ev.user_uri,
                   COALESCE(NULLIF(u.user_name, ''), ev.user_name), NULLIF(p.image_url, '')
            FROM profile_events ev
            LEFT JOIN users u ON u.user_uri = ev.user_uri
            LEFT JOIN friend_profiles p ON p.user_uri = ev.user_uri
            WHERE ev.detected_at_ms BETWEEN ?1 AND ?2
              AND ev.event_type IN ('playlist_added', 'playlist_removed')
            ORDER BY ev.detected_at_ms ASC, ev.id ASC
            ",
        )?;
        let events = stmt
            .query_map(params![now_ms - WEEK_MS, now_ms], |row| {
                let friend = Friend {
                    uri: row.get(3)?,
                    name: row.get(4)?,
                    image_url: row.get(5)?,
                };
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    friend,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        if events.is_empty() {
            return Ok(Vec::new());
        }

        // Batch-load public playlists for all users mentioned in the week's events (avoiding N+1).
        struct PlaylistCandidate {
            uri: String,
            image_url: Option<String>,
            first_seen_ms: i64,
        }
        let mut event_users: Vec<&str> = events.iter().map(|(_, _, _, f)| f.uri.as_str()).collect();
        event_users.sort_unstable();
        event_users.dedup();
        let mut playlists_by_user_name: HashMap<(String, String), Vec<PlaylistCandidate>> =
            HashMap::new();
        for chunk in event_users.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(",");
            let sql = format!(
                "SELECT user_uri, name, playlist_uri, NULLIF(image_url, ''), first_seen_ms
                 FROM friend_public_playlists
                 WHERE user_uri IN ({placeholders})"
            );
            let mut pl_stmt = self.conn.prepare(&sql)?;
            let mut rows = pl_stmt.query(params_from_iter(chunk.iter().copied()))?;
            while let Some(row) = rows.next()? {
                playlists_by_user_name
                    .entry((row.get(0)?, row.get(1)?))
                    .or_default()
                    .push(PlaylistCandidate {
                        uri: row.get(2)?,
                        image_url: row.get(3)?,
                        first_seen_ms: row.get(4)?,
                    });
            }
        }

        let mut items: Vec<FeedItem> = Vec::new();
        for (event_type, summary, at_ms, friend) in events {
            let Some(name) = extract_quoted_playlist_name(&summary) else {
                continue;
            };
            items.retain(|item| {
                item.user_uri != friend.uri || item.context_name.as_deref() != Some(name)
            });
            if event_type != "playlist_added" {
                continue;
            }
            let playlist = playlists_by_user_name
                .get(&(friend.uri.clone(), name.to_string()))
                .and_then(|list| list.iter().min_by_key(|pl| (pl.first_seen_ms - at_ms).abs()));
            let mut item = FeedItem::about(&friend, FeedKind::PlaylistAdded, at_ms, 1);
            item.context_name = Some(name.to_string());
            if let Some(pl) = playlist {
                item.context_uri = Some(pl.uri.clone());
                item.cover_url = pl.image_url.clone();
            }
            items.push(item);
        }
        Ok(items)
    }
}
