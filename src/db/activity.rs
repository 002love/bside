//! Listening activity per artist over local calendar days, behind the embeddable stats card.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use chrono::{Duration, Local, NaiveDate, Utc};
use rusqlite::{params_from_iter, types::Value as SqlValue};

use super::{Database, RECORDING_KEY, millis_to_local, single_user_vec};

/// How much was heard, counted the three ways the stats card can show it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ActivityTotals {
    pub plays: i64,
    pub listened_ms: i64,
    /// Different tracks, so a track on repeat counts once.
    pub tracks: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtistActivity {
    pub name: String,
    /// Cover of the artist's most played track in the window.
    pub cover_url: Option<String>,
    pub totals: ActivityTotals,
    /// `(bucket, totals)`, ascending, without silent buckets.
    pub buckets: Vec<(usize, ActivityTotals)>,
}

/// Activity in a window of whole local days that ends today, cut into buckets of equal length.
///
/// Buckets are counted back from today, so only the oldest one can be short. They are counted
/// here because different tracks do not add up: a track heard on two days is one track that week.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListenActivity {
    pub start: NaiveDate,
    pub days: usize,
    pub bucket_days: usize,
    /// Most played first.
    pub artists: Vec<ArtistActivity>,
}

impl ListenActivity {
    pub fn empty(today: NaiveDate, days: usize, bucket_days: usize) -> Self {
        let days = days.max(1);
        Self {
            start: today - Duration::days(days as i64 - 1),
            days,
            bucket_days: bucket_days.clamp(1, days),
            artists: Vec::new(),
        }
    }

    pub fn bucket_count(&self) -> usize {
        self.days.div_ceil(self.bucket_days)
    }

    fn bucket_of(&self, day: usize) -> usize {
        self.bucket_count() - 1 - (self.days - 1 - day) / self.bucket_days
    }

    /// First and last day of a bucket.
    pub fn bucket_dates(&self, bucket: usize) -> (NaiveDate, NaiveDate) {
        let after = (self.bucket_count() - 1 - bucket) * self.bucket_days;
        let last = self.start + Duration::days((self.days - 1 - after) as i64);
        let first = last - Duration::days(self.bucket_days as i64 - 1);
        (first.max(self.start), last)
    }
}

#[derive(Default)]
struct ArtistAccumulator {
    totals: ActivityTotals,
    buckets: HashMap<usize, ActivityTotals>,
    track_plays: HashMap<i64, (i64, Option<String>)>,
    recordings: HashSet<String>,
    seen_in_bucket: HashSet<(usize, String)>,
}

