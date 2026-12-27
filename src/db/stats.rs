use std::collections::{BTreeMap, BTreeSet, HashMap};

use anyhow::Result;
use chrono::{Datelike, Duration, Local, NaiveDate, Timelike, Utc};
use rusqlite::{params_from_iter, types::Value as SqlValue};
use serde::Serialize;

use super::{Database, build_users_filter_sql, millis_to_local, single_user_vec, spotify_uri_to_url};

#[derive(Debug, Clone, Serialize)]
pub struct TopTrackStat {
    pub track_uri: String,
    pub track_name: String,
    pub artist_name: String,
    pub artist_uri: Option<String>,
    pub album_uri: Option<String>,
    pub cover_url: Option<String>,
    pub spotify_url: String,
    pub play_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArtistLink {
    pub uri: Option<String>,
    pub cover_url: Option<String>,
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
    pub artist_links: BTreeMap<String, ArtistLink>,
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
        let plays_clause = format!("{user_clause} AND COALESCE(e.was_skipped, 0) = 0");

        #[derive(Default)]
        struct TrackAgg {
            plays: i64,
            last_play_ms: i64,
            skips: i64,
            last_skip_ms: i64,
            missing_listened_plays: i64,
            min_pop: Option<i32>,
            max_pop: Option<i32>,
        }

        let mut total_plays = 0i64;
        let mut imported_plays = 0i64;
        let mut first_played_ms: Option<i64> = None;
        let mut last_played_ms: Option<i64> = None;
        let mut total_listened_ms = 0i64;
        let mut known_duration_plays = 0i64;
        let mut completed_plays = 0i64;
        let mut skipped_plays = 0i64;
        let mut pop_sum = 0f64;
        let mut pop_count = 0i64;
        let mut global_min_pop: Option<i32> = None;
        let mut global_max_pop: Option<i32> = None;

        let mut track_stats: HashMap<i64, TrackAgg> = HashMap::new();

        // Pass 1: Aggregate `listen_events` by `track_id` in SQLite (no `tracks` join per event).
        {
            let play = "FILTER (WHERE COALESCE(e.was_skipped, 0) = 0)";
            let track_agg_sql = format!(
                "
                SELECT
                    e.track_id,
                    COUNT(*) {play},
                    COALESCE(MAX(e.played_at_ms) {play}, 0),
                    MIN(e.played_at_ms) {play},
                    COUNT(*) FILTER (WHERE e.was_skipped = 1),
                    COALESCE(MAX(e.played_at_ms) FILTER (WHERE e.was_skipped = 1), 0),
                    COUNT(*) FILTER (WHERE e.was_skipped = 0),
                    COALESCE(SUM(e.imported) {play}, 0),
                    COALESCE(SUM(e.listened_ms) {play}, 0),
                    COUNT(e.listened_ms) {play},
                    COALESCE(SUM(CAST(e.popularity AS REAL)) {play}, 0.0),
                    COUNT(e.popularity) {play},
                    MIN(e.popularity) {play},
                    MAX(e.popularity) {play}
                FROM listen_events e
                WHERE e.played_at_ms >= ?
                  AND {user_clause}
                GROUP BY e.track_id
                "
            );
            let mut stmt = self.conn.prepare(&track_agg_sql)?;
            let mut rows = stmt.query(params_from_iter(base_params.iter()))?;
            while let Some(row) = rows.next()? {
                let track_id: i64 = row.get(0)?;
                let plays: i64 = row.get(1)?;
                let max_play_ms: i64 = row.get(2)?;
                let min_play_ms: Option<i64> = row.get(3)?;
                let skips: i64 = row.get(4)?;
                let max_skip_ms: i64 = row.get(5)?;
                let completed: i64 = row.get(6)?;
                let imported: i64 = row.get(7)?;
                let sum_listened: i64 = row.get(8)?;
                let cnt_listened: i64 = row.get(9)?;
                let t_pop_sum: f64 = row.get(10)?;
                let t_pop_cnt: i64 = row.get(11)?;
                let t_min_pop: Option<i32> = row.get(12)?;
                let t_max_pop: Option<i32> = row.get(13)?;

                total_plays += plays;
                skipped_plays += skips;
                completed_plays += completed;
                imported_plays += imported;
                total_listened_ms += sum_listened;
                known_duration_plays += cnt_listened;
                pop_sum += t_pop_sum;
                pop_count += t_pop_cnt;

                if plays > 0 {
                    if let Some(min_ms) = min_play_ms {
                        first_played_ms = Some(match first_played_ms {
                            Some(prev) => prev.min(min_ms),
                            None => min_ms,
                        });
                    }
                    last_played_ms = Some(match last_played_ms {
                        Some(prev) => prev.max(max_play_ms),
                        None => max_play_ms,
                    });
                }

                if let Some(p) = t_min_pop {
                    global_min_pop = Some(match global_min_pop {
                        Some(prev) => prev.min(p),
                        None => p,
                    });
                }
                if let Some(p) = t_max_pop {
                    global_max_pop = Some(match global_max_pop {
                        Some(prev) => prev.max(p),
                        None => p,
                    });
                }

                track_stats.insert(
                    track_id,
                    TrackAgg {
                        plays,
                        last_play_ms: max_play_ms,
                        skips,
                        last_skip_ms: max_skip_ms,
                        missing_listened_plays: plays - cnt_listened,
                        min_pop: t_min_pop,
                        max_pop: t_max_pop,
                    },
                );
            }
        }

        let avg_popularity = (pop_count > 0).then_some(pop_sum / pop_count as f64);

        let obscure_candidates: Vec<i64> = match global_min_pop {
            Some(min_p) => track_stats
                .iter()
                .filter(|(_, a)| a.min_pop == Some(min_p))
                .map(|(&id, _)| id)
                .collect(),
            None => Vec::new(),
        };
        let mainstream_candidates: Vec<i64> = match global_max_pop {
            Some(max_p) => track_stats
                .iter()
                .filter(|(_, a)| a.max_pop == Some(max_p))
                .map(|(&id, _)| id)
                .collect(),
            None => Vec::new(),
        };

        struct RecordingAgg {
            total_count: i64,
            latest_ms: i64,
            best_version_count: i64,
            best_version_ms: i64,
            best_track_id: i64,
            track_uri: String,
            track_name: String,
            artist_name: String,
            cover_url: Option<String>,
        }

        let mut play_recordings: HashMap<String, RecordingAgg> = HashMap::new();
        let mut skip_recordings: HashMap<String, RecordingAgg> = HashMap::new();
        let mut artist_stats: HashMap<String, (i64, i64, i64)> = HashMap::new();
        let mut decade_counts: HashMap<i64, i64> = HashMap::new();
        let mut explicit_plays = 0i64;
        let mut single_obscure_track: Option<(String, String, i32)> = None;
        let mut single_mainstream_track: Option<(String, String, i32)> = None;
        let sole_obscure_tid = (obscure_candidates.len() == 1).then(|| obscure_candidates[0]);
        let sole_mainstream_tid =
            (mainstream_candidates.len() == 1).then(|| mainstream_candidates[0]);

        let track_ids: Vec<i64> = track_stats.keys().copied().collect();
        for chunk in track_ids.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(",");
            let sql = format!(
                "
                SELECT id, track_uri, track_name, artist_name, duration_ms,
                       explicit, isrc, release_date, NULLIF(cover_url, '')
                FROM tracks
                WHERE id IN ({placeholders})
                "
            );
            let mut stmt = self.conn.prepare(&sql)?;
            let mut rows = stmt.query(params_from_iter(chunk.iter().copied()))?;
            while let Some(row) = rows.next()? {
                let id: i64 = row.get(0)?;
                let Some(agg) = track_stats.get(&id) else {
                    continue;
                };
                let track_uri: String = row.get(1)?;
                let track_name: String = row.get(2)?;
                let artist_name: String = row.get(3)?;
                let duration_ms: Option<i64> = row.get(4)?;
                let explicit: Option<i64> = row.get(5)?;
                let isrc: Option<String> = row.get(6)?;
                let release_date: Option<String> = row.get(7)?;
                let cover_url: Option<String> = row.get(8)?;

                let rec_key = recording_key(isrc.as_deref(), &artist_name, &track_uri);

                if agg.plays > 0 {
                    if agg.missing_listened_plays > 0
                        && let Some(dur) = duration_ms
                    {
                        total_listened_ms += agg.missing_listened_plays * dur;
                        known_duration_plays += agg.missing_listened_plays;
                    }
                    if explicit == Some(1) {
                        explicit_plays += agg.plays;
                    }
                    if let Some(year) = parse_sqlite_release_year(release_date.as_deref()) {
                        *decade_counts.entry(year / 10 * 10).or_default() += agg.plays;
                    }
                    if sole_obscure_tid == Some(id)
                        && let Some(pop) = global_min_pop
                    {
                        single_obscure_track = Some((artist_name.clone(), track_name.clone(), pop));
                    }
                    if sole_mainstream_tid == Some(id)
                        && let Some(pop) = global_max_pop
                    {
                        single_mainstream_track =
                            Some((artist_name.clone(), track_name.clone(), pop));
                    }

                    artist_stats
                        .entry(artist_name.clone())
                        .and_modify(|(cnt, latest, sample)| {
                            *cnt += agg.plays;
                            if (agg.last_play_ms, id) > (*latest, *sample) {
                                *latest = agg.last_play_ms;
                                *sample = id;
                            }
                        })
                        .or_insert((agg.plays, agg.last_play_ms, id));

                    play_recordings
                        .entry(rec_key.clone())
                        .and_modify(|entry| {
                            entry.total_count += agg.plays;
                            entry.latest_ms = entry.latest_ms.max(agg.last_play_ms);
                            let better = (agg.plays, agg.last_play_ms, std::cmp::Reverse(id))
                                > (
                                    entry.best_version_count,
                                    entry.best_version_ms,
                                    std::cmp::Reverse(entry.best_track_id),
                                );
                            if better {
                                entry.best_version_count = agg.plays;
                                entry.best_version_ms = agg.last_play_ms;
                                entry.best_track_id = id;
                                entry.track_uri = track_uri.clone();
                                entry.track_name = track_name.clone();
                                entry.artist_name = artist_name.clone();
                                entry.cover_url = cover_url.clone();
                            }
                        })
                        .or_insert_with(|| RecordingAgg {
                            total_count: agg.plays,
                            latest_ms: agg.last_play_ms,
                            best_version_count: agg.plays,
                            best_version_ms: agg.last_play_ms,
                            best_track_id: id,
                            track_uri: track_uri.clone(),
                            track_name: track_name.clone(),
                            artist_name: artist_name.clone(),
                            cover_url: cover_url.clone(),
                        });
                }

                if agg.skips > 0 {
                    skip_recordings
                        .entry(rec_key)
                        .and_modify(|entry| {
                            entry.total_count += agg.skips;
                            entry.latest_ms = entry.latest_ms.max(agg.last_skip_ms);
                            let better = (agg.skips, agg.last_skip_ms, std::cmp::Reverse(id))
                                > (
                                    entry.best_version_count,
                                    entry.best_version_ms,
                                    std::cmp::Reverse(entry.best_track_id),
                                );
                            if better {
                                entry.best_version_count = agg.skips;
                                entry.best_version_ms = agg.last_skip_ms;
                                entry.best_track_id = id;
                                entry.track_uri = track_uri.clone();
                                entry.track_name = track_name.clone();
                                entry.artist_name = artist_name.clone();
                                entry.cover_url = cover_url.clone();
                            }
                        })
                        .or_insert_with(|| RecordingAgg {
                            total_count: agg.skips,
                            latest_ms: agg.last_skip_ms,
                            best_version_count: agg.skips,
                            best_version_ms: agg.last_skip_ms,
                            best_track_id: id,
                            track_uri,
                            track_name,
                            artist_name,
                            cover_url,
                        });
                }
            }
        }

