//! Writes the demo catalog and ~90 days of listening history into a fresh SQLite
//! archive using the regular `Database` APIs, so the real schema, aggregation and
//! changelog code stay authoritative.

use std::collections::BTreeMap;

use anyhow::{Context, Result};
use chrono::{Datelike, Duration, Local, NaiveDate, NaiveTime, TimeZone, Utc, Weekday};
use rusqlite::params;

use crate::db::Database;
use crate::spotify::{
    FriendActivity, FriendTrack, FriendUser, NamedUri, PublicPlaylist, SocialProfileItem,
    SocialRelationSnapshot, TrackContext, UserProfileSnapshot, canonical_spotify_dj_uri,
};

use super::dataset::{Catalog, HISTORY_DAYS, OWNER, PERSONAS, art_url, weighted_sample};
use super::rng::Rng;

/// `schema_meta` key marking a database as a generated demo archive.
pub const DEMO_MARKER_KEY: &str = "bside_demo_dataset";

/// Where a play happened, mirroring Spotify's listening contexts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlayContext {
    Album(usize),
    Playlist(usize),
    Liked(usize),
    Dj(usize),
    Artist(usize),
    Show(usize),
}

#[derive(Debug, Clone)]
pub struct LastPlay {
    pub track: usize,
    pub context: PlayContext,
    pub played_at_ms: i64,
}

#[derive(Debug, Clone, Default)]
pub struct SeedReport {
    pub listens: usize,
    pub sessions: usize,
    pub profile_events: usize,
    /// Most recent historical music play per person (index = person).
    pub last_plays: Vec<Option<LastPlay>>,
}

impl Catalog {
    pub fn context_for(&self, ctx: &PlayContext) -> TrackContext {
        match ctx {
            PlayContext::Album(a) => TrackContext {
                uri: self.albums[*a].uri.clone(),
                name: self.albums[*a].name.clone(),
                index: None,
                context_type: "album".to_string(),
                owner: Some(self.artists[self.albums[*a].artist].name.clone()),
                is_private: false,
                image_url: Some(self.album_cover_url(*a)),
            },
            PlayContext::Playlist(p) => {
                let pl = &self.playlists[*p];
                TrackContext {
                    uri: pl.uri.clone(),
                    name: pl.name.clone(),
                    index: None,
                    context_type: "playlist".to_string(),
                    owner: Some(self.people[pl.owner].name.clone()),
                    is_private: !pl.public,
                    image_url: pl.public.then(|| self.playlist_cover_url(*p)),
                }
            }
            PlayContext::Liked(owner) => TrackContext {
                uri: format!("{}:collection", self.people[*owner].uri),
                name: "Liked Songs".to_string(),
                index: None,
                context_type: "liked_songs".to_string(),
                owner: Some(self.people[*owner].name.clone()),
                is_private: true,
                image_url: None,
            },
            PlayContext::Dj(owner) => TrackContext {
                uri: canonical_spotify_dj_uri(&self.people[*owner].uri),
                name: "DJ".to_string(),
                index: None,
                context_type: "dj".to_string(),
                owner: Some(self.people[*owner].name.clone()),
                is_private: true,
                image_url: None,
            },
            PlayContext::Artist(a) => TrackContext {
                uri: self.artists[*a].uri.clone(),
                name: self.artists[*a].name.clone(),
                index: None,
                context_type: "artist".to_string(),
                owner: None,
                is_private: false,
                image_url: Some(art_url(&format!("artist/{}", self.artists[*a].id))),
            },
            PlayContext::Show(s) => TrackContext {
                uri: self.shows[*s].uri.clone(),
                name: self.shows[*s].name.clone(),
                index: None,
                context_type: "show".to_string(),
                owner: Some(self.shows[*s].publisher.clone()),
                is_private: false,
                image_url: Some(art_url(&self.shows[*s].art_key)),
            },
        }
    }

    pub fn user_for(&self, person: usize) -> FriendUser {
        FriendUser {
            uri: self.people[person].uri.clone(),
            name: self.people[person].name.clone(),
            image_url: Some(self.avatar_url(person)),
        }
    }