impl Database {
    /// Activity for the last `days` local days, today included. `None` counts every user.
    pub fn query_listen_activity(
        &self,
        user_filter: Option<&str>,
        days: usize,
        bucket_days: usize,
    ) -> Result<ListenActivity> {
        let mut activity = ListenActivity::empty(Local::now().date_naive(), days, bucket_days);

        // One spare day covers the time-zone offset; rows before `start` are dropped below.
        let since_ms = (Utc::now() - Duration::days(activity.days as i64 + 1)).timestamp_millis();
        let mut params: Vec<SqlValue> = vec![SqlValue::Integer(since_ms)];
        let users = single_user_vec(user_filter);
        let user_clause = self.build_user_ids_filter_sql(&users, "e.user_id", &mut params)?;
        let mut stmt = self.conn.prepare(&format!(
            "
            SELECT
                e.played_at_ms,
                COALESCE(e.listened_ms, t.duration_ms, 0),
                e.track_id,
                t.artist_name,
                NULLIF(t.cover_url, ''),
                {RECORDING_KEY}
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {user_clause}
              AND COALESCE(e.was_skipped, 0) = 0
            "
        ))?;
        let rows = stmt.query_map(params_from_iter(params.iter()), |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?;

        let mut by_artist: HashMap<String, ArtistAccumulator> = HashMap::new();
        for row in rows {
            let (played_at_ms, listened_ms, track_id, artist, cover_url, recording) = row?;
            let Some(date) = millis_to_local(played_at_ms).map(|dt| dt.date_naive()) else {
                continue;
            };
            let Ok(day) = usize::try_from((date - activity.start).num_days()) else {
                continue;
            };
            if day >= activity.days {
                continue;
            }

            let bucket = activity.bucket_of(day);
            let listened_ms = listened_ms.max(0);
            let acc = by_artist.entry(artist).or_default();
            acc.recordings.insert(recording.clone());
            let new_track = i64::from(acc.seen_in_bucket.insert((bucket, recording)));
            let heard = acc.buckets.entry(bucket).or_default();
            heard.plays += 1;
            heard.listened_ms += listened_ms;
            heard.tracks += new_track;
            acc.totals.plays += 1;
            acc.totals.listened_ms += listened_ms;
            let track = acc.track_plays.entry(track_id).or_insert((0, cover_url));
            track.0 += 1;
        }

        activity.artists = by_artist
            .into_iter()
            .map(|(name, acc)| {
                let mut totals = acc.totals;
                totals.tracks = acc.recordings.len() as i64;
                let cover_url = acc
                    .track_plays
                    .into_iter()
                    .filter_map(|(id, (plays, cover))| cover.map(|url| (plays, -id, url)))
                    .max()
                    .map(|(_, _, url)| url);
                let mut buckets: Vec<_> = acc.buckets.into_iter().collect();
                buckets.sort_unstable_by_key(|(bucket, _)| *bucket);
                ArtistActivity {
                    name,
                    cover_url,
                    totals,
                    buckets,
                }
            })
            .collect();
        activity.artists.sort_by(|a, b| {
            b.totals
                .plays
                .cmp(&a.totals.plays)
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(activity)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::{FriendActivity, FriendTrack, FriendUser, NamedUri};

    fn play(
        user: &str,
        track: &str,
        artist: &str,
        cover: Option<&str>,
        at_ms: i64,
    ) -> FriendActivity {
        let artist = NamedUri {
            uri: format!("spotify:artist:{artist}"),
            name: artist.to_string(),
        };
        FriendActivity {
            timestamp: at_ms,
            playing: false,
            user: FriendUser {
                uri: format!("spotify:user:{user}"),
                name: user.to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: format!("spotify:track:{track}"),
                name: track.to_string(),
                artist: Some(artist.clone()),
                artists: vec![artist],
                duration_ms: Some(60_000),
                image_url: cover.map(str::to_string),
                ..Default::default()
            },
        }
    }

    #[test]
    fn activity_groups_by_local_day_and_counts_repeats_once_as_tracks() {
        let path = std::env::temp_dir().join(format!(
            "bside-activity-{}-{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let db = Database::open(&path).expect("open db");

        // Local noon keeps every play on its own calendar day in any time zone.
        let today = Local::now().date_naive();
        let noon = |days_ago: i64, minute: u32| {
            (today - Duration::days(days_ago))
                .and_hms_opt(12, minute, 0)
                .unwrap()
                .and_local_timezone(Local)
                .earliest()
                .unwrap()
                .timestamp_millis()
        };
        for listen in [
            play(
                "me",
                "a1",
                "Alpha",
                Some("https://i.scdn.co/image/rare"),
                noon(6, 0),
            ),
            play(
                "me",
                "a2",
                "Alpha",
                Some("https://i.scdn.co/image/often"),
                noon(2, 0),
            ),
            play(
                "me",
                "a2",
                "Alpha",
                Some("https://i.scdn.co/image/often"),
                noon(2, 10),
            ),
            play("me", "b1", "Beta", None, noon(2, 20)),
            play("me", "old", "Alpha", None, noon(7, 0)),
            play("friend", "f1", "Hidden", None, noon(2, 30)),
        ] {
            db.insert_listen(&listen).expect("insert");
        }

        let activity = db
            .query_listen_activity(Some("spotify:user:me"), 7, 1)
            .expect("activity");
        assert_eq!(activity.start, today - Duration::days(6));
        assert_eq!(activity.days, 7);
        let names: Vec<_> = activity.artists.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(
            names,
            ["Alpha", "Beta"],
            "other users and older days stay out"
        );

        let alpha = &activity.artists[0];
        assert_eq!(alpha.totals.plays, 3);
        assert_eq!(alpha.totals.tracks, 2);
        assert_eq!(
            alpha.cover_url.as_deref(),
            Some("https://i.scdn.co/image/often")
        );
        assert_eq!(alpha.buckets.len(), 2);
        assert_eq!((alpha.buckets[0].0, alpha.buckets[0].1.plays), (0, 1));
        assert_eq!(alpha.buckets[1].0, 4);
        assert_eq!(alpha.buckets[1].1.plays, 2);
        assert_eq!(alpha.buckets[1].1.tracks, 1);
        assert_eq!(
            alpha.totals.listened_ms,
            alpha
                .buckets
                .iter()
                .map(|(_, t)| t.listened_ms)
                .sum::<i64>()
        );

        // The same track on two days of one week is still one track.
        db.insert_listen(&play("me", "a2", "Alpha", None, noon(3, 0)))
            .expect("insert");
        let week = db
            .query_listen_activity(Some("spotify:user:me"), 10, 7)
            .expect("weekly activity");
        assert_eq!(week.bucket_count(), 2);
        assert_eq!(
            week.bucket_dates(0),
            (today - Duration::days(9), today - Duration::days(7)),
            "the oldest week is short"
        );
        assert_eq!(week.bucket_dates(1), (today - Duration::days(6), today));
        let (bucket, heard) = *week.artists[0].buckets.last().unwrap();
        assert_eq!((bucket, heard.plays, heard.tracks), (1, 4, 2));

        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
