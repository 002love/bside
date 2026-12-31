//! Simulated Spotify Connect player for demo mode.
//!
//! The real `PlayerHub` keeps serving `GET /api/player`, `/api/player/stream` and
//! `/api/player/devices`; this module publishes snapshots into it. Player *commands* (which
//! would normally go to Spotify) are answered by [`intercept_spotify_calls`], a middleware
//! that only runs on the demo router, so production code paths are untouched.

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

use axum::Json;
use axum::body::{Body, to_bytes};
use axum::extract::{Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::sync::Mutex;

use crate::db::spotify_uri_to_url;
use crate::library::model::LIKED_SONGS_URI;
use crate::listen_along::{
    BoxFuture, ListenAlongError, ListenAlongManager, ListenAlongPlayCommand,
    ListenAlongPlayerAdapter, OwnPlayerObservation,
};
use crate::party::{PartyPlayerAdapter, PlayerCommand};
use crate::sleep_timer::{SleepTimerFuture, SleepTimerPlayer};
use crate::spotify::player::{MAX_QUEUED_AT_ONCE, percent_to_spotify_volume};
use crate::spotify::{
    DjNow, ENERGY_STEP_MS, LyricLine, LyricSyllable, LyricsSource, LyricsSyncType, MoodKind, NamedUri,
    PlayRequest, PlayerContext, PlayerDevice, PlayerError, PlayerErrorCode, PlayerQueueItem,
    PlayerRestrictions,
    PlayerSnapshot, PlayerTrack, RepeatMode, SPOTIFY_VOICE_CLIP_PREFIX, SearchTrackItem,
    ShuffleMode, SongDrop, TrackLyrics,
    TrackMood, is_spotify_dj_context, parse_spotify_track_uri,
};
use crate::web::{
    LiveHub, PlayerHub, player_error_response, player_error_to_listen_along_error,
    player_snapshot_to_observation,
};

use super::dataset::{Catalog, HISTORY_DAYS, OWNER, weighted_sample};
use super::lists::OwnLists;
use super::rng::{Rng, fnv1a};
use super::seed::PlayContext;

const QUEUE_PREVIEW: usize = 12;

/// What the songs come from.
#[derive(Clone)]
enum PlaysFrom {
    Catalog(PlayContext),
    /// A blend or a playlist somebody made in the demo, by its address.
    New(String),
    Radio(String),
}

#[derive(Clone, Copy)]
struct Queued {
    /// How many context songs precede this entry in playback order.
    after: usize,
    id: usize,
    track: usize,
}

/// Something the DJ says before the song that is on.
struct Clip {
    uri: String,
    duration_ms: i64,
}

impl Clip {
    /// About as long as the real DJ takes to say it.
    fn of(uri: String, words: &str) -> Self {
        Self {
            uri,
            duration_ms: 500 + 45 * words.chars().count() as i64,
        }
    }
}

struct PlayerState {
    devices: Vec<PlayerDevice>,
    active_device: Option<String>,
    track: Option<usize>,
    episode: Option<(usize, usize)>,
    /// What the DJ says before `track` starts. The first one is heard now.
    voice: VecDeque<Clip>,
    context: Option<PlaysFrom>,
    /// What the DJ said last, if somebody asked for something.
    dj: DjNow,
    context_queue: VecDeque<usize>,
    /// Length of the preview whose remaining songs are in the context queue.
    preview_len: Option<usize>,
    /// Songs in `context_queue` that Smart Shuffle put there.
    picks: HashSet<usize>,
    user_queue: VecDeque<Queued>,
    /// How many songs were ever put into the queue.
    queued_ever: usize,
    history: Vec<usize>,
    is_playing: bool,
    position_ms: i64,
    position_ts: i64,
    shuffle: ShuffleMode,
    repeat: RepeatMode,
    rng: Rng,
}

impl PlayerState {
    fn queue(&mut self, track: usize) {
        self.queued_ever += 1;
        let id = self.queued_ever;
        let after = self.user_queue.back().map_or(0, |entry| entry.after);
        self.user_queue.push_back(Queued { id, track, after });
    }

    fn upcoming(&self) -> impl Iterator<Item = (usize, Option<usize>)> + '_ {
        let mut manual = self.user_queue.iter().peekable();
        let mut context = self.context_queue.iter();
        let mut played = 0;
        std::iter::from_fn(move || {
            if let Some(q) = manual.next_if(|q| q.after <= played || context.len() == 0) {
                return Some((q.track, Some(q.id)));
            }
            played += 1;
            context.next().map(|&track| (track, None))
        })
    }

    fn replace_context(&mut self, tracks: VecDeque<usize>) {
        self.context_queue = tracks;
        for entry in &mut self.user_queue {
            entry.after = 0;
        }
    }

    fn pop_upcoming(&mut self, announced: &mut Option<usize>) -> Option<usize> {
        if self.user_queue.front().is_some_and(|q| q.after == 0 || self.context_queue.is_empty()) {
            self.user_queue.pop_front().map(|q| q.track)
        } else {
            announced.take().or_else(|| self.pop_context())
        }
    }

    fn pop_context(&mut self) -> Option<usize> {
        let track = self.context_queue.pop_front()?;
        for entry in &mut self.user_queue {
            entry.after = entry.after.saturating_sub(1);
        }
        Some(track)
    }
}

pub struct DemoPlayer {
    cat: Arc<Catalog>,
    lists: Arc<OwnLists>,
    hub: Arc<PlayerHub>,
    state: Mutex<PlayerState>,
}

fn device(id: &str, name: &str, device_type: &str, volume: u8, active: bool) -> PlayerDevice {
    PlayerDevice {
        id: id.to_string(),
        name: name.to_string(),
        device_type: device_type.to_string(),
        is_active: active,
        is_private_session: false,
        is_social_connect: false,
        is_restricted: false,
        is_offline: false,
        volume_percent: volume,
        volume_raw: percent_to_spotify_volume(volume),
        supports_volume: true,
        volume_steps: 64,
        is_soloist: false,
    }
}

/// Spotify has a Smart Shuffle for playlists and for Liked Songs, not for albums or artists.
fn has_smart_shuffle(from: &PlaysFrom) -> bool {
    match from {
        PlaysFrom::New(_) => true,
        PlaysFrom::Radio(_) => false,
        PlaysFrom::Catalog(context) => {
            matches!(context, PlayContext::Playlist(_) | PlayContext::Liked(OWNER))
        }
    }
}

impl DemoPlayer {
    pub fn new(
        cat: Arc<Catalog>,
        lists: Arc<OwnLists>,
        hub: Arc<PlayerHub>,
        now_ms: i64,
    ) -> Arc<Self> {
        let mut rng = Rng::derive(cat.seed, "player");
        let owner = &cat.people[OWNER];
        let day = HISTORY_DAYS - 1;
        // Start on the owner's most colorful public playlist, mid-song.
        let playlist = owner
            .playlists
            .iter()
            .copied()
            .find(|p| cat.playlists[*p].public && cat.playlists[*p].name == "golden hour")
            .or_else(|| owner.playlists.first().copied());
        let ctx = playlist
            .map(PlayContext::Playlist)
            .unwrap_or(PlayContext::Liked(OWNER));
        let mut queue: VecDeque<usize> = cat.pick_sequence(OWNER, &ctx, 30, day, &mut rng).into();
        let first = queue.pop_front().or_else(|| owner.liked.first().copied());
        let position = first
            .map(|t| (cat.tracks[t].duration_ms as f64 * 0.38) as i64)
            .unwrap_or(0);

        let state = PlayerState {
            devices: vec![
                device("demo-dev-macbook", "MacBook Pro", "computer", 64, true),
                device("demo-dev-living-room", "Living Room", "speaker", 38, false),
                device("demo-dev-phone", "Phone", "smartphone", 80, false),
            ],
            active_device: Some("demo-dev-macbook".to_string()),
            track: first,
            episode: None,
            voice: VecDeque::new(),
            context: Some(PlaysFrom::Catalog(ctx)),
            dj: DjNow::default(),
            context_queue: queue,
            preview_len: None,
            picks: HashSet::new(),
            user_queue: VecDeque::new(),
            queued_ever: 0,
            history: Vec::new(),
            is_playing: first.is_some(),
            position_ms: position,
            position_ts: now_ms,
            shuffle: ShuffleMode::On,
            repeat: RepeatMode::Context,
            rng,
        };
        Arc::new(Self {
            cat,
            lists,
            hub,
            state: Mutex::new(state),
        })
    }

    pub fn hub(&self) -> &Arc<PlayerHub> {
        &self.hub
    }

    pub fn catalog(&self) -> &Arc<Catalog> {
        &self.cat
    }

    pub fn search_catalog(&self, query: &str, limit: usize) -> Vec<SearchTrackItem> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        if let Some(canonical) = parse_spotify_track_uri(trimmed) {
            return self
                .lookup_catalog_track(&canonical)
                .into_iter()
                .collect();
        }

