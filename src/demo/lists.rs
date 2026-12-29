//! What the owner of the demo changed: own playlists and Liked Songs.
//!
//! The catalog never changes, so this keeps the lists that do. The public demo is one for all of
//! its visitors: some time after the last change everything is as it was in the beginning.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::blend::DemoBlend;
use super::dataset::{Catalog, HISTORY_DAYS, OWNER, SHARED_PLAYLIST};
use super::rng::{Rng, fnv1a};
use crate::library::model::PlaylistCard;
use crate::spotify::{NamedUri, ServiceError};

const STARTS_OVER_AFTER: Duration = Duration::from_secs(30 * 60);
const MAX_LISTS: usize = 60;
const MAX_ROWS: usize = 2_000;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone)]
pub struct ListRow {
    pub track: usize,
    pub added_at_ms: i64,
    /// Index of the person.
    pub added_by: usize,
    pub row_id: String,
}

#[derive(Debug, Clone)]
pub struct OwnList {
    pub uri: String,
    pub name: String,
    /// The same playlist in the catalog. New ones have none.
    pub in_catalog: Option<usize>,
    pub added_at_ms: i64,
    pub rows: Vec<ListRow>,
}

pub struct State {
    /// In the order they were made, the latest first.
    pub lists: Vec<OwnList>,
    /// The latest first, with the moment they were saved.
    pub liked: Vec<(usize, i64)>,
    /// Albums, artists and playlists of others that were kept or taken out here, the latest first.
    kept: Vec<(String, bool)>,
    pub positions: HashMap<String, i64>,
    mixed: HashSet<String>,
    next_id: usize,
    changed_at: Option<Instant>,
    /// How often everything started over.
    pub round: usize,
}

/// A visitor can keep and play these, but cannot edit their songs.
pub struct DemoMix {
    pub card: PlaylistCard,
    pub tracks: Vec<usize>,
}

fn discovery_mixes(cat: &Catalog) -> Vec<DemoMix> {
    let mut rng = Rng::derive(cat.seed, "discovery");
    let mut newest: Vec<_> = (0..cat.albums.len()).collect();
    newest.sort_by_key(|&i| std::cmp::Reverse(cat.albums[i].release_date));
    let radar = newest
        .iter()
        .filter_map(|&i| cat.albums[i].tracks.first().copied())
        .take(30);
    let weekly = super::dataset::weighted_sample(&cat.owner().affinity, 30, &mut rng);
    let mut lists = vec![
        ("Discover Weekly".into(), weekly),
        ("Release Radar".into(), radar.collect()),
    ];
    for genre in 0..6 {
        let mut tracks: Vec<_> = (0..cat.tracks.len())
            .filter(|&i| cat.artists[cat.tracks[i].artist].genre == genre)
            .collect();
        rng.shuffle(&mut tracks);
        tracks.truncate(30);
        lists.push((format!("Daily Mix {}", genre + 1), tracks));
    }
    lists
        .into_iter()
        .filter(|(_, tracks)| !tracks.is_empty())
        .map(|(name, tracks)| {
            let card = PlaylistCard {
                uri: format!("spotify:playlist:{}", rng.base62_id(22)),
                name,
                image_url: Some(cat.track_cover_url(tracks[0])),
                owner: Some(NamedUri {
                    uri: "spotify:user:spotify".into(),
                    name: "Spotify".into(),
                }),
                total_songs: Some(tracks.len() as i64),
                is_own: false,
                can_edit: false,
                added_at_ms: None,
                is_blend: false,
            };
            DemoMix { card, tracks }
        })
        .collect()
}

pub struct OwnLists {
    cat: Arc<Catalog>,
    /// Nobody can change these, but they are in the library and can be played like the others.
    pub blends: Vec<DemoBlend>,
    pub mixes: Vec<DemoMix>,
    state: Mutex<State>,
}

impl OwnLists {
    pub fn new(cat: Arc<Catalog>) -> Arc<Self> {
        let state = Mutex::new(State::new(&cat));
        let blends = DemoBlend::all(&cat);
        let mixes = discovery_mixes(&cat);
        Arc::new(Self {
            cat,
            blends,
            mixes,
            state,
        })
    }

    pub fn discovery_mix(&self, uri: &str) -> Option<&DemoMix> {
        self.mixes.iter().find(|mix| mix.card.uri == uri)
    }

    pub fn blend(&self, uri: &str) -> Option<&DemoBlend> {
        self.blends.iter().find(|blend| blend.uri == uri)
    }