    pub fn friend_track(&self, track: usize, ctx: Option<TrackContext>) -> FriendTrack {
        let t = &self.tracks[track];
        let album = &self.albums[t.album];
        let artist = &self.artists[t.artist];
        let mut artists = vec![NamedUri {
            uri: artist.uri.clone(),
            name: artist.name.clone(),
        }];
        for &f in &t.featured {
            artists.push(NamedUri {
                uri: self.artists[f].uri.clone(),
                name: self.artists[f].name.clone(),
            });
        }
        let cover = self.album_cover_url(t.album);
        FriendTrack {
            uri: t.uri.clone(),
            name: t.name.clone(),
            image_url: Some(cover.clone()),
            album: Some(NamedUri {
                uri: album.uri.clone(),
                name: album.name.clone(),
            }),
            artist: Some(NamedUri {
                uri: artist.uri.clone(),
                name: artist.name.clone(),
            }),
            context: ctx,
            item_type: "track".to_string(),
            artists,
            duration_ms: Some(t.duration_ms),
            popularity: Some(t.popularity),
            explicit: Some(t.explicit),
            track_number: Some(t.track_number),
            disc_number: Some(t.disc_number),
            isrc: Some(t.isrc.clone()),
            album_type: Some(album.album_type.to_string()),
            release_date: Some(album.release_date.format("%Y-%m-%d").to_string()),
            album_label: Some(album.label.clone()),
            cover_url: Some(cover),
            skipped_intro_ms: 0,
        }
    }

    /// Builds the Friend Activity payload for `person` playing `track` in `ctx`.
    pub fn activity(
        &self,
        person: usize,
        track: usize,
        ctx: Option<&PlayContext>,
        timestamp_ms: i64,
        playing: bool,
    ) -> FriendActivity {
        FriendActivity {
            timestamp: timestamp_ms,
            playing,
            user: self.user_for(person),
            track: self.friend_track(track, ctx.map(|c| self.context_for(c))),
        }
    }

    fn episode_activity(
        &self,
        person: usize,
        show: usize,
        episode: usize,
        timestamp_ms: i64,
    ) -> FriendActivity {
        let s = &self.shows[show];
        let ep = &s.episodes[episode];
        let cover = art_url(&s.art_key);
        FriendActivity {
            timestamp: timestamp_ms,
            playing: true,
            user: self.user_for(person),
            track: FriendTrack {
                uri: ep.uri.clone(),
                name: ep.name.clone(),
                image_url: Some(cover.clone()),
                album: Some(NamedUri {
                    uri: s.uri.clone(),
                    name: s.name.clone(),
                }),
                artist: Some(NamedUri {
                    uri: s.uri.clone(),
                    name: s.publisher.clone(),
                }),
                context: Some(self.context_for(&PlayContext::Show(show))),
                item_type: "episode".to_string(),
                artists: Vec::new(),
                duration_ms: Some(ep.duration_ms),
                popularity: None,
                explicit: Some(false),
                track_number: None,
                disc_number: None,
                isrc: None,
                album_type: None,
                release_date: Some(ep.release_date.format("%Y-%m-%d").to_string()),
                album_label: None,
                cover_url: Some(cover),
                skipped_intro_ms: 0,
            },
        }
    }

    pub fn playlist_exists_on(&self, playlist: usize, day: i64) -> bool {
        let pl = &self.playlists[playlist];
        pl.added_day.is_none_or(|d| day >= d) && pl.removed_day.is_none_or(|d| day < d)
    }

    /// Candidate tracks for a context on `day`, in natural order.
    pub fn context_tracks(&self, person: usize, ctx: &PlayContext, day: i64) -> Vec<usize> {
        let raw: Vec<usize> = match ctx {
            PlayContext::Album(a) => self.albums[*a].tracks.clone(),
            PlayContext::Playlist(p) => self.playlists[*p].tracks.clone(),
            PlayContext::Liked(owner) => self.people[*owner].liked.clone(),
            PlayContext::Dj(_) => (0..self.tracks.len())
                .filter(|t| self.people[person].affinity[*t] > 0.0)
                .collect(),
            PlayContext::Artist(a) => {
                let mut ts: Vec<usize> = (0..self.tracks.len())
                    .filter(|t| self.tracks[*t].artist == *a)
                    .collect();
                ts.sort_by(|x, y| self.tracks[*y].popularity.cmp(&self.tracks[*x].popularity));
                ts
            }
            PlayContext::Show(_) => Vec::new(),
        };
        raw.into_iter()
            .filter(|t| self.is_available(person, *t, day))
            .collect()
    }
}

/// Local-time helper: millis for `date` at `minutes` after local midnight.
pub fn local_ms(date: NaiveDate, minutes: i64) -> Option<i64> {
    let base = date.and_time(NaiveTime::MIN) + Duration::minutes(minutes);
    Local
        .from_local_datetime(&base)
        .earliest()
        .map(|dt| dt.timestamp_millis())
}

fn is_weekend(date: NaiveDate) -> bool {
    matches!(date.weekday(), Weekday::Sat | Weekday::Sun)
}

struct HistoryWriter<'a> {
    db: &'a Database,
    cat: &'a Catalog,
    cutoff_ms: i64,
    report: SeedReport,
    /// person -> day -> artist -> plays
    artist_days: Vec<Vec<BTreeMap<usize, u32>>>,
    /// Shared per-day multiplier (rainy Sundays, busy weeks) so the circle's calendar has texture.
    circle_mood: Vec<f64>,
}