        let needle = trimmed.to_lowercase();
        let tokens: Vec<&str> = needle.split_whitespace().collect();
        let mut scored: Vec<(i32, usize)> = self
            .cat
            .tracks
            .iter()
            .enumerate()
            .filter_map(|(idx, tr)| {
                let title = tr.name.to_lowercase();
                let artists = self.cat.all_artists_display(idx).to_lowercase();
                let album = self.cat.albums[tr.album].name.to_lowercase();
                let haystack = format!("{title} {artists} {album}");

                if !tokens.iter().all(|tok| haystack.contains(tok)) {
                    return None;
                }

                let mut score = tr.popularity;
                if title == needle {
                    score += 500;
                } else if title.starts_with(&needle) {
                    score += 250;
                } else if title.contains(&needle) {
                    score += 140;
                }
                if artists == needle {
                    score += 220;
                } else if artists.starts_with(&needle) {
                    score += 120;
                } else if artists.contains(&needle) {
                    score += 80;
                }
                if tr.hit {
                    score += 25;
                }
                Some((score, idx))
            })
            .collect();

        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        scored
            .into_iter()
            .take(limit.clamp(1, 20))
            .map(|(_, idx)| self.catalog_track_to_search_item(idx))
            .collect()
    }

    pub fn lookup_catalog_track(&self, track_uri: &str) -> Option<SearchTrackItem> {
        let idx = self.cat.track_by_uri(track_uri.trim())?;
        Some(self.catalog_track_to_search_item(idx))
    }

    fn catalog_track_to_search_item(&self, idx: usize) -> SearchTrackItem {
        let tr = &self.cat.tracks[idx];
        let album = &self.cat.albums[tr.album];
        let mut artists = vec![NamedUri {
            uri: self.cat.artists[tr.artist].uri.clone(),
            name: self.cat.artists[tr.artist].name.clone(),
        }];
        for &f in &tr.featured {
            artists.push(NamedUri {
                uri: self.cat.artists[f].uri.clone(),
                name: self.cat.artists[f].name.clone(),
            });
        }
        SearchTrackItem {
            uri: tr.uri.clone(),
            name: tr.name.clone(),
            artists,
            all_artists: self.cat.all_artists_display(idx),
            album_name: Some(album.name.clone()),
            cover_url: Some(self.cat.track_cover_url(idx)),
            duration_ms: Some(tr.duration_ms),
            explicit: Some(tr.explicit),
            spotify_url: spotify_uri_to_url(&tr.uri),
        }
    }

    /// How long the clip or the song is that is heard now.
    fn duration_ms(&self, st: &PlayerState) -> i64 {
        if let Some((show, ep)) = st.episode {
            return self.cat.shows[show].episodes[ep].duration_ms;
        }
        match (st.voice.front(), st.track) {
            (Some(clip), _) => clip.duration_ms,
            (None, Some(track)) => self.cat.tracks[track].duration_ms,
            (None, None) => 0,
        }
    }

    fn estimated_position(st: &PlayerState, dur: i64, now_ms: i64) -> i64 {
        let pos = if st.is_playing {
            st.position_ms + (now_ms - st.position_ts).max(0)
        } else {
            st.position_ms
        };
        pos.clamp(0, dur.max(0))
    }

    fn build_snapshot(&self, st: &PlayerState, now_ms: i64) -> PlayerSnapshot {
        let cat = &self.cat;
        let clip = st.voice.front().map(|clip| PlayerTrack {
            uri: clip.uri.clone(),
            name: "Up next".to_string(),
            all_artists: "DJ X".to_string(),
            artists: Vec::new(),
            album: None,
            cover_url: None,
            duration_ms: clip.duration_ms,
            item_type: "track".to_string(),
            spotify_url: String::new(),
        });
        // The song waits until the DJ is done.
        let announced = st.track.filter(|_| clip.is_some());
        let episode = st.episode.map(|(s, e)| {
            let show = &cat.shows[s];
            let ep = &show.episodes[e];
            let album = NamedUri { uri: show.uri.clone(), name: show.name.clone() };
            PlayerTrack {
                uri: ep.uri.clone(),
                name: ep.name.clone(),
                all_artists: show.name.clone(),
                artists: vec![album.clone()],
                album: Some(album),
                cover_url: Some(super::dataset::art_url(&show.art_key)),
                duration_ms: ep.duration_ms,
                item_type: "episode".into(),
                spotify_url: spotify_uri_to_url(&ep.uri),
            }
        });
        let track = episode.or(clip).or_else(|| st.track.map(|t| {
            let tr = &cat.tracks[t];
            let album = &cat.albums[tr.album];
            let mut artists = vec![NamedUri {
                uri: cat.artists[tr.artist].uri.clone(),
                name: cat.artists[tr.artist].name.clone(),
            }];
            for &f in &tr.featured {
                artists.push(NamedUri {
                    uri: cat.artists[f].uri.clone(),
                    name: cat.artists[f].name.clone(),
                });
            }
            PlayerTrack {
                uri: tr.uri.clone(),
                name: tr.name.clone(),
                all_artists: cat.all_artists_display(t),
                artists,
                album: Some(NamedUri {
                    uri: album.uri.clone(),
                    name: album.name.clone(),
                }),
                cover_url: Some(cat.track_cover_url(t)),
                duration_ms: tr.duration_ms,
                item_type: "track".to_string(),
                spotify_url: spotify_uri_to_url(&tr.uri),
            }
        }));
        let context = st.context.as_ref().map(|from| self.describe(from));
        let is_dj = matches!(st.context, Some(PlaysFrom::Catalog(PlayContext::Dj(_))));
        let dj = is_dj.then(|| DjNow {
            listens: st.is_playing,
            can_jump: st.is_playing,
            ..st.dj.clone()
        });
        let mut upcoming = st.upcoming().peekable();
        let mut announced = announced;
        let queue_next = std::iter::from_fn(|| {
            if upcoming.peek().is_none_or(|(_, id)| id.is_none())
                && let Some(track) = announced.take()
            {
                return Some((track, None));
            }
            upcoming.next()
        })
            .take(QUEUE_PREVIEW)
            .enumerate()
            .map(|(index, (t, queue_id))| {
                let tr = &cat.tracks[t];
                let album = &cat.albums[tr.album];
                let artists = std::iter::once(tr.artist).chain(tr.featured.iter().copied());
                PlayerQueueItem {
                    uri: tr.uri.clone(),
                    name: tr.name.clone(),
                    artist_name: cat.all_artists_display(t),
                    artists: artists
                        .map(|artist| NamedUri {
                            uri: cat.artists[artist].uri.clone(),
                            name: cat.artists[artist].name.clone(),
                        })
                        .collect(),
                    album_name: Some(album.name.clone()),
                    album_uri: Some(album.uri.clone()),
                    cover_url: Some(cat.track_cover_url(t)),
                    duration_ms: Some(tr.duration_ms),
                    item_type: "track".to_string(),
                    context_uid: None,
                    is_queued: queue_id.is_some(),
                    is_pick: queue_id.is_none() && st.picks.contains(&t),
                    queue_id: queue_id.map(|id| format!("q{id}")),
                    order_index: st.preview_len.and_then(|len| {
                        let offset = index.checked_sub(st.user_queue.len())?;
                        Some(len.checked_sub(st.context_queue.len())? + offset)
                    }),
                }
            })
            .collect();
        let duration = self.duration_ms(st);
        let has_track = track.is_some();
        PlayerSnapshot {
            connected: true,
            updated_at_ms: now_ms,
            active_device_id: st.active_device.clone(),
            devices: st
                .devices
                .iter()
                .map(|d| PlayerDevice {
                    is_active: st.active_device.as_deref() == Some(d.id.as_str()),
                    ..d.clone()
                })
                .collect(),
            is_playing: has_track && st.is_playing,
            is_paused: has_track && !st.is_playing,
            is_buffering: false,
            playback_speed: 1.0,
            position_ms: Self::estimated_position(st, duration, now_ms),
            position_timestamp_ms: now_ms,
            duration_ms: duration,
            plays_until_ms: None,
            shuffle: st.shuffle.is_on(),
            smart_shuffle: st.shuffle == ShuffleMode::Smart,
            repeat_mode: st.repeat,
            track,
            context,
            dj,
            queue_next,
            queued: st.user_queue.len(),
            restrictions: PlayerRestrictions {
                can_toggle_shuffle: !is_dj,
                can_smart_shuffle: st.context.as_ref().is_some_and(has_smart_shuffle),
                can_toggle_repeat_context: !is_dj,
                can_toggle_repeat_track: !is_dj,
                can_dj_jump: is_dj && st.is_playing,
                ..PlayerRestrictions::default()
            },
            ..Default::default()
        }
    }

    /// Publishes the current state to the shared `PlayerHub` (SSE + GET endpoints).
    pub async fn publish(&self) -> PlayerSnapshot {
        let now_ms = Utc::now().timestamp_millis();
        let snap = {
            let st = self.state.lock().await;
            self.build_snapshot(&st, now_ms)
        };
        if let Some(ep) = snap.track.as_ref().filter(|t| t.item_type == "episode") {
            self.lists.read().positions.insert(ep.uri.clone(), snap.position_ms);
        }
        self.hub.publish(snap.clone()).await;
        snap
    }

    /// Own playlists have the name they were given last.
    fn describe(&self, from: &PlaysFrom) -> PlayerContext {
        let name_now = |uri: &str| {
            let lists = self.lists.read();
            let list = lists.lists.iter().find(|list| list.uri == uri)?;
            Some(list.name.clone())
        };
        match from {
            PlaysFrom::Catalog(ctx) => {
                let context = self.cat.context_for(ctx);
                PlayerContext {
                    name: name_now(&context.uri).or(Some(context.name)),
                    uri: context.uri,
                    context_type: context.context_type,
                    image_url: context.image_url,
                }
            }
            PlaysFrom::Radio(uri) => PlayerContext {
                name: Some("Radio".to_string()),
                uri: uri.clone(),
                context_type: "radio".to_string(),
                image_url: None,
            },
            PlaysFrom::New(uri) => {
                let blend = self.lists.blend(uri);
                let mix = self.lists.discovery_mix(uri);
                PlayerContext {
                    name: name_now(uri)
                        .or_else(|| Some(blend?.name.clone()))
                        .or_else(|| Some(mix?.card.name.clone())),
                    uri: uri.clone(),
                    context_type: "playlist".to_string(),
                    image_url: blend
                        .and_then(|blend| blend.cover_url(&self.cat))
                        .or_else(|| mix?.card.image_url.clone()),
                }
            }
        }
    }

    fn resolve_device(st: &PlayerState, requested: Option<&str>) -> Result<String, PlayerError> {
        match requested.map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) if st.devices.iter().any(|d| d.id == id) => Ok(id.to_string()),
            Some(id) => Err(PlayerError::invalid_input(format!("Unknown device '{id}'"))),
            None => st
                .active_device
                .clone()
                .or_else(|| st.devices.first().map(|d| d.id.clone()))
                .ok_or_else(|| PlayerError::no_active_device("No active device")),
        }
    }

    /// Owner's current playback as (track, context, started_at_ms, playing). A playlist that was
    /// made in the demo is private, so nobody learns about it.
    pub async fn owner_playback(
        &self,
        now_ms: i64,
    ) -> Option<(usize, Option<PlayContext>, i64, bool)> {
        let st = self.state.lock().await;
        let track = st.track?;
        let dur = self.duration_ms(&st);
        let started = now_ms - Self::estimated_position(&st, dur, now_ms);
        let started = if st.is_playing {
            started
        } else {
            st.position_ts - st.position_ms
        };
        let context = match &st.context {
            Some(PlaysFrom::Catalog(ctx)) => Some(ctx.clone()),
            Some(PlaysFrom::New(_) | PlaysFrom::Radio(_)) | None => None,
        };
        Some((track, context, started, st.is_playing))
    }

    fn context_from_uri(&self, uri: &str) -> Option<PlaysFrom> {
        let uri = uri.trim();
        if uri.starts_with("spotify:station:") {
            return Some(PlaysFrom::Radio(uri.to_string()));
        }
        if let Some(ctx) = self.catalog_context(uri) {
            return Some(PlaysFrom::Catalog(ctx));
        }
        self.lists.tracks(uri)?;
        Some(PlaysFrom::New(uri.to_string()))
    }

    fn catalog_context(&self, uri: &str) -> Option<PlayContext> {
        let cat = &self.cat;
        let lower = uri.trim().to_ascii_lowercase();
        if lower == LIKED_SONGS_URI {
            return Some(PlayContext::Liked(OWNER));
        }
        if is_spotify_dj_context(Some(uri), None) {
            return Some(PlayContext::Dj(OWNER));
        }
        if lower.ends_with(":collection") {
            let person = cat
                .people
                .iter()
                .position(|p| lower.starts_with(&p.uri.to_ascii_lowercase()))
                .unwrap_or(OWNER);
            return Some(PlayContext::Liked(person));
        }
        if let Some(a) = cat
            .albums
            .iter()
            .position(|a| a.uri.eq_ignore_ascii_case(uri))
        {
            return Some(PlayContext::Album(a));
        }
        if let Some(p) = cat
            .playlists
            .iter()
            .position(|p| p.uri.eq_ignore_ascii_case(uri))
        {
            return Some(PlayContext::Playlist(p));
        }
        if let Some(a) = cat
            .artists
            .iter()
            .position(|a| a.uri.eq_ignore_ascii_case(uri))
        {
            return Some(PlayContext::Artist(a));
        }
        None
    }

    fn context_track_list(&self, from: &PlaysFrom) -> Vec<usize> {
        let cat = &self.cat;
        let ctx = match from {
            PlaysFrom::New(uri) => return self.lists.tracks(uri).unwrap_or_default(),
            PlaysFrom::Radio(uri) => return self.lists.radio(uri).unwrap_or_default(),
            PlaysFrom::Catalog(ctx) => ctx,
        };
        match ctx {
            PlayContext::Album(a) => cat.albums[*a].tracks.clone(),
            PlayContext::Playlist(p) if cat.playlists[*p].owner == OWNER => {
                let tracks = self.lists.tracks(&cat.playlists[*p].uri);
                tracks.unwrap_or_default()
            }
            PlayContext::Playlist(p) => cat.playlists[*p].tracks.clone(),
            PlayContext::Liked(OWNER) => self.lists.liked(),
            PlayContext::Liked(p) => cat.people[*p].liked.clone(),
            PlayContext::Artist(a) => (0..cat.tracks.len())
                .filter(|t| cat.tracks[*t].artist == *a)
                .collect(),
            PlayContext::Dj(_) | PlayContext::Show(_) => Vec::new(),
        }
    }

    fn refill_queue(&self, st: &mut PlayerState) {
        if !st.context_queue.is_empty() {
            return;
        }
        st.preview_len = None;
        let day = HISTORY_DAYS - 1;
        let mut next: Vec<usize> = match st.context.clone() {
            Some(PlaysFrom::Catalog(ctx @ (PlayContext::Dj(_) | PlayContext::Artist(_)))) => {
                self.cat.pick_sequence(OWNER, &ctx, 30, day, &mut st.rng)
            }
            Some(from) => {
                let mut list = self.context_track_list(&from);
                if st.shuffle.is_on() {
                    st.rng.shuffle(&mut list);
                }
                list
            }
            None => Vec::new(),
        };
        if next.is_empty() {
            // Autoplay: keep going with tracks the owner loves.
            let weights = self.cat.people[OWNER].affinity.clone();
            next = weighted_sample(&weights, 20, &mut st.rng);
        }
        st.context_queue.extend(next);
        self.mix_in_picks(st);
    }

    /// Puts songs that are not in the playlist between its own while Smart Shuffle is on, and
    /// takes them out again when it is not.
    fn mix_in_picks(&self, st: &mut PlayerState) {
        const OWN_SONGS_PER_PICK: usize = 3;
        let picked = std::mem::take(&mut st.picks);
        let mut own: Vec<usize> = st.context_queue.drain(..).collect();
        own.retain(|track| !picked.contains(track));
        let from = st.context.clone().filter(|_| st.shuffle == ShuffleMode::Smart);
        let mut picks = Vec::new();
        if let Some(from) = from {
            let mut weights = self.cat.people[OWNER].affinity.clone();
            for track in self.context_track_list(&from).into_iter().chain(st.track) {
                weights[track] = 0.0;
            }
            picks = weighted_sample(&weights, own.len() / OWN_SONGS_PER_PICK, &mut st.rng);
        }
        st.picks = picks.iter().copied().collect();
        let mut picks = picks.into_iter();
        for songs in own.chunks(OWN_SONGS_PER_PICK) {
            st.context_queue.extend(songs);
            st.context_queue.extend(picks.next());
        }
    }

    fn start_track(st: &mut PlayerState, track: usize, position_ms: i64, start_ts: i64) {
        if let Some(prev) = st.track
            && prev != track
        {
            st.history.push(prev);
            if st.history.len() > 50 {
                st.history.remove(0);
            }
        }
        st.episode = None;
        st.track = Some(track);
        st.voice.clear();
        st.position_ms = position_ms.max(0);
        st.position_ts = start_ts;
    }

    fn advance(&self, st: &mut PlayerState, start_ts: i64) {
        if let Some((s, e)) = st.episode {
            let episodes = &self.cat.shows[s].episodes;
            self.lists.read().positions.insert(episodes[e].uri.clone(), episodes[e].duration_ms);
            if e + 1 < episodes.len() {
                st.episode = Some((s, e + 1));
                st.position_ms = 0;
                st.position_ts = start_ts;
            } else {
                st.is_playing = false;
                st.position_ms = episodes[e].duration_ms;
            }
            return;
        }
        if st.voice.pop_front().is_some() {
            st.position_ms = 0;
            st.position_ts = start_ts;
            return;
        }
        if st.repeat == RepeatMode::Track && st.track.is_some() {
            st.position_ms = 0;
            st.position_ts = start_ts;
            return;
        }
        if st.user_queue.is_empty() {
            self.refill_queue(st);
        }
        let next = st.pop_upcoming(&mut None);
        if let Some(next) = next {
            Self::start_track(st, next, 0, start_ts);
        }
    }

    /// Advances to the next track when the current one ends. With `hold`, the player waits
    /// at the end of the track instead (Listen Along drives the next track).
    pub async fn tick(&self, now_ms: i64, hold: bool) -> bool {
        let mut st = self.state.lock().await;
        if (st.track.is_none() && st.episode.is_none()) || !st.is_playing || hold {
            return false;
        }
        let dur = self.duration_ms(&st);
        let end_ts = st.position_ts + (dur - st.position_ms);
        if now_ms < end_ts {
            return false;
        }
        self.advance(&mut st, end_ts);
        drop(st);
        self.publish().await;
        true
    }

    /// Lets a playlist that is on go on in this order, or in its own.
    async fn play_in_order(&self, context_uri: &str, songs: Option<&[String]>, keeps_shuffle: bool) {
        {
            let mut st = self.state.lock().await;
            let Some(context) = st.context.as_ref() else { return };
            if self.describe(context).uri != context_uri
                || keeps_shuffle && st.shuffle != ShuffleMode::Off
            {
                return;
            }
            let is_preview = songs.is_some();
            let songs: Vec<usize> = match songs {
                Some(songs) => songs.iter().filter_map(|uri| self.cat.track_by_uri(uri)).collect(),
                None => self.context_track_list(context),
            };
            if songs.is_empty() {
                return;
            }
            // A song from the queue may not be in there, but one of those before it is.
            let mut played = st.track.iter().chain(st.history.iter().rev());
            let place = played.find_map(|song| songs.iter().position(|it| it == song));
            st.shuffle = ShuffleMode::Off;
            st.picks.clear();
            st.replace_context(songs[place.map_or(0, |place| place + 1)..].to_vec().into());
            st.preview_len = is_preview.then_some(songs.len());
        }
        self.publish().await;
    }

    pub async fn play(&self, req: PlayRequest) -> Result<(String, PlayerSnapshot), PlayerError> {
        let now_ms = Utc::now().timestamp_millis();
        {
            let mut st = self.state.lock().await;
            let device_id = Self::resolve_device(&st, req.device_id.as_deref())?;
            if let Some(target) = &req.queue_item {
                let shown = self.build_snapshot(&st, now_ms);
                if !shown.queue_next.get(target.index).is_some_and(|item| {
                    item.uri == target.uri && item.queue_id == target.uid
                }) {
                    return Err(PlayerError::command_failed("The queue changed. Choose the song again."));
                }
                // During a DJ introduction the song being announced is already loaded.
                let mut announced = st.track.filter(|_| !st.voice.is_empty());
                for _ in 0..=target.index {
                    let track = st.pop_upcoming(&mut announced);
                    if let Some(track) = track {
                        Self::start_track(&mut st, track, 0, now_ms);
                    }
                }
                st.is_playing = true;
                st.active_device = Some(device_id.clone());
                drop(st);
                return Ok((device_id, self.publish().await));
            }
            let of_dj = req.song_of_dj().is_some();
            let is_dj_on = matches!(st.context, Some(PlaysFrom::Catalog(PlayContext::Dj(_))));
            let ctx = req
                .context_uri
                .as_deref()
                .filter(|s| !s.trim().is_empty() && !of_dj)
                .and_then(|uri| self.context_from_uri(uri));
            let explicit_track = req
                .track_uri
                .as_deref()
                .or(req.skip_to_uri.as_deref())
                .filter(|s| !s.trim().is_empty());

            let from = req.context_uri.as_deref().filter(|u| u.starts_with("spotify:show:"));
            if from.is_some() || explicit_track.is_some_and(|u| u.starts_with("spotify:episode:")) {
                let (s, e) = self.cat.shows.iter().enumerate().find_map(|(s, show)| {
                    if from.is_some_and(|uri| uri != show.uri) {
                        return None;
                    }
                    let e = show.episodes.iter().position(|ep| explicit_track.is_none_or(|uri| ep.uri == uri))?;
                    Some((s, e))
                }).ok_or_else(|| PlayerError::invalid_input("Unknown demo episode"))?;
                st.context = Some(PlaysFrom::Catalog(PlayContext::Show(s)));
                st.track = None;
                st.voice.clear();
                st.replace_context(VecDeque::new());
                st.preview_len = None;
                st.episode = Some((s, e));
                st.position_ms = req.position_ms.unwrap_or(0).clamp(0, self.duration_ms(&st));
                st.position_ts = now_ms;
                st.is_playing = !req.initially_paused.unwrap_or(false);
                st.active_device = Some(device_id.clone());
                drop(st);
                return Ok((device_id, self.publish().await));
            }

            let ordered: Vec<usize> =
                req.order.iter().filter_map(|uri| self.cat.track_by_uri(uri)).collect();
            let is_ordered = !ordered.is_empty() && ctx.is_some();
            let list = match &ctx {
                Some(_) if is_ordered => ordered,
                // The DJ has no list of songs, it makes one up each time.
                Some(PlaysFrom::Catalog(c @ PlayContext::Dj(_))) => {
                    self.cat.pick_sequence(OWNER, c, 30, HISTORY_DAYS - 1, &mut st.rng)
                }
                Some(c) => self.context_track_list(c),
                None => Vec::new(),
            };
            let track = match explicit_track {
                Some(uri) => Some(self.cat.track_by_uri(uri.trim()).ok_or_else(|| {
                    PlayerError::invalid_input(format!("'{uri}' is not in the demo catalog"))
                })?),
                None => {
                    let idx = req.skip_to_index.map(|i| i as usize).unwrap_or(0);
                    list.get(idx).or(list.first()).copied()
                }
            };

            // What the DJ says when it is started.
            let mut greeting = None;
            if track.is_none() && ctx.is_none() {
                // Plain "play" resumes the current item.
                if st.track.is_some() || st.episode.is_some() {
                    st.position_ts = now_ms;
                    st.is_playing = !req.initially_paused.unwrap_or(false);
                }
            } else if let Some(track) = track {
                match ctx {
                    Some(c) => {
                        let place = req.skip_to_index.map(|index| index as usize)
                            .filter(|&index| list.get(index) == Some(&track))
                            .or_else(|| list.iter().position(|t| *t == track));
                        let after: Vec<usize> = match place {
                            Some(pos) => list[pos + 1..].to_vec(),
                            None => Vec::new(),
                        };
                        let is_dj = matches!(c, PlaysFrom::Catalog(PlayContext::Dj(_)));
                        if is_dj {
                            st.shuffle = ShuffleMode::Off;
                            st.repeat = RepeatMode::Off;
                        } else if !has_smart_shuffle(&c) {
                            st.shuffle = ShuffleMode::new(st.shuffle.is_on(), false);
                        }
                        if is_ordered {
                            st.shuffle = ShuffleMode::Off;
                        }
                        st.context = Some(c);
                        st.dj = if is_dj {
                            let artist = &self.cat.artists[self.cat.tracks[track].artist].name;
                            greeting = Some(format!(
                                "A few favorites from your library. {artist} goes first."
                            ));
                            DjNow {
                                listens: true,
                                can_jump: true,
                                is_answer: false,
                                mix: format!("dj-{now_ms}"),
                                says: greeting.clone(),
                                ..Default::default()
                            }
                        } else {
                            DjNow::default()
                        };
                        st.picks.clear();
                        st.replace_context(after.into());
                        st.preview_len = is_ordered.then_some(list.len());
                        self.mix_in_picks(&mut st);
                    }
                    None if st.context_queue.contains(&track) => {
                        // Jumping ahead inside the current context.
                        while let Some(t) = st.pop_context() {
                            if t == track {
                                break;
                            }
                        }
                    }
                    // The one that the DJ is announcing.
                    None if st.track == Some(track) && !st.voice.is_empty() => {}
                    // One that was already played, or is from an earlier answer. The DJ goes on.
                    None if of_dj && is_dj_on => {}
                    None => {
                        st.context = None;
                        st.replace_context(VecDeque::new());
                        st.shuffle = ShuffleMode::new(st.shuffle.is_on(), false);
                    }
                }
                if !is_ordered {
                    st.preview_len = None;
                    st.context_queue.retain(|t| *t != track);
                }
                Self::start_track(&mut st, track, req.position_ms.unwrap_or(0), now_ms);
                if let Some(says) = greeting {
                    st.voice = [Clip::of(self.clip_uri(track), &says)].into();
                }
                st.is_playing = !req.initially_paused.unwrap_or(false);
                self.refill_queue(&mut st);
            }
            st.active_device = Some(device_id);
        }
        let snap = self.publish().await;
        Ok((snap.active_device_id.clone().unwrap_or_default(), snap))
    }

    /// What the DJ says first, and what it says about the songs. Like Spotify's, the second clip
    /// has the address of the first song.
    fn clips(&self, says: &str, first: usize, announces: &str) -> VecDeque<Clip> {
        let understood = format!("{SPOTIFY_VOICE_CLIP_PREFIX}0000000000000000000000");
        [Clip::of(understood, says), Clip::of(self.clip_uri(first), announces)].into()
    }

    fn clip_uri(&self, first: usize) -> String {
        self.cat.tracks[first].uri.replace("spotify:track:", SPOTIFY_VOICE_CLIP_PREFIX)
    }

    /// What the DJ found for somebody who asked.
    pub async fn play_answer(&self, songs: Vec<usize>, says: String, announces: &str) {
        let Some((&first, others)) = songs.split_first() else {
            return;
        };
        let now_ms = Utc::now().timestamp_millis();
        {
            let mut st = self.state.lock().await;
            st.context = Some(PlaysFrom::Catalog(PlayContext::Dj(OWNER)));
            st.shuffle = ShuffleMode::Off;
            st.repeat = RepeatMode::Off;
            st.picks.clear();
            st.replace_context(others.to_vec().into());
            Self::start_track(&mut st, first, 0, now_ms);
            st.voice = self.clips(&says, first, announces);
            st.dj = DjNow {
                listens: true,
                can_jump: true,
                is_answer: true,
                mix: now_ms.to_string(),
                says: Some(says),
                ..Default::default()
            };
            st.is_playing = true;
        }
        self.publish().await;
    }

    /// Switches the demo DJ to a fresh unprompted mix.
    pub async fn jump_dj(&self, songs: Vec<usize>, announces: &str) {
        const SAYS: &str = "Alright, let's move on.";
        let Some((&first, others)) = songs.split_first() else {
            return;
        };
        let now_ms = Utc::now().timestamp_millis();
        {
            let mut st = self.state.lock().await;
            st.context = Some(PlaysFrom::Catalog(PlayContext::Dj(OWNER)));
            st.shuffle = ShuffleMode::Off;
            st.repeat = RepeatMode::Off;
            st.picks.clear();
            st.replace_context(others.to_vec().into());
            st.dj = DjNow {
                listens: true,
                can_jump: true,
                is_answer: false,
                mix: now_ms.to_string(),
                says: Some(SAYS.to_string()),
                has_jumped: true,
                ..Default::default()
            };
            Self::start_track(&mut st, first, 0, now_ms);
            st.voice = self.clips(SAYS, first, announces);
            st.is_playing = true;
        }
        self.publish().await;
    }

    async fn set_playing(
        &self,
        device_id: Option<&str>,
        playing: bool,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let now_ms = Utc::now().timestamp_millis();
        let device = {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, device_id)?;
            if st.track.is_some() || st.episode.is_some() {
                let dur = self.duration_ms(&st);
                st.position_ms = Self::estimated_position(&st, dur, now_ms);
                st.position_ts = now_ms;
                st.is_playing = playing;
            }
            device
        };
        Ok((device, self.publish().await))
    }

    pub async fn pause(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        self.set_playing(device_id, false).await
    }

    pub async fn resume(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        self.set_playing(device_id, true).await
    }

    pub async fn toggle(
        &self,
        device_id: Option<&str>,
    ) -> Result<(&'static str, String, PlayerSnapshot), PlayerError> {
        let playing = self.state.lock().await.is_playing;
        if playing {
            let (d, s) = self.pause(device_id).await?;
            Ok(("paused", d, s))
        } else {
            let (d, s) = self.resume(device_id).await?;
            Ok(("resumed", d, s))
        }
    }

    pub async fn next(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let now_ms = Utc::now().timestamp_millis();
        let device = {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, device_id)?;
            let repeat = st.repeat;
            if repeat == RepeatMode::Track {
                st.repeat = RepeatMode::Context;
            }
            // One press leaves out everything the DJ has to say.
            st.voice.truncate(1);
            st.is_playing = true;
            self.advance(&mut st, now_ms);
            st.repeat = repeat;
            device
        };
        Ok((device, self.publish().await))
    }

    pub async fn previous(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let now_ms = Utc::now().timestamp_millis();
        let device = {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, device_id)?;
            let dur = self.duration_ms(&st);
            let pos = Self::estimated_position(&st, dur, now_ms);
            if st.episode.is_some() || pos > 3_000 || st.history.is_empty() || !st.voice.is_empty() {
                st.voice.clear();
                st.position_ms = 0;
                st.position_ts = now_ms;
            } else if let Some(prev) = st.history.pop() {
                if let Some(cur) = st.track {
                    st.context_queue.push_front(cur);
                }
                st.track = Some(prev);
                st.position_ms = 0;
                st.position_ts = now_ms;
            }
            st.is_playing = true;
            device
        };
        Ok((device, self.publish().await))
    }

    pub async fn seek(
        &self,
        position_ms: i64,
        device_id: Option<&str>,
    ) -> Result<(i64, String, PlayerSnapshot), PlayerError> {
        if position_ms < 0 {
            return Err(PlayerError::invalid_input(
                "position_ms must be non-negative",
            ));
        }
        let now_ms = Utc::now().timestamp_millis();
        let (clamped, device) = {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, device_id)?;
            let dur = self.duration_ms(&st);
            let clamped = if dur > 0 {
                position_ms.min(dur)
            } else {
                position_ms
            };
            st.position_ms = clamped;
            st.position_ts = now_ms;
            (clamped, device)
        };
        Ok((clamped, device, self.publish().await))
    }

    pub async fn set_volume(
        &self,
        volume_percent: u16,
        device_id: Option<&str>,
    ) -> Result<(u8, String, PlayerSnapshot), PlayerError> {
        if volume_percent > 100 {
            return Err(PlayerError::invalid_input(
                "volume_percent must be between 0 and 100",
            ));
        }
        let pct = volume_percent as u8;
        let device = {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, device_id)?;
            for d in st.devices.iter_mut().filter(|d| d.id == device) {
                d.volume_percent = pct;
                d.volume_raw = percent_to_spotify_volume(pct);
            }
            device
        };
        Ok((pct, device, self.publish().await))
    }

    pub async fn set_shuffle(
        &self,
        mode: ShuffleMode,
        device_id: Option<&str>,
    ) -> Result<(ShuffleMode, String, PlayerSnapshot), PlayerError> {
        let device = {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, device_id)?;
            if mode == ShuffleMode::Smart && !st.context.as_ref().is_some_and(has_smart_shuffle) {
                return Err(PlayerError::invalid_input("There is no Smart Shuffle for this"));
            }
            st.shuffle = mode;
            st.preview_len = None;
            let mut rest: Vec<usize> = st.context_queue.drain(..).collect();
            if mode.is_on() {
                st.rng.shuffle(&mut rest);
            }
            st.context_queue = rest.into();
            self.mix_in_picks(&mut st);
            device
        };
        Ok((mode, device, self.publish().await))
    }

    pub async fn set_repeat(
        &self,
        mode: RepeatMode,
        device_id: Option<&str>,
    ) -> Result<(RepeatMode, String, PlayerSnapshot), PlayerError> {
        let device = {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, device_id)?;
            st.repeat = mode;
            device
        };
        Ok((mode, device, self.publish().await))
    }

    pub async fn add_to_queue(
        &self,
        track_uri: &str,
        device_id: Option<&str>,
    ) -> Result<(String, String, PlayerSnapshot), PlayerError> {
        let uri = track_uri.trim();
        if uri.is_empty() {
            return Err(PlayerError::invalid_input("track_uri must not be empty"));
        }
        let track = self.cat.track_by_uri(uri).ok_or_else(|| {
            PlayerError::invalid_input(format!("'{uri}' is not in the demo catalog"))
        })?;
        let device = {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, device_id)?;
            st.queue(track);
            device
        };
        Ok((uri.to_string(), device, self.publish().await))
    }

    /// Says how many songs went in and how many there are.
    async fn queue_all(&self, uri: &str) -> Result<(usize, usize, PlayerSnapshot), PlayerError> {
        let (uris, total, snap) = self.queue_all_uris(uri).await?;
        Ok((uris.len(), total, snap))
    }

    async fn queue_all_uris(
        &self,
        uri: &str,
    ) -> Result<(Vec<String>, usize, PlayerSnapshot), PlayerError> {
        let tracks = self.context_from_uri(uri).map(|from| self.context_track_list(&from));
        let tracks = tracks.unwrap_or_default();
        if tracks.is_empty() {
            return Err(PlayerError::invalid_input("There is nothing to play in it"));
        }
        let added = tracks.len().min(MAX_QUEUED_AT_ONCE);
        let uris: Vec<String> = tracks[..added]
            .iter()
            .map(|&track| self.cat.tracks[track].uri.clone())
            .collect();
        {
            let mut st = self.state.lock().await;
            tracks[..added].iter().for_each(|&track| st.queue(track));
        }
        Ok((uris, tracks.len(), self.publish().await))
    }

    async fn play_now(&self, track_uri: &str) -> Result<PlayerSnapshot, PlayerError> {
        let uri = track_uri.trim();
        let track = self.cat.track_by_uri(uri).ok_or_else(|| {
            PlayerError::invalid_input(format!("'{uri}' is not in the demo catalog"))
        })?;
        let has_current = {
            let mut st = self.state.lock().await;
            if st.track.is_some() {
                st.queued_ever += 1;
                let id = st.queued_ever;
                st.user_queue.push_front(Queued {
                    id,
                    track,
                    after: 0,
                });
                true
            } else {
                false
            }
        };
        if has_current {
            let (_, snap) = self.next(None).await?;
            Ok(snap)
        } else {
            let (_, snap) = self
                .play(PlayRequest {
                    track_uri: Some(uri.to_string()),
                    ..Default::default()
                })
                .await?;
            Ok(snap)
        }
    }

    async fn remove_from_queue(&self, queue_id: &str) -> PlayerSnapshot {
        let is_it = |queued: &Queued| format!("q{}", queued.id) == queue_id;
        self.state.lock().await.user_queue.retain(|queued| !is_it(queued));
        self.publish().await
    }

    async fn remove_from_queue_matching(&self, queue_id: &str, track_uri: &str) -> PlayerSnapshot {
        let qid = queue_id.trim();
        let uri = track_uri.trim();
        {
            let mut st = self.state.lock().await;
            if !qid.is_empty() {
                st.user_queue.retain(|q| format!("q{}", q.id) != qid);
            } else if let Some(pos) = st
                .user_queue
                .iter()
                .position(|q| self.cat.tracks[q.track].uri == uri)
            {
                st.user_queue.remove(pos);
            }
        }
        self.publish().await
    }

    async fn clear_queue(&self) -> PlayerSnapshot {
        self.state.lock().await.user_queue.clear();
        self.publish().await
    }

    async fn move_in_queue(&self, req: &MoveInQueueBody) -> Result<PlayerSnapshot, PlayerError> {
        if req.before_queue_id.is_some() && req.before_track_uri.is_none() {
            return Err(PlayerError::invalid_input(
                "before_queue_id and before_track_uri must be provided together",
            ));
        }
        {
            let mut st = self.state.lock().await;
            let find_queued = |st: &PlayerState, id: &str| {
                st.user_queue
                    .iter()
                    .position(|queued| format!("q{}", queued.id) == id)
            };
            match (req.from_index, req.to_index) {
                (Some(from_index), Some(to_index)) => {
                    let mut combined: Vec<_> = st.upcoming().collect();
                    let leading = combined.iter().take_while(|(_, id)| id.is_some()).count();
                    let announcing = !st.voice.is_empty() && st.track.is_some();
                    let adjust = |idx: usize| idx - usize::from(announcing && idx > leading);
                    let find = |id: Option<&str>, uri: Option<&str>, hint: usize| {
                        combined.iter().enumerate()
                            .filter(|(_, (track, q))| {
                                match id {
                                    Some(id) => q.is_some_and(|n| format!("q{n}") == id),
                                    None => q.is_none() && uri.is_none_or(|u| self.cat.tracks[*track].uri == u.trim()),
                                }
                            })
                            .min_by_key(|(i, _)| i.abs_diff(hint))
                            .map(|(i, _)| i)
                    };
                    let from = if announcing && from_index == leading {
                        None
                    } else {
                        find(req.queue_id.as_deref(), req.track_uri.as_deref(), adjust(from_index))
                    };
                    let to = if req.before_track_uri.is_none() || announcing && to_index == leading {
                        Some(adjust(to_index).min(combined.len()))
                    } else {
                        find(req.before_queue_id.as_deref(), req.before_track_uri.as_deref(), adjust(to_index))
                    };
                    if let (Some(from), Some(to)) = (from, to)
                        && to != from && to != from + 1
                    {
                        if st.preview_len.is_some() && (from >= leading || to > leading) {
                            return Err(PlayerError::new(
                                PlayerErrorCode::Refused,
                                "Save or undo Smart order before moving playlist songs",
                            ));
                        }
                        let moved = combined.remove(from);
                        combined.insert(if to > from { to - 1 } else { to }, moved);
                        st.user_queue.clear();
                        st.context_queue.clear();
                        for (track, id) in combined {
                            if let Some(id) = id {
                                let after = st.context_queue.len();
                                st.user_queue.push_back(Queued { id, track, after });
                            } else {
                                st.context_queue.push_back(track);
                            }
                        }
                    }
                }
                (None, None) => {
                    let Some(queue_id) = req.queue_id.as_deref() else {
                        return Err(PlayerError::invalid_input(
                            "queue_id or from_index/to_index must be provided",
                        ));
                    };
                    if let Some(from) = find_queued(&st, queue_id) {
                        let to = match req.before_queue_id.as_deref() {
                            Some(before) => find_queued(&st, before),
                            None => Some(st.user_queue.len()),
                        };
                        if let Some(to) = to
                            && to != from
                            && to != from + 1
                        {
                            let slots: Vec<_> = st.user_queue.iter().map(|q| q.after).collect();
                            let moved = st.user_queue.remove(from).unwrap();
                            let dest = if to > from { to - 1 } else { to };
                            st.user_queue.insert(dest, moved);
                            for (q, after) in st.user_queue.iter_mut().zip(slots) {
                                q.after = after;
                            }
                        }
                    }
                }
                _ => {
                    return Err(PlayerError::invalid_input(
                        "from_index and to_index must be provided together",
                    ));
                }
            }
        }
        Ok(self.publish().await)
    }

    pub async fn transfer(
        &self,
        device_id: &str,
        play: Option<bool>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let target = device_id.trim();
        if target.is_empty() {
            return Err(PlayerError::invalid_input("device_id must not be empty"));
        }
        let now_ms = Utc::now().timestamp_millis();
        {
            let mut st = self.state.lock().await;
            let device = Self::resolve_device(&st, Some(target))?;
            if st.track.is_some() || st.episode.is_some() {
                let dur = self.duration_ms(&st);
                st.position_ms = Self::estimated_position(&st, dur, now_ms);
                st.position_ts = now_ms;
            }
            if let Some(p) = play {
                st.is_playing = p;
            }
            st.active_device = Some(device);
        }
        Ok((target.to_string(), self.publish().await))
    }

    pub async fn observation(&self, now_ms: i64) -> OwnPlayerObservation {
        let snap = {
            let st = self.state.lock().await;
            self.build_snapshot(&st, now_ms)
        };
        player_snapshot_to_observation(&snap, now_ms)
    }
}