        let most_obscure_track = match (single_obscure_track, global_min_pop) {
            (Some(found), _) => Some(found),
            (None, Some(pop)) => self.resolve_popularity_tie(pop, &plays_clause, &base_params)?,
            (None, None) => None,
        };
        let most_mainstream_track = match (single_mainstream_track, global_max_pop) {
            (Some(found), _) => Some(found),
            (None, Some(pop)) => self.resolve_popularity_tie(pop, &plays_clause, &base_params)?,
            (None, None) => None,
        };

        let unique_tracks = play_recordings.len() as i64;
        let unique_artists = artist_stats.len() as i64;

        let mut ranked_plays: Vec<RecordingAgg> = play_recordings.into_values().collect();
        ranked_plays.sort_by(|a, b| {
            b.total_count
                .cmp(&a.total_count)
                .then_with(|| b.latest_ms.cmp(&a.latest_ms))
                .then_with(|| a.track_uri.cmp(&b.track_uri))
        });
        ranked_plays.truncate(10);
        // Only look up links for the winning versions, not every track in the archive.
        let mut links = self
            .conn
            .prepare_cached("SELECT artist_uri, album_uri, cover_url FROM tracks WHERE id = ?1")?;
        let top_tracks_detailed: Vec<TopTrackStat> = ranked_plays
            .into_iter()
            .map(|r| {
                links.query_row([r.best_track_id], |row| {
                    Ok(TopTrackStat {
                        artist_uri: row.get(0)?,
                        album_uri: row.get(1)?,
                        spotify_url: spotify_uri_to_url(&r.track_uri),
                        track_uri: r.track_uri,
                        track_name: r.track_name,
                        artist_name: r.artist_name,
                        cover_url: r.cover_url,
                        play_count: r.total_count,
                    })
                })
            })
            .collect::<rusqlite::Result<_>>()?;
        let top_tracks: Vec<(String, String, i64)> = top_tracks_detailed
            .iter()
            .map(|t| (t.artist_name.clone(), t.track_name.clone(), t.play_count))
            .collect();