impl Catalog {
    /// Picks what `person` would put on next (album, playlist, Liked Songs, DJ, ...).
    pub fn pick_context(&self, person: usize, day: i64, rng: &mut Rng) -> PlayContext {
        let cat = self;
        let p = &cat.people[person];
        let def = p.def();

        // Freshly discovered records get played right away (this is what makes trendsetters).
        let fresh: Vec<usize> = (0..cat.albums.len())
            .filter(|a| {
                let d = p.discovery_day[*a];
                d <= day
                    && d >= day - 2
                    && cat
                        .context_tracks(person, &PlayContext::Album(*a), day)
                        .len()
                        == cat.albums[*a].tracks.len()
            })
            .filter(|a| {
                cat.albums[*a]
                    .tracks
                    .iter()
                    .map(|t| p.affinity[*t])
                    .sum::<f64>()
                    > 0.0
            })
            .collect();
        if !fresh.is_empty() && rng.chance(0.5) {
            return PlayContext::Album(*rng.pick(&fresh));
        }

        let mix = def.mix;
        let choice = rng.weighted_index(&[
            mix.album,
            mix.own_playlist,
            mix.liked,
            mix.friend_playlist,
            mix.dj,
            mix.artist,
        ]);
        match choice {
            0 => {
                let weights: Vec<f64> = cat
                    .albums
                    .iter()
                    .enumerate()
                    .map(|(a_idx, album)| {
                        if cat
                            .context_tracks(person, &PlayContext::Album(a_idx), day)
                            .is_empty()
                        {
                            return 0.0;
                        }
                        album.tracks.iter().map(|t| p.affinity[*t]).sum::<f64>()
                            / (album.tracks.len() as f64).sqrt()
                    })
                    .collect();
                PlayContext::Album(rng.weighted_index(&weights))
            }
            1 => {
                let own: Vec<usize> = p
                    .playlists
                    .iter()
                    .copied()
                    .filter(|pl| cat.playlist_exists_on(*pl, day))
                    .collect();
                // Private playlists are the ones people actually live in.
                let weights: Vec<f64> = own
                    .iter()
                    .map(|pl| if cat.playlists[*pl].public { 1.0 } else { 2.2 })
                    .collect();
                if own.is_empty() {
                    PlayContext::Liked(person)
                } else {
                    PlayContext::Playlist(own[rng.weighted_index(&weights)])
                }
            }
            2 => PlayContext::Liked(person),
            3 => {
                let followed: Vec<usize> = p
                    .followed_playlists
                    .iter()
                    .copied()
                    .filter(|pl| cat.playlist_exists_on(*pl, day))
                    .collect();
                if followed.is_empty() {
                    PlayContext::Liked(person)
                } else {
                    PlayContext::Playlist(*rng.pick(&followed))
                }
            }
            4 => PlayContext::Dj(person),
            _ => {
                let mut artist_w = vec![0.0; cat.artists.len()];
                for (t_idx, t) in cat.tracks.iter().enumerate() {
                    artist_w[t.artist] += p.affinity[t_idx];
                }
                PlayContext::Artist(rng.weighted_index(&artist_w))
            }
        }
    }

    /// Upcoming tracks for `ctx`, honoring album order and affinity-weighted shuffle.
    pub fn pick_sequence(
        &self,
        person: usize,
        ctx: &PlayContext,
        len: usize,
        day: i64,
        rng: &mut Rng,
    ) -> Vec<usize> {
        let cat = self;
        let p = &cat.people[person];
        let candidates = cat.context_tracks(person, ctx, day);
        if candidates.is_empty() {
            return Vec::new();
        }
        match ctx {
            PlayContext::Album(_) => {
                let start = if rng.chance(0.72) {
                    0
                } else {
                    rng.index(candidates.len())
                };
                candidates.into_iter().skip(start).take(len).collect()
            }
            PlayContext::Artist(_) => candidates.into_iter().take(len.min(6)).collect(),
            _ => {
                let weights: Vec<f64> = candidates
                    .iter()
                    .map(|t| 0.12 + p.affinity[*t].powf(1.15))
                    .collect();
                weighted_sample(&weights, len, rng)
                    .into_iter()
                    .map(|i| candidates[i])
                    .collect()
            }
        }
    }
}

