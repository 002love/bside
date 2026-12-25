use std::collections::{BTreeMap, BTreeSet, HashMap};

use anyhow::Result;
use chrono::{Datelike, Duration, Local, NaiveDate, Utc};
use rusqlite::{OptionalExtension, params_from_iter, types::Value as SqlValue};
use serde::Serialize;

use super::{Database, RECORDING_KEY, build_users_filter_sql, single_user_vec, spotify_uri_to_url};

#[derive(Debug, Clone, Serialize)]
pub struct TopTrackStat {
    pub track_uri: String,
    pub track_name: String,
    pub artist_name: String,
    pub cover_url: Option<String>,
    pub spotify_url: String,
    pub play_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DailyPlayCount {
    pub date: String,
    pub plays: i64,
    pub listened_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DailyHourlyRow {
    pub date: String,
    pub weekday: usize,
    pub hours: [i64; 24],
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct StatsSummary {
    pub total_plays: i64,
    /// How many of them come from the account's Spotify history.
    pub imported_plays: i64,
    pub unique_tracks: i64,
    pub unique_artists: i64,
    pub first_played_ms: Option<i64>,
    pub last_played_ms: Option<i64>,
    pub top_tracks: Vec<(String, String, i64)>,
    pub top_tracks_detailed: Vec<TopTrackStat>,
    pub top_artists: Vec<(String, i64)>,
    pub hourly: [i64; 24],
    pub total_listened_ms: i64,
    pub known_duration_plays: i64,
    pub skipped_plays: i64,
    pub completed_plays: i64,
    pub most_skipped_tracks: Vec<(String, String, i64)>,
    pub avg_popularity: Option<f64>,
    pub most_obscure_track: Option<(String, String, i32)>,
    pub most_mainstream_track: Option<(String, String, i32)>,
    pub explicit_plays: i64,
    pub release_decades: Vec<(String, i64)>,
    pub context_breakdown: Vec<(String, i64)>,
    pub active_days: i64,
    pub longest_streak_days: i64,
    pub current_streak_days: i64,
    pub weekday: [i64; 7],
    pub heatmap_grid: [[i64; 24]; 7],
    pub daily_plays: Vec<DailyPlayCount>,
    pub recent_hourly_grid: Vec<DailyHourlyRow>,
    pub session_count: i64,
    pub avg_session_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct PreviousPeriodSummary {
    pub total_plays: i64,
    pub imported_plays: i64,
    pub first_played_ms: Option<i64>,
}

impl Database {
    /// The comparison window includes both periods, just like the former 2×days overview.
    pub fn previous_period_summary(
        &self,
        users: &[String],
        days: i64,
    ) -> Result<PreviousPeriodSummary> {
        let since_ms = Utc::now()
            .timestamp_millis()
            .saturating_sub(days.saturating_mul(2 * 86_400_000));
        let mut params = vec![SqlValue::Integer(since_ms)];
        let user_clause = self.build_user_ids_filter_sql(users, "e.user_id", &mut params)?;
        Ok(self.conn.query_row(
            &format!(
                "SELECT COUNT(*), COUNT(*) FILTER (WHERE imported = 1), MIN(played_at_ms)
                 FROM listen_events e
                 WHERE e.played_at_ms >= ? AND {user_clause} AND COALESCE(e.was_skipped, 0) = 0"
            ),
            params_from_iter(&params),
            |row| {
                Ok(PreviousPeriodSummary {
                    total_plays: row.get(0)?,
                    imported_plays: row.get(1)?,
                    first_played_ms: row.get(2)?,
                })
            },
        )?)
    }

    pub fn query_stats(
        &self,
        friend_filter: Option<&str>,
        days: Option<i64>,
    ) -> Result<StatsSummary> {
        let users = single_user_vec(friend_filter);
        self.query_stats_for_users(&users, days)
    }

    pub fn query_stats_for_users(
        &self,
        users: &[String],
        days: Option<i64>,
    ) -> Result<StatsSummary> {
        let since_ms = days
            .map(|d| (Utc::now() - Duration::days(d)).timestamp_millis())
            .unwrap_or(0);

        let mut base_params: Vec<SqlValue> = vec![SqlValue::Integer(since_ms)];
        let user_clause = self.build_user_ids_filter_sql(users, "e.user_id", &mut base_params)?;
        // A skipped track is no play. Only the skip counters below look at skips.
        let plays_clause = format!("{user_clause} AND COALESCE(e.was_skipped, 0) = 0");

        struct AggregateStatsRow {
            skipped_plays: i64,
            total_plays: i64,
            imported_plays: i64,
            unique_tracks: i64,
            unique_artists: i64,
            first_played_ms: Option<i64>,
            last_played_ms: Option<i64>,
            total_listened_ms: i64,
            known_duration_plays: i64,
            completed_plays: i64,
            avg_popularity: Option<f64>,
            explicit_plays: i64,
        }

        let play = "FILTER (WHERE COALESCE(e.was_skipped, 0) = 0)";
        let agg_sql = format!(
            "
            SELECT
                COUNT(*) {play},
                COUNT(DISTINCT {RECORDING_KEY}) {play},
                COUNT(DISTINCT t.artist_name) {play},
                MIN(e.played_at_ms) {play},
                MAX(e.played_at_ms) {play},
                COALESCE(SUM(COALESCE(e.listened_ms, t.duration_ms, 0)) {play}, 0),
                COUNT(COALESCE(e.listened_ms, t.duration_ms)) {play},
                COUNT(*) FILTER (WHERE e.was_skipped = 0),
                AVG(CAST(e.popularity AS REAL)) {play},
                COUNT(*) FILTER (WHERE t.explicit = 1 AND COALESCE(e.was_skipped, 0) = 0),
                COALESCE(SUM(e.imported) {play}, 0),
                COUNT(*) FILTER (WHERE e.was_skipped = 1)
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {user_clause}
            "
        );
        let agg = self.conn.query_row(
            &agg_sql,
            params_from_iter(base_params.iter()),
            |row| {
                Ok(AggregateStatsRow {
                    total_plays: row.get(0)?,
                    unique_tracks: row.get(1)?,
                    unique_artists: row.get(2)?,
                    first_played_ms: row.get(3)?,
                    last_played_ms: row.get(4)?,
                    total_listened_ms: row.get(5)?,
                    known_duration_plays: row.get(6)?,
                    completed_plays: row.get(7)?,
                    avg_popularity: row.get(8)?,
                    explicit_plays: row.get(9)?,
                    imported_plays: row.get(10)?,
                    skipped_plays: row.get(11)?,
                })
            },
        )?;
        let AggregateStatsRow {
            total_plays,
            unique_tracks,
            unique_artists,
            first_played_ms,
            last_played_ms,
            total_listened_ms,
            known_duration_plays,
            completed_plays,
            avg_popularity,
            explicit_plays,
            imported_plays,
            skipped_plays,
        } = agg;

        let top_tracks_detailed = self.query_top_recordings(&plays_clause, &base_params)?;
        let top_tracks: Vec<(String, String, i64)> = top_tracks_detailed
            .iter()
            .map(|t| (t.artist_name.clone(), t.track_name.clone(), t.play_count))
            .collect();

        let top_artists_sql = format!(
            "
            SELECT t.artist_name, COUNT(*) as cnt
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {plays_clause}
            GROUP BY t.artist_name
            ORDER BY cnt DESC, MAX(e.played_at_ms) DESC
            LIMIT 10
            "
        );
        let mut top_artists_stmt = self.conn.prepare(&top_artists_sql)?;
        let top_artists = top_artists_stmt
            .query_map(params_from_iter(base_params.iter()), |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let most_skipped_tracks = self
            .query_top_recordings(&format!("{user_clause} AND e.was_skipped = 1"), &base_params)?
            .into_iter()
            .map(|t| (t.artist_name, t.track_name, t.play_count))
            .collect();

        let most_obscure_sql = format!(
            "
            SELECT t.artist_name, t.track_name, e.popularity
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {plays_clause}
              AND e.popularity IS NOT NULL
            ORDER BY e.popularity ASC, e.played_at_ms DESC
            LIMIT 1
            "
        );
        let most_obscure_track: Option<(String, String, i32)> = self
            .conn
            .query_row(
                &most_obscure_sql,
                params_from_iter(base_params.iter()),
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;

        let most_mainstream_sql = format!(
            "
            SELECT t.artist_name, t.track_name, e.popularity
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {plays_clause}
              AND e.popularity IS NOT NULL
            ORDER BY e.popularity DESC, e.played_at_ms DESC
            LIMIT 1
            "
        );
        let most_mainstream_track: Option<(String, String, i32)> = self
            .conn
            .query_row(
                &most_mainstream_sql,
                params_from_iter(base_params.iter()),
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;

        let dec_sql = format!(
            "
            SELECT CAST(substr(t.release_date, 1, 4) AS INTEGER) / 10 * 10 AS decade, COUNT(*) AS cnt
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {plays_clause}
              AND CAST(substr(t.release_date, 1, 4) AS INTEGER) BETWEEN 1900 AND 2100
            GROUP BY decade
            ORDER BY cnt DESC, decade DESC
            "
        );
        let release_decades = self
            .conn
            .prepare(&dec_sql)?
            .query_map(params_from_iter(&base_params), |row| {
                Ok((format!("{}s", row.get::<_, i64>(0)?), row.get(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // The Spotify history never says where a song was played from.
        let ctx_sql = format!(
            "
            SELECT COALESCE(NULLIF(c.context_type, ''), 'unknown') AS ct, COUNT(*) as cnt
            FROM listen_events e
            LEFT JOIN contexts c ON c.id = e.context_id
            WHERE e.played_at_ms >= ?
              AND {plays_clause}
              AND e.imported = 0
            GROUP BY ct
            ORDER BY cnt DESC, ct ASC
            "
        );
        let mut ctx_stmt = self.conn.prepare(&ctx_sql)?;
        let context_breakdown = ctx_stmt
            .query_map(params_from_iter(base_params.iter()), |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let today = Local::now().date_naive();
        let mut hourly = [0i64; 24];
        let mut weekday = [0i64; 7];
        let mut heatmap_grid = [[0i64; 24]; 7];
        let mut active_date_set: BTreeSet<NaiveDate> = BTreeSet::new();
        let mut daily_map: BTreeMap<NaiveDate, (i64, i64)> = BTreeMap::new();
        let mut recent_hourly_rows: Vec<(NaiveDate, DailyHourlyRow)> = (0..7)
            .rev()
            .map(|offset| {
                let date = today - Duration::days(offset);
                (
                    date,
                    DailyHourlyRow {
                        date: date.format("%Y-%m-%d").to_string(),
                        weekday: date.weekday().num_days_from_monday() as usize,
                        hours: [0i64; 24],
                    },
                )
            })
            .collect();
        let recent_index: HashMap<NaiveDate, usize> = recent_hourly_rows
            .iter()
            .enumerate()
            .map(|(idx, (d, _))| (*d, idx))
            .collect();
        {
            // One local-time conversion per play. Grouping by the local wall hour
            // also folds the repeated hour at the end of daylight saving time.
            let ts_sql = format!(
                "
                SELECT strftime('%Y-%m-%d %H', e.played_at_ms / 1000, 'unixepoch', 'localtime') AS bucket,
                       COUNT(*), SUM(COALESCE(e.listened_ms, t.duration_ms, 0))
                FROM listen_events e
                JOIN tracks t ON t.id = e.track_id
                WHERE e.played_at_ms >= ?
                  AND {plays_clause}
                GROUP BY bucket
                "
            );
            let mut stmt = self.conn.prepare(&ts_sql)?;
            let mut rows = stmt.query(params_from_iter(&base_params))?;
            while let Some(row) = rows.next()? {
                let Some(bucket) = row.get::<_, Option<String>>(0)? else {
                    continue;
                };
                let (date, hour) = bucket.split_once(' ').expect("SQLite date and hour");
                let local_date = NaiveDate::parse_from_str(date, "%Y-%m-%d")?;
                let hour = hour.parse::<usize>()?;
                let wd = local_date.weekday().num_days_from_monday() as usize;
                let plays: i64 = row.get(1)?;
                hourly[hour] += plays;
                weekday[wd] += plays;
                heatmap_grid[wd][hour] += plays;
                active_date_set.insert(local_date);
                let entry = daily_map.entry(local_date).or_default();
                entry.0 += plays;
                entry.1 += row.get::<_, i64>(2)?;
                if let Some(&idx) = recent_index.get(&local_date) {
                    recent_hourly_rows[idx].1.hours[hour] += plays;
                }
            }
        }

        let daily_plays: Vec<DailyPlayCount> = daily_map
            .into_iter()
            .map(|(date, (plays, listened_ms))| DailyPlayCount {
                date: date.format("%Y-%m-%d").to_string(),
                plays,
                listened_ms,
            })
            .collect();
        let recent_hourly_grid: Vec<DailyHourlyRow> = recent_hourly_rows
            .into_iter()
            .map(|(_, row)| row)
            .collect();

        // The last 30 days begin in the middle of a day, so they touch 31 of them.
        let most_days = days.unwrap_or(i64::MAX);
        let active_days = (active_date_set.len() as i64).min(most_days);
        let (longest_streak_days, current_streak_days) =
            compute_streaks(&active_date_set, today);
        let longest_streak_days = longest_streak_days.min(most_days);
        let current_streak_days = current_streak_days.min(most_days);

        let mut sess_params: Vec<SqlValue> = vec![SqlValue::Integer(since_ms)];
        let sess_user_clause =
            build_users_filter_sql(users, "user_uri", "user_name", &mut sess_params);
        let sess_sql = format!(
            "
            SELECT
                COUNT(*),
                AVG(CAST(
                    CASE
                        WHEN COALESCE(ended_at_ms, last_seen_ms) > started_at_ms
                        THEN COALESCE(ended_at_ms, last_seen_ms) - started_at_ms
                        ELSE 0
                    END
                AS REAL))
            FROM presence_sessions
            WHERE started_at_ms >= ?
              AND {sess_user_clause}
            "
        );
        let (session_count, avg_session_f64): (i64, Option<f64>) = self.conn.query_row(
            &sess_sql,
            params_from_iter(sess_params.iter()),
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let avg_session_ms = avg_session_f64.map(|v| v.round() as i64);

        Ok(StatsSummary {
            total_plays,
            imported_plays,
            unique_tracks,
            unique_artists,
            first_played_ms,
            last_played_ms,
            top_tracks,
            top_tracks_detailed,
            top_artists,
            hourly,
            total_listened_ms,
            known_duration_plays,
            skipped_plays,
            completed_plays,
            most_skipped_tracks,
            avg_popularity,
            most_obscure_track,
            most_mainstream_track,
            explicit_plays,
            release_decades,
            context_breakdown,
            active_days,
            longest_streak_days,
            current_streak_days,
            weekday,
            heatmap_grid,
            daily_plays,
            recent_hourly_grid,
            session_count,
            avg_session_ms,
        })
    }

    /// The ten recordings with the most events matching `clause`, shown as their most frequent
    /// version. `params` bind the start of the window, then `clause`.
    fn query_top_recordings(
        &self,
        clause: &str,
        params: &[SqlValue],
    ) -> Result<Vec<TopTrackStat>> {
        let mut stmt = self.conn.prepare(&format!(
            "
            WITH versions AS (
                SELECT {RECORDING_KEY} AS recording, t.id AS track_id,
                       COUNT(*) AS plays, MAX(e.played_at_ms) AS last_ms
                FROM listen_events e
                JOIN tracks t ON t.id = e.track_id
                WHERE e.played_at_ms >= ?
                  AND {clause}
                GROUP BY t.id
            ),
            ranked AS (
                SELECT track_id,
                       SUM(plays) OVER (PARTITION BY recording) AS cnt,
                       MAX(last_ms) OVER (PARTITION BY recording) AS latest_ms,
                       ROW_NUMBER() OVER (
                           PARTITION BY recording ORDER BY plays DESC, last_ms DESC
                       ) AS version
                FROM versions
            )
            SELECT t.track_uri, t.track_name, t.artist_name, NULLIF(t.cover_url, ''), r.cnt
            FROM ranked r
            JOIN tracks t ON t.id = r.track_id
            WHERE r.version = 1
            ORDER BY r.cnt DESC, r.latest_ms DESC
            LIMIT 10
            "
        ))?;
        let tracks = stmt
            .query_map(params_from_iter(params), |row| {
                let track_uri: String = row.get(0)?;
                Ok(TopTrackStat {
                    spotify_url: spotify_uri_to_url(&track_uri),
                    track_uri,
                    track_name: row.get(1)?,
                    artist_name: row.get(2)?,
                    cover_url: row.get(3)?,
                    play_count: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(tracks)
    }
}

fn compute_streaks(dates: &BTreeSet<NaiveDate>, today: NaiveDate) -> (i64, i64) {
    if dates.is_empty() {
        return (0, 0);
    }

    let mut longest = 0i64;
    let mut current_run = 0i64;
    let mut prev: Option<NaiveDate> = None;
    for &d in dates {
        if let Some(p) = prev
            && d == p + Duration::days(1)
        {
            current_run += 1;
        } else {
            current_run = 1;
        }
        if current_run > longest {
            longest = current_run;
        }
        prev = Some(d);
    }

    let start_day = if dates.contains(&today) {
        Some(today)
    } else {
        let yesterday = today - Duration::days(1);
        if dates.contains(&yesterday) {
            Some(yesterday)
        } else {
            None
        }
    };

    let mut current_streak = 0i64;
    if let Some(mut day) = start_day {
        while dates.contains(&day) {
            current_streak += 1;
            day -= Duration::days(1);
        }
    }

    (longest, current_streak)
}