/// Listen Along drives the simulated player directly.
pub struct DemoListenAlongAdapter {
    player: Arc<DemoPlayer>,
}

impl DemoListenAlongAdapter {
    pub fn new(player: Arc<DemoPlayer>) -> Self {
        Self { player }
    }
}

fn la_err(err: PlayerError) -> ListenAlongError {
    player_error_to_listen_along_error(err)
}

impl ListenAlongPlayerAdapter for DemoListenAlongAdapter {
    fn play(&self, cmd: ListenAlongPlayCommand) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        Box::pin(async move {
            let req = PlayRequest {
                track_uri: Some(cmd.track_uri),
                context_uri: cmd.context_uri,
                position_ms: Some(cmd.position_ms),
                skip_to_uri: None,
                skip_to_index: None,
                initially_paused: Some(false),
                device_id: cmd.device_id,
                ..PlayRequest::default()
            };
            self.player.play(req).await.map(|(d, _)| d).map_err(la_err)
        })
    }

    fn pause(&self, device_id: Option<&str>) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        let device = device_id.map(str::to_string);
        Box::pin(async move {
            self.player
                .pause(device.as_deref())
                .await
                .map(|(d, _)| d)
                .map_err(la_err)
        })
    }

    fn resume(&self, device_id: Option<&str>) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        let device = device_id.map(str::to_string);
        Box::pin(async move {
            self.player
                .resume(device.as_deref())
                .await
                .map(|(d, _)| d)
                .map_err(la_err)
        })
    }

    fn seek(
        &self,
        position_ms: i64,
        device_id: Option<&str>,
    ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        let device = device_id.map(str::to_string);
        Box::pin(async move {
            self.player
                .seek(position_ms, device.as_deref())
                .await
                .map(|(_, d, _)| d)
                .map_err(la_err)
        })
    }

    fn current_observation(&self, now_ms: i64) -> BoxFuture<'_, OwnPlayerObservation> {
        Box::pin(async move { self.player.observation(now_ms).await })
    }
}