impl<'a> HistoryWriter<'a> {
    fn play_session(
        &mut self,
        person: usize,
        day: i64,
        start_ms: i64,
        n_tracks: usize,
        rng: &mut Rng,
    ) -> Result<i64> {
        let cat = self.cat;
        let p = &cat.people[person];
        let def = p.def();
        let session_id = self.db.start_session(&p.uri, &p.name, start_ms)?;
        self.report.sessions += 1;

        let segments = 1 + usize::from(rng.chance(0.35)) + usize::from(rng.chance(0.12));
        let mut remaining = n_tracks;
        let mut t = start_ms;
        let mut planned: Vec<(usize, PlayContext)> = Vec::new();
        for s in 0..segments {
            if remaining == 0 {
                break;
            }
            let seg_len = if s + 1 == segments {
                remaining
            } else {
                (remaining / (segments - s)).max(2)
            };
            let ctx = cat.pick_context(person, day, rng);
            let seq = cat.pick_sequence(person, &ctx, seg_len, day, rng);
            remaining = remaining.saturating_sub(seq.len().max(1));
            planned.extend(seq.into_iter().map(|tr| (tr, ctx.clone())));
        }

        let max_aff = p.affinity.iter().cloned().fold(0.0_f64, f64::max).max(1e-9);
        let count = planned.len();
        let mut played_in_session: i64 = 0;
        for (i, (track, ctx)) in planned.into_iter().enumerate() {
            let dur = cat.tracks[track].duration_ms;
            if t + dur.min(60_000) >= self.cutoff_ms {
                break;
            }
            let is_last = i + 1 == count;
            let rel = (p.affinity[track] / max_aff).clamp(0.0, 1.0);
            let skip_p = def.skip_rate * (1.35 - rel * 1.1).max(0.15);
            let skipped = !is_last && rng.chance(skip_p);
            let listened = if skipped {
                rng.range(5_000, ((dur as f64) * 0.42) as i64)
            } else {
                dur - rng.range(0, 1_400)
            };

            let activity = cat.activity(person, track, Some(&ctx), t, true);
            self.db.insert_listen(&activity)?;
            self.db.finalize_play_with_listened(
                &p.uri,
                &activity.track.uri,
                t,
                t + listened,
                listened,
                Some(dur),
                !is_last,
            )?;
            played_in_session += 1;
            self.report.listens += 1;
            *self.artist_days[person][day as usize]
                .entry(cat.tracks[track].artist)
                .or_insert(0) += 1;
            t += listened;

            // Loops: the track keeps repeating on its own (inferred repeat cycles).
            if !skipped && rng.chance(def.loop_rate * (0.4 + rel * 2.0)) {
                let loops = rng.range(1, 4);
                for _ in 0..loops {
                    if t + dur >= self.cutoff_ms {
                        break;
                    }
                    self.db.insert_inferred_repeat(&activity, t)?;
                    self.db.finalize_play_with_listened(
                        &p.uri,
                        &activity.track.uri,
                        t,
                        t + dur,
                        dur,
                        Some(dur),
                        true,
                    )?;
                    played_in_session += 1;
                    self.report.listens += 1;
                    *self.artist_days[person][day as usize]
                        .entry(cat.tracks[track].artist)
                        .or_insert(0) += 1;
                    t += dur;
                }
            }

            self.report.last_plays[person] = Some(LastPlay {
                track,
                context: ctx,
                played_at_ms: activity.timestamp,
            });

            t += if rng.chance(0.05) {
                rng.range(30_000, 240_000)
            } else {
                rng.range(250, 1_800)
            };
        }

        // One bulk update instead of a touch per track keeps generation fast.
        self.db.conn.execute(
            "UPDATE presence_sessions SET tracks_played = ?1 WHERE id = ?2",
            params![played_in_session, session_id],
        )?;
        self.db.end_session(session_id, t)?;
        Ok(t)
    }

    fn play_podcast(&mut self, person: usize, date: NaiveDate, rng: &mut Rng) -> Result<()> {
        let cat = self.cat;
        let show = rng.index(cat.shows.len());
        let available: Vec<usize> = cat.shows[show]
            .episodes
            .iter()
            .enumerate()
            .filter(|(_, ep)| ep.release_date <= date)
            .map(|(i, _)| i)
            .collect();
        if available.is_empty() {
            return Ok(());
        }
        let ep = *rng.pick(&available);
        let Some(start) = local_ms(date, rng.range(7 * 60 + 40, 8 * 60 + 30)) else {
            return Ok(());
        };
        let dur = cat.shows[show].episodes[ep].duration_ms;
        if start + dur >= self.cutoff_ms {
            return Ok(());
        }
        let listened = (dur as f64 * rng.range_f64(0.55, 1.0)) as i64;
        let activity = cat.episode_activity(person, show, ep, start);
        let p = &cat.people[person];
        let sid = self.db.start_session(&p.uri, &p.name, start)?;
        self.db.insert_listen(&activity)?;
        self.db.finalize_play_with_listened(
            &p.uri,
            &activity.track.uri,
            start,
            start + listened,
            listened,
            Some(dur),
            false,
        )?;
        self.db.touch_session(sid, start + listened, true)?;
        self.db.end_session(sid, start + listened)?;
        self.report.listens += 1;
        self.report.sessions += 1;
        Ok(())
    }