    pub fn read(&self) -> MutexGuard<'_, State> {
        let mut state = self.state.lock().expect("lists of the demo");
        if state
            .changed_at
            .is_some_and(|at| at.elapsed() > STARTS_OVER_AFTER)
        {
            state.start_over(&self.cat);
        }
        state
    }

    fn change(&self) -> MutexGuard<'_, State> {
        let mut state = self.read();
        state.changed_at = Some(Instant::now());
        state
    }

    /// Something else changed that has to start over with the lists.
    pub fn note_change(&self) {
        drop(self.change());
    }

    /// The songs of an own playlist, mix or blend, in their order.
    pub fn tracks(&self, uri: &str) -> Option<Vec<usize>> {
        if let Some(mix) = self.discovery_mix(uri) {
            return Some(mix.tracks.clone());
        }
        if let Some(blend) = self.blend(uri) {
            return Some(blend.songs.iter().map(|song| song.track).collect());
        }
        let state = self.read();
        let list = state
            .lists
            .iter()
            .find(|list| list.uri.eq_ignore_ascii_case(uri))?;
        Some(list.rows.iter().map(|row| row.track).collect())
    }

    /// The page and the player use the same selection from the seed's genres.
    pub fn radio(&self, station: &str) -> Option<Vec<usize>> {
        let seed = format!("spotify:{}", station.strip_prefix("spotify:station:")?);
        let cat = &self.cat;
        let seeds = if let Some(track) = cat.track_by_uri(&seed) {
            vec![track]
        } else if let Some(tracks) = self.tracks(&seed) {
            tracks
        } else {
            let playlist = cat.playlists.iter().find(|p| p.uri == seed && p.public && p.owner != OWNER)?;
            playlist.tracks.clone()
        };
        let genre = |i: usize| cat.artists[cat.tracks[i].artist].genre;
        let genres: HashSet<_> = seeds.into_iter().map(genre).collect();
        let mut tracks: Vec<_> = (0..cat.tracks.len()).filter(|&i| genres.contains(&genre(i))).collect();
        Rng::new(fnv1a(station)).shuffle(&mut tracks);
        tracks.truncate(50);
        (!tracks.is_empty()).then_some(tracks)
    }

    pub fn liked(&self) -> Vec<usize> {
        self.read().liked.iter().map(|(track, _)| *track).collect()
    }

    pub fn save(&self, tracks: &[usize], saved: bool) {
        let mut state = self.change();
        let now_ms = now_ms();
        for track in tracks {
            let is_there = state.liked.iter().any(|(liked, _)| liked == track);
            match saved {
                true if !is_there => state.liked.insert(0, (*track, now_ms)),
                false => state.liked.retain(|(liked, _)| liked != track),
                true => {}
            }
        }
    }

    pub fn keep(&self, uri: String, kept: bool) {
        let mut state = self.change();
        state.kept.retain(|(known, _)| *known != uri);
        state.kept.insert(0, (uri, kept));
    }

    pub fn is_changed(&self, uri: &str) -> bool {
        self.read().kept.iter().any(|(changed, _)| changed == uri)
    }

    /// What was kept here, the latest first, and then what is still there of `before`.
    pub fn kept(&self, before: Vec<String>) -> Vec<String> {
        let before: Vec<String> = before
            .into_iter()
            .filter(|uri| !self.is_changed(uri))
            .collect();
        let state = self.read();
        let new = state.kept.iter().filter(|(_, kept)| *kept);
        new.map(|(uri, _)| uri.clone()).chain(before).collect()
    }

    pub fn create(&self, name: String) -> Result<OwnList, ServiceError> {
        let mut state = self.change();
        if state.lists.len() >= MAX_LISTS {
            return Err(ServiceError::NotAllowed);
        }
        let list = OwnList {
            uri: format!("spotify:playlist:{:0>22}", format!("demo{}", state.id())),
            name,
            in_catalog: None,
            added_at_ms: now_ms(),
            rows: Vec::new(),
        };
        state.lists.insert(0, list.clone());
        Ok(list)
    }

    pub fn rename(&self, uri: &str, name: String) -> Result<(), ServiceError> {
        self.change().list(uri)?.name = name;
        Ok(())
    }

    pub fn mix(&self, uri: &str, is_mixed: bool) -> Result<(), ServiceError> {
        let mut state = self.change();
        if self.blend(uri).is_none() {
            state.list(uri)?;
        }
        if is_mixed {
            state.mixed.insert(uri.to_string());
        } else {
            state.mixed.remove(uri);
        }
        Ok(())
    }

    /// Mix is available on own playlists and Blends.
    pub fn is_mixed(&self, uri: &str) -> Option<bool> {
        let state = self.read();
        (self.blend(uri).is_some() || state.lists.iter().any(|list| list.uri == uri))
            .then(|| state.mixed.contains(uri))
    }

    pub fn delete(&self, uri: &str) -> Result<(), ServiceError> {
        let mut state = self.change();
        state.list(uri)?;
        state.lists.retain(|list| list.uri != uri);
        state.mixed.remove(uri);
        Ok(())
    }

    pub fn add(&self, uri: &str, tracks: &[usize]) -> Result<(), ServiceError> {
        let mut state = self.change();
        let first_id = state.next_id;
        state.next_id += tracks.len();
        let list = state.list(uri)?;
        if list.rows.len() + tracks.len() > MAX_ROWS {
            return Err(ServiceError::NotAllowed);
        }
        let now_ms = now_ms();
        list.rows
            .extend(tracks.iter().enumerate().map(|(index, track)| ListRow {
                track: *track,
                added_at_ms: now_ms,
                added_by: OWNER,
                row_id: format!("n{}", first_id + index),
            }));
        Ok(())
    }

    pub fn remove(&self, uri: &str, row_ids: &[&str]) -> Result<(), ServiceError> {
        let mut state = self.change();
        let list = state.list(uri)?;
        list.rows
            .retain(|row| !row_ids.contains(&row.row_id.as_str()));
        Ok(())
    }

    pub fn move_row(
        &self,
        uri: &str,
        row_id: &str,
        before: Option<&str>,
    ) -> Result<(), ServiceError> {
        let mut state = self.change();
        let rows = &mut state.list(uri)?.rows;
        let place = |rows: &[ListRow], id: &str| rows.iter().position(|row| row.row_id == id);
        let row = rows.remove(place(rows, row_id).ok_or(ServiceError::NotFound)?);
        let to = before.and_then(|before| place(rows, before));
        rows.insert(to.unwrap_or(rows.len()), row);
        Ok(())
    }

    pub fn arrange(&self, uri: &str, row_ids: &[&str]) -> Result<(), ServiceError> {
        let mut state = self.change();
        let place = |row: &ListRow| row_ids.iter().position(|id| *id == row.row_id);
        state.list(uri)?.rows.sort_by_key(|row| place(row).unwrap_or(row_ids.len()));
        Ok(())
    }

    /// As if nobody had been here for long. `false` if there is nothing to start over.
    #[cfg(test)]
    pub fn make_old(&self) -> bool {
        let changed_at = &mut self.state.lock().expect("lists").changed_at;
        let was_changed = changed_at.is_some();
        *changed_at = changed_at.and_then(|at| at.checked_sub(STARTS_OVER_AFTER * 2));
        was_changed
    }
}