/// Party Queue drives the simulated demo player and searches the demo catalog directly.
pub struct DemoPartyAdapter {
    player: Arc<DemoPlayer>,
    wake: Arc<tokio::sync::Notify>,
}

/// Sleep Timer pauses the simulated demo player directly.
pub struct DemoSleepTimerAdapter {
    player: Arc<DemoPlayer>,
    wake: Arc<tokio::sync::Notify>,
}

impl DemoSleepTimerAdapter {
    pub fn new(player: Arc<DemoPlayer>, wake: Arc<tokio::sync::Notify>) -> Self {
        Self { player, wake }
    }
}

impl SleepTimerPlayer for DemoSleepTimerAdapter {
    fn snapshot(&self) -> SleepTimerFuture<'_, PlayerSnapshot> {
        Box::pin(async move { self.player.hub().snapshot().await })
    }

    fn subscribe(&self) -> tokio::sync::broadcast::Receiver<PlayerSnapshot> {
        self.player.hub().subscribe()
    }

    fn pause(&self) -> SleepTimerFuture<'_, Result<(), PlayerError>> {
        Box::pin(async move {
            let _ = self.player.pause(None).await?;
            self.wake.notify_one();
            Ok(())
        })
    }
}

impl DemoPartyAdapter {
    pub fn new(player: Arc<DemoPlayer>, wake: Arc<tokio::sync::Notify>) -> Self {
        Self { player, wake }
    }
}