    fn person_active_on(&self, person: usize, day: i64, rng: &mut Rng) -> bool {
        if person == OWNER {
            // Two quiet days keep a believable (and long) listening streak.
            return day != 11 && day != 49;
        }
        let def = &PERSONAS[person];
        let date = self.cat.start_date + Duration::days(day);
        let skip = match def.chronotype {
            super::dataset::Chronotype::WeekendBinger if !is_weekend(date) => 0.35,
            super::dataset::Chronotype::WorkHours if is_weekend(date) => 0.3,
            _ => 0.07,
        };
        !rng.chance(skip)
    }

    fn write_person(&mut self, person: usize) -> Result<()> {
        let cat = self.cat;
        let def = cat.people[person].def();
        let mut rng = Rng::derive(cat.seed, &format!("history:{}", def.name));
        for day in 0..HISTORY_DAYS {
            let date = cat.start_date + Duration::days(day);
            let weekend = is_weekend(date);
            if !self.person_active_on(person, day, &mut rng) {
                continue;
            }
            if def.listens_to_podcasts && !weekend && rng.chance(0.35) {
                self.play_podcast(person, date, &mut rng)?;
            }

            let volume = def.plays_per_day
                * def.chronotype.day_factor(weekend)
                * self.circle_mood[day as usize]
                * rng.range_f64(0.6, 1.4);
            let mean_len = def.chronotype.session_tracks(weekend);
            let n_sessions = ((volume / mean_len) + rng.range_f64(-0.4, 0.6))
                .round()
                .max(1.0) as usize;
            let hour_w = def.chronotype.hourly_weights(weekend);
            let mut starts: Vec<i64> = (0..n_sessions)
                .filter_map(|_| {
                    let hour = rng.weighted_index(&hour_w) as i64;
                    local_ms(date, hour * 60 + rng.range(0, 60))
                })
                .collect();
            starts.sort_unstable();

            let mut prev_end = 0_i64;
            for start in starts {
                let start = start.max(prev_end + rng.range(8, 40) * 60_000);
                if start >= self.cutoff_ms {
                    break;
                }
                let len = rng.normal(mean_len, mean_len * 0.35).round().max(2.0) as usize;
                prev_end = self.play_session(person, day, start, len, &mut rng)?;
            }
        }
        Ok(())
    }
}

/// Columns that `upsert_profile` / `upsert_social_relations` stamp with "now". Replaying
/// snapshots through those APIs and then shifting these timestamps lets the real changelog
/// logic produce a believable 90-day history.
const CLOCK_COLUMNS: &[(&str, &str)] = &[
    ("friend_profiles", "first_seen_ms"),
    ("friend_profiles", "updated_at_ms"),
    ("friend_public_playlists", "first_seen_ms"),
    ("friend_public_playlists", "last_seen_ms"),
    ("profile_events", "detected_at_ms"),
    ("user_social_edges", "first_seen_ms"),
    ("user_social_edges", "last_seen_ms"),
    ("user_social_edges", "removed_at_ms"),
    ("user_social_sync_state", "initial_sync_ms"),
    ("user_social_sync_state", "last_sync_ms"),
];

fn at_clock<T>(db: &Database, at_ms: i64, f: impl FnOnce(&Database) -> Result<T>) -> Result<T> {
    let before = Utc::now().timestamp_millis();
    let out = f(db)?;
    let after = Utc::now().timestamp_millis();
    for (table, col) in CLOCK_COLUMNS {
        db.conn.execute(
            &format!("UPDATE {table} SET {col} = ?1 WHERE {col} BETWEEN ?2 AND ?3"),
            params![at_ms, before, after],
        )?;
    }
    Ok(out)
}

/// Directed "following" edges inside the tracked circle: (from, to, start_day, end_day).
const CIRCLE_EDGES: &[(usize, usize, i64, Option<i64>)] = &[
    (0, 1, 0, None),
    (0, 2, 0, None),
    (0, 3, 0, None),
    (0, 4, 0, None),
    (0, 5, 0, None),
    (0, 6, 0, None),
    (0, 7, 0, None),
    (0, 9, 0, None),
    (0, 8, 76, None),
    (1, 0, 0, None),
    (2, 0, 0, None),
    (3, 0, 0, None),
    (4, 0, 0, None),
    (5, 0, 0, None),
    (6, 0, 0, None),
    (7, 0, 0, None),
    (9, 0, 0, None),
    (8, 0, 74, None),
    (1, 9, 0, None),
    (9, 1, 0, None),
    (1, 7, 0, None),
    (7, 1, 0, None),
    (7, 6, 0, None),
    (6, 7, 0, None),
    (2, 8, 0, None),
    (8, 2, 0, None),
    (4, 8, 0, None),
    (8, 4, 0, None),
    (3, 9, 0, None),
    (9, 3, 0, None),
    (3, 5, 0, None),
    (5, 3, 0, None),
    (6, 5, 0, None),
    (2, 4, 0, None),
    (4, 1, 63, None),
    (2, 5, 0, Some(40)),
    (7, 3, 70, None),
    (5, 9, 22, None),
];