impl State {
    fn new(cat: &Catalog) -> Self {
        let mut state = Self {
            lists: Vec::new(),
            liked: Vec::new(),
            kept: Vec::new(),
            positions: HashMap::new(),
            mixed: HashSet::new(),
            next_id: 0,
            changed_at: None,
            round: 0,
        };
        state.fill(cat);
        state
    }

    fn start_over(&mut self, cat: &Catalog) {
        self.round += 1;
        self.changed_at = None;
        self.kept.clear();
        self.positions.clear();
        self.mixed.clear();
        self.fill(cat);
    }

    fn fill(&mut self, cat: &Catalog) {
        let liked = cat.owner().liked.iter().enumerate();
        self.liked = liked
            .map(|(place, &track)| (track, days_ago(cat, 1 + 3 * place as i64)))
            .collect();
        let own = cat
            .playlists
            .iter()
            .enumerate()
            .filter(|(_, list)| list.owner == OWNER);
        self.lists = own
            .map(|(index, list)| {
                let songs = list.tracks.len() as i64;
                let rows = list
                    .tracks
                    .iter()
                    .enumerate()
                    .map(|(place, &track)| ListRow {
                        track,
                        added_at_ms: days_ago(cat, 2 + 5 * (songs - place as i64)),
                        added_by: match list.name == SHARED_PLAYLIST {
                            true => [OWNER, 1, 4, 7, 1][place % 5],
                            false => OWNER,
                        },
                        row_id: place.to_string(),
                    });
                OwnList {
                    uri: list.uri.clone(),
                    name: list.name.clone(),
                    in_catalog: Some(index),
                    added_at_ms: days_ago(cat, 30 + 11 * index as i64),
                    rows: rows.collect(),
                }
            })
            .collect();
    }

    fn list(&mut self, uri: &str) -> Result<&mut OwnList, ServiceError> {
        let list = self.lists.iter_mut().find(|list| list.uri == uri);
        list.ok_or(ServiceError::NotAllowed)
    }

    fn id(&mut self) -> usize {
        self.next_id += 1;
        self.next_id
    }
}

pub fn days_ago(cat: &Catalog, days: i64) -> i64 {
    let today = cat.start_date + chrono::Duration::days(HISTORY_DAYS - 1);
    let midnight = today.and_time(chrono::NaiveTime::MIN);
    midnight.and_utc().timestamp_millis() - days * DAY_MS
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_public_demo_forgets_what_visitors_did() {
        let date = chrono::NaiveDate::from_ymd_opt(2026, 12, 25).expect("a day");
        let lists = OwnLists::new(Arc::new(Catalog::generate(1, date)));
        let before = lists.read().lists.len();
        let new = lists.create("Something".to_string()).expect("a playlist");
        lists.add(&new.uri, &[3, 4]).expect("songs");
        let song = (0..)
            .find(|song| !lists.liked().contains(song))
            .expect("a song");
        lists.save(&[song], true);
        assert_eq!(lists.tracks(&new.uri), Some(vec![3, 4]));
        assert_eq!(lists.read().liked[0].0, song);

        assert!(lists.make_old());
        let state = lists.read();
        assert_eq!((state.lists.len(), state.round), (before, 1));
        assert!(state.lists.iter().all(|list| list.uri != new.uri));
        assert_eq!(state.liked.len(), lists.cat.owner().liked.len());
    }
}