impl PartyPlayerAdapter for DemoPartyAdapter {
    fn lyrics(&self, track: PlayerTrack) -> BoxFuture<'_, Result<TrackLyrics, PlayerError>> {
        Box::pin(async move { Ok(build_demo_lyrics(&track.uri, track.duration_ms)) })
    }

    fn add_to_queue(
        &self,
        track_uri: String,
        device_id: Option<String>,
    ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>> {
        Box::pin(async move {
            let (uri, _dev, snap) = self
                .player
                .add_to_queue(&track_uri, device_id.as_deref())
                .await?;
            self.wake.notify_one();
            Ok((uri, snap))
        })
    }

    fn search_tracks(
        &self,
        query: String,
        limit: usize,
    ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>> {
        Box::pin(async move { Ok(self.player.search_catalog(&query, limit)) })
    }

    fn lookup_track(
        &self,
        track_uri: String,
    ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>> {
        Box::pin(async move { Ok(self.player.lookup_catalog_track(&track_uri)) })
    }

    fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
        Box::pin(async move { self.player.hub().snapshot().await })
    }

    fn queue_all(&self, uri: String) -> BoxFuture<'_, Result<(Vec<String>, usize), PlayerError>> {
        Box::pin(async move {
            let (uris, total, _) = self.player.queue_all_uris(uri.trim()).await?;
            self.wake.notify_one();
            Ok((uris, total))
        })
    }

    fn command(&self, command: PlayerCommand) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async move {
            let player = &self.player;
            match command {
                PlayerCommand::Play(track_uri) => {
                    let request = PlayRequest {
                        track_uri: Some(track_uri),
                        ..Default::default()
                    };
                    player.play(request).await.map(drop)?;
                }
                PlayerCommand::PlayNow(track_uri) => {
                    player.play_now(&track_uri).await?;
                }
                PlayerCommand::PlayContext {
                    context_uri,
                    skip_to_uri,
                    skip_to_index,
                    position_ms,
                } => {
                    let request = PlayRequest {
                        context_uri: Some(context_uri),
                        skip_to_uri,
                        skip_to_index,
                        position_ms,
                        ..Default::default()
                    };
                    player.play(request).await.map(drop)?;
                }
                PlayerCommand::PlayQueueItem(target) => {
                    let request = PlayRequest {
                        queue_item: Some(target),
                        ..Default::default()
                    };
                    player.play(request).await.map(drop)?;
                }
                PlayerCommand::Pause => player.pause(None).await.map(drop)?,
                PlayerCommand::Resume => player.resume(None).await.map(drop)?,
                PlayerCommand::Next => player.next(None).await.map(drop)?,
                PlayerCommand::Previous => player.previous(None).await.map(drop)?,
                PlayerCommand::Seek(position_ms) => {
                    player.seek(position_ms, None).await.map(drop)?;
                }
                PlayerCommand::StopRepeatingTrack => {
                    player.set_repeat(RepeatMode::Off, None).await.map(drop)?;
                }
                PlayerCommand::Shuffle { enabled, smart } => {
                    let mode = ShuffleMode::new(enabled, smart);
                    player.set_shuffle(mode, None).await.map(drop)?;
                }
                PlayerCommand::Repeat(mode) => {
                    player.set_repeat(mode, None).await.map(drop)?;
                }
                PlayerCommand::RemoveFromQueue {
                    queue_id,
                    track_uri,
                } => {
                    player
                        .remove_from_queue_matching(&queue_id, &track_uri)
                        .await;
                }
                PlayerCommand::MoveQueueItem(mv) => {
                    let req = MoveInQueueBody {
                        queue_id: mv.queue_id,
                        track_uri: Some(mv.track_uri),
                        from_index: Some(mv.from_index),
                        before_queue_id: mv.before_queue_id,
                        before_track_uri: mv.before_track_uri,
                        to_index: Some(mv.to_index),
                    };
                    player.move_in_queue(&req).await?;
                }
                PlayerCommand::MoveInQueue {
                    queue_id,
                    track_uri,
                    before,
                } => {
                    let (before_queue_id, before_track_uri) = match before {
                        Some((id, uri)) => (Some(id), Some(uri)),
                        None => (None, None),
                    };
                    let req = MoveInQueueBody {
                        queue_id: Some(queue_id),
                        track_uri: Some(track_uri),
                        from_index: None,
                        before_queue_id,
                        before_track_uri,
                        to_index: None,
                    };
                    player.move_in_queue(&req).await?;
                }
                PlayerCommand::ClearQueue => {
                    player.clear_queue().await;
                }
            }
            self.wake.notify_one();
            Ok(())
        })
    }
}