struct SocialPlan {
    /// (target index into `extras`, start_day, end_day)
    extra_followers: Vec<(usize, i64, Option<i64>)>,
    extra_following: Vec<(usize, i64, Option<i64>)>,
    followed_artists: Vec<usize>,
}

fn plan_social(cat: &Catalog) -> Vec<SocialPlan> {
    cat.people
        .iter()
        .enumerate()
        .map(|(p_idx, p)| {
            let mut rng = Rng::derive(cat.seed, &format!("social:{}", p.name));
            let n_followers = rng.range(6, 17) as usize;
            let mut followers_pool: Vec<usize> = (0..cat.extras.len()).collect();
            rng.shuffle(&mut followers_pool);
            let mut extra_followers: Vec<(usize, i64, Option<i64>)> = followers_pool
                .iter()
                .take(n_followers)
                .map(|e| (*e, 0, None))
                .collect();
            // A few new followers during the window and one who drifted away.
            let new_count = rng.range(1, 4) as usize;
            for e in followers_pool.iter().skip(n_followers).take(new_count) {
                extra_followers.push((*e, rng.range(20, HISTORY_DAYS - 2), None));
            }
            if rng.chance(0.6) && !extra_followers.is_empty() {
                let lost = rng.index(n_followers);
                extra_followers[lost].2 = Some(rng.range(15, HISTORY_DAYS - 5));
            }

            let mut following_pool: Vec<usize> = (0..cat.extras.len()).collect();
            rng.shuffle(&mut following_pool);
            let mut extra_following: Vec<(usize, i64, Option<i64>)> = following_pool
                .iter()
                .take(rng.range(3, 9) as usize)
                .map(|e| (*e, 0, None))
                .collect();
            if rng.chance(0.5) {
                extra_following.push((following_pool[12], rng.range(30, HISTORY_DAYS - 3), None));
            }

            let mut artist_w = vec![0.0; cat.artists.len()];
            for (t_idx, t) in cat.tracks.iter().enumerate() {
                artist_w[t.artist] += cat.people[p_idx].affinity[t_idx];
            }
            let followed_artists = weighted_sample(&artist_w, rng.range(5, 12) as usize, &mut rng);

            SocialPlan {
                extra_followers,
                extra_following,
                followed_artists,
            }
        })
        .collect()
}

fn edge_active(start: i64, end: Option<i64>, day: i64) -> bool {
    day >= start && end.is_none_or(|e| day < e)
}

fn person_item(cat: &Catalog, person: usize) -> SocialProfileItem {
    SocialProfileItem {
        uri: cat.people[person].uri.clone(),
        name: cat.people[person].name.clone(),
        image_url: Some(cat.avatar_url(person)),
        color: None,
        followers_count: None,
        following_count: None,
        target_type: "user".to_string(),
    }
}

fn extra_item(cat: &Catalog, extra: usize) -> SocialProfileItem {
    let e = &cat.extras[extra];
    SocialProfileItem {
        uri: e.uri.clone(),
        name: e.name.clone(),
        image_url: e.avatar_key.as_deref().map(art_url),
        color: None,
        followers_count: None,
        following_count: None,
        target_type: "user".to_string(),
    }
}

struct ProfileWriter<'a> {
    db: &'a Database,
    cat: &'a Catalog,
    anchor_ms: i64,
    artist_days: &'a [Vec<BTreeMap<usize, u32>>],
    plans: Vec<SocialPlan>,
}