        let mut ranked_artists: Vec<(String, i64, i64, i64)> = artist_stats
            .into_iter()
            .map(|(name, (cnt, latest, sample))| (name, cnt, latest, sample))
            .collect();
        ranked_artists.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| a.0.cmp(&b.0))
        });
        ranked_artists.truncate(10);
        let mut artist_links = BTreeMap::new();
        for (name, _, _, sample) in &ranked_artists {
            let artist = links.query_row([sample], |row| {
                Ok(ArtistLink {
                    uri: row.get(0)?,
                    cover_url: row.get(2)?,
                })
            })?;
            artist_links.insert(name.clone(), artist);
        }
        let top_artists: Vec<(String, i64)> = ranked_artists
            .into_iter()
            .map(|(name, cnt, _, _)| (name, cnt))
            .collect();

        let mut ranked_skips: Vec<RecordingAgg> = skip_recordings.into_values().collect();
        ranked_skips.sort_by(|a, b| {
            b.total_count
                .cmp(&a.total_count)
                .then_with(|| b.latest_ms.cmp(&a.latest_ms))
                .then_with(|| a.track_uri.cmp(&b.track_uri))
        });
        ranked_skips.truncate(10);
        let most_skipped_tracks: Vec<(String, String, i64)> = ranked_skips
            .into_iter()
            .map(|r| (r.artist_name, r.track_name, r.total_count))
            .collect();

        let mut decade_vec: Vec<(i64, i64)> = decade_counts.into_iter().collect();
        decade_vec.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
        let release_decades: Vec<(String, i64)> = decade_vec
            .into_iter()
            .map(|(decade, cnt)| (format!("{decade}s"), cnt))
            .collect();

        // Pass 2: Context breakdown grouped by integer `context_id` first, then joined to `contexts`.
        let ctx_sql = format!(
            "
            SELECT COALESCE(NULLIF(c.context_type, ''), 'unknown') AS ct, SUM(g.cnt) AS total
            FROM (
                SELECT e.context_id, COUNT(*) AS cnt
                FROM listen_events e
                WHERE e.played_at_ms >= ?
                  AND {plays_clause}
                  AND e.imported = 0
                GROUP BY e.context_id
            ) g
            LEFT JOIN contexts c ON c.id = g.context_id
            GROUP BY ct
            ORDER BY total DESC, ct ASC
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

        // Pass 3: Group by 15-minute UTC integer buckets in SQLite (no `strftime('localtime')`
        // per row, and only join `tracks` for rows whose `listened_ms` is NULL).
        {
            let ts_sql = format!(
                "
                SELECT e.played_at_ms / 900000 AS bucket,
                       COUNT(*),
                       COALESCE(SUM(COALESCE(e.listened_ms, t.duration_ms, 0)), 0)
                FROM listen_events e
                LEFT JOIN tracks t ON e.listened_ms IS NULL AND t.id = e.track_id
                WHERE e.played_at_ms >= ?
                  AND {plays_clause}
                GROUP BY bucket
                "
            );
            let mut stmt = self.conn.prepare(&ts_sql)?;
            let mut rows = stmt.query(params_from_iter(base_params.iter()))?;
            while let Some(row) = rows.next()? {
                let bucket: i64 = row.get(0)?;
                let plays: i64 = row.get(1)?;
                let listened_ms: i64 = row.get(2)?;
                let Some(local_dt) = millis_to_local(bucket * 900_000) else {
                    continue;
                };
                let local_date = local_dt.date_naive();
                let hour = local_dt.hour() as usize;
                let wd = local_date.weekday().num_days_from_monday() as usize;
                hourly[hour] += plays;
                weekday[wd] += plays;
                heatmap_grid[wd][hour] += plays;
                active_date_set.insert(local_date);
                let entry = daily_map.entry(local_date).or_default();
                entry.0 += plays;
                entry.1 += listened_ms;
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
            artist_links,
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

    /// Walks `played_at_ms DESC` (already indexed) and stops at the first play with `popularity`.
    fn resolve_popularity_tie(
        &self,
        popularity: i32,
        plays_clause: &str,
        base_params: &[SqlValue],
    ) -> Result<Option<(String, String, i32)>> {
        let mut params = base_params.to_vec();
        params.push(SqlValue::Integer(i64::from(popularity)));
        let sql = format!(
            "
            SELECT t.artist_name, t.track_name, e.popularity
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {plays_clause}
              AND e.popularity = ?
            ORDER BY e.played_at_ms DESC
            LIMIT 1
            "
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let mut rows = stmt.query(params_from_iter(params.iter()))?;
        if let Some(row) = rows.next()? {
            Ok(Some((row.get(0)?, row.get(1)?, row.get(2)?)))
        } else {
            Ok(None)
        }
    }
}

fn recording_key(isrc: Option<&str>, artist_name: &str, track_uri: &str) -> String {
    if let Some(isrc) = isrc {
        let mut cleaned = String::with_capacity(isrc.len());
        let mut char_count = 0usize;
        for ch in isrc.chars() {
            if ch != '-' {
                cleaned.push(ch.to_ascii_uppercase());
                char_count += 1;
            }
        }
        if char_count == 12 {
            cleaned.push(' ');
            cleaned.push_str(artist_name);
            return cleaned;
        }
    }
    track_uri.to_string()
}

/// Mirrors SQLite `CAST(substr(release_date, 1, 4) AS INTEGER) BETWEEN 1900 AND 2100`.
fn parse_sqlite_release_year(release_date: Option<&str>) -> Option<i64> {
    let raw = release_date?;
    let prefix: String = raw.chars().take(4).collect();
    let trimmed = prefix.trim_start();
    let bytes = trimmed.as_bytes();
    let mut idx = 0;
    if matches!(bytes.first(), Some(b'+' | b'-')) {
        idx = 1;
    }
    let start_digits = idx;
    while idx < bytes.len() && bytes[idx].is_ascii_digit() {
        idx += 1;
    }
    if idx == start_digits {
        return None;
    }
    let year: i64 = trimmed[..idx].parse().ok()?;
    (1900..=2100).contains(&year).then_some(year)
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