/// Shared handles for the demo-only middleware.
#[derive(Clone)]
pub struct InterceptState {
    pub live: Arc<LiveHub>,
    pub player: Arc<DemoPlayer>,
    pub listen_along: Arc<ListenAlongManager>,
    pub wake: Arc<tokio::sync::Notify>,
}

#[derive(Debug, Default, Deserialize)]
struct DeviceBody {
    #[serde(default)]
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SeekBody {
    position_ms: i64,
    #[serde(default)]
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct VolumeBody {
    volume_percent: u16,
    #[serde(default)]
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ShuffleBody {
    enabled: bool,
    #[serde(default)]
    smart: bool,
    #[serde(default)]
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RepeatBody {
    mode: RepeatMode,
    #[serde(default)]
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct QueueBody {
    track_uri: String,
    #[serde(default)]
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct QueueAllBody {
    uri: String,
}

#[derive(Debug, Deserialize)]
struct RemoveFromQueueBody {
    queue_id: String,
}

#[derive(Debug, Deserialize)]
struct MoveInQueueBody {
    #[serde(default)]
    queue_id: Option<String>,
    #[serde(default)]
    track_uri: Option<String>,
    #[serde(default)]
    from_index: Option<usize>,
    #[serde(default)]
    before_queue_id: Option<String>,
    #[serde(default)]
    before_track_uri: Option<String>,
    #[serde(default)]
    to_index: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct OrderBody {
    context_uri: String,
    songs: Option<Vec<String>>,
    #[serde(default)]
    keeps_shuffle: bool,
}

#[derive(Debug, Deserialize)]
struct TransferBody {
    device_id: String,
    #[serde(default)]
    play: Option<bool>,
}

const PLAYER_COMMANDS: &[&str] = &[
    "play", "pause", "resume", "toggle", "next", "previous", "seek", "volume", "shuffle", "repeat",
    "queue", "queue/all", "queue/clear", "queue/move", "queue/remove", "transfer", "order",
];

fn bad_body(err: impl std::fmt::Display) -> Response {
    player_error_response(PlayerError::invalid_input(format!(
        "Invalid request body: {err}"
    )))
    .into_response()
}

fn parse_body<T: for<'de> Deserialize<'de>>(bytes: &[u8]) -> Result<T, String> {
    let raw: &[u8] = if bytes.iter().all(u8::is_ascii_whitespace) {
        b"{}"
    } else {
        bytes
    };
    serde_json::from_slice(raw).map_err(|e| e.to_string())
}

fn command_response(
    device_id: String,
    player: PlayerSnapshot,
    extra: &[(&str, Value)],
) -> Response {
    let mut map = Map::new();
    map.insert("ok".into(), Value::Bool(true));
    map.insert("device_id".into(), Value::String(device_id));
    map.insert(
        "player".into(),
        serde_json::to_value(player).unwrap_or(Value::Null),
    );
    for (k, v) in extra {
        map.insert((*k).to_string(), v.clone());
    }
    Json(Value::Object(map)).into_response()
}

async fn run_player_command(state: &InterceptState, cmd: &str, body: &[u8]) -> Response {
    let player = &state.player;
    let result: Result<Response, PlayerError> = async {
        Ok(match cmd {
            "play" => {
                let req: PlayRequest = match parse_body(body) {
                    Ok(r) => r,
                    Err(e) => return Ok(bad_body(e)),
                };
                let (d, s) = player.play(req).await?;
                command_response(d, s, &[])
            }
            "order" => {
                let b: OrderBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                player.play_in_order(&b.context_uri, b.songs.as_deref(), b.keeps_shuffle).await;
                Json(serde_json::json!({ "ok": true })).into_response()
            }
            "pause" | "resume" | "toggle" | "next" | "previous" => {
                let b: DeviceBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let dev = b.device_id.as_deref();
                match cmd {
                    "pause" => {
                        let (d, s) = player.pause(dev).await?;
                        command_response(d, s, &[("action", json!("paused"))])
                    }
                    "resume" => {
                        let (d, s) = player.resume(dev).await?;
                        command_response(d, s, &[("action", json!("resumed"))])
                    }
                    "toggle" => {
                        let (a, d, s) = player.toggle(dev).await?;
                        command_response(d, s, &[("action", json!(a))])
                    }
                    "next" => {
                        let (d, s) = player.next(dev).await?;
                        command_response(d, s, &[])
                    }
                    _ => {
                        let (d, s) = player.previous(dev).await?;
                        command_response(d, s, &[])
                    }
                }
            }
            "seek" => {
                let b: SeekBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let (pos, d, s) = player.seek(b.position_ms, b.device_id.as_deref()).await?;
                command_response(d, s, &[("position_ms", json!(pos))])
            }
            "volume" => {
                let b: VolumeBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let (v, d, s) = player
                    .set_volume(b.volume_percent, b.device_id.as_deref())
                    .await?;
                command_response(d, s, &[("volume_percent", json!(v))])
            }
            "shuffle" => {
                let b: ShuffleBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let mode = ShuffleMode::new(b.enabled, b.smart);
                let (mode, d, s) = player.set_shuffle(mode, b.device_id.as_deref()).await?;
                command_response(d, s, &[("enabled", json!(mode.is_on()))])
            }
            "repeat" => {
                let b: RepeatBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let (m, d, s) = player.set_repeat(b.mode, b.device_id.as_deref()).await?;
                command_response(d, s, &[("mode", json!(m))])
            }
            "queue" => {
                let b: QueueBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let (uri, d, s) = player
                    .add_to_queue(&b.track_uri, b.device_id.as_deref())
                    .await?;
                command_response(d, s, &[("track_uri", json!(uri))])
            }
            "queue/all" => {
                let b: QueueAllBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let (added, total, s) = player.queue_all(&b.uri).await?;
                let songs = [("added", json!(added)), ("total", json!(total))];
                command_response(s.active_device_id.clone().unwrap_or_default(), s, &songs)
            }
            "queue/move" => {
                let b: MoveInQueueBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let s = player.move_in_queue(&b).await?;
                command_response(s.active_device_id.clone().unwrap_or_default(), s, &[])
            }
            "queue/remove" => {
                let b: RemoveFromQueueBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let s = player.remove_from_queue(&b.queue_id).await;
                command_response(s.active_device_id.clone().unwrap_or_default(), s, &[])
            }
            "queue/clear" => {
                let s = player.clear_queue().await;
                command_response(s.active_device_id.clone().unwrap_or_default(), s, &[])
            }
            _ => {
                let b: TransferBody = match parse_body(body) {
                    Ok(b) => b,
                    Err(e) => return Ok(bad_body(e)),
                };
                let (d, s) = player.transfer(&b.device_id, b.play).await?;
                command_response(d, s, &[])
            }
        })
    }
    .await;

    match result {
        Ok(resp) => {
            if resp.status().is_success() {
                let now_ms = Utc::now().timestamp_millis();
                let obs = player.observation(now_ms).await;
                state.listen_along.on_player_update(obs, now_ms).await;
                state.wake.notify_one();
            }
            resp
        }
        Err(err) => player_error_response(err).into_response(),
    }
}

/// Spreads the time a line is sung over its words, longer words taking longer.
fn demo_syllables(text: &str, start_ms: i64, sung_ms: i64) -> Vec<LyricSyllable> {
    let mut letters = 0;
    let mut from = start_ms;
    text.split_inclusive(' ')
        .map(|word| {
            letters += word.len();
            let until = start_ms + sung_ms * letters as i64 / text.len() as i64;
            LyricSyllable {
                start_time_ms: std::mem::replace(&mut from, until),
                end_time_ms: Some(until),
                text: word.to_string(),
            }
        })
        .collect()
}

/// Generates deterministic synced demo lyrics timed across the track duration. About every second
/// song is timed word by word, so that the demo shows both kinds.
pub(super) fn build_demo_lyrics(track_uri: &str, duration_ms: i64) -> TrackLyrics {
    if !track_uri.starts_with("spotify:track:") {
        return TrackLyrics::empty(track_uri);
    }

    const DEMO_LINES: &[&str] = &[
        "Late night glow across the window pane",
        "City lights hum softly in the rain",
        "Static fades into a quiet groove",
        "Every shadow finding room to move",
        "Hold the rhythm while the midnight turns",
        "Tracing melodies the skyline learns",
        "Every note hangs silver in the air",
        "Turning silence into something rare",
        "",
        "Stay a little longer in the sound",
        "Spinning slow until the morning's found",
        "Tape reels whisper through the stereo",
        "Pulling every color into glow",
        "Hold the rhythm while the midnight turns",
        "Tracing melodies the skyline learns",
        "Fade out softly as the skyline clears",
    ];

    let total = duration_ms.max(60_000);
    // The intro and the empty line are long enough to show a countdown, in short songs too.
    let start_ms = ((total as f64 * 0.06) as i64).max(6_000);
    let end_ms = (total as f64 * 0.90) as i64;
    let span = end_ms - start_ms;
    // Long songs sing it all again, with another break before that, so that no line drags on.
    let break_ms = 8_000;
    let rounds = (span / 80_000).max(1);
    let sung_lines = (DEMO_LINES.len() as i64 - 1) * rounds;
    let step = (span - break_ms * (rounds * 2 - 1)) / sung_lines;
    let sung_ms = step - (step / 6).min(1_500);
    // This half includes the song the demo opens with.
    let word_by_word = fnv1a(track_uri) & 1 == 1;

    let mut next_ms = start_ms;
    let texts = vec![DEMO_LINES; rounds as usize].join(&"");
    let lines = texts
        .iter()
        .map(|text| {
            let line_ms = next_ms;
            next_ms += if text.is_empty() { break_ms } else { step };
            let mut line = LyricLine::new(Some(line_ms), *text);
            if word_by_word && !text.is_empty() {
                line.end_time_ms = Some(line_ms + sung_ms);
                line.syllables = demo_syllables(text, line_ms, sung_ms);
            }
            line
        })
        .collect();

    TrackLyrics {
        track_uri: track_uri.to_string(),
        sync_type: LyricsSyncType::Synced,
        lines,
        source: Some(LyricsSource::Demo),
        provider: Some("Demo lyrics".to_string()),
        language: Some("en".to_string()),
        is_rtl: false,
        cached: false,
    }
}

fn bpm_of(track_uri: &str, kind: MoodKind) -> u32 {
    let slowest = match kind {
        MoodKind::Dance => 122,
        MoodKind::Hard => 112,
        MoodKind::Warm => 98,
        MoodKind::Rap => 84,
        MoodKind::Soft => 68,
    };
    slowest + (fnv1a(track_uri) % 9) as u32
}

fn kind_of(cat: &Catalog, track: usize) -> MoodKind {
    let genres = &cat.artists[cat.tracks[track].artist].genres;
    MoodKind::from_words(genres.iter().map(|genre| (genre.as_str(), 1.0)))
}

/// How fast a demo song is, the same as the lights take it.
pub(super) fn demo_bpm(cat: &Catalog, track: usize) -> u32 {
    bpm_of(&cat.tracks[track].uri, kind_of(cat, track))
}

/// Makes up what happens in a demo song: drums, chords and a tune that suit its kind, and a drop
/// about every minute after a quiet stretch.
pub(super) fn build_demo_mood(track_uri: &str, duration_ms: i64, kind: MoodKind) -> TrackMood {
    const FIRST_DROP_BARS: u32 = 8;
    const QUIET_BARS: u32 = 4;
    const LOUD_BARS: u32 = 12;
    const ROUND_BARS: u32 = 28;
    /// Any five of these sound fine together.
    const SCALE: [u8; 5] = [0, 2, 4, 7, 9];
    const CHORDS: [u8; 4] = [0, 1, 2, 1];

    #[derive(PartialEq)]
    enum Part {
        Loud,
        Between,
        Quiet,
    }

    let total = duration_ms.clamp(60_000, 3_600_000) as u32;
    let seed = fnv1a(track_uri);
    let bpm = bpm_of(track_uri, kind);
    let half_at = |half: u32| half * 30_000 / bpm;
    let bar_at = |bar: u32| half_at(bar * 8);
    // Counted from the drop, or from where the first one would have been a round earlier.
    let part_of = |bar: u32| match (bar + ROUND_BARS - FIRST_DROP_BARS) % ROUND_BARS {
        part if part < LOUD_BARS => Part::Loud,
        part if part >= ROUND_BARS - QUIET_BARS => Part::Quiet,
        _ => Part::Between,
    };

    let mut mood = TrackMood::unknown(track_uri);
    mood.kind = kind;
    let key = (seed % 12) as u8;
    for half in (0..).take_while(|&half| half_at(half) < total) {
        let (at, bar, place) = (half_at(half), half / 8, half % 8);
        let part = part_of(bar);
        if place % 2 == 0 {
            mood.beats_ms.push(at);
        }
        if place == 0 {
            mood.chords.push((at, CHORDS[(bar % 4) as usize]));
        }
        let kick = match kind {
            MoodKind::Dance => place % 2 == 0,
            MoodKind::Soft => place == 0,
            _ => matches!(place, 0 | 4 | 5),
        };
        if kick && part != Part::Quiet {
            mood.kicks.push((at, if part == Part::Loud { 90 } else { 65 }));
        }
        let snare = match kind {
            MoodKind::Soft => (part == Part::Loud && place == 6).then_some(45),
            _ => (part != Part::Quiet && place % 4 == 2).then_some(80),
        };
        // The last bar before the drop fills up.
        let is_fill = kind != MoodKind::Soft && part_of(bar + 1) == Part::Loud && part == Part::Quiet;
        if let Some(power) = snare.or(is_fill.then_some(40 + place as u8 * 7)) {
            mood.snares.push((at, power));
        }
        // The same tune again every two bars, and louder where nothing else plays.
        let step = fnv1a(&format!("{track_uri}{}", half % 16));
        if !step.is_multiple_of(3) {
            let name = (key + SCALE[(step / 3 % 5) as usize]) % 12;
            mood.notes
                .push((at, name, if part == Part::Loud { 45 } else { 75 }));
        }
    }
    mood.drops = (0..)
        .map(|round| FIRST_DROP_BARS + round * ROUND_BARS)
        .take_while(|&bar| bar_at(bar) + 20_000 < total)
        .map(|bar| SongDrop {
            at_ms: bar_at(bar),
            quiet_from_ms: bar_at(bar - QUIET_BARS),
            power: if kind == MoodKind::Soft { 60 } else { 90 },
        })
        .collect();
    let each_step = |loud: u8, between: u8, quiet: u8| -> Vec<u8> {
        (0..=total / ENERGY_STEP_MS)
            .map(|step| match part_of(step * ENERGY_STEP_MS / bar_at(1)) {
                Part::Loud => loud,
                Part::Between => between,
                Part::Quiet => quiet,
            })
            .collect()
    };
    mood.energy = each_step(98, 66, 30);
    if kind == MoodKind::Hard {
        mood.wall = each_step(90, 20, 0);
    }
    mood
}

fn requested_track_uri(address: &axum::http::Uri) -> Option<String> {
    url::form_urlencoded::parse(address.query()?.as_bytes())
        .find(|(key, _)| key == "track_uri")
        .map(|(_, uri)| uri.trim().to_string())
        .filter(|uri| !uri.is_empty())
}

/// Answers the handful of endpoints that would otherwise talk to Spotify. Everything else
/// falls through to the real API router untouched.
pub async fn intercept_spotify_calls(
    State(state): State<InterceptState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    if req.method() == Method::GET && req.uri().path() == "/api/player/mood" {
        let uri = requested_track_uri(req.uri()).unwrap_or_default();
        let cat = &state.player.cat;
        let mood = match cat.track_by_uri(&uri) {
            Some(track) => build_demo_mood(&uri, cat.tracks[track].duration_ms, kind_of(cat, track)),
            None => TrackMood::unknown(uri),
        };
        return Json(mood).into_response();
    }
    if req.method() == Method::GET && req.uri().path() == "/api/player/lyrics" {
        let requested_uri = requested_track_uri(req.uri());
        let snap = state.player.hub.snapshot().await;
        let uri = requested_uri
            .or_else(|| snap.track.as_ref().map(|t| t.uri.clone()))
            .unwrap_or_default();
        if uri.is_empty() {
            return Json(TrackLyrics::empty("")).into_response();
        }
        let duration_ms = snap
            .track
            .as_ref()
            .filter(|t| t.uri == uri && t.duration_ms > 0)
            .map(|t| t.duration_ms)
            .or_else(|| {
                state
                    .player
                    .cat
                    .tracks
                    .iter()
                    .find(|t| t.uri == uri)
                    .map(|t| t.duration_ms)
            })
            .unwrap_or(210_000);
        return Json(build_demo_lyrics(&uri, duration_ms)).into_response();
    }
    if req.method() != Method::POST {
        return next.run(req).await;
    }
    let path = req.uri().path().to_string();
    if let Some(cmd) = path.strip_prefix("/api/player/")
        && PLAYER_COMMANDS.contains(&cmd)
    {
        let cmd = cmd.to_string();
        let body = match to_bytes(req.into_body(), 64 * 1024).await {
            Ok(b) => b,
            Err(err) => return bad_body(err),
        };
        return run_player_command(&state, &cmd, &body).await;
    }
    if path == "/api/playlist/songs/arrange" {
        let (parts, body) = req.into_parts();
        let body = match to_bytes(body, 64 * 1024).await {
            Ok(body) => body,
            Err(err) => return bad_body(err),
        };
        let uri = parse_body::<Value>(&body).ok().and_then(|it| it["uri"].as_str().map(str::to_string));
        let answer = next.run(Request::from_parts(parts, Body::from(body))).await;
        // If it is on, it goes on in its new order.
        if let Some(uri) = uri.filter(|_| answer.status().is_success())
            && !state.player.hub.snapshot().await.shuffle
        {
            state.player.play_in_order(&uri, None, false).await;
        }
        return answer;
    }
    match path.as_str() {
        // No OAuth in demo mode: the made-up account is always signed in.
        "/api/auth/login" => {
            Json(json!({ "started": false, "in_progress": false })).into_response()
        }
        "/api/auth/logout" => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "Signing out is disabled in demo mode",
                "code": "demo_mode"
            })),
        )
            .into_response(),
        "/api/history/import" => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "History import is disabled in demo mode",
                "code": "demo_mode"
            })),
        )
            .into_response(),
        "/api/live/refresh" => Json(state.live.snapshot().await).into_response(),
        _ => next.run(req).await,
    }
}