impl ProfileWriter<'_> {
    fn display_name(&self, person: usize, day: i64) -> String {
        let def = &PERSONAS[person];
        match def.previous_name {
            Some(prev) if day < 41 => prev.to_string(),
            _ => def.name.to_string(),
        }
    }

    fn followers_at(&self, person: usize, day: i64) -> Vec<SocialProfileItem> {
        let mut items: Vec<SocialProfileItem> = CIRCLE_EDGES
            .iter()
            .filter(|(_, to, s, e)| *to == person && edge_active(*s, *e, day))
            .map(|(from, _, _, _)| person_item(self.cat, *from))
            .collect();
        items.extend(
            self.plans[person]
                .extra_followers
                .iter()
                .filter(|(_, s, e)| edge_active(*s, *e, day))
                .map(|(x, _, _)| extra_item(self.cat, *x)),
        );
        items
    }

    fn following_at(&self, person: usize, day: i64) -> Vec<SocialProfileItem> {
        let cat = self.cat;
        let mut items: Vec<SocialProfileItem> = CIRCLE_EDGES
            .iter()
            .filter(|(from, _, s, e)| *from == person && edge_active(*s, *e, day))
            .map(|(_, to, _, _)| person_item(cat, *to))
            .collect();
        items.extend(
            self.plans[person]
                .extra_following
                .iter()
                .filter(|(_, s, e)| edge_active(*s, *e, day))
                .map(|(x, _, _)| extra_item(cat, *x)),
        );
        items.extend(
            self.plans[person]
                .followed_artists
                .iter()
                .map(|a| SocialProfileItem {
                    uri: cat.artists[*a].uri.clone(),
                    name: cat.artists[*a].name.clone(),
                    image_url: Some(art_url(&format!("artist/{}", cat.artists[*a].id))),
                    color: None,
                    followers_count: None,
                    following_count: None,
                    target_type: "artist".to_string(),
                }),
        );
        items
    }

    fn recent_artists(&self, person: usize, day: i64) -> Vec<NamedUri> {
        let mut counts: BTreeMap<usize, u32> = BTreeMap::new();
        let from = (day - 35).max(0);
        for d in from..=day.min(HISTORY_DAYS - 1) {
            for (artist, n) in &self.artist_days[person][d as usize] {
                *counts.entry(*artist).or_insert(0) += n;
            }
        }
        let mut ranked: Vec<(usize, u32)> = counts.into_iter().collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        ranked
            .into_iter()
            .take(3)
            .map(|(a, _)| NamedUri {
                uri: self.cat.artists[a].uri.clone(),
                name: self.cat.artists[a].name.clone(),
            })
            .collect()
    }

    fn public_playlists_at(&self, person: usize, day: i64, name: &str) -> Vec<PublicPlaylist> {
        let cat = self.cat;
        cat.people[person]
            .playlists
            .iter()
            .copied()
            .filter(|pl| cat.playlists[*pl].public && cat.playlist_exists_on(*pl, day))
            .map(|pl| {
                let p = &cat.playlists[pl];
                let growth = 0.55 + 0.45 * (day as f64 / HISTORY_DAYS as f64);
                PublicPlaylist {
                    uri: p.uri.clone(),
                    name: p.name.clone(),
                    owner_name: Some(name.to_string()),
                    owner_uri: Some(cat.people[person].uri.clone()),
                    followers_count: Some(((p.followers as f64) * growth).round() as i64),
                    image_url: Some(cat.playlist_cover_url(pl)),
                }
            })
            .collect()
    }

    fn snapshot_days(&self, person: usize) -> Vec<i64> {
        let cat = self.cat;
        let mut days: Vec<i64> = (0..10).map(|i| 1 + i * 9).collect();
        for pl in &cat.people[person].playlists {
            let p = &cat.playlists[*pl];
            if let Some(d) = p.added_day {
                days.push(d);
            }
            if let Some(d) = p.removed_day {
                days.push(d);
                days.push(d + 1);
            }
        }
        if PERSONAS[person].previous_name.is_some() {
            days.push(41);
        }
        for (from, to, s, e) in CIRCLE_EDGES {
            if *from == person || *to == person {
                if *s > 0 {
                    days.push(*s);
                }
                if let Some(e) = e {
                    days.push(*e);
                    days.push(*e + 1);
                }
            }
        }
        for (_, s, e) in self.plans[person]
            .extra_followers
            .iter()
            .chain(self.plans[person].extra_following.iter())
        {
            if *s > 0 {
                days.push(*s);
            }
            if let Some(e) = e {
                days.push(*e);
                days.push(*e + 1);
            }
        }
        days.retain(|d| (0..HISTORY_DAYS - 1).contains(d));
        days.sort_unstable();
        days.dedup();
        days
    }

    fn write_person(&self, person: usize) -> Result<()> {
        let cat = self.cat;
        let p = &cat.people[person];
        let mut rng = Rng::derive(cat.seed, &format!("profile-clock:{}", p.name));
        let mut days = self.snapshot_days(person);
        days.push(HISTORY_DAYS - 1);

        let last_idx = days.len() - 1;
        for (i, day) in days.into_iter().enumerate() {
            let at_ms = if i == last_idx {
                self.anchor_ms - rng.range(4, 22) * 60_000
            } else {
                let date = cat.start_date + Duration::days(day);
                local_ms(date, rng.range(9 * 60, 22 * 60)).unwrap_or(self.anchor_ms)
            };
            let name = self.display_name(person, day);

            let followers = self.followers_at(person, day);
            let following = self.following_at(person, day);
            let followers_count = followers.len() as i64;
            let following_count = following.len() as i64;

            at_clock(self.db, at_ms, |db| {
                db.upsert_social_relations(
                    &name,
                    &SocialRelationSnapshot {
                        user_uri: p.uri.clone(),
                        relation_type: "follower".to_string(),
                        items: followers,
                        list_present: true,
                    },
                )?;
                db.upsert_social_relations(
                    &name,
                    &SocialRelationSnapshot {
                        user_uri: p.uri.clone(),
                        relation_type: "following".to_string(),
                        items: following,
                        list_present: true,
                    },
                )?;
                Ok(())
            })?;

            let snapshot = UserProfileSnapshot {
                user_uri: p.uri.clone(),
                user_name: name.clone(),
                image_url: Some(cat.avatar_url(person)),
                color: Some(p.color),
                followers_count: Some(followers_count),
                following_count: Some(following_count),
                public_playlists: self.public_playlists_at(person, day, &name),
                public_playlists_present: true,
                total_public_playlists_count: None,
                recently_played_artists: self.recent_artists(person, day),
                recently_played_artists_present: true,
            };
            at_clock(self.db, at_ms, |db| {
                db.upsert_profile(&snapshot).map(|_| ())
            })?;
        }
        Ok(())
    }
}

/// Generates the full archive into `db`. `anchor_ms` is "now" for the dataset.
pub fn write_dataset(db: &Database, cat: &Catalog, anchor_ms: i64) -> Result<SeedReport> {
    db.conn
        .execute_batch("BEGIN IMMEDIATE")
        .context("Failed to start demo dataset transaction")?;
    let result = write_dataset_inner(db, cat, anchor_ms);
    match result {
        Ok(report) => {
            db.conn.execute_batch("COMMIT")?;
            let liked = cat.owner().liked.iter();
            let liked: Vec<String> = liked.map(|&track| cat.tracks[track].uri.clone()).collect();
            db.replace_liked_tracks(&liked, anchor_ms)?;
            Ok(report)
        }
        Err(err) => {
            let _ = db.conn.execute_batch("ROLLBACK");
            Err(err)
        }
    }
}

fn write_dataset_inner(db: &Database, cat: &Catalog, anchor_ms: i64) -> Result<SeedReport> {
    let mut writer = HistoryWriter {
        db,
        cat,
        // Leave room for the live simulation to pick up where history ends.
        cutoff_ms: anchor_ms - 12 * 60_000,
        report: SeedReport {
            last_plays: vec![None; cat.people.len()],
            ..SeedReport::default()
        },
        artist_days: vec![vec![BTreeMap::new(); HISTORY_DAYS as usize]; cat.people.len()],
        circle_mood: {
            let mut rng = Rng::derive(cat.seed, "circle-mood");
            (0..HISTORY_DAYS)
                .map(|_| match rng.f64() {
                    r if r < 0.12 => rng.range_f64(0.35, 0.6),
                    r if r < 0.85 => rng.range_f64(0.75, 1.15),
                    _ => rng.range_f64(1.35, 1.75),
                })
                .collect()
        },
    };
    for person in 0..cat.people.len() {
        writer.write_person(person)?;
    }

    // Logged-at mirrors a watcher seeing each play a few seconds after it started.
    db.conn.execute(
        "UPDATE listen_events SET logged_at_ms = played_at_ms + 900 + ((id * 7919) % 7000)",
        [],
    )?;

    let HistoryWriter {
        mut report,
        artist_days,
        ..
    } = writer;

    let profiles = ProfileWriter {
        db,
        cat,
        anchor_ms,
        artist_days: &artist_days,
        plans: plan_social(cat),
    };
    for person in 0..cat.people.len() {
        profiles.write_person(person)?;
    }

    // Artist genres, as the background genre sync would have cached them. Featured guests
    // have none, like many smaller artists on Spotify.
    {
        let mut stmt = db.conn.prepare(
            "INSERT OR REPLACE INTO artist_genres (artist_uri, artist_name, genres_json, status, fetched_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for artist in &cat.artists {
            let status = if artist.genres.is_empty() {
                "missing"
            } else {
                "ok"
            };
            stmt.execute(params![
                artist.uri,
                artist.name,
                serde_json::to_string(&artist.genres)?,
                status,
                anchor_ms - 3_600_000,
            ])?;
        }
    }

    report.profile_events = db
        .conn
        .query_row("SELECT COUNT(*) FROM profile_events", [], |r| {
            r.get::<_, i64>(0)
        })? as usize;

    db.set_setting_json(
        crate::web::EMBED_SETTINGS_KEY,
        &crate::web::EmbedSettings {
            enabled: true,
            ..Default::default()
        },
    )?;

    db.conn.execute(
        "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, ?2)",
        params![DEMO_MARKER_KEY, cat.seed.to_string()],
    )?;
    Ok(report)
}

/// True when the database at hand was produced by `bside demo`.
pub fn is_demo_database(db: &Database) -> bool {
    db.conn
        .query_row(
            "SELECT 1 FROM schema_meta WHERE key = ?1",
            params![DEMO_MARKER_KEY],
            |_| Ok(()),
        )
        .is_ok()
}

/// Local calendar date for `ms`.
pub fn local_date(ms: i64) -> NaiveDate {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.date_naive())
        .unwrap_or_else(|| Utc::now().date_naive())
}
