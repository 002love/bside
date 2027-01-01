use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use chrono::Utc;
use librespot_core::session::Session;
use tokio::sync::{Notify, RwLock, broadcast, watch};

use super::live::LiveFriendItem;
use super::play_order::{PlayOrder, Step};
use crate::jam::spotify::{ActiveSpotifyJam, LeftOver, SpotifyJam};
use crate::library::LibraryHub;
use crate::library::model::LIKED_SONGS_URI;
use crate::listen_along::{
    BoxFuture, ListenAlongError, ListenAlongErrorCode, ListenAlongPlayCommand,
    ListenAlongPlayerAdapter, LiveTargetObservation, OwnPlayerObservation,
};
use crate::party::{PartyPlayerAdapter, PlayerCommand};
use crate::sleep_timer::{SleepTimerFuture, SleepTimerPlayer};
use crate::soloist::protocol::{NoAnswer, SoloistPlaybackSnapshot};
use crate::soloist::{SoloistManager, SoloistPhase, SoloistStateSnapshot};
use crate::spotify::player::{Goal, MAX_QUEUED_AT_ONCE};
use crate::spotify::social_connect::SocialConnectEvent;
use crate::spotify::{
    DjNow,
    Crossfade, HandOver, LyricsCache, LyricsQuery, LyricsSyncType, PlayRequest, PlayerContext,
    PlayerError, PlayerErrorCode, PlayerQueueItem, PlayerSnapshot, PlayerTrack, QueueChange, QueueMove,
    QueuedSong, RepeatMode, SearchTrackItem, ShuffleMode, SmartShuffle, TrackLyrics, TrackSource,
    build_lrclib_client, fetch_track_lyrics, lookup_track_by_uri, player as spotify_player,
    search_tracks,
};

const VOLUME_WRITE_TIMEOUT: Duration = Duration::from_secs(5);

/// Copies names and covers between two views of the same song and its queue.
pub(super) fn carry_names(named: &PlayerSnapshot, into: &mut PlayerSnapshot) {
    into.track.clone_from(&named.track);
    if into.duration_ms == 0 {
        into.duration_ms = named.duration_ms;
    }
    if into.context.as_ref().map(|c| &c.uri) == named.context.as_ref().map(|c| &c.uri) {
        into.context.clone_from(&named.context);
    }
    for (row, named) in into.queue_next.iter_mut().zip(&named.queue_next) {
        if row.uri == named.uri
            && row.queue_id == named.queue_id
            && row.context_uid == named.context_uid
        {
            row.clone_from(named);
        }
    }
}

/// Captured before any library lookup, settling delay or network read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct QueueTarget {
    generation: u64,
    jam: Option<(String, bool)>,
    device: Option<String>,
}

pub struct PlayerHub {
    latest: RwLock<PlayerSnapshot>,
    jam: OnceLock<Arc<SpotifyJam>>,
    // Keep a slow Connect fallback in the same FIFO as local writes to that device.
    volume_writes: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub(crate) refresh_player: Notify,
    lyrics_cache: LyricsCache,
    lrclib_client: reqwest::Client,
    tx: broadcast::Sender<PlayerSnapshot>,
    /// Only what Spotify said, without what we assume after a command.
    confirmed: broadcast::Sender<PlayerSnapshot>,
    /// Native Spotify Jam (`social-connect/v2`) events forwarded from `OwnSession`.
    social_connect_tx: broadcast::Sender<SocialConnectEvent>,
    /// Incremented whenever the active Spotify `Session` is attached or cleared.
    session_changes: watch::Sender<u64>,
    session: RwLock<Option<Session>>,
    soloist: RwLock<Option<Arc<SoloistManager>>>,
    /// Whether bside itself can play music on this computer.
    has_own_player: AtomicBool,
    crossfade: Mutex<Crossfade>,
    crossfade_surprise: Notify,
    /// What Spotify said about Smart Shuffle, by playlist, and until when a no is good enough. A
    /// playlist can be too short for it today.
    smart_shuffles: Mutex<HashMap<String, (SmartShuffle, Instant)>>,
    /// Held while the queue is read and written, and tracks the latest flushed removal generation.
    queue_changed: tokio::sync::Mutex<QueueChanged>,
    queue_scope: Mutex<Option<QueueTarget>>,
    /// When a player was last told something.
    told_at: Mutex<Option<Instant>>,
    /// Songs that were just taken out of the queue. Spotify may show them for a moment longer.
    unwanted: Mutex<UnwantedQueue>,
    /// The manual queue was just cleared, until Spotify confirms it or somebody adds a song.
    clear_queue: Mutex<(u64, Option<ClearQueue>)>,
    /// The order somebody just dragged the queue into, until Spotify shows it too.
    queue_order: Mutex<(u64, Option<QueueOrder>)>,
    /// The order a playlist plays in while that is not the one it has.
    play_order: Mutex<Option<PlayOrder>>,
    /// The player needs other songs in its queue to keep to it.
    order_due: Notify,
    offline: bool,
}

#[derive(Default)]
struct QueueChanged {
    at: Option<Instant>,
    flushed_unwanted_rev: u64,
}

#[derive(Default)]
struct UnwantedQueue {
    revision: u64,
    songs: Vec<(QueuedSong, Instant)>,
}

#[derive(Clone, Copy)]
struct ClearQueue {
    version: u64,
    at: Instant,
    sent: bool,
}

#[derive(Clone)]
struct QueueOrder {
    plan: QueuePlan,
    version: u64,
    at: Instant,
    sent: bool,
}

#[derive(Clone)]
enum QueuePlan {
    Reorder(Vec<QueuedSong>),
    Move {
        playing_uri: Option<String>,
        playing_instance: String,
        queue_next: Vec<PlayerQueueItem>,
        queued: usize,
    },
}

/// How long a player takes to show what it was told. Read too early, it is as before.
const SETTLES_IN: Duration = Duration::from_millis(1_500);
/// It takes less than a second.
const DJ_LOADS_IN: Duration = Duration::from_millis(2_500);
/// Later than this, the button that goes back starts the song again.
const GOES_BACK_UNTIL_MS: i64 = 5_000;
/// After this a song with the same place in the queue is another one.
const UNWANTED_FOR: Duration = Duration::from_secs(15);
/// How long a Jam takes to start our player again.
const REJOINS_IN: Duration = Duration::from_secs(3);
/// So long we believe that there is no Smart Shuffle for a playlist.
const NO_SMART_SHUFFLE_FOR: Duration = Duration::from_secs(60 * 60);

impl PlayerHub {
    pub fn new(offline: bool) -> Self {
        let (tx, _rx) = broadcast::channel(32);
        let (confirmed, _rx) = broadcast::channel(32);
        let (social_connect_tx, _rx) = broadcast::channel(32);
        let (session_changes, _rx) = watch::channel(0u64);
        Self {
            latest: RwLock::new(PlayerSnapshot::default()),
            jam: OnceLock::new(),
            volume_writes: Mutex::default(),
            refresh_player: Notify::new(),
            lyrics_cache: LyricsCache::new(),
            lrclib_client: build_lrclib_client(),
            tx,
            confirmed,
            social_connect_tx,
            session_changes,
            session: RwLock::new(None),
            soloist: RwLock::new(None),
            has_own_player: AtomicBool::new(false),
            crossfade: Mutex::default(),
            crossfade_surprise: Notify::new(),
            smart_shuffles: Mutex::default(),
            queue_changed: tokio::sync::Mutex::default(),
            queue_scope: Mutex::default(),
            told_at: Mutex::default(),
            unwanted: Mutex::default(),
            clear_queue: Mutex::default(),
            queue_order: Mutex::default(),
            play_order: Mutex::default(),
            order_due: Notify::new(),
            offline,
        }
    }

    /// The dashboard and party guests use the same in-memory lyrics cache.
    pub(super) async fn lyrics(
        &self,
        mut query: LyricsQuery,
        refresh: bool,
    ) -> anyhow::Result<TrackLyrics> {
        // A song that has no name yet is called by its URI.
        query.track_name = query
            .track_name
            .filter(|name| !name.starts_with("spotify:"));
        let is_named = query.track_name.is_some() && query.artist_name.is_some();
        if self.is_offline() {
            return Ok(TrackLyrics::empty(query.track_uri));
        }
        if !refresh && let Some(hit) = self.lyrics_cache.get(&query.track_uri).await {
            return Ok(hit);
        }
        let session = self.active_session().await;
        let lyrics = fetch_track_lyrics(session.as_ref(), &self.lrclib_client, &query).await?;
        // Without a name only Spotify was asked. LRCLIB may still know better.
        if is_named || lyrics.sync_type == LyricsSyncType::Synced {
            self.lyrics_cache.put(lyrics.clone()).await;
        }
        Ok(lyrics)
    }

    pub fn is_offline(&self) -> bool {
        self.offline
    }

    pub(crate) fn attach_spotify_jam(&self, jam: Arc<SpotifyJam>) {
        let _ = self.jam.set(jam);
    }

    fn shared_jam(&self) -> Option<ActiveSpotifyJam> {
        self.jam
            .get()?
            .active()
            .filter(ActiveSpotifyJam::shared_speaker)
    }

    pub(crate) fn uses_shared_speaker(&self) -> bool {
        self.shared_jam().is_some()
    }

    /// A guest's library rearrangements should never reload the host's queue.
    pub(crate) fn follows_library(&self) -> bool {
        self.jam
            .get()
            .and_then(|jam| jam.active())
            .is_none_or(|jam| jam.session.is_session_owner)
    }

    pub(crate) fn can_control_playback(&self) -> bool {
        self.jam
            .get()
            .and_then(|jam| jam.active())
            .is_none_or(|jam| jam.can_control())
    }

    pub(crate) fn for_output(&self, snap: PlayerSnapshot) -> PlayerSnapshot {
        match self.jam.get() {
            Some(jam) => jam.player_view(snap),
            None => snap,
        }
    }

    pub async fn snapshot(&self) -> PlayerSnapshot {
        self.for_output(self.latest.read().await.clone())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PlayerSnapshot> {
        self.tx.subscribe()
    }

    /// The same without what we only assume, for those who measure.
    pub fn subscribe_confirmed(&self) -> broadcast::Receiver<PlayerSnapshot> {
        self.confirmed.subscribe()
    }

    /// Subscribes to native Spotify Jam (`social-connect/v2`) Dealer events forwarded
    /// from the account's [`crate::spotify::OwnSession`].
    pub fn subscribe_social_connect(&self) -> broadcast::Receiver<SocialConnectEvent> {
        self.social_connect_tx.subscribe()
    }

    /// Forwards a `social-connect/v2` Dealer event to subscribers (e.g., `JamManager`).
    pub fn publish_social_connect(&self, event: SocialConnectEvent) {
        let _ = self.social_connect_tx.send(event);
    }

    /// Notifies whenever the authenticated Spotify session becomes available or drops.
    pub fn subscribe_session(&self) -> watch::Receiver<u64> {
        self.session_changes.subscribe()
    }

    pub async fn attach_soloist(&self, soloist: Arc<SoloistManager>) {
        let session = self.active_session().await;
        soloist.set_session(session).await;
        let can_play = soloist.snapshot().await.supported;
        self.has_own_player.store(can_play, Ordering::Relaxed);
        *self.soloist.write().await = Some(soloist);
    }

    pub async fn apply_soloist_snapshot(&self, soloist: &SoloistStateSnapshot) {
        let now_ms = Utc::now().timestamp_millis();
        let updated = {
            let mut guard = self.latest.write().await;
            let device_changed = sync_soloist_device(&mut guard, soloist);
            // An idle player's volume can change without confirming the song on screen.
            if !playing_here(&guard, soloist) || !same_song(&guard, &soloist.playback) {
                let stale = is_left_over(&guard, soloist);
                if stale {
                    pause_shown(&mut guard, true, now_ms);
                }
                if device_changed || stale {
                    guard.updated_at_ms = now_ms;
                    if stale {
                        let _ = self.confirmed.send(guard.clone());
                    }
                    let _ = self.tx.send(guard.clone());
                }
                return;
            }
            if soloist.playback.position_timestamp_ms > 0 {
                let position_ms = soloist.playback.estimated_position_ms(now_ms);
                if guard.forgets_the_intro(position_ms, now_ms) {
                    // It may have stopped, and then the place it stopped at is the one now.
                    guard.position_ms = guard.estimated_position_ms(now_ms);
                    guard.position_timestamp_ms = now_ms;
                } else {
                    guard.position_ms = soloist.playback.position_ms;
                    guard.position_timestamp_ms = soloist.playback.position_timestamp_ms;
                }
                guard.playback_speed = soloist.playback.playback_speed;
            }
            sync_soloist_status(&mut guard, &soloist.playback);
            guard.shuffle = soloist.playback.shuffle;
            guard.smart_shuffle = guard.shuffle
                && soloist.playback.smart_shuffle.unwrap_or(guard.smart_shuffle);
            guard.repeat_mode = soloist.playback.repeat_mode;
            guard.audio_quality = soloist.playback.stream.clone();
            guard.updated_at_ms = now_ms;
            guard.clone()
        };
        let _ = self.confirmed.send(updated.clone());
        let _ = self.tx.send(updated);
    }

    pub async fn publish(&self, mut snapshot: PlayerSnapshot) {
        let soloist_snap = match self.soloist.read().await.clone() {
            Some(s) => Some(s.snapshot().await),
            None => None,
        };
        if let Some(s) = &soloist_snap {
            sync_soloist_device(&mut snapshot, s);
            if is_left_over(&snapshot, s) {
                pause_shown(&mut snapshot, true, Utc::now().timestamp_millis());
            }
        }
        if let Some(s) = soloist_snap
            && playing_here(&snapshot, &s)
            && same_song(&snapshot, &s.playback)
        {
            // Connect can still report the pre-sleep state after the local player has changed.
            sync_soloist_status(&mut snapshot, &s.playback);
            snapshot.audio_quality = s.playback.stream.clone();
            let now_ms = Utc::now().timestamp_millis();
            if s.playback.position_timestamp_ms > 0
                && now_ms.saturating_sub(s.playback.position_timestamp_ms) < 5_000
                && s.playback.position_timestamp_ms >= snapshot.position_timestamp_ms
                && !snapshot.forgets_the_intro(s.playback.estimated_position_ms(now_ms), now_ms)
            {
                snapshot.position_ms = s.playback.position_ms;
                snapshot.position_timestamp_ms = s.playback.position_timestamp_ms;
                snapshot.playback_speed = s.playback.playback_speed;
            }
        }
        {
            let mut guard = self.latest.write().await;
            if let Some(jam) = self.jam.get() {
                jam.observe(&snapshot);
            }
            self.select_queue(&snapshot);
            if self.shared_jam().is_none() && !self.reconcile_clear_queue(&mut snapshot) {
                self.reconcile_queue_order(&mut snapshot);
                let unwanted = self.unwanted_songs();
                if !unwanted.is_empty() {
                    leave_out(&mut snapshot, &unwanted);
                }
            }
            self.add_smart_shuffle(&mut snapshot);
            if self.with_crossfade(|crossfade| crossfade.observe(&mut snapshot)) {
                self.crossfade_surprise.notify_one();
            }
            *guard = snapshot.clone();
            let _ = self.confirmed.send(snapshot.clone());
            let _ = self.tx.send(snapshot);
        }
    }

    /// Metadata may arrive after an optimistic command or a local volume event.
    /// Never replay the old transport, devices or queue order along with it.
    pub(crate) async fn publish_metadata(&self, enriched: PlayerSnapshot) {
        let mut current = self.latest.write().await;
        if current.active_device_id != enriched.active_device_id
            || current.track_instance != enriched.track_instance
            || current.track.as_ref().map(|t| &t.uri) != enriched.track.as_ref().map(|t| &t.uri)
        {
            return;
        }
        carry_names(&enriched, &mut current);
        let _ = self.tx.send(current.clone());
    }

    fn with_crossfade<T>(&self, work: impl FnOnce(&mut Crossfade) -> T) -> T {
        work(&mut self.crossfade.lock().unwrap_or_else(PoisonError::into_inner))
    }

    fn changes_song_by_hand(&self) {
        let now_ms = Utc::now().timestamp_millis();
        self.with_crossfade(|crossfade| crossfade.changed_by_hand(now_ms));
    }

    /// What the account's Crossfade setting says, 0 if it is off.
    pub async fn set_crossfade_setting(&self, crossfade_ms: Option<i64>) {
        let shown = {
            let mut latest = self.latest.write().await;
            let before = latest.plays_until_ms;
            self.with_crossfade(|crossfade| {
                crossfade.set_setting(crossfade_ms);
                crossfade.predict(&mut latest);
            });
            (latest.plays_until_ms != before).then(|| latest.clone())
        };
        if let Some(snapshot) = shown {
            let _ = self.tx.send(snapshot);
        }
    }

    fn lock_smart_shuffles(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<String, (SmartShuffle, Instant)>> {
        self.smart_shuffles.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Adds whether there is a Smart Shuffle for what plays, as far as we know.
    fn add_smart_shuffle(&self, snapshot: &mut PlayerSnapshot) {
        let known = self.lock_smart_shuffles();
        let answer = |uri: &str| known.get(uri).map(|(answer, _)| answer);
        let liked_songs = answer(LIKED_SONGS_URI);
        let Some(context) = &mut snapshot.context else {
            return;
        };
        if liked_songs.is_some_and(|it| it.plays_as.as_deref() == Some(&context.uri)) {
            *context = PlayerContext::liked_songs();
        }
        let is_offered = answer(&context.uri).is_some_and(|it| it.is_offered);
        let restrictions = &mut snapshot.restrictions;
        restrictions.can_smart_shuffle |= is_offered && restrictions.can_toggle_shuffle;
    }

    /// What to ask Spotify about: whether there is a Smart Shuffle for it. A playlist can also be
    /// the address under which Liked Songs are played while it is on.
    pub async fn unknown_smart_shuffles(&self) -> Vec<String> {
        let playing = self.latest.read().await.context.as_ref().map(|it| it.uri.clone());
        let mut asked = match playing {
            Some(uri) if uri == LIKED_SONGS_URI => vec![uri],
            Some(uri) if uri.starts_with("spotify:playlist:") => {
                vec![uri, LIKED_SONGS_URI.to_string()]
            }
            _ => Vec::new(),
        };
        let known = self.lock_smart_shuffles();
        asked.retain(|uri| {
            let last = known.get(uri);
            last.is_none_or(|(answer, until)| !answer.is_offered && Instant::now() >= *until)
        });
        asked
    }

    pub async fn learn_smart_shuffle(&self, context_uri: String, answer: SmartShuffle) {
        let until = Instant::now() + NO_SMART_SHUFFLE_FOR;
        self.lock_smart_shuffles().insert(context_uri, (answer, until));
        let shown = {
            let mut latest = self.latest.write().await;
            let before = (latest.context.clone(), latest.restrictions);
            self.add_smart_shuffle(&mut latest);
            (before != (latest.context.clone(), latest.restrictions)).then(|| latest.clone())
        };
        if let Some(snapshot) = shown {
            let _ = self.tx.send(snapshot);
        }
    }

    /// Waits until a song ends at another place than expected.
    pub async fn crossfade_surprise(&self) {
        self.crossfade_surprise.notified().await;
    }

    // Rollbacks, just like commands, belong to the output where they started.
    async fn update_queue(
        &self,
        target: &QueueTarget,
        change: impl FnOnce(&mut PlayerSnapshot, i64),
    ) {
        let mut current = self.latest.write().await;
        if !self.matches_target(target, current.active_device_id.as_deref()) {
            return;
        }
        let now = Utc::now().timestamp_millis();
        change(&mut current, now);
        current.updated_at_ms = now;
        let _ = self.tx.send(current.clone());
    }

    /// The command's HTTP response can arrive after Spotify has already
    /// reported another track, output or volume. Keep that newer report.
    async fn update_after(
        &self,
        confirmed: broadcast::Receiver<PlayerSnapshot>,
        mutator: impl FnOnce(&mut PlayerSnapshot, i64),
    ) -> PlayerSnapshot {
        let mut guard = self.latest.write().await;
        if !confirmed.is_empty() {
            self.refresh_player.notify_one();
            return self.for_output(guard.clone());
        }
        let now_ms = Utc::now().timestamp_millis();
        mutator(&mut guard, now_ms);
        guard.updated_at_ms = now_ms;
        let next = guard.clone();
        let _ = self.tx.send(next.clone());
        self.for_output(next)
    }

    pub async fn set_session(&self, session: Option<Session>) {
        let cleared = session.is_none();
        {
            let mut guard = self.session.write().await;
            *guard = session.clone();
        }
        if let Some(soloist) = self.soloist.read().await.clone() {
            soloist.set_session(session).await;
        }
        if cleared {
            self.with_crossfade(|crossfade| *crossfade = Crossfade::default());
            self.lock_smart_shuffles().clear();
            {
                let mut unwanted = self.lock_unwanted();
                unwanted.songs.clear();
            }
            self.lock_clear_queue().1 = None;
            self.lock_queue_order().1 = None;
            self.publish(PlayerSnapshot::default()).await;
        }
        self.session_changes.send_modify(|count| *count += 1);
    }

    /// Unlike a lost connection, this takes the built-in player out of the account.
    pub async fn sign_out(&self) {
        self.set_session(None).await;
        if let Some(soloist) = self.soloist.read().await.clone() {
            soloist.sign_out().await;
        }
    }

    pub async fn active_session(&self) -> Option<Session> {
        if self.offline {
            return None;
        }
        let guard = self.session.read().await;
        guard
            .as_ref()
            .filter(|session| !session.is_invalid())
            .cloned()
    }

    /// Returns `true` when an authenticated, valid Spotify `Session` is currently available.
    pub async fn has_spotify_session(&self) -> bool {
        self.active_session().await.is_some()
    }

    /// Best-known Connect device ID for this bside (active device, or Soloist device if ready).
    pub async fn local_device_id(&self) -> Option<String> {
        let snap = self.snapshot().await;
        if let Some(active) = snap
            .active_device_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(active.to_string());
        }
        if let Some(soloist) = self.soloist.read().await.clone() {
            if let Some(dev_id) = soloist.client().device_id() {
                return Some(dev_id);
            }
            let s_snap = soloist.snapshot().await;
            if let Some(dev_id) = s_snap.device_id.filter(|s| !s.trim().is_empty()) {
                return Some(dev_id);
            }
        }
        None
    }

    /// Ensures there is an active Spotify Connect device ID for starting or joining a native
    /// Spotify Jam.
    ///
    /// 1. Uses `PlayerSnapshot.active_device_id` when already active.
    /// 2. Otherwise, if Soloist is ready and logged in, auto-activates Soloist and waits briefly
    ///    for Spotify Connect to mark it active.
    /// 3. Otherwise, if another online Connect device is visible, transfers to it (without forcing
    ///    playback) and returns its ID.
    /// 4. Otherwise returns a clear `NoActiveDevice` error.
    pub async fn ensure_active_device_id(
        &self,
        fallback_soloist: Option<&Arc<SoloistManager>>,
    ) -> Result<String, PlayerError> {
        let _ = self.resolve_session_only().await?;
        let snap = self.snapshot().await;
        if let Some(active) = snap
            .active_device_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(active.to_string());
        }

        let soloist = match self.soloist.read().await.clone() {
            Some(s) => Some(s),
            None => fallback_soloist.cloned(),
        };
        if let Some(soloist) = soloist {
            let s_snap = soloist.snapshot().await;
            if !s_snap.demo
                && s_snap.phase == SoloistPhase::Ready
                && s_snap.playback.logged_in
            {
                let device_id = soloist.client().device_id().or(s_snap.device_id.clone());
                if s_snap.playback.is_active
                    && let Some(dev_id) = device_id
                {
                    return Ok(dev_id);
                }
                match soloist.activate().await {
                    Ok(activated) => {
                        let dev_id = soloist.client().device_id().or(activated.device_id);
                        if let Some(dev_id) = dev_id {
                            if !activated.playback.is_active {
                                let mut rx = soloist.subscribe();
                                let _ = tokio::time::timeout(Duration::from_secs(2), async {
                                    let _ = rx
                                        .wait_for(|s| s.playback.is_active || !s.playback.logged_in)
                                        .await;
                                })
                                .await;
                            }
                            return Ok(dev_id);
                        }
                    }
                    Err(err) => {
                        log::warn!("Could not auto-activate Soloist for Spotify Jam: {err:#}");
                    }
                }
            }
        }

        if let Some(device) = snap
            .devices
            .iter()
            .find(|d| !d.is_offline && !d.is_restricted)
        {
            self.transfer(&device.id, Some(false)).await?;
            return Ok(device.id.clone());
        }

        Err(PlayerError::no_active_device(self.jam_no_device_text()))
    }

    fn jam_no_device_text(&self) -> &'static str {
        if self.has_own_player.load(Ordering::Relaxed) {
            "No active Spotify device. Open Spotify on one of your devices, or turn on bside's built-in player in Settings."
        } else {
            "No active Spotify device. Open Spotify on one of your devices to start or join a Spotify Jam."
        }
    }

    async fn resolve_session_only(&self) -> Result<Session, PlayerError> {
        if self.offline {
            return Err(PlayerError::offline(
                "Playback control is unavailable in offline archive mode",
            ));
        }
        let guard = self.session.read().await;
        match guard.as_ref() {
            Some(session) if !session.is_invalid() => Ok(session.clone()),
            _ => Err(PlayerError::unauthenticated(
                "Connect your Spotify account to control playback",
            )),
        }
    }

    fn check_control(&self) -> Result<(), PlayerError> {
        if self.can_control_playback() {
            return Ok(());
        }
        Err(PlayerError::new(
            PlayerErrorCode::Refused,
            "Only the host can control playback in this Jam.",
        ))
    }

    async fn resolve_session_and_device(
        &self,
        requested_device_id: Option<&str>,
    ) -> Result<(Session, String), PlayerError> {
        self.check_control()?;
        self.resolve_output(requested_device_id).await
    }

    /// Pausing one's own player and going on needs nobody's permission. The speaker of
    /// a host does.
    async fn resolve_own_player(
        &self,
        requested_device_id: Option<&str>,
    ) -> Result<(Session, String), PlayerError> {
        if self.uses_shared_speaker() {
            self.resolve_session_and_device(requested_device_id).await
        } else {
            self.resolve_output(requested_device_id).await
        }
    }

    // Queue additions and volume use separate permissions from transport controls.
    async fn resolve_output(
        &self,
        requested_device_id: Option<&str>,
    ) -> Result<(Session, String), PlayerError> {
        let session = self.resolve_session_only().await?;
        let snap = self.snapshot().await;
        if self.uses_shared_speaker() {
            let target = snap
                .active_device_id
                .filter(|id| {
                    requested_device_id.is_none_or(|req| req.trim().is_empty() || req.trim() == id)
                })
                .ok_or_else(|| PlayerError::no_active_device("Waiting for the Jam speaker."))?;
            return Ok((session, target));
        }
        if let Some(id) = requested_device_id.map(str::trim)
            && (self.former_speaker(id)
                || self
                    .latest
                    .read()
                    .await
                    .devices
                    .iter()
                    .any(|d| d.is_social_connect && d.id == id))
        {
            return Err(PlayerError::no_active_device(
                "The Jam speaker is no longer available.",
            ));
        }
        let soloist_dev = match self.soloist.read().await.clone() {
            Some(s) => s.client().device_id(),
            None => None,
        };
        let device_id = snap
            .resolve_target_device_id_preferring(requested_device_id, soloist_dev.as_deref())
            .or(soloist_dev)
            .ok_or_else(|| PlayerError::no_active_device(self.nothing_plays_text()))?;
        *self.told_at.lock().unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
        Ok((session, device_id))
    }

    fn nothing_plays_text(&self) -> &'static str {
        if self.has_own_player.load(Ordering::Relaxed) {
            "Spotify is not open anywhere. Open it on one of your devices, or turn on the player of bside in Settings."
        } else {
            "Spotify is not open anywhere. Open it on one of your devices."
        }
    }

    async fn local_soloist_for(&self, goal: impl Into<Goal>) -> Option<crate::soloist::protocol::LocalClient> {
        let goal = goal.into();
        if goal.jam.is_some() {
            return None;
        }
        let soloist = self.soloist.read().await.clone()?;
        let client = soloist.client();
        client.matches_target(&goal.device_id).then_some(client)
    }

    /// Where a command goes that is for everyone who listens. Only a pause is always our own.
    async fn goal(&self, device_id: &str) -> Goal {
        let player = self.snapshot().await;
        let jam = self.jam.get();
        Goal {
            device_id: device_id.to_string(),
            jam: jam.and_then(|jam| jam.room_of(device_id, &player)),
        }
    }

    /// Whoever skips for everyone wants to hear it, also after a pause.
    async fn back_from_a_break(&self, session: &Session, goal: &Goal) {
        let active = self.jam.get().and_then(|jam| jam.active());
        if goal.jam.is_some()
            && let Some(active) = active
            && active.is_on_a_break(&self.snapshot().await)
            && let Err(err) = self.resume_on(session, &goal.device_id).await
        {
            log::warn!("Could not go back to the Jam: {err}");
        }
    }

    /// Goes on with the others after a pause, as Spotify's own apps do it: the Jam is told, and
    /// brings our player to where everyone is. By itself it would go on where it stopped. `false`
    /// if it stays silent.
    async fn rejoins(&self, session: &Session, goal: &Goal) -> bool {
        let mut confirmed = self.subscribe_confirmed();
        if spotify_player::resume(session, goal).await.is_err() {
            return false;
        }
        let plays = async {
            loop {
                match confirmed.recv().await {
                    Ok(player) if player.is_playing && !player.is_paused => return true,
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => return false,
                }
            }
        };
        let plays = tokio::time::timeout(REJOINS_IN, plays).await.unwrap_or(false);
        if !plays {
            log::info!("The Spotify Jam did not start our player again, so it goes on by itself");
        }
        plays
    }

    async fn local_playback_for(&self, device_id: &str) -> Option<SoloistPlaybackSnapshot> {
        let soloist = self.soloist.read().await.clone()?;
        if !soloist.client().matches_target(device_id) {
            return None;
        }
        Some(soloist.snapshot().await.playback)
    }

    pub async fn play(&self, req: PlayRequest) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, device_id) = self
            .resolve_session_and_device(req.device_id.as_deref())
            .await?;
        let goal = self.goal(&device_id).await;
        let destination = self.queue_target().await;
        let check = || self.check_playback_target(&destination, &device_id);
        // Unlike `check`, this also lets music start on a device that was not active.
        let may_play = || self.check_jam(&destination);
        self.changes_song_by_hand();
        if let Some(target) = &req.queue_item {
            // A click can follow a drag before the device has applied its new queue.
            let changed = self.queue_changed.lock().await;
            if let Some(at) = changed.at {
                tokio::time::sleep(SETTLES_IN.saturating_sub(at.elapsed())).await;
            }
            check()?;
            spotify_player::skip_to_queue_item(&session, &goal, target, check).await?;
            self.back_from_a_break(&session, &goal).await;
            self.lock_play_order().iter_mut().for_each(PlayOrder::skips);
            self.lock_queue_order().1 = None;
            return Ok((device_id, self.snapshot().await));
        }
        let before = self.snapshot().await;
        let order = PlayOrder::of(&req, &before);
        let mut req = req;
        if let Some(order) = &order {
            req.skip_to_uri = Some(order.first().to_string());
            if before.shuffle
                && let Err(err) = self.set_shuffle(ShuffleMode::Off, Some(&device_id)).await
            {
                // The songs are shuffled then, but they play.
                log::warn!("Could not turn off shuffle to play in an order: {err}");
            }
        }
        match req.song_of_dj() {
            Some(song)
                if spotify_player::play_within_dj(&session, &goal, song, check).await? => {}
            // The DJ is off, and would begin with other songs.
            Some(song) => {
                let alone = PlayRequest {
                    track_uri: Some(song.to_string()),
                    context_uri: None,
                    skip_to_uri: None,
                    ..req.clone()
                };
                spotify_player::play_if(&session, &goal, &alone, may_play).await?;
            }
            None => spotify_player::play_if(&session, &goal, &req, may_play).await?,
        }
        self.back_from_a_break(&session, &goal).await;
        self.change_play_order(order);
        Ok((device_id, self.snapshot().await))
    }

    fn lock_play_order(&self) -> std::sync::MutexGuard<'_, Option<PlayOrder>> {
        self.play_order.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The order of what was just started, `None` if it plays as it is.
    fn change_play_order(&self, order: Option<PlayOrder>) {
        let mut current = self.lock_play_order();
        match order {
            Some(order) => *current = Some(order),
            None => current.iter_mut().for_each(PlayOrder::end),
        }
        // What the player says may have come in between.
        if current.is_some() {
            self.order_due.notify_one();
        }
    }

    fn keeps_order(&self) -> bool {
        self.lock_play_order().as_ref().is_some_and(|order| !order.is_over() && !order.is_adrift())
    }

    /// Whether this playlist is on, in an order that the player does not know.
    pub fn keeps_order_of(&self, playlist_uri: &str) -> bool {
        self.lock_play_order().as_ref().is_some_and(|order| order.is_of(playlist_uri))
    }

    /// Lets a playlist go on in another order if it is on. The song that plays stays. While the
    /// songs are shuffled there is no order, so that goes off unless `keeps_shuffle`.
    pub async fn play_in_order(
        &self,
        playlist_uri: &str,
        songs: Vec<String>,
        keeps_shuffle: bool,
    ) -> Result<(), PlayerError> {
        let latest = self.latest.read().await.clone();
        if !latest.context.as_ref().is_some_and(|context| context.uri == playlist_uri) {
            return Ok(());
        }
        if latest.shuffle && !keeps_shuffle {
            self.set_shuffle(ShuffleMode::Off, latest.active_device_id.as_deref()).await?;
        }
        self.go_on_in(playlist_uri, songs, false, &latest);
        Ok(())
    }

    /// Lets an order take in that its playlist was changed: by now it has the songs `there`, and
    /// `added` are the new ones. With `is_own` the playlist goes on as it is from now on.
    pub async fn follow_changes(
        &self,
        playlist_uri: &str,
        there: Vec<String>,
        added: &[String],
        is_own: bool,
    ) {
        let latest = self.latest.read().await.clone();
        let (songs, is_own) = match self.lock_play_order().as_ref() {
            Some(order) if order.is_of(playlist_uri) && (is_own || order.is_own()) => (there, true),
            Some(order) if order.is_of(playlist_uri) => (order.with_changes(there, added), false),
            _ => return,
        };
        self.go_on_in(playlist_uri, songs, is_own, &latest);
    }

    fn go_on_in(&self, playlist_uri: &str, songs: Vec<String>, is_own: bool, now: &PlayerSnapshot) {
        if !self.follows_library() {
            return;
        }
        let mut current = self.lock_play_order();
        let before = current.as_ref().filter(|order| order.is_of(playlist_uri));
        let order = PlayOrder::going_on(playlist_uri.to_string(), songs, is_own, now, before);
        match order {
            Some(order) => *current = Some(order),
            None => current.iter_mut().for_each(PlayOrder::end),
        }
        self.order_due.notify_one();
    }

    /// Shows the songs that follow in an order of our own, and sees to it that they do. For what
    /// Spotify said, before the songs get their names.
    pub fn observe_order(&self, snapshot: &mut PlayerSnapshot) {
        if !snapshot.connected {
            // Nobody knows what is on until Spotify says so.
            return;
        }
        if !self.follows_library() {
            // The queue is the host's now, and would be edited as if it were in our order.
            self.lock_play_order().iter_mut().for_each(PlayOrder::end);
            return;
        }
        let mut order = self.lock_play_order();
        match order.as_mut().map(|order| order.observe(snapshot)) {
            Some(Step::Due | Step::Lost) => self.order_due.notify_one(),
            Some(Step::Done) => *order = None,
            Some(Step::Fine) | None => {}
        }
        // A reordered context row can also carry Spotify's is_queued flag.
        if snapshot.source == TrackSource::Handed {
            snapshot.source = TrackSource::Context;
        }
    }

    /// Waits until the player needs other songs to keep to an order.
    pub async fn order_due(&self) {
        self.order_due.notified().await;
    }

    /// Puts the next songs of an order into the queue of the player, or takes them out after it. If
    /// the player went on with a wrong song, it gets the right one.
    pub async fn keep_order(&self) -> Result<(), PlayerError> {
        let Some(session) = self.active_session().await else {
            return Ok(());
        };
        let mut changed = self.queue_changed.lock().await;
        if let Some(at) = changed.at {
            tokio::time::sleep(SETTLES_IN.saturating_sub(at.elapsed())).await;
        }
        let (now, queue, next) = loop {
            let Some((mut now, queue)) = spotify_player::read_queue(&session).await? else {
                return Ok(());
            };
            if !self.follows_library()
                || now
                    .active_device_id
                    .as_deref()
                    .is_some_and(|id| self.former_speaker(id))
            {
                return Ok(());
            }
            // Right after somebody did something, the player may still say what was before.
            let settles_in = self.settles_in();
            let next = {
                let mut order = self.lock_play_order();
                let Some(order) = order.as_mut() else {
                    return Ok(());
                };
                match order.observe(&mut now) {
                    Step::Due => {
                        order.tried();
                        Some(Ok(order.hand_over(&now)))
                    }
                    Step::Lost if !settles_in.is_zero() => None,
                    Step::Lost => Some(Err(order.find_back(&now))),
                    Step::Fine | Step::Done => return Ok(()),
                }
            };
            match next {
                Some(next) => break (now, queue, next),
                None => tokio::time::sleep(settles_in).await,
            }
        };
        match next {
            Ok(over) => {
                changed.at = Some(Instant::now());
                queue.hand_over(&session, &over).await
            }
            Err(right_song) => {
                let (Some(request), Some(device_id)) = (right_song, &now.active_device_id) else {
                    return Ok(());
                };
                log::info!("The player lost its place in an order, so it gets the right song");
                self.changes_song_by_hand();
                spotify_player::play(&session, device_id, &request).await
            }
        }
    }

    /// Songs from the queue are none to go back to, so the player is told what was before.
    async fn remember_the_way_back(&self, session: &Session) -> Result<(), PlayerError> {
        let position_ms = self.latest.read().await.estimated_position_ms(Utc::now().timestamp_millis());
        if self.lock_play_order().is_none() || position_ms > GOES_BACK_UNTIL_MS {
            return Ok(());
        }
        let is_forgotten = |_: &PlayerSnapshot, queue: &spotify_player::Queue, over: &HandOver| {
            let before = over.before.as_ref().map(|songs| songs.last().map(String::as_str));
            before.is_some_and(|before| before != queue.song_before())
        };
        self.hand_over_if(session, None, is_forgotten).await
    }

    /// Before a song is taken out of a playlist. If it is the last one from there that was on, the
    /// player goes by it, and would drop the song that is on now.
    pub async fn before_removal(&self, playlist_uri: &str, song_uri: &str) {
        let Some(session) = self.active_session().await.filter(|_| self.keeps_order_of(playlist_uri))
        else {
            return;
        };
        let is_needed = |now: &PlayerSnapshot, _: &spotify_player::Queue, _: &HandOver| {
            now.source != TrackSource::Context && now.came_from.as_deref() == Some(song_uri)
        };
        if let Err(err) = self.hand_over_if(&session, Some(song_uri), is_needed).await {
            log::info!("The player may drop the song that is on: {err}");
        }
    }

    /// Hands the next songs of an order over even if the player has them.
    async fn hand_over_if(
        &self,
        session: &Session,
        leaves: Option<&str>,
        is_needed: impl Fn(&PlayerSnapshot, &spotify_player::Queue, &HandOver) -> bool,
    ) -> Result<(), PlayerError> {
        let mut changed = self.queue_changed.lock().await;
        if !self.follows_library() {
            return Ok(());
        }
        let Some((said, queue)) = spotify_player::read_queue(session).await? else {
            return Ok(());
        };
        if !self.follows_library()
            || said
                .active_device_id
                .as_deref()
                .is_some_and(|id| self.former_speaker(id))
        {
            return Ok(());
        }
        let over = {
            let mut order = self.lock_play_order();
            let Some(order) = order.as_mut() else {
                return Ok(());
            };
            let mut now = said.clone();
            order.observe(&mut now);
            if order.is_adrift() {
                return Ok(());
            }
            HandOver { leaves: leaves.map(str::to_string), ..order.hand_over(&now) }
        };
        if !is_needed(&said, &queue, &over) {
            return Ok(());
        }
        changed.at = Some(Instant::now());
        queue.hand_over(session, &over).await
    }

    /// Starts the DJ with a request, and says how the DJ was right before it. `None` if this player
    /// can not do that.
    ///
    /// Only the player of bside is known to handle a prompt on playlist start. Others can
    /// silently ignore it, so keep the two-step path there. It often runs on another machine than
    /// this server: the desktop app brings it along and shows the server of the listener.
    pub(crate) async fn start_dj_with_request(&self, words: &str) -> Result<Option<DjNow>, PlayerError> {
        let (session, device_id) = self.resolve_session_and_device(None).await?;
        if !self.starts_dj_with_words(&device_id).await {
            return Ok(None);
        }
        let destination = self.queue_target().await;
        let may_play = || self.check_jam(&destination);
        let mut changes = self.subscribe();
        let last = self.snapshot().await;
        self.changes_song_by_hand();
        spotify_player::load_dj(&session, &device_id, may_play).await?;
        let before = tokio::time::timeout(DJ_LOADS_IN, loaded_dj(&mut changes, &last)).await;
        self.changes_song_by_hand();
        spotify_player::start_dj_with_request(&session, &device_id, words, may_play).await?;
        self.change_play_order(None);
        Ok(Some(before.ok().flatten().or(last.dj).unwrap_or_default()))
    }

    async fn starts_dj_with_words(&self, device_id: &str) -> bool {
        !self.uses_shared_speaker()
            // In a Jam it is the player of the host that plays the DJ.
            && self.goal(device_id).await.jam.is_none()
            && self.snapshot().await.devices.iter().any(|d| d.id == device_id && d.is_soloist)
    }

    /// Tells the DJ what to play, on the player where it is on.
    pub async fn tell_dj(&self, words: &str) -> Result<(), PlayerError> {
        let (session, device_id) = self.resolve_session_and_device(None).await?;
        self.changes_song_by_hand();
        spotify_player::tell_dj(&session, self.goal(&device_id).await, words).await
    }

    /// Tells the DJ to switch to a different vibe, on the player where it is on.
    pub async fn jump_dj(&self) -> Result<(), PlayerError> {
        let (session, device_id) = self.resolve_session_and_device(None).await?;
        self.changes_song_by_hand();
        spotify_player::jump_dj(&session, self.goal(&device_id).await).await
    }

    /// Makes the player follow after Mix was switched for a playlist. By itself, it only looks at
    /// that when the playlist is played the next time. Does nothing if something else is on.
    pub async fn follow_mix(&self, playlist_uri: &str, is_mixed: bool) -> Result<(), PlayerError> {
        let Some(session) = self.active_session().await else {
            return Ok(());
        };
        let Some(place) = self.place_in(&session, playlist_uri).await? else {
            return Ok(());
        };
        if !is_mixed {
            return spotify_player::stop_mixing(&session, &place.device_id).await;
        }
        if place.request(playlist_uri).is_none() {
            return Ok(());
        }
        if place.now.shuffle {
            // A mix is made for the songs as they follow each other in the playlist.
            self.set_shuffle(ShuffleMode::Off, Some(&place.device_id)).await?;
        }
        let Some(request) = place.request(playlist_uri) else {
            return Ok(());
        };
        if !self.follows_library() {
            return Ok(());
        }
        self.changes_song_by_hand();
        spotify_player::load_again(&session, &place.device_id, &request).await
    }

    /// After all songs of a playlist were moved: goes on in the new order, from where it is by now.
    /// A player only has a part of a long playlist at hand, so by itself it can miss the song that
    /// is on, and go on with another one. `false` if it cannot be loaded there.
    pub async fn load_new_order(&self, playlist_uri: &str) -> Result<bool, PlayerError> {
        let Some(session) = self.active_session().await else {
            return Ok(false);
        };
        let Some(place) = self.place_in(&session, playlist_uri).await? else {
            return Ok(false);
        };
        // The song that is on may not be in the playlist any more.
        let is_adrift = self.lock_play_order().as_ref().is_some_and(PlayOrder::is_adrift);
        if place.now.shuffle || is_adrift || !self.settles_in().is_zero() {
            return Ok(false);
        }
        let Some(request) = place.request(playlist_uri) else {
            return Ok(false);
        };
        self.changes_song_by_hand();
        spotify_player::load_again(&session, &place.device_id, &request).await?;
        // The player knows its way through the playlist now.
        if self.settles_in().is_zero() {
            self.change_play_order(None);
        }
        Ok(true)
    }

    /// How long the player may still say what was on before somebody last did something.
    fn settles_in(&self) -> Duration {
        let told_at = *self.told_at.lock().unwrap_or_else(PoisonError::into_inner);
        told_at.map_or(Duration::ZERO, |at| SETTLES_IN.saturating_sub(at.elapsed()))
    }

    async fn place_in(
        &self,
        session: &Session,
        playlist_uri: &str,
    ) -> Result<Option<Place>, PlayerError> {
        // Or a song that was just skipped would come back.
        tokio::time::sleep(self.settles_in()).await;
        let (mut now, server_ms) = spotify_player::read_player(session).await?;
        if !self.follows_library()
            || now
                .active_device_id
                .as_deref()
                .is_some_and(|id| self.former_speaker(id))
        {
            return Ok(None);
        }
        let read = Instant::now();
        self.observe_order(&mut now);
        if let (Some(order), Some(track)) = (self.lock_play_order().as_ref(), &mut now.track) {
            track.uri = order.listed(&track.uri).to_string();
        }
        let device_id = has_loaded(&now, playlist_uri);
        Ok(device_id.map(|device_id| Place { device_id, now, server_ms, read }))
    }

    pub async fn pause(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_own_player(device_id).await?;
        let updated = self.pause_on(&session, &target_device_id).await?;
        Ok((target_device_id, updated))
    }

    pub async fn resume(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_own_player(device_id).await?;
        let updated = self.resume_on(&session, &target_device_id).await?;
        Ok((target_device_id, updated))
    }

    pub async fn toggle(
        &self,
        device_id: Option<&str>,
    ) -> Result<(&'static str, String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_own_player(device_id).await?;
        let snap = self.snapshot().await;
        // Even while Connect is catching up after wake, the first press must
        // silence music that the local player says is running.
        let playing = (snap.is_playing && !snap.is_paused)
            || self.local_playback_for(&target_device_id).await
                .is_some_and(|p| p.is_active && p.is_playing && !p.is_paused);
        let (action, updated) = if playing {
            ("paused", self.pause_on(&session, &target_device_id).await?)
        } else {
            ("resumed", self.resume_on(&session, &target_device_id).await?)
        };
        Ok((action, target_device_id, updated))
    }

    async fn pause_on(
        &self,
        session: &Session,
        device_id: &str,
    ) -> Result<PlayerSnapshot, PlayerError> {
        let confirmed = self.subscribe_confirmed();
        let local_ok = match self.local_soloist_for(device_id).await {
            Some(client) => client.pause().await.is_ok(),
            None => false,
        };
        let mut was_paused = false;
        if !local_ok {
            let may_pause = self.snapshot().await.restrictions.can_pause;
            was_paused = is_paused_already(spotify_player::pause(session, device_id).await, may_pause)?;
        }
        if let Some(jam) = self.jam.get()
            && self.goal(device_id).await.jam.is_some()
        {
            jam.set_paused_here(true);
        }
        let paused = self.update_after(confirmed, |snap, now_ms| {
            pause_shown(snap, was_paused, now_ms)
        });
        Ok(paused.await)
    }

    async fn resume_on(
        &self,
        session: &Session,
        device_id: &str,
    ) -> Result<PlayerSnapshot, PlayerError> {
        let goal = self.goal(device_id).await;
        if let (Some(_), Some(jam)) = (&goal.jam, self.jam.get()) {
            let is_back = self.rejoins(session, &goal).await;
            jam.set_paused_here(false);
            if is_back {
                return Ok(self.snapshot().await);
            }
        }
        let confirmed = self.subscribe_confirmed();
        let playback = self.local_playback_for(device_id).await;
        let before = self.snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let request = load_on_resume(&before, device_id, playback.as_ref(), now_ms);
        // A song of our choice would be one for everybody in the Jam.
        if let Some(request) = request.filter(|_| self.can_control_playback()) {
            spotify_player::play_if(session, device_id, &request, || self.check_control()).await?;
            // As with play(), wait for Spotify or Soloist to confirm the new playback.
            return Ok(self.snapshot().await);
        }
        let local_ok = match self.local_soloist_for(device_id).await {
            Some(client) => client.resume().await.is_ok(),
            None => false,
        };
        if !local_ok && let Err(err) = spotify_player::resume(session, device_id).await {
            // A player that was restarted may have nothing to go on with. bside still knows.
            let snapshot = self.snapshot().await;
            let request = play_instead(&snapshot, device_id, &err, Utc::now().timestamp_millis());
            let Some(request) = request.filter(|_| self.can_control_playback()) else {
                return Err(err);
            };
            log::info!("The player does not go on by itself, so it is told what to play");
            let playing =
                spotify_player::play_if(session, device_id, &request, || self.check_control());
            if playing.await.is_err() {
                return Err(err);
            }
            return Ok(self.snapshot().await);
        }
        let resumed = self.update_after(confirmed, |snap, now_ms| {
            if snap.active_device_id.as_deref() != Some(device_id) || snap.track.is_none() {
                return;
            }
            snap.position_timestamp_ms = now_ms;
            snap.is_playing = true;
            snap.is_paused = false;
            snap.is_buffering = false;
        });
        Ok(resumed.await)
    }

    pub async fn next(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        let goal = self.goal(&target_device_id).await;
        self.changes_song_by_hand();
        self.lock_play_order().iter_mut().for_each(PlayOrder::skips);
        let local_ok = match self.local_soloist_for(&goal).await {
            Some(client) => went_through(client.skip_next().await),
            None => false,
        };
        if !local_ok {
            spotify_player::skip_next(&session, &goal).await?;
        }
        self.back_from_a_break(&session, &goal).await;
        Ok((target_device_id, self.snapshot().await))
    }

    pub async fn previous(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        if let Err(err) = self.remember_the_way_back(&session).await {
            log::warn!("Could not tell the player what was before this song: {err}");
        }
        let goal = self.goal(&target_device_id).await;
        self.changes_song_by_hand();
        let local_ok = match self.local_soloist_for(&goal).await {
            Some(client) => went_through(client.skip_prev().await),
            None => false,
        };
        if !local_ok {
            spotify_player::skip_prev(&session, &goal).await?;
        }
        self.back_from_a_break(&session, &goal).await;
        Ok((target_device_id, self.snapshot().await))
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
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        let confirmed = self.subscribe_confirmed();
        let snap = self.snapshot().await;
        let clamped = if snap.duration_ms > 0 {
            position_ms.min(snap.duration_ms)
        } else {
            position_ms
        };
        let goal = self.goal(&target_device_id).await;
        let local_ok = match self.local_soloist_for(&goal).await {
            Some(client) => client.seek(clamped).await.is_ok(),
            None => false,
        };
        if !local_ok {
            spotify_player::seek(&session, &goal, clamped).await?;
        }
        let updated = self
            .update_after(confirmed, |s, now_ms| {
                s.position_ms = clamped;
                s.position_timestamp_ms = now_ms;
            })
            .await;
        self.back_from_a_break(&session, &goal).await;
        Ok((clamped, target_device_id, updated))
    }

    fn volume_write(&self, device_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut writes = self
            .volume_writes
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        writes.entry(device_id.to_string()).or_default().clone()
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
        let (session, target_device_id) = self.resolve_output(device_id).await?;
        let write = self.volume_write(&target_device_id);
        let _write = write.lock().await;
        let confirmed = self.subscribe_confirmed();
        let current = self.snapshot().await;
        if !current
            .devices
            .iter()
            .any(|d| d.id == target_device_id && d.supports_volume && !d.is_offline)
        {
            return Err(PlayerError::new(
                PlayerErrorCode::Refused,
                "This device cannot change volume.",
            ));
        }
        let local_ok = match self.local_soloist_for(&target_device_id).await {
            Some(client) => client.set_volume(pct).await.is_ok(),
            None => false,
        };
        if !local_ok {
            // librespot waits out rate limits and dead connections without an end.
            // Nobody could turn the music down meanwhile.
            tokio::time::timeout(
                VOLUME_WRITE_TIMEOUT,
                spotify_player::set_volume(&session, &target_device_id, pct),
            )
            .await
            .unwrap_or_else(|_| {
                Err(PlayerError::command_failed(
                    "Spotify did not change the volume in time. Try again.",
                ))
            })?;
        }
        let raw = spotify_player::percent_to_spotify_volume(pct);
        let dev_id_clone = target_device_id.clone();
        let updated = self
            .update_after(confirmed, |s, _| {
                for device in &mut s.devices {
                    if device.id == dev_id_clone {
                        device.volume_percent = pct;
                        device.volume_raw = raw;
                    }
                }
            })
            .await;
        if !local_ok {
            self.refresh_player.notify_one();
        }
        Ok((pct, target_device_id, updated))
    }

    pub async fn set_shuffle(
        &self,
        mode: ShuffleMode,
        device_id: Option<&str>,
    ) -> Result<(ShuffleMode, String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        let confirmed = self.subscribe_confirmed();
        let was_smart = self.latest.read().await.smart_shuffle;
        // The built-in player has no command of its own for Smart Shuffle.
        let is_plain = mode != ShuffleMode::Smart && !was_smart;
        let goal = self.goal(&target_device_id).await;
        let local_ok = match self.local_soloist_for(&goal).await {
            Some(client) if is_plain => client.set_shuffle(mode.is_on()).await.is_ok(),
            _ => false,
        };
        if !local_ok {
            spotify_player::set_shuffle(&session, &goal, mode, was_smart).await?;
        }
        let updated = self
            .update_after(confirmed, |s, _| {
                s.shuffle = mode.is_on();
                s.smart_shuffle = mode == ShuffleMode::Smart;
            })
            .await;
        Ok((mode, target_device_id, updated))
    }

    pub async fn set_repeat(
        &self,
        mode: RepeatMode,
        device_id: Option<&str>,
    ) -> Result<(RepeatMode, String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        let confirmed = self.subscribe_confirmed();
        let goal = self.goal(&target_device_id).await;
        let local_ok = match self.local_soloist_for(&goal).await {
            Some(client) => client.set_repeat(mode).await.is_ok(),
            None => false,
        };
        if !local_ok {
            spotify_player::set_repeat(&session, &goal, mode).await?;
        }
        let updated = self
            .update_after(confirmed, |s, _| {
                s.repeat_mode = mode;
            })
            .await;
        Ok((mode, target_device_id, updated))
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
        let target = self.queue_target().await;
        let (session, target_device_id) = self.resolve_output(device_id).await?;
        let is_active = self.latest.read().await.active_device_id.as_ref() == Some(&target_device_id);
        let is_song = uri.starts_with("spotify:track:") || uri.starts_with("spotify:episode:");
        if is_active && is_song && self.shared_jam().is_none() && self.keeps_order() {
            // At the end of the queue it would only come after the songs that are there for the order.
            self.cancel_clear_queue();
            match self
                .change_queue(&session, &target, &[uri.to_string()])
                .await
            {
                Err(err) if err.code == PlayerErrorCode::Refused => {}
                result => {
                    result?;
                    return Ok((uri.to_string(), target_device_id, self.snapshot().await));
                }
            }
        }
        let mut changed = self.queue_changed.lock().await;
        if self.has_active_clear_queue()
            && let Some(at) = changed.at
        {
            tokio::time::sleep(SETTLES_IN.saturating_sub(at.elapsed())).await;
        }
        if self.queue_target().await != target {
            return Err(PlayerError::command_failed("The queue changed. Try again."));
        }
        // The host may have moved to another speaker before Connect says so.
        if matches!(target.jam, Some((_, true)))
            && self.snapshot().await.active_device_id.as_ref() != Some(&target_device_id)
        {
            return Err(PlayerError::command_failed(
                "The Jam moved to another speaker. Try again.",
            ));
        }
        self.cancel_clear_queue();
        let goal = self.goal(&target_device_id).await;
        spotify_player::add_to_queue(&session, &goal, uri).await?;
        changed.at = Some(Instant::now());
        self.clear_move_plan();
        Ok((uri.to_string(), target_device_id, self.snapshot().await))
    }

    /// Waits for a reason to ask Connect how things are.
    pub(crate) async fn refresh_due(&self) {
        let returns_in = self
            .jam
            .get()
            .and_then(|jam| jam.former_speaker_returns_in());
        let speaker_returns = async {
            match returns_in {
                // Not right again if Spotify did not answer the last time.
                Some(rest) => tokio::time::sleep(rest.max(Duration::from_secs(5))).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = self.refresh_player.notified() => {}
            () = speaker_returns => {}
        }
    }

    fn former_speaker(&self, id: &str) -> bool {
        self.jam.get().is_some_and(|jam| jam.former_speaker(id))
    }

    fn jam_destination(&self) -> Option<(String, bool)> {
        let jam = self.jam.get()?.active()?;
        let shared = jam.shared_speaker();
        Some((jam.session.session_id, shared))
    }

    // Called with latest locked. Even with the very same local output, joining
    // a Jam replaces the queue, so no old optimistic plan can be replayed.
    fn select_queue(&self, current: &PlayerSnapshot) -> QueueTarget {
        let target = QueueTarget {
            generation: *self.session_changes.borrow(),
            jam: self.jam_destination(),
            device: current.active_device_id.clone(),
        };
        let mut scope = self
            .queue_scope
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if scope.as_ref().is_some_and(|old| old != &target) {
            self.lock_unwanted().songs.clear();
            self.cancel_clear_queue();
            self.lock_queue_order().1 = None;
        }
        *scope = Some(target.clone());
        target
    }

    pub(crate) async fn queue_target(&self) -> QueueTarget {
        let current = self.latest.read().await;
        self.select_queue(&current)
    }

    fn check_playback_target(&self, target: &QueueTarget, device: &str) -> Result<(), PlayerError> {
        if self.check_jam(target).is_ok()
            && target
                .device
                .as_deref()
                .is_none_or(|active| active == device)
            && !self.former_speaker(device)
            && self
                .latest
                .try_read()
                .is_ok_and(|snap| self.for_output(snap.clone()).active_device_id == target.device)
        {
            Ok(())
        } else {
            Err(PlayerError::command_failed(
                "Playback or Jam permissions changed. Try again.",
            ))
        }
    }

    /// Whether this is still the same Jam, or none, and the host still allows control.
    fn check_jam(&self, target: &QueueTarget) -> Result<(), PlayerError> {
        if self.can_control_playback() && self.matches_target(target, target.device.as_deref()) {
            Ok(())
        } else {
            Err(PlayerError::command_failed(
                "Playback or Jam permissions changed. Try again.",
            ))
        }
    }

    fn matches_target(&self, target: &QueueTarget, device: Option<&str>) -> bool {
        target.generation == *self.session_changes.borrow()
            && target.jam == self.jam_destination()
            && target.device.as_deref() == device
    }

    async fn send_queue_change(
        &self,
        session: &Session,
        target: &QueueTarget,
        change: QueueChange<'_>,
    ) -> Result<bool, PlayerError> {
        let adding = !change.new.is_empty()
            && !change.clear
            && change.move_item.is_none()
            && change.order.is_empty()
            && change.unwanted.is_empty();
        let allowed = |id: &str| {
            self.matches_target(target, Some(id))
                && (adding || self.can_control_playback())
                && !self.former_speaker(id)
        };
        let active = self.snapshot().await.active_device_id;
        let jam = match &active {
            Some(id) => self.goal(id).await.jam,
            None => None,
        };
        if active.is_none()
            && self.matches_target(target, None)
            && !matches!(target.jam, Some((_, true)))
        {
            return spotify_player::change_empty_queue(&change);
        }
        if !active.as_deref().is_some_and(allowed) {
            return Err(PlayerError::new(
                PlayerErrorCode::Refused,
                "The queue or Jam changed. Try again.",
            ));
        }
        if let (Some(id), Some(_)) = (&active, &jam)
            && adding
            && !self.can_control_playback()
        {
            // Whoever may only add songs cannot send a whole queue.
            let goal = Goal { device_id: id.clone(), jam };
            for uri in change.new {
                spotify_player::add_to_queue(session, &goal, uri).await?;
            }
            return Ok(true);
        }
        // Check again after Spotify returns the fresh cluster, just before sending.
        spotify_player::change_queue(session, jam, change, |id| {
            allowed(id)
                && self.latest.try_read().is_ok_and(|latest| {
                    self.for_output(latest.clone()).active_device_id.as_deref() == Some(id)
                })
        })
        .await
    }

    /// Shared edits never include the guest's local queue plans.
    async fn edit_speaker_queue(
        &self,
        session: &Session,
        target: &QueueTarget,
        change: QueueChange<'_>,
    ) -> Result<PlayerSnapshot, PlayerError> {
        let mut changed = self.queue_changed.lock().await;
        if let Some(at) = changed.at {
            tokio::time::sleep(SETTLES_IN.saturating_sub(at.elapsed())).await;
        }
        if self.send_queue_change(session, target, change).await? {
            changed.at = Some(Instant::now());
            self.refresh_player.notify_one();
        }
        Ok(self.snapshot().await)
    }

    /// Takes a song out of the queue that somebody put there. It is gone from the screen at once.
    pub async fn remove_from_queue(
        &self,
        queue_id: &str,
        track_uri: &str,
    ) -> Result<PlayerSnapshot, PlayerError> {
        let target = self.queue_target().await;
        let session = self.resolve_session_only().await?;
        let song: QueuedSong = (queue_id.to_string(), track_uri.to_string());
        if matches!(target.jam, Some((_, true))) {
            return self
                .edit_speaker_queue(
                    &session,
                    &target,
                    QueueChange {
                        unwanted: &[song],
                        ..Default::default()
                    },
                )
                .await;
        }
        let target_rev = self.add_unwanted(std::iter::once(song.clone()));
        self.prune_queue_order(&song);
        let before = self.snapshot().await;
        let place = before
            .queue_next
            .iter()
            .position(|item| is_queued_as(item, &song));
        self.update_queue(&target, |snap, _| {
            leave_out(snap, std::slice::from_ref(&song))
        })
        .await;
        let Err(err) = self
            .change_queue_with_move(&session, &target, QueueChange::default(), Some(target_rev))
            .await
        else {
            return Ok(self.snapshot().await);
        };
        self.lock_unwanted()
            .songs
            .retain(|(unwanted, _)| *unwanted != song);
        if let Some(place) = place {
            let item = before.queue_next[place].clone();
            self.update_queue(&target, |snap, _| {
                if !snap.queued().any(|item| is_queued_as(item, &song)) {
                    snap.queue_next.insert(place.min(snap.queue_next.len()), item);
                    snap.queued += 1;
                }
            })
            .await;
        }
        Err(err)
    }

    /// Takes several songs out of our own queue at once. In a Jam, they are not only ours.
    pub(crate) async fn remove_songs(&self, songs: &[QueuedSong]) -> Result<(), PlayerError> {
        let target = self.queue_target().await;
        let session = self.resolve_session_only().await?;
        if target.jam.is_some() || songs.is_empty() {
            return Ok(());
        }
        let rev = self.add_unwanted(songs.iter().cloned());
        for song in songs {
            self.prune_queue_order(song);
        }
        self.update_queue(&target, |snap, _| leave_out(snap, songs)).await;
        let removed = self
            .change_queue_with_move(&session, &target, QueueChange::default(), Some(rev))
            .await;
        if removed.is_err() {
            self.lock_unwanted().songs.retain(|(song, _)| !songs.contains(song));
            self.refresh_player.notify_one();
        }
        removed
    }

    /// Takes out what a Spotify Jam left in our queue. Otherwise it would come before everything
    /// else that is played from then on.
    pub(crate) async fn tidy_up_after_jam(&self) {
        let Some(jam) = self.jam.get() else {
            return;
        };
        let done = match jam.left_over_in(&self.snapshot().await) {
            LeftOver::Nothing => return,
            LeftOver::Everything => self.clear_queue().await.map(drop),
            LeftOver::Songs(songs) => self.remove_songs(&songs).await,
        };
        if let Err(err) = &done {
            log::warn!("Could not take the songs of the last Jam out of the queue: {err}");
        }
        jam.took_out_left_over(done.is_ok());
    }

    /// When [`Self::tidy_up_after_jam`] has something to do without any news.
    pub(crate) fn tidy_up_due_in(&self) -> Option<Duration> {
        self.jam.get()?.left_over_due_in()
    }

    /// Takes out every song that somebody added to the queue, leaving what follows from the
    /// playlist or album untouched.
    pub async fn clear_queue(&self) -> Result<PlayerSnapshot, PlayerError> {
        let target = self.queue_target().await;
        let session = self.resolve_session_only().await?;
        if matches!(target.jam, Some((_, true))) {
            return self
                .edit_speaker_queue(
                    &session,
                    &target,
                    QueueChange {
                        clear: true,
                        ..Default::default()
                    },
                )
                .await;
        }
        let before = self.snapshot().await;
        let known_queued = before.queued_songs();
        let target_rev = self.add_unwanted(known_queued.iter().cloned());
        self.lock_queue_order().1 = None;
        let version = {
            let mut guard = self.lock_clear_queue();
            guard.0 += 1;
            let version = guard.0;
            guard.1 = Some(ClearQueue {
                version,
                at: Instant::now(),
                sent: false,
            });
            version
        };
        self.update_queue(&target, |snap, _| clear_queued(snap))
            .await;
        match self
            .change_queue_with_move(
                &session,
                &target,
                QueueChange {
                    clear: true,
                    ..Default::default()
                },
                Some(target_rev),
            )
            .await
        {
            Ok(()) => {
                {
                    let mut guard = self.lock_clear_queue();
                    if let Some(clear) = guard.1.as_mut()
                        && clear.version == version
                    {
                        clear.sent = true;
                    }
                }
                Ok(self.snapshot().await)
            }
            Err(err) => {
                let should_revert = {
                    let mut guard = self.lock_clear_queue();
                    if guard.1.as_ref().is_some_and(|c| c.version == version) {
                        guard.1 = None;
                        true
                    } else {
                        false
                    }
                };
                if should_revert {
                    self.lock_unwanted()
                        .songs
                        .retain(|(unwanted, _)| !known_queued.contains(unwanted));
                    let restored = before.queue_next;
                    let restored_count = before.queued;
                    if restored_count > 0 {
                        self.update_queue(&target, |snap, _| {
                            if snap.queued == 0 {
                                for (i, item) in restored.into_iter().enumerate().filter(|(_, t)| t.is_queued) {
                                    snap.queue_next.insert(i.min(snap.queue_next.len()), item);
                                }
                                snap.queued = restored_count;
                            }
                        })
                        .await;
                    }
                }
                Err(err)
            }
        }
    }

    /// Moves a song in the manual queue in front of `before`, or to the end of it for `None`.
    pub async fn move_in_queue(
        &self,
        song: QueuedSong,
        before: Option<QueuedSong>,
    ) -> Result<PlayerSnapshot, PlayerError> {
        let song = (song.0.trim().to_string(), song.1.trim().to_string());
        if song.0.is_empty() || song.1.is_empty() {
            return Err(PlayerError::invalid_input(
                "queue_id and track_uri must not be empty",
            ));
        }
        let before = match before {
            Some((id, uri)) => {
                let id = id.trim().to_string();
                let uri = uri.trim().to_string();
                if id.is_empty() || uri.is_empty() {
                    return Err(PlayerError::invalid_input(
                        "before_queue_id and before_track_uri must not be empty",
                    ));
                }
                Some((id, uri))
            }
            None => None,
        };
        let target = self.queue_target().await;
        let session = self.resolve_session_only().await?;
        let current = self.snapshot().await;
        let before_order = current.queued_songs();
        let Some(new_order) = moved_order(&before_order, &song, before.as_ref()) else {
            return Ok(current);
        };
        if matches!(target.jam, Some((_, true))) {
            return self
                .edit_speaker_queue(
                    &session,
                    &target,
                    QueueChange {
                        order: &new_order,
                        ..Default::default()
                    },
                )
                .await;
        }
        let (version, prev_order) = {
            let mut guard = self.lock_queue_order();
            guard.0 += 1;
            let version = guard.0;
            let prev = guard.1.replace(QueueOrder {
                plan: QueuePlan::Reorder(new_order.clone()),
                version,
                at: Instant::now(),
                sent: false,
            });
            (version, prev)
        };
        self.update_queue(&target, |snap, _| reorder_queued(snap, &new_order))
            .await;
        match self
            .change_queue_with_move(
                &session,
                &target,
                QueueChange {
                    order: &new_order,
                    ..Default::default()
                },
                None,
            )
            .await
        {
            Ok(()) => {
                {
                    let mut guard = self.lock_queue_order();
                    if let Some(planned) = guard.1.as_mut()
                        && planned.version == version
                    {
                        planned.sent = true;
                    }
                }
                Ok(self.snapshot().await)
            }
            Err(err) => {
                let should_revert = {
                    let mut guard = self.lock_queue_order();
                    if guard.1.as_ref().is_some_and(|p| p.version == version) {
                        guard.1 = prev_order.filter(|p| p.sent);
                        true
                    } else {
                        false
                    }
                };
                if should_revert {
                    self.update_queue(&target, |snap, _| reorder_queued(snap, &before_order))
                        .await;
                }
                Err(err)
            }
        }
    }

    /// Moves one upcoming occurrence. Its source travels with it.
    pub async fn move_queue_item(&self, mut mv: QueueMove) -> Result<PlayerSnapshot, PlayerError> {
        mv.track_uri = mv.track_uri.trim().to_string();
        if mv.track_uri.is_empty() {
            return Err(PlayerError::invalid_input("track_uri must not be empty"));
        }
        mv.queue_id = mv
            .queue_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        mv.before_queue_id = mv
            .before_queue_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        mv.before_track_uri = mv
            .before_track_uri
            .map(|uri| uri.trim().to_string())
            .filter(|uri| !uri.is_empty());

        let target = self.queue_target().await;
        let session = self.resolve_session_only().await?;
        let current = self.snapshot().await;
        let tracks = current.queue_next.iter().map(|item| (item.uri.as_str(), item.queue_id.as_deref()));
        let Some((from, to)) = mv.positions(tracks) else {
            return Ok(current);
        };
        if matches!(target.jam, Some((_, true))) {
            return self
                .edit_speaker_queue(
                    &session,
                    &target,
                    QueueChange {
                        move_item: Some(&mv),
                        ..Default::default()
                    },
                )
                .await;
        }
        let queued = current.queue_next.iter().take_while(|item| item.is_queued).count();
        if self.keeps_order() && (from >= queued || to > queued) {
            return Err(PlayerError::new(
                PlayerErrorCode::Refused,
                "Save or undo Smart order before moving playlist songs",
            ));
        }

        let dest = if to > from { to - 1 } else { to };
        let mut next_items = current.queue_next.clone();
        let moved = next_items.remove(from);
        next_items.insert(dest, moved);
        let before_items = current.queue_next.clone();
        let before_queued = current.queued;
        let playing_uri = current.track.as_ref().map(|t| t.uri.clone());
        let playing_instance = current.track_instance.clone();

        mv.from_index = from;
        mv.to_index = to;

        let (version, prev_order) = {
            let mut guard = self.lock_queue_order();
            guard.0 += 1;
            let version = guard.0;
            let prev = guard.1.replace(QueueOrder {
                plan: QueuePlan::Move {
                    playing_uri,
                    playing_instance,
                    queue_next: next_items.clone(),
                    queued: before_queued,
                },
                version,
                at: Instant::now(),
                sent: false,
            });
            (version, prev)
        };
        self.cancel_clear_queue();
        self.update_queue(&target, |snap, _| {
            snap.queue_next = next_items;
        })
        .await;
        match self
            .change_queue_with_move(
                &session,
                &target,
                QueueChange {
                    move_item: Some(&mv),
                    ..Default::default()
                },
                None,
            )
            .await
        {
            Ok(()) => {
                {
                    let mut guard = self.lock_queue_order();
                    if let Some(planned) = guard.1.as_mut()
                        && planned.version == version
                    {
                        planned.sent = true;
                    }
                }
                Ok(self.snapshot().await)
            }
            Err(err) => {
                let should_revert = {
                    let mut guard = self.lock_queue_order();
                    if guard.1.as_ref().is_some_and(|p| p.version == version) {
                        guard.1 = prev_order.filter(|p| p.sent);
                        true
                    } else {
                        false
                    }
                };
                if should_revert {
                    self.update_queue(&target, |snap, _| {
                        snap.queue_next = before_items;
                        snap.queued = before_queued;
                    })
                    .await;
                }
                Err(err)
            }
        }
    }

    /// Plays `track_uri` right away while keeping the current playlist/context and queue intact.
    pub async fn play_now(&self, track_uri: &str) -> Result<PlayerSnapshot, PlayerError> {
        let uri = track_uri.trim();
        if uri.is_empty() {
            return Err(PlayerError::invalid_input("track_uri must not be empty"));
        }
        let destination = self.queue_target().await;
        let (session, target_device_id) = self.resolve_session_and_device(None).await?;
        let check = || self.check_playback_target(&destination, &target_device_id);
        let mut changed = self.queue_changed.lock().await;
        if let Some(at) = changed.at {
            tokio::time::sleep(SETTLES_IN.saturating_sub(at.elapsed())).await;
        }
        check()?;
        self.cancel_clear_queue();
        self.changes_song_by_hand();
        let goal = self.goal(&target_device_id).await;
        spotify_player::play_now_preserving_queue(&session, &goal, uri, check).await?;
        self.back_from_a_break(&session, &goal).await;
        changed.at = Some(Instant::now());
        self.clear_move_plan();
        Ok(self.snapshot().await)
    }

    /// Puts several songs into the queue at once, behind what is there already.
    pub(crate) async fn queue_songs(
        &self,
        target: QueueTarget,
        uris: &[String],
    ) -> Result<PlayerSnapshot, PlayerError> {
        let session = self.resolve_session_only().await?;
        if self.queue_target().await != target {
            return Err(PlayerError::command_failed("The queue changed. Try again."));
        }
        if matches!(target.jam, Some((_, true))) {
            return self
                .edit_speaker_queue(
                    &session,
                    &target,
                    QueueChange {
                        new: uris,
                        ..Default::default()
                    },
                )
                .await;
        }
        self.cancel_clear_queue();
        self.change_queue(&session, &target, uris).await?;
        self.clear_move_plan();
        Ok(self.snapshot().await)
    }

    /// One change after the other, and each one with all the songs that are unwanted or moved by
    /// then: otherwise the second of two quick ones would undo the first.
    async fn change_queue(
        &self,
        session: &Session,
        target: &QueueTarget,
        new: &[String],
    ) -> Result<(), PlayerError> {
        self.change_queue_with_move(
            session,
            target,
            QueueChange {
                new,
                ..Default::default()
            },
            None,
        )
        .await
    }

    async fn change_queue_with_move(
        &self,
        session: &Session,
        target: &QueueTarget,
        edit: QueueChange<'_>,
        target_unwanted_rev: Option<u64>,
    ) -> Result<(), PlayerError> {
        let mut changed = self.queue_changed.lock().await;
        if edit.new.is_empty()
            && edit.order.is_empty()
            && edit.move_item.is_none()
            && !edit.clear
            && target_unwanted_rev.is_some_and(|rev| changed.flushed_unwanted_rev >= rev)
        {
            return Ok(());
        }
        if let Some(at) = changed.at {
            tokio::time::sleep(SETTLES_IN.saturating_sub(at.elapsed())).await;
        }
        let wanted = self.wanted_order();
        let order = if wanted.is_empty() {
            edit.order
        } else {
            &wanted
        };
        let (flush_rev, unwanted) = self.unwanted_snapshot(true);
        let change = QueueChange {
            unwanted: &unwanted,
            order,
            keeps_order: self.keeps_order(),
            ..edit
        };
        let sent = self.send_queue_change(session, target, change).await?;
        if sent {
            changed.at = Some(Instant::now());
        }
        changed.flushed_unwanted_rev = changed.flushed_unwanted_rev.max(flush_rev);
        Ok(())
    }

    fn clear_move_plan(&self) {
        let mut guard = self.lock_queue_order();
        if matches!(guard.1.as_ref().map(|p| &p.plan), Some(QueuePlan::Move { .. })) {
            guard.1 = None;
        }
    }

    fn prune_queue_order(&self, song: &QueuedSong) {
        let mut guard = self.lock_queue_order();
        let mut drop_plan = false;
        if let Some(planned) = guard.1.as_mut() {
            match &mut planned.plan {
                QueuePlan::Move {
                    queue_next,
                    queued,
                    ..
                } => {
                    if let Some(pos) = queue_next.iter().position(|item| is_queued_as(item, song)) {
                        queue_next.remove(pos);
                        *queued = queued.saturating_sub(1);
                    }
                }
                QueuePlan::Reorder(order) => {
                    order.retain(|item| item != song);
                    if order.is_empty() {
                        drop_plan = true;
                    }
                }
            }
        }
        if drop_plan {
            guard.1 = None;
        }
    }

    fn lock_unwanted(&self) -> std::sync::MutexGuard<'_, UnwantedQueue> {
        self.unwanted.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn add_unwanted(&self, songs: impl IntoIterator<Item = QueuedSong>) -> u64 {
        let mut unwanted = self.lock_unwanted();
        let now = Instant::now();
        unwanted.revision += 1;
        for song in songs {
            if let Some((_, at)) = unwanted.songs.iter_mut().find(|(existing, _)| *existing == song) {
                *at = now;
            } else {
                unwanted.songs.push((song, now));
            }
        }
        unwanted.revision
    }

    fn unwanted_snapshot(&self, refresh_ttl: bool) -> (u64, Vec<QueuedSong>) {
        let mut unwanted = self.lock_unwanted();
        let now = Instant::now();
        unwanted
            .songs
            .retain(|(_, at)| now.saturating_duration_since(*at) < UNWANTED_FOR);
        if refresh_ttl {
            for (_, at) in &mut unwanted.songs {
                *at = now;
            }
        }
        let songs = unwanted.songs.iter().map(|(song, _)| song.clone()).collect();
        (unwanted.revision, songs)
    }

    fn unwanted_songs(&self) -> Vec<QueuedSong> {
        self.unwanted_snapshot(false).1
    }

    fn lock_clear_queue(&self) -> std::sync::MutexGuard<'_, (u64, Option<ClearQueue>)> {
        self.clear_queue
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn cancel_clear_queue(&self) {
        self.lock_clear_queue().1 = None;
    }

    fn has_active_clear_queue(&self) -> bool {
        let mut guard = self.lock_clear_queue();
        if guard
            .1
            .is_some_and(|clear| clear.at.elapsed() >= UNWANTED_FOR)
        {
            guard.1 = None;
        }
        guard.1.is_some()
    }

    fn reconcile_clear_queue(&self, snapshot: &mut PlayerSnapshot) -> bool {
        let mut guard = self.lock_clear_queue();
        let Some(clear) = guard.1 else {
            return false;
        };
        if clear.at.elapsed() >= UNWANTED_FOR {
            guard.1 = None;
            return false;
        }
        if clear.sent && snapshot.queued == 0 {
            guard.1 = None;
            return false;
        }
        clear_queued(snapshot);
        true
    }

    fn lock_queue_order(&self) -> std::sync::MutexGuard<'_, (u64, Option<QueueOrder>)> {
        self.queue_order
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn wanted_order(&self) -> Vec<QueuedSong> {
        let mut guard = self.lock_queue_order();
        if guard
            .1
            .as_ref()
            .is_some_and(|planned| planned.at.elapsed() >= UNWANTED_FOR)
        {
            guard.1 = None;
        }
        guard
            .1
            .as_ref()
            .and_then(|planned| match &planned.plan {
                QueuePlan::Reorder(order) => Some(order.clone()),
                QueuePlan::Move { .. } => None,
            })
            .unwrap_or_default()
    }

    fn reconcile_queue_order(&self, snapshot: &mut PlayerSnapshot) {
        let plan = {
            let mut guard = self.lock_queue_order();
            let Some(planned) = guard.1.as_ref() else {
                return;
            };
            if planned.at.elapsed() >= UNWANTED_FOR {
                guard.1 = None;
                return;
            }
            match &planned.plan {
                QueuePlan::Reorder(order) => {
                    if planned.sent && is_confirmed_order(snapshot, order) {
                        guard.1 = None;
                        return;
                    }
                    QueuePlan::Reorder(order.clone())
                }
                QueuePlan::Move {
                    playing_uri,
                    playing_instance,
                    queue_next,
                    queued,
                } => {
                    let current_playing = snapshot.track.as_ref().map(|t| t.uri.as_str());
                    if current_playing != playing_uri.as_deref()
                        || snapshot.track_instance != *playing_instance
                    {
                        guard.1 = None;
                        return;
                    }
                    if planned.sent && is_confirmed_move(snapshot, queue_next) {
                        guard.1 = None;
                        return;
                    }
                    QueuePlan::Move {
                        playing_uri: playing_uri.clone(),
                        playing_instance: playing_instance.clone(),
                        queue_next: queue_next.clone(),
                        queued: *queued,
                    }
                }
            }
        };
        match plan {
            QueuePlan::Reorder(order) => reorder_queued(snapshot, &order),
            QueuePlan::Move { queue_next, queued, .. } => {
                snapshot.queue_next = queue_next;
                snapshot.queued = queued;
            }
        }
    }

    pub async fn transfer(
        &self,
        device_id: &str,
        play: Option<bool>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        if self.uses_shared_speaker()
            || self.former_speaker(device_id.trim())
            || self
                .latest
                .read()
                .await
                .devices
                .iter()
                .any(|d| d.is_social_connect && d.id == device_id.trim())
        {
            return Err(PlayerError::new(
                PlayerErrorCode::Refused,
                "Leave the shared speaker before switching playback devices.",
            ));
        }
        let target_device_id = device_id.trim();
        if target_device_id.is_empty() {
            return Err(PlayerError::invalid_input("device_id must not be empty"));
        }
        let session = self.resolve_session_only().await?;
        spotify_player::transfer(&session, target_device_id, play).await?;
        Ok((target_device_id.to_string(), self.snapshot().await))
    }
}

fn is_queued_as(item: &PlayerQueueItem, (id, uri): &QueuedSong) -> bool {
    item.queue_id.as_ref() == Some(id) && item.uri == *uri
}

fn moved_order(
    order: &[QueuedSong],
    song: &QueuedSong,
    before: Option<&QueuedSong>,
) -> Option<Vec<QueuedSong>> {
    let from = order.iter().position(|item| item == song)?;
    let to = match before {
        Some(target) => order.iter().position(|item| item == target)?,
        None => order.len(),
    };
    if to == from || to == from + 1 {
        return None;
    }
    let mut next = order.to_vec();
    let moved = next.remove(from);
    next.insert(if to > from { to - 1 } else { to }, moved);
    Some(next)
}

fn order_of(item: &PlayerQueueItem, order: &[QueuedSong]) -> usize {
    order
        .iter()
        .position(|song| is_queued_as(item, song))
        .unwrap_or(order.len())
}

fn is_confirmed_move(snapshot: &PlayerSnapshot, expected: &[PlayerQueueItem]) -> bool {
    snapshot.queue_next.len() >= expected.len()
        && snapshot.queue_next.iter().zip(expected).all(|(item, wanted)| {
            item.uri == wanted.uri && item.is_queued == wanted.is_queued
                && (wanted.queue_id.is_none() || item.queue_id == wanted.queue_id)
        })
}

fn is_confirmed_order(snapshot: &PlayerSnapshot, order: &[QueuedSong]) -> bool {
    snapshot.queued().any(|item| order_of(item, order) < order.len())
        && snapshot.queued().map(|item| order_of(item, order)).is_sorted()
}

fn reorder_queued(snapshot: &mut PlayerSnapshot, order: &[QueuedSong]) {
    spotify_player::sort_manual(&mut snapshot.queue_next, |item| {
        item.is_queued.then(|| order_of(item, order))
    });
}

fn leave_out(snapshot: &mut PlayerSnapshot, songs: &[QueuedSong]) {
    let is_out = |item: &PlayerQueueItem| songs.iter().any(|song| is_queued_as(item, song));
    let gone = snapshot.queued().filter(|item| is_out(item)).count();
    snapshot.queue_next.retain(|item| !is_out(item));
    snapshot.queued -= gone;
}

fn clear_queued(snapshot: &mut PlayerSnapshot) {
    snapshot.queue_next.retain(|item| !item.is_queued);
    snapshot.queued = 0;
}

/// A player that was restarted is paused while Spotify still says that it plays, and refuses to
/// pause once more. It is as one wants it then, unless Spotify said before that it would refuse.
fn is_paused_already(answer: Result<(), PlayerError>, may_pause: bool) -> Result<bool, PlayerError> {
    match answer {
        Err(err) if err.code == PlayerErrorCode::Refused && may_pause => Ok(true),
        other => other.map(|()| false),
    }
}

fn pause_shown(snap: &mut PlayerSnapshot, was_paused: bool, now_ms: i64) {
    // It did not go on since Spotify last heard of it, so the song is where it was then.
    if !was_paused {
        snap.position_ms = snap.estimated_position_ms(now_ms);
    }
    snap.position_timestamp_ms = now_ms;
    snap.is_playing = false;
    snap.is_paused = true;
    snap.is_buffering = false;
}

/// Soloist can acknowledge resume with nothing loaded, especially just after setup.
/// Send the remembered song and position directly in that case.
fn load_on_resume(
    snap: &PlayerSnapshot,
    device_id: &str,
    local: Option<&SoloistPlaybackSnapshot>,
    now_ms: i64,
) -> Option<PlayRequest> {
    if snap.active_device_id.as_deref().is_some_and(|id| id != device_id) {
        return None;
    }
    let needs_song = match local {
        Some(player) => player.is_idle() || player.track_uri.is_none(),
        None => snap.active_device_id.is_none(),
    };
    if !needs_song {
        return None;
    }
    Some(PlayRequest {
        initially_paused: Some(false),
        ..snap.going_on(device_id, now_ms)?
    })
}

/// What to play on a device that did not want to go on with the song that is shown.
fn play_instead(
    snap: &PlayerSnapshot,
    device_id: &str,
    err: &PlayerError,
    now_ms: i64,
) -> Option<PlayRequest> {
    let is_its_song = snap.active_device_id.as_deref().is_none_or(|active| active == device_id);
    let is_worth_it = matches!(
        err.code,
        PlayerErrorCode::Refused | PlayerErrorCode::CommandFailed
    );
    snap.going_on(device_id, now_ms).filter(|_| is_its_song && is_worth_it)
}

/// Where a player is in the playlist that it has loaded.
struct Place {
    device_id: String,
    now: PlayerSnapshot,
    server_ms: i64,
    read: Instant,
}

impl Place {
    /// What to load so that it goes on from there, as far as it got since then.
    fn request(&self, playlist_uri: &str) -> Option<PlayRequest> {
        let later_ms = i64::try_from(self.read.elapsed().as_millis()).unwrap_or_default();
        mixing_now(&self.now, playlist_uri, self.server_ms + later_ms)
    }
}

/// The player that has the playlist loaded, playing or not.
fn has_loaded(snap: &PlayerSnapshot, playlist_uri: &str) -> Option<String> {
    let context = snap.context.as_ref()?;
    snap.active_device_id.clone().filter(|_| context.uri == playlist_uri)
}

/// What to load so that the playlist goes on mixed, exactly where it is. `None` while there is a
/// song on that is not from the playlist: there is no place in it to go on from.
fn mixing_now(snap: &PlayerSnapshot, playlist_uri: &str, now_ms: i64) -> Option<PlayRequest> {
    let device_id = has_loaded(snap, playlist_uri)?;
    let is_in_it = snap.source == TrackSource::Context;
    Some(PlayRequest {
        initially_paused: Some(!snap.is_playing || snap.is_paused),
        skip_to_uid: snap.row_uid.clone(),
        ..snap.going_on(&device_id, now_ms).filter(|_| is_in_it)?
    })
}

fn same_song(snap: &PlayerSnapshot, playback: &SoloistPlaybackSnapshot) -> bool {
    snap.track.as_ref().is_some_and(|track| {
        playback.track_uri.as_deref() == Some(track.uri.as_str())
    })
}

fn sync_soloist_status(snap: &mut PlayerSnapshot, playback: &SoloistPlaybackSnapshot) {
    if !playback.status.is_empty() {
        snap.is_playing = playback.is_playing;
        snap.is_paused = playback.is_paused;
        snap.is_buffering = playback.is_buffering;
    }
}

fn playing_here(snap: &PlayerSnapshot, soloist: &SoloistStateSnapshot) -> bool {
    soloist.playback.is_active && soloist.device_id.is_some() && snap.active_device_id == soloist.device_id
}

/// A signed-in Soloist accepts volume commands over its local socket even before
/// the first Play, when the device may still be missing from Connect.
fn sync_soloist_device(snap: &mut PlayerSnapshot, soloist: &SoloistStateSnapshot) -> bool {
    let Some(id) = soloist.device_id.as_deref() else { return false };
    let playback = &soloist.playback;
    let ready = playback.logged_in && soloist.phase == crate::soloist::SoloistPhase::Ready
        && !soloist.demo && snap.connected;
    let mut changed = false;
    if ready && !snap.devices.iter().any(|d| d.id == id) {
        let volume = playback.volume_percent.unwrap_or(soloist.settings.initial_volume);
        snap.devices.push(crate::spotify::PlayerDevice {
            id: id.to_string(),
            name: soloist.settings.device_name.clone(),
            device_type: "computer".to_string(),
            is_active: false,
            is_private_session: false,
            is_social_connect: false,
            is_restricted: false,
            is_offline: false,
            supports_volume: true,
            volume_percent: volume,
            volume_raw: spotify_player::percent_to_spotify_volume(volume),
            volume_steps: 100,
            is_soloist: true,
        });
        changed = true;
    }
    if playback.is_active && snap.active_device_id.is_none() && snap.connected {
        snap.active_device_id = Some(id.to_string());
        changed = true;
    }
    let here = playing_here(snap, soloist);
    if let Some(device) = snap.devices.iter_mut().find(|d| d.id == id) {
        if here && !device.is_active {
            device.is_active = true;
            changed = true;
        }
        if ready && !device.is_offline && !device.is_restricted && !device.supports_volume {
            device.supports_volume = true;
            changed = true;
        }
        if (ready || here) && let Some(volume) = playback.volume_percent {
            changed |= device.volume_percent != volume;
            device.volume_percent = volume;
            device.volume_raw = spotify_player::percent_to_spotify_volume(volume);
        }
    }
    changed
}

/// Waits until a player that had `last` has the DJ loaded.
async fn loaded_dj(
    changes: &mut broadcast::Receiver<PlayerSnapshot>,
    last: &PlayerSnapshot,
) -> Option<DjNow> {
    let song = |player: &PlayerSnapshot| player.track.as_ref().map(|track| track.uri.clone());
    let last_mix = last.dj.as_ref().map(|dj| &dj.mix);
    loop {
        match changes.recv().await {
            // The DJ is there before its first song or clip is.
            Ok(player) if song(&player) == song(last) => {}
            Ok(player) => match player.dj {
                Some(dj) if !dj.mix.is_empty() && Some(&dj.mix) != last_mix => return Some(dj),
                _ => {}
            },
            Err(broadcast::error::RecvError::Lagged(_)) => {}
            Err(broadcast::error::RecvError::Closed) => return None,
        }
    }
}

/// Spotify says that the built-in player plays, but that has only just started and has no song. It
/// means the one before the restart.
fn is_left_over(snap: &PlayerSnapshot, soloist: &SoloistStateSnapshot) -> bool {
    let playback = &soloist.playback;
    snap.is_playing
        && soloist.device_id.is_some()
        && soloist.device_id == snap.active_device_id
        && playback.logged_in
        && playback.is_idle()
        && playback.track_uri.is_none()
}

/// Also `true` if there is no answer. Skipping once more would skip two songs.
fn went_through(answer: anyhow::Result<()>) -> bool {
    match answer {
        Ok(()) => true,
        Err(err) => err.is::<NoAnswer>(),
    }
}

pub(crate) fn player_error_to_listen_along_error(err: PlayerError) -> ListenAlongError {
    let code = match err.code {
        PlayerErrorCode::NoActiveDevice => ListenAlongErrorCode::NoActiveDevice,
        PlayerErrorCode::Unauthenticated => ListenAlongErrorCode::Unauthenticated,
        PlayerErrorCode::Offline => ListenAlongErrorCode::Offline,
        PlayerErrorCode::InvalidInput => ListenAlongErrorCode::InvalidInput,
        PlayerErrorCode::Refused | PlayerErrorCode::CommandFailed => {
            ListenAlongErrorCode::CommandFailed
        }
    };
    ListenAlongError::new(code, err.message)
}

pub(crate) fn player_snapshot_to_observation(snap: &PlayerSnapshot, now_ms: i64) -> OwnPlayerObservation {
    let has_playable_device = snap.active_device_id.is_some()
        || snap
            .devices
            .iter()
            .any(|d| !d.is_offline && !d.is_restricted);
    OwnPlayerObservation {
        connected: snap.connected,
        active_device_id: snap.active_device_id.clone(),
        has_playable_device,
        is_playing: snap.is_playing,
        is_paused: snap.is_paused,
        track_uri: snap.track.as_ref().map(|t| t.uri.clone()),
        estimated_position_ms: snap.estimated_position_ms(now_ms),
        goes_on_from_ms: snap.goes_on_from_ms(),
    }
}

fn non_empty_string(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub(crate) fn live_friend_to_observation(item: &LiveFriendItem) -> LiveTargetObservation {
    LiveTargetObservation {
        user_uri: item.user_uri.clone(),
        user_name: item.user_name.clone(),
        user_image_url: item.user_image_url.clone(),
        playing: item.playing,
        timestamp_ms: item.timestamp_ms,
        track_uri: non_empty_string(&item.track_uri),
        track_name: non_empty_string(&item.track_name),
        all_artists: non_empty_string(&item.all_artists),
        album_name: item.album_name.clone(),
        cover_url: item.cover_url.clone(),
        duration_ms: item.duration_ms,
        context_uri: item.context_uri.clone(),
        context_name: item.context_name.clone(),
        context_type: item.context_type.clone(),
        context_is_private: item.context_is_private,
        spotify_url: non_empty_string(&item.spotify_url),
    }
}

pub(super) struct HubPlayerAdapter {
    player: Arc<PlayerHub>,
}

impl HubPlayerAdapter {
    pub(super) fn new(player: Arc<PlayerHub>) -> Self {
        Self { player }
    }
}

impl ListenAlongPlayerAdapter for HubPlayerAdapter {
    fn play(
        &self,
        cmd: ListenAlongPlayCommand,
    ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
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
            self.player
                .play(req)
                .await
                .map(|(device_id, _)| device_id)
                .map_err(player_error_to_listen_along_error)
        })
    }

    fn pause(
        &self,
        device_id: Option<&str>,
    ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        let device = device_id.map(str::to_string);
        Box::pin(async move {
            self.player
                .pause(device.as_deref())
                .await
                .map(|(dev_id, _)| dev_id)
                .map_err(player_error_to_listen_along_error)
        })
    }

    fn resume(
        &self,
        device_id: Option<&str>,
    ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        let device = device_id.map(str::to_string);
        Box::pin(async move {
            self.player
                .resume(device.as_deref())
                .await
                .map(|(dev_id, _)| dev_id)
                .map_err(player_error_to_listen_along_error)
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
                .map(|(_, dev_id, _)| dev_id)
                .map_err(player_error_to_listen_along_error)
        })
    }

    fn current_observation(&self, now_ms: i64) -> BoxFuture<'_, OwnPlayerObservation> {
        Box::pin(async move {
            let snap = self.player.snapshot().await;
            player_snapshot_to_observation(&snap, now_ms)
        })
    }
}

impl SleepTimerPlayer for HubPlayerAdapter {
    fn snapshot(&self) -> SleepTimerFuture<'_, PlayerSnapshot> {
        Box::pin(async move { self.player.snapshot().await })
    }

    fn subscribe(&self) -> broadcast::Receiver<PlayerSnapshot> {
        self.player.subscribe()
    }

    fn pause(&self) -> SleepTimerFuture<'_, Result<(), PlayerError>> {
        Box::pin(async move { self.player.pause(None).await.map(|_| ()) })
    }
}

pub(super) struct HubPartyAdapter {
    player: Arc<PlayerHub>,
    library: OnceLock<Arc<LibraryHub>>,
}

impl HubPartyAdapter {
    pub(super) fn new(player: Arc<PlayerHub>) -> Self {
        Self {
            player,
            library: OnceLock::new(),
        }
    }
}

impl PartyPlayerAdapter for HubPartyAdapter {
    fn attach_library(&self, library: Arc<LibraryHub>) {
        let _ = self.library.set(library);
    }

    fn lyrics(&self, track: PlayerTrack) -> BoxFuture<'_, Result<TrackLyrics, PlayerError>> {
        Box::pin(async move {
            let query = LyricsQuery::for_track(&track);
            self.player
                .lyrics(query, false)
                .await
                .map_err(|err| PlayerError::command_failed(err.to_string()))
        })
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
            Ok((uri, snap))
        })
    }

    fn queue_all(&self, uri: String) -> BoxFuture<'_, Result<(Vec<String>, usize), PlayerError>> {
        Box::pin(async move {
            let Some(library) = self.library.get() else {
                return Err(PlayerError::command_failed(
                    "Library is not available to resolve this playlist or album",
                ));
            };
            let target = self.player.queue_target().await;
            let (songs, total) = library
                .playable_songs(uri.trim(), MAX_QUEUED_AT_ONCE)
                .await
                .map_err(|err| PlayerError::command_failed(err.to_string()))?;
            if songs.is_empty() {
                return Err(PlayerError::invalid_input("There is nothing to play in it"));
            }
            self.player.queue_songs(target, &songs).await?;
            Ok((songs, total))
        })
    }

    fn search_tracks(
        &self,
        query: String,
        limit: usize,
    ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>> {
        Box::pin(async move {
            let session = self.player.resolve_session_only().await?;
            search_tracks(&session, &query, limit)
                .await
                .map_err(|e| PlayerError::command_failed(e.to_string()))
        })
    }

    fn lookup_track(
        &self,
        track_uri: String,
    ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>> {
        Box::pin(async move {
            let session = self.player.resolve_session_only().await?;
            lookup_track_by_uri(&session, &track_uri)
                .await
                .map_err(|e| PlayerError::command_failed(e.to_string()))
        })
    }

    fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
        Box::pin(async move { self.player.snapshot().await })
    }

    fn command(&self, command: PlayerCommand) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async move {
            let player = &self.player;
            match command {
                PlayerCommand::Play(track_uri) => {
                    let request = PlayRequest {
                        track_uri: Some(track_uri),
                        initially_paused: Some(false),
                        ..Default::default()
                    };
                    player.play(request).await.map(drop)
                }
                PlayerCommand::PlayNow(track_uri) => player.play_now(&track_uri).await.map(drop),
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
                        initially_paused: Some(false),
                        ..Default::default()
                    };
                    player.play(request).await.map(drop)
                }
                PlayerCommand::PlayQueueItem(target) => {
                    let request = PlayRequest {
                        queue_item: Some(target),
                        ..Default::default()
                    };
                    player.play(request).await.map(drop)
                }
                PlayerCommand::Pause => player.pause(None).await.map(drop),
                PlayerCommand::Resume => player.resume(None).await.map(drop),
                PlayerCommand::Next => player.next(None).await.map(drop),
                PlayerCommand::Previous => player.previous(None).await.map(drop),
                PlayerCommand::Seek(position_ms) => {
                    player.seek(position_ms, None).await.map(drop)
                }
                PlayerCommand::StopRepeatingTrack => {
                    player.set_repeat(RepeatMode::Off, None).await.map(drop)
                }
                PlayerCommand::Shuffle { enabled, smart } => {
                    let mode = ShuffleMode::new(enabled, smart);
                    player.set_shuffle(mode, None).await.map(drop)
                }
                PlayerCommand::Repeat(mode) => player.set_repeat(mode, None).await.map(drop),
                PlayerCommand::RemoveFromQueue {
                    queue_id,
                    track_uri,
                } => player
                    .remove_from_queue(&queue_id, &track_uri)
                    .await
                    .map(drop),
                PlayerCommand::MoveQueueItem(mv) => player.move_queue_item(mv).await.map(drop),
                PlayerCommand::MoveInQueue {
                    queue_id,
                    track_uri,
                    before,
                } => player
                    .move_in_queue((queue_id, track_uri), before)
                    .await
                    .map(drop),
                PlayerCommand::ClearQueue => player.clear_queue().await.map(drop),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use librespot_protocol::connect::{Cluster, DeviceInfo};
    use crate::spotify::PlayerTrack;

    /// Song number `song` starts, five seconds before the last one is over.
    fn fades_in(song: i64) -> PlayerSnapshot {
        let uri = |song: i64| format!("spotify:track:{song}");
        PlayerSnapshot {
            connected: true,
            active_device_id: Some("laptop".to_string()),
            is_playing: true,
            position_timestamp_ms: 1_000_000 + song * 195_000,
            duration_ms: 200_000,
            track: Some(PlayerTrack {
                uri: uri(song),
                name: "Song".to_string(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms: 200_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            queue_next: vec![PlayerQueueItem {
                uri: uri(song + 1),
                name: "Next".to_string(),
                item_type: "track".to_string(),
                ..Default::default()
            }],
            ..PlayerSnapshot::default()
        }
    }

    #[test]
    fn a_refused_pause_means_that_it_is_paused_already() {
        let refused = || Err(PlayerError::new(PlayerErrorCode::Refused, "No"));
        assert!(is_paused_already(refused(), true).expect("paused"));
        assert!(!is_paused_already(Ok(()), false).expect("paused now"));
        // Spotify had said so before, as it does during ads.
        assert!(is_paused_already(refused(), false).is_err());
        assert!(is_paused_already(Err(PlayerError::offline("No answer")), true).is_err());
    }

    #[test]
    fn a_playlist_goes_on_mixed_from_where_it_is() {
        const MINE: &str = "spotify:playlist:mine";
        let mut snap = fades_in(1);
        snap.context = Some(PlayerContext {
            uri: MINE.to_string(),
            name: None,
            context_type: "playlist".to_string(),
            image_url: None,
        });
        snap.row_uid = Some("4a18".to_string());
        let now_ms = snap.position_timestamp_ms + 30_000;
        let request = mixing_now(&snap, MINE, now_ms).expect("a request");
        assert_eq!(request.context_uri.as_deref(), Some(MINE));
        assert_eq!(request.track_uri.as_deref(), Some("spotify:track:1"));
        assert_eq!(request.skip_to_uid.as_deref(), Some("4a18"), "it may be another edition");
        assert_eq!(request.position_ms, Some(30_000));
        assert_eq!(request.device_id.as_deref(), Some("laptop"));
        assert_eq!(request.initially_paused, Some(false));

        // What was paused stays paused.
        pause_shown(&mut snap, false, now_ms);
        let request = mixing_now(&snap, MINE, now_ms + 60_000).expect("a request");
        assert_eq!((request.position_ms, request.initially_paused), (Some(30_000), Some(true)));

        // Another playlist, a song from the queue, or nothing at all: the music is left alone.
        assert_eq!(mixing_now(&snap, "spotify:playlist:other", now_ms), None);
        for source in [TrackSource::Queue, TrackSource::SmartShuffle] {
            let snap = PlayerSnapshot { source, smart_shuffle: true, ..snap.clone() };
            assert_eq!(mixing_now(&snap, MINE, now_ms), None);
            // No longer mixing works in the middle of any song.
            assert_eq!(has_loaded(&snap, MINE).as_deref(), Some("laptop"));
        }
        snap.active_device_id = None;
        assert_eq!(has_loaded(&snap, MINE), None);
    }

    #[test]
    fn a_song_that_stood_still_stays_where_it_was() {
        let shown = PlayerSnapshot {
            is_playing: true,
            position_ms: 10_000,
            position_timestamp_ms: 1_000,
            duration_ms: 60_000,
            ..PlayerSnapshot::default()
        };
        for (was_paused, position_ms) in [(false, 15_000), (true, 10_000)] {
            let mut shown = shown.clone();
            pause_shown(&mut shown, was_paused, 6_000);
            assert!(shown.is_paused && !shown.is_playing);
            assert_eq!(shown.position_ms, position_ms);
        }
    }

    #[test]
    fn resume_loads_the_remembered_song_on_an_empty_player() {
        let mut shown = fades_in(0);
        shown.active_device_id = None;
        shown.context = Some(PlayerContext::liked_songs());
        shown.position_ms = 42_000;
        pause_shown(&mut shown, true, 1_000);
        let mut here = SoloistPlaybackSnapshot {
            logged_in: true,
            status: "idle".to_string(),
            ..Default::default()
        };
        let request = load_on_resume(&shown, "here", Some(&here), 5_000).unwrap();
        assert_eq!(request.device_id.as_deref(), Some("here"));
        assert_eq!(request.track_uri.as_deref(), Some("spotify:track:0"));
        assert_eq!(request.context_uri.as_deref(), Some(LIKED_SONGS_URI));
        assert_eq!(request.position_ms, Some(42_000));
        assert_eq!(request.initially_paused, Some(false));
        assert_eq!(load_on_resume(&shown, "here", None, 5_000), Some(request.clone()));

        // Activation may have finished, but the new player still has no song.
        shown.active_device_id = Some("here".to_string());
        here.is_active = true;
        assert_eq!(load_on_resume(&shown, "here", Some(&here), 5_000), Some(request));
        assert_eq!(load_on_resume(&shown, "here", None, 5_000), None);

        // Keep the queue of an already loaded player. Never copy a phone's song here.
        here.status = "paused".to_string();
        here.track_uri = Some("spotify:track:0".to_string());
        assert_eq!(load_on_resume(&shown, "here", Some(&here), 5_000), None);
        here.is_active = false;
        shown.active_device_id = Some("phone".to_string());
        assert_eq!(load_on_resume(&shown, "here", Some(&here), 5_000), None);
    }

    #[tokio::test]
    async fn a_delayed_pause_reply_cannot_pause_the_new_output() {
        let hub = PlayerHub::new(false);
        hub.publish(fades_in(1)).await;
        let confirmed = hub.subscribe_confirmed();
        let mut next = fades_in(2);
        next.active_device_id = Some("speaker".into());
        hub.publish(next).await;
        let shown = hub
            .update_after(confirmed, |snap, now| pause_shown(snap, false, now))
            .await;
        assert!(shown.is_playing && !shown.is_paused);
        assert!(hub.snapshot().await.is_playing);
    }

    #[tokio::test]
    async fn personal_queue_clear_and_album_lookup_cannot_cross_into_a_speaker() {
        let hub = PlayerHub::new(false);
        hub.set_session(Some(Session::new(Default::default(), None)))
            .await;
        let jam = Arc::new(SpotifyJam::default());
        hub.attach_spotify_jam(jam.clone());
        let mut phone = fades_in(1);
        phone.queue_next[0].is_queued = true;
        phone.queue_next[0].queue_id = Some("mine".into());
        phone.queued = 1;
        hub.publish(phone).await;
        let album_target = hub.queue_target().await;
        let lock = hub.queue_changed.lock().await;
        let clear = hub.clear_queue();
        tokio::pin!(clear);
        assert!(futures_util::poll!(&mut clear).is_pending());
        assert_eq!(hub.snapshot().await.queued, 0);
        jam.set_active(
            crate::spotify::social_connect::SocialConnectSession {
                session_id: "one".into(),
                is_listening: Some(false),
                host_active_device_id: Some("speaker".into()),
                queue_only_mode: Some(false),
                ..Default::default()
            },
            true,
            None,
        );
        let mut speaker = fades_in(5);
        speaker.active_device_id = Some("speaker".into());
        hub.publish(speaker.clone()).await;
        drop(lock);
        assert_eq!(clear.await.unwrap_err().code, PlayerErrorCode::Refused);
        assert_eq!(hub.snapshot().await.queue_next, speaker.queue_next);
        assert!(
            hub.queue_songs(album_target, &["spotify:track:9".into()])
                .await
                .is_err()
        );
        assert!(!hub.follows_library());
        let target = hub.queue_target().await;
        jam.set_queue_only_optimistic("one", true);
        let session = hub.active_session().await.unwrap();
        let clear = QueueChange {
            clear: true,
            ..Default::default()
        };
        assert!(
            hub.send_queue_change(&session, &target, clear)
                .await
                .is_err()
        );
        jam.take();
        assert!(
            hub.queue_songs(target, &["spotify:track:9".into()])
                .await
                .is_err()
        );
        assert!(hub.follows_library());
    }

    #[tokio::test]
    async fn a_stuck_phone_does_not_hold_back_the_volume_of_another_device() {
        let hub = PlayerHub::new(false);
        let phone = hub.volume_write("phone");
        let _stuck = phone.lock().await;
        assert!(hub.volume_write("phone").try_lock().is_err());
        assert!(hub.volume_write("laptop").try_lock().is_ok());
    }

    #[tokio::test]
    async fn a_queue_without_a_player_says_to_play_something_first() {
        let hub = PlayerHub::new(false);
        let session = Session::new(Default::default(), None);
        hub.set_session(Some(session.clone())).await;
        let target = hub.queue_target().await;
        let song = ["spotify:track:song".to_string()];
        let add = QueueChange { new: &song, ..Default::default() };
        let err = hub.send_queue_change(&session, &target, add).await.unwrap_err();
        assert!(err.message.contains("Play something first"), "{}", err.message);
        let clear = QueueChange { clear: true, ..Default::default() };
        assert!(!hub.send_queue_change(&session, &target, clear).await.unwrap());
    }

    #[tokio::test]
    async fn a_restricted_guest_can_pause_their_own_player_but_not_the_speaker() {
        let hub = PlayerHub::new(false);
        hub.set_session(Some(Session::new(Default::default(), None)))
            .await;
        let jam = Arc::new(SpotifyJam::default());
        hub.attach_spotify_jam(jam.clone());
        for (listens_here, code) in [
            // Nothing is open in this test, but nobody forbids it either.
            (true, PlayerErrorCode::NoActiveDevice),
            (false, PlayerErrorCode::Refused),
        ] {
            jam.set_active(
                crate::spotify::social_connect::SocialConnectSession {
                    session_id: "one".into(),
                    is_listening: Some(listens_here),
                    queue_only_mode: Some(true),
                    ..Default::default()
                },
                true,
                None,
            );
            assert_eq!(hub.pause(None).await.unwrap_err().code, code);
            assert_eq!(hub.resume(None).await.unwrap_err().code, code);
            assert_eq!(hub.toggle(None).await.unwrap_err().code, code);
            let skipped = hub.next(None).await.unwrap_err();
            assert_eq!(skipped.code, PlayerErrorCode::Refused);
        }
    }

    /// Somebody else's Jam, heard on a device of our own, with one song of theirs in our queue.
    async fn listens_to_a_jam() -> (PlayerHub, Arc<SpotifyJam>) {
        let hub = PlayerHub::new(false);
        hub.set_session(Some(Session::new(Default::default(), None)))
            .await;
        let jam = Arc::new(SpotifyJam::default());
        hub.attach_spotify_jam(jam.clone());
        jam.set_active(
            crate::spotify::social_connect::SocialConnectSession {
                session_id: "one".into(),
                is_listening: Some(true),
                queue_only_mode: Some(false),
                ..Default::default()
            },
            true,
            Some("here".into()),
        );
        let mut player = fades_in(1);
        player.active_device_id = Some("here".into());
        player.queue_next[0].is_queued = true;
        player.queue_next[0].queue_id = Some("theirs".into());
        player.queued = 1;
        hub.publish(player).await;
        (hub, jam)
    }

    #[tokio::test]
    async fn what_a_listener_plays_goes_to_the_jam_and_not_to_their_own_player() {
        let (hub, jam) = listens_to_a_jam().await;
        let goal = hub.goal("here").await;
        assert_eq!(goal.jam.as_deref(), Some("one"));
        assert!(hub.local_soloist_for(&goal).await.is_none());
        assert_eq!(hub.goal("kitchen").await, "kitchen".into());
        // The DJ of our own player would play for nobody else.
        assert!(!hub.starts_dj_with_words("here").await);
        jam.take();
        assert_eq!(hub.goal("here").await, "here".into());
    }

    #[tokio::test]
    async fn the_songs_of_a_jam_leave_the_queue_when_it_is_over() {
        let (hub, jam) = listens_to_a_jam().await;
        hub.tidy_up_after_jam().await;
        assert_eq!(hub.snapshot().await.queued, 1, "not while it goes on");
        jam.take();
        hub.tidy_up_after_jam().await;
        assert_eq!(hub.snapshot().await.queued, 1, "Spotify may do it by itself");

        tokio::time::sleep(hub.tidy_up_due_in().unwrap()).await;
        let lock = hub.queue_changed.lock().await;
        let tidy = hub.tidy_up_after_jam();
        tokio::pin!(tidy);
        assert!(futures_util::poll!(&mut tidy).is_pending());
        assert_eq!(hub.snapshot().await.queued, 0);
        drop(lock);
    }

    #[tokio::test]
    async fn songs_of_our_own_stay_when_those_of_a_jam_go() {
        let (hub, jam) = listens_to_a_jam().await;
        let mut player = hub.snapshot().await;
        jam.take();
        let mut mine = player.queue_next[0].clone();
        mine.uri = "spotify:track:mine".into();
        mine.queue_id = Some("mine".into());
        player.queue_next.insert(1, mine);
        player.queued = 2;
        hub.publish(player).await;
        tokio::time::sleep(hub.tidy_up_due_in().unwrap()).await;
        let lock = hub.queue_changed.lock().await;
        let tidy = hub.tidy_up_after_jam();
        tokio::pin!(tidy);
        assert!(futures_util::poll!(&mut tidy).is_pending());
        let left = hub.snapshot().await;
        assert_eq!(left.queued_songs(), [("mine".to_string(), "spotify:track:mine".to_string())]);
        drop(lock);
    }

    #[tokio::test(start_paused = true)]
    async fn the_speaker_of_a_left_jam_is_asked_about_again_without_any_news() {
        let hub = PlayerHub::new(false);
        let jam = Arc::new(SpotifyJam::default());
        hub.attach_spotify_jam(jam.clone());
        let long = Duration::from_secs(600);
        assert!(tokio::time::timeout(long, hub.refresh_due()).await.is_err());
        jam.set_active(
            crate::spotify::social_connect::SocialConnectSession {
                session_id: "one".into(),
                is_listening: Some(false),
                host_active_device_id: Some("kitchen".into()),
                ..Default::default()
            },
            true,
            None,
        );
        jam.take();
        assert!(tokio::time::timeout(long, hub.refresh_due()).await.is_ok());
    }

    #[tokio::test]
    async fn own_listener_queue_ignores_a_clear_from_before_joining() {
        let hub = PlayerHub::new(false);
        hub.set_session(Some(Session::new(Default::default(), None)))
            .await;
        let jam = Arc::new(SpotifyJam::default());
        hub.attach_spotify_jam(jam.clone());
        let mut now = fades_in(1);
        now.queue_next[0].is_queued = true;
        now.queue_next[0].queue_id = Some("mine".into());
        now.queued = 1;
        hub.publish(now.clone()).await;
        let lock = hub.queue_changed.lock().await;
        let clear = hub.clear_queue();
        tokio::pin!(clear);
        assert!(futures_util::poll!(&mut clear).is_pending());
        assert_eq!(hub.snapshot().await.queued, 0);
        jam.set_active(
            crate::spotify::social_connect::SocialConnectSession {
                session_id: "one".into(),
                is_listening: Some(true),
                queue_only_mode: Some(false),
                ..Default::default()
            },
            true,
            None,
        );
        now.queue_next[0].queue_id = Some("theirs".into());
        hub.publish(now.clone()).await;
        drop(lock);
        assert!(clear.await.is_err());
        assert_eq!(hub.snapshot().await.queue_next, now.queue_next);
        assert!(!hub.has_active_clear_queue());
        assert!(hub.unwanted_songs().is_empty());
    }

    #[tokio::test]
    async fn delayed_queue_commands_recheck_permissions_and_do_not_retry_a_departed_jam() {
        let hub = PlayerHub::new(false);
        hub.set_session(Some(Session::new(Default::default(), None)))
            .await;
        let jam = Arc::new(SpotifyJam::default());
        hub.attach_spotify_jam(jam.clone());
        jam.set_active(
            crate::spotify::social_connect::SocialConnectSession {
                session_id: "one".into(),
                is_listening: Some(false),
                host_active_device_id: Some("laptop".into()),
                queue_only_mode: Some(false),
                ..Default::default()
            },
            true,
            None,
        );
        hub.publish(fades_in(1)).await;
        let lock = hub.queue_changed.lock().await;
        let skip = hub.play(PlayRequest {
            queue_item: Some(spotify_player::QueueTarget {
                uri: "spotify:track:2".into(),
                index: 0,
                uid: None,
            }),
            ..Default::default()
        });
        let play = hub.play_now("spotify:track:2");
        tokio::pin!(skip, play);
        assert!(futures_util::poll!(&mut skip).is_pending());
        assert!(futures_util::poll!(&mut play).is_pending());
        jam.set_queue_only_optimistic("one", true);
        drop(lock);
        assert_eq!(skip.await.unwrap_err().code, PlayerErrorCode::CommandFailed);
        assert_eq!(play.await.unwrap_err().code, PlayerErrorCode::CommandFailed);
        let target = hub.queue_target().await;
        assert!(hub.check_jam(&target).is_err());
        jam.set_queue_only_optimistic("one", false);
        assert!(hub.check_jam(&target).is_ok());

        // The host moves on while a song waits, and Connect still shows the old speaker.
        let lock = hub.queue_changed.lock().await;
        let add = hub.add_to_queue("spotify:track:3", None);
        tokio::pin!(add);
        assert!(futures_util::poll!(&mut add).is_pending());
        let mut moved = jam.active().unwrap().session;
        moved.host_active_device_id = Some("kitchen".into());
        jam.apply_fetched_session(Some(moved.clone()), false, jam.revision());
        drop(lock);
        let err = add.await.unwrap_err();
        assert!(err.message.contains("another speaker"), "{}", err.message);
        moved.host_active_device_id = Some("laptop".into());
        jam.apply_fetched_session(Some(moved), false, jam.revision());

        let lock = hub.queue_changed.lock().await;
        let add = hub.add_to_queue("spotify:track:3", None);
        tokio::pin!(add);
        assert!(futures_util::poll!(&mut add).is_pending());
        jam.take();
        drop(lock);
        assert_eq!(add.await.unwrap_err().code, PlayerErrorCode::CommandFailed);
    }

    #[tokio::test]
    async fn leaving_while_a_speaker_clear_waits_cannot_clear_the_personal_queue() {
        let hub = PlayerHub::new(false);
        hub.set_session(Some(Session::new(Default::default(), None)))
            .await;
        let jam = Arc::new(SpotifyJam::default());
        hub.attach_spotify_jam(jam.clone());
        jam.set_active(
            crate::spotify::social_connect::SocialConnectSession {
                session_id: "one".into(),
                is_listening: Some(false),
                host_active_device_id: Some("laptop".into()),
                queue_only_mode: Some(false),
                ..Default::default()
            },
            true,
            None,
        );
        hub.publish(fades_in(1)).await;
        let lock = hub.queue_changed.lock().await;
        let clear = hub.clear_queue();
        tokio::pin!(clear);
        assert!(futures_util::poll!(&mut clear).is_pending());
        jam.take();
        assert!(hub.snapshot().await.active_device_id.is_none());
        assert!(hub.resolve_output(Some("laptop")).await.is_err());
        let mut personal = fades_in(2);
        personal.active_device_id = Some("phone".into());
        hub.publish(personal).await;
        drop(lock);
        assert_eq!(clear.await.unwrap_err().code, PlayerErrorCode::Refused);
        assert!(!hub.has_active_clear_queue());
        assert_eq!(hub.snapshot().await.track, fades_in(2).track);
    }

    #[tokio::test(start_paused = true)]
    async fn the_dj_is_loaded_once_its_first_clip_is_there() {
        let dj = |mix: &str, song: i64| PlayerSnapshot {
            dj: Some(DjNow { mix: mix.to_string(), ..Default::default() }),
            ..fades_in(song)
        };
        for last in [fades_in(1), dj("last", 1)] {
            let (tx, mut changes) = broadcast::channel(8);
            for player in [fades_in(1), dj("last", 1), dj("new", 1), fades_in(2), dj("new", 3)] {
                tx.send(player).unwrap();
            }
            tx.send(dj("newer", 4)).unwrap();
            assert_eq!(loaded_dj(&mut changes, &last).await.unwrap().mix, "new");
            assert_eq!(changes.recv().await.unwrap().dj.unwrap().mix, "newer");
        }
    }

    #[tokio::test]
    async fn the_dj_starts_with_words_on_a_soloist_of_another_machine() {
        // Nothing is attached here, as on a server that a desktop app with its own player shows.
        let hub = PlayerHub::new(false);
        let mut cluster = Cluster { active_device_id: "laptop".to_string(), ..Default::default() };
        for (id, brand) in [("laptop", "Soloist"), ("phone", "apple")] {
            let device = DeviceInfo {
                can_play: true,
                device_id: id.to_string(),
                brand: brand.to_string(),
                ..Default::default()
            };
            cluster.device.insert(id.to_string(), device);
        }
        hub.publish(spotify_player::cluster_to_player_snapshot(&cluster, "server", 0)).await;

        assert!(hub.starts_dj_with_words("laptop").await);
        assert!(!hub.starts_dj_with_words("phone").await);
        assert!(!hub.starts_dj_with_words("gone").await);
    }

    #[tokio::test]
    async fn activation_reaches_the_dock_before_a_song_is_loaded() {
        let hub = PlayerHub::new(false);
        let mut shown = fades_in(0);
        shown.active_device_id = None;
        pause_shown(&mut shown, true, 1_000);
        shown.devices.push(crate::spotify::PlayerDevice {
            id: "here".to_string(),
            name: "bside".to_string(),
            device_type: "computer".to_string(),
            is_active: false,
            is_private_session: false,
            is_social_connect: false,
            is_restricted: false,
            is_offline: false,
            supports_volume: true,
            volume_percent: 0,
            volume_raw: 0,
            volume_steps: 64,
            is_soloist: false,
        });
        hub.publish(shown.clone()).await;
        let mut updates = hub.subscribe();
        let mut confirmed = hub.subscribe_confirmed();
        let mut soloist = SoloistStateSnapshot::unavailable();
        soloist.device_id = Some("here".to_string());
        soloist.playback.logged_in = true;
        soloist.playback.is_active = true;
        soloist.playback.volume_percent = Some(61);
        hub.apply_soloist_snapshot(&soloist).await;
        let selected = updates.try_recv().unwrap();
        assert_eq!(selected.active_device_id.as_deref(), Some("here"));
        assert!(selected.devices[0].is_active);
        assert_eq!(selected.devices[0].volume_percent, 61);
        assert!(selected.is_paused && !selected.is_playing);
        assert!(confirmed.try_recv().is_err());

        // A stale playing flag must not survive confirmation that the selected player is idle.
        let mut stale = selected;
        stale.is_playing = true;
        stale.is_paused = false;
        hub.publish(stale).await;
        hub.apply_soloist_snapshot(&soloist).await;
        assert!(!hub.snapshot().await.is_playing);

        shown.active_device_id = Some("phone".to_string());
        hub.publish(shown).await;
        hub.apply_soloist_snapshot(&soloist).await;
        let remote = hub.snapshot().await;
        assert_eq!(remote.active_device_id.as_deref(), Some("phone"));
        assert!(!remote.devices[0].is_active);
    }

    #[test]
    fn a_player_that_does_not_go_on_is_told_what_to_play() {
        let refused = PlayerError::new(PlayerErrorCode::Refused, "No");
        let mut shown = fades_in(0);
        shown.active_device_id = Some("here".to_string());
        shown.is_playing = false;
        shown.is_paused = true;
        shown.position_ms = 42_000;
        let request = play_instead(&shown, "here", &refused, 1_000).expect("the song");
        assert_eq!(request.track_uri.as_deref(), Some("spotify:track:0"));
        assert_eq!(request.position_ms, Some(42_000));
        assert_eq!(request.device_id.as_deref(), Some("here"));

        // Another device plays, or nobody can be reached.
        assert!(play_instead(&shown, "there", &refused, 1_000).is_none());
        let offline = PlayerError::offline("No answer");
        assert!(play_instead(&shown, "here", &offline, 1_000).is_none());
    }

    #[tokio::test]
    async fn a_song_from_before_a_restart_does_not_play() {
        use crate::soloist::SoloistStateSnapshot;

        let hub = PlayerHub::new(false);
        let mut shown = fades_in(0);
        shown.active_device_id = Some("soloist".to_string());
        shown.position_ms = 42_000;
        hub.publish(shown).await;
        let mut soloist = SoloistStateSnapshot::unavailable();
        soloist.device_id = Some("soloist".to_string());

        // It has not said anything yet.
        hub.apply_soloist_snapshot(&soloist).await;
        assert!(hub.snapshot().await.is_playing);

        soloist.playback.logged_in = true;
        hub.apply_soloist_snapshot(&soloist).await;
        let shown = hub.snapshot().await;
        assert!(shown.is_paused && !shown.is_playing);
        assert_eq!(shown.position_ms, 42_000);

        // The music that moves to another device is not paused.
        let mut shown = fades_in(0);
        shown.active_device_id = Some("soloist".to_string());
        hub.publish(shown).await;
        soloist.playback.track_uri = Some("spotify:track:0".to_string());
        hub.apply_soloist_snapshot(&soloist).await;
        assert!(hub.snapshot().await.is_playing);
    }

    #[tokio::test]
    async fn the_player_says_where_a_song_will_end() {
        let hub = PlayerHub::new(false);
        let mut shown = hub.subscribe();
        for (song, end) in [(0, None), (1, None), (2, Some(195_000))] {
            hub.publish(fades_in(song)).await;
            assert_eq!(hub.snapshot().await.plays_until_ms, end, "song {song}");
            assert_eq!(shown.recv().await.unwrap().plays_until_ms, end);
        }
        // The first one was a surprise, so there is something to ask.
        hub.crossfade_surprise().await;

        // Whatever the last account had says nothing about the next.
        hub.set_session(None).await;
        hub.publish(fades_in(3)).await;
        assert_eq!(hub.snapshot().await.plays_until_ms, None);
    }

    #[tokio::test]
    async fn a_playlist_goes_on_in_its_order_after_a_break_and_after_changes() {
        const LIST: &str = "spotify:playlist:list";
        let hub = PlayerHub::new(false);
        let uris = |names: &str| {
            let names = names.split(' ').map(|name| format!("spotify:track:{name}"));
            names.collect::<Vec<_>>()
        };
        let plays = |song: &str| PlayerSnapshot {
            connected: true,
            track: Some(PlayerTrack {
                uri: format!("spotify:track:{song}"),
                ..Default::default()
            }),
            context: Some(PlayerContext {
                uri: LIST.to_string(),
                ..Default::default()
            }),
            source: TrackSource::Handed,
            came_from: Some("spotify:track:before".to_string()),
            ..Default::default()
        };
        // What is shown to come when the player says that.
        let shown = async |mut snapshot: PlayerSnapshot| {
            hub.observe_order(&mut snapshot);
            hub.publish(snapshot.clone()).await;
            let next = snapshot.queue_next.iter().map(|item| item.uri.replace("spotify:track:", ""));
            next.collect::<Vec<_>>().join(" ")
        };
        shown(plays("a")).await;
        hub.play_in_order("spotify:playlist:other", uris("d a c b"), false).await.unwrap();
        assert!(!hub.keeps_order_of(LIST) && !hub.keeps_order_of("spotify:playlist:other"));
        hub.play_in_order(LIST, uris("d a c b"), false).await.unwrap();
        assert_eq!(shown(plays("a")).await, "c b");

        // The connection was gone for a moment.
        shown(PlayerSnapshot::default()).await;
        assert!(hub.keeps_order_of(LIST));
        assert_eq!(shown(plays("a")).await, "c b");

        hub.follow_changes("spotify:playlist:other", uris("x"), &uris("x"), true).await;
        hub.follow_changes(LIST, uris("b c d new"), &uris("new"), false).await;
        assert_eq!(shown(plays("a")).await, "c b new", "the song that is on was taken out");
        // From now on it is the order of the playlist, and follows all of its changes.
        hub.follow_changes(LIST, uris("b c d new"), &[], true).await;
        assert_eq!(shown(plays("b")).await, "c d new");
        hub.follow_changes(LIST, uris("b new d"), &[], false).await;
        assert_eq!(shown(plays("b")).await, "new d");

        // A second preview after Undo is again an order of its own.
        hub.play_in_order(LIST, uris("b d new"), false).await.unwrap();
        let row = PlayerSnapshot { source: TrackSource::Context, ..plays("b") };
        assert_eq!(shown(row).await, "d new");
        let shuffled = PlayerSnapshot { shuffle: true, ..plays("b") };
        shown(shuffled).await;
        hub.play_in_order(LIST, uris("b d new x"), true).await.unwrap();
        assert!(hub.snapshot().await.shuffle);
        assert_eq!(shown(plays("b")).await, "d new x");

        hub.change_play_order(None);
        assert!(!hub.keeps_order_of(LIST));
        assert_eq!(shown(plays("b")).await, "");
    }

    #[tokio::test]
    async fn a_song_that_was_taken_out_of_the_queue_does_not_come_back() {
        let hub = PlayerHub::new(false);
        let with_queue = |ids: &[&str]| {
            let mut snapshot = fades_in(0);
            let queued = ids.iter().map(|id| PlayerQueueItem {
                uri: "spotify:track:twice".to_string(),
                is_queued: true,
                queue_id: Some(id.to_string()),
                ..Default::default()
            });
            snapshot.queue_next.splice(0..0, queued);
            snapshot.queued = ids.len();
            snapshot
        };
        let ids = async || {
            let snapshot = hub.snapshot().await;
            let ids: Vec<String> = snapshot.queued().filter_map(|item| item.queue_id.clone()).collect();
            (ids.join(" "), snapshot.queue_next.len())
        };
        hub.publish(with_queue(&["a", "b"])).await;
        let song = ("a".to_string(), "spotify:track:twice".to_string());
        hub.add_unwanted(std::iter::once(song));
        // The news from before the change is still on its way.
        hub.publish(with_queue(&["a", "b"])).await;
        assert_eq!(ids().await, ("b".to_string(), 2));

        // Without Spotify nothing can be taken out, so nothing looks as if it was.
        let refused = hub.remove_from_queue("b", "spotify:track:twice").await;
        assert_eq!(refused.unwrap_err().code, PlayerErrorCode::Unauthenticated);
        assert_eq!(ids().await, ("b".to_string(), 2));
    }

    #[tokio::test]
    async fn clearing_the_queue_keeps_manual_songs_hidden_until_spotify_confirms() {
        let hub = PlayerHub::new(false);
        let with_queue = |ids: &[&str]| {
            let mut snapshot = fades_in(0);
            let queued = ids.iter().map(|id| PlayerQueueItem {
                uri: format!("spotify:track:{id}"),
                is_queued: true,
                queue_id: Some((*id).to_string()),
                ..Default::default()
            });
            snapshot.queue_next.splice(0..0, queued);
            snapshot.queued = ids.len();
            snapshot
        };
        hub.publish(with_queue(&["a", "b"])).await;
        assert_eq!(hub.snapshot().await.queued, 2);

        // Without Spotify nothing can be cleared.
        let refused = hub.clear_queue().await;
        assert_eq!(refused.unwrap_err().code, PlayerErrorCode::Unauthenticated);
        assert_eq!(hub.snapshot().await.queued, 2);

        // While clear_queue is pending, stale snapshots still have their manual queue stripped
        // while keeping the upcoming playlist song intact.
        hub.lock_clear_queue().1 = Some(ClearQueue {
            version: 1,
            at: Instant::now(),
            sent: false,
        });
        hub.publish(with_queue(&["a", "b"])).await;
        let snap = hub.snapshot().await;
        assert_eq!(snap.queued, 0);
        assert_eq!(snap.queue_next.len(), 1);
        assert_eq!(snap.queue_next[0].uri, "spotify:track:1");

        // Once sent and Spotify confirms queued == 0, the override clears and later songs show.
        hub.lock_clear_queue().1.as_mut().unwrap().sent = true;
        hub.publish(with_queue(&[])).await;
        assert!(hub.lock_clear_queue().1.is_none());
        hub.publish(with_queue(&["c"])).await;
        assert_eq!(hub.snapshot().await.queued, 1);
    }

    #[tokio::test]
    async fn a_moved_queue_keeps_its_order_until_spotify_confirms_it() {
        let hub = PlayerHub::new(false);
        let song = |id: &str| (id.to_string(), format!("spotify:track:{id}"));
        let with_queue = |ids: &[&str]| {
            let mut snapshot = fades_in(0);
            let queued = ids.iter().map(|id| PlayerQueueItem {
                uri: format!("spotify:track:{id}"),
                is_queued: true,
                queue_id: Some((*id).to_string()),
                ..Default::default()
            });
            snapshot.queue_next.splice(0..0, queued);
            snapshot.queued = ids.len();
            snapshot
        };
        let ids = async || {
            hub.snapshot()
                .await
                .queued()
                .filter_map(|item| item.queue_id.clone())
                .collect::<Vec<_>>()
        };

        hub.publish(with_queue(&["a", "b", "c"])).await;
        hub.lock_queue_order().1 = Some(QueueOrder {
            plan: QueuePlan::Reorder(vec![song("c"), song("a"), song("b")]),
            version: 1,
            at: Instant::now(),
            sent: false,
        });
        // A stale snapshot from before the move keeps the dragged order, and a newly added song
        // stays at the end of the queued section.
        hub.publish(with_queue(&["a", "b", "c", "d"])).await;
        assert_eq!(ids().await, ["c", "a", "b", "d"]);

        // Once the command has been sent and Spotify reports the new order, the override clears so
        // later changes from another device are accepted immediately.
        hub.lock_queue_order().1.as_mut().unwrap().sent = true;
        hub.publish(with_queue(&["c", "a", "b"])).await;
        assert!(hub.lock_queue_order().1.is_none());
        hub.publish(with_queue(&["b", "c", "a"])).await;
        assert_eq!(ids().await, ["b", "c", "a"]);

        // Without Spotify nothing can be moved.
        let refused = hub.move_in_queue(song("a"), Some(song("b"))).await;
        assert_eq!(refused.unwrap_err().code, PlayerErrorCode::Unauthenticated);
        assert_eq!(ids().await, ["b", "c", "a"]);

        // A context-only move needs confirmation even though both manual queues are empty.
        let mut stale = fades_in(0);
        stale.queue_next = ["c1", "c2", "c3"]
            .into_iter()
            .map(|id| PlayerQueueItem {
                uri: format!("spotify:track:{id}"),
                ..Default::default()
            })
            .collect();
        stale.queued = 0;
        let mut optimistic = stale.clone();
        let moved = optimistic.queue_next.remove(2);
        optimistic.queue_next.insert(0, moved);
        hub.lock_queue_order().1 = Some(QueueOrder {
            plan: QueuePlan::Move {
                playing_uri: stale.track.as_ref().map(|t| t.uri.clone()),
                playing_instance: stale.track_instance.clone(),
                queue_next: optimistic.queue_next.clone(),
                queued: 0,
            },
            version: 2,
            at: Instant::now(),
            sent: true,
        });
        hub.publish(stale).await;
        let shown = hub.snapshot().await;
        assert_eq!(shown.queued, 0);
        assert_eq!(shown.queue_next[0].uri, "spotify:track:c3");

        assert!(hub.lock_queue_order().1.is_some());
        hub.publish(optimistic).await;
        assert!(hub.lock_queue_order().1.is_none());
        assert!(hub.snapshot().await.queue_next[0].queue_id.is_none());
    }

    #[tokio::test]
    async fn the_setting_counts_for_the_song_that_already_plays() {
        let hub = PlayerHub::new(false);
        hub.publish(fades_in(0)).await;
        let mut shown = hub.subscribe();
        hub.set_crossfade_setting(Some(8_000)).await;
        assert_eq!(shown.try_recv().unwrap().plays_until_ms, Some(192_000));
        assert_eq!(hub.snapshot().await.plays_until_ms, Some(192_000));

        // Nothing new, so nothing to tell.
        hub.set_crossfade_setting(Some(8_000)).await;
        assert!(shown.try_recv().is_err());
    }

    #[tokio::test]
    async fn soloist_snapshot_updates_exact_position_and_audio_quality() {
        use crate::soloist::quality::StreamInfo;
        use crate::soloist::{SoloistPhase, SoloistSettings, SoloistStateSnapshot};
        use crate::soloist::protocol::SoloistPlaybackSnapshot;

        let hub = PlayerHub::new(false);
        let mut base = fades_in(0);
        base.active_device_id = Some("soloist-dev-1".to_string());
        base.position_ms = 10_000;
        base.position_timestamp_ms = 1_000_000;
        hub.publish(base).await;

        let mut confirmed = hub.subscribe_confirmed();
        let mut soloist_snap = SoloistStateSnapshot::unavailable();
        soloist_snap.available = true;
        soloist_snap.phase = SoloistPhase::Ready;
        soloist_snap.device_id = Some("soloist-dev-1".to_string());
        soloist_snap.settings = SoloistSettings::default();
        soloist_snap.playback = SoloistPlaybackSnapshot {
            logged_in: true,
            is_active: true,
            status: "playing".to_string(),
            is_playing: true,
            track_uri: Some("spotify:track:0".to_string()),
            position_ms: 14_250,
            position_timestamp_ms: 1_004_250,
            playback_speed: 1.0,
            stream: StreamInfo::from_ws_quality("lossless", Some(24)),
            ..Default::default()
        };

        hub.apply_soloist_snapshot(&soloist_snap).await;

        let updated = confirmed.try_recv().expect("confirmed broadcast");
        assert_eq!(updated.position_ms, 14_250);
        assert_eq!(updated.position_timestamp_ms, 1_004_250);
        assert_eq!(
            updated.audio_quality.as_ref().map(|q| q.label.as_str()),
            Some("FLAC 24-bit / 44.1 kHz")
        );
    }

    #[tokio::test]
    async fn a_song_that_a_mix_starts_in_the_middle_does_not_count_from_the_start() {
        use crate::soloist::SoloistStateSnapshot;
        use crate::soloist::protocol::SoloistPlaybackSnapshot;

        let hub = PlayerHub::new(false);
        let start_ms = Utc::now().timestamp_millis() - 3_000;
        let came_in = PlayerSnapshot {
            active_device_id: Some("soloist-dev-1".to_string()),
            position_ms: 9_880,
            position_timestamp_ms: start_ms,
            skipped_intro_ms: 9_880,
            ..fades_in(0)
        };
        hub.publish(came_in).await;

        let mut soloist = SoloistStateSnapshot::unavailable();
        soloist.device_id = Some("soloist-dev-1".to_string());
        soloist.playback = SoloistPlaybackSnapshot {
            is_active: true,
            status: "playing".to_string(),
            is_playing: true,
            track_uri: Some("spotify:track:0".to_string()),
            position_ms: 20,
            position_timestamp_ms: start_ms,
            playback_speed: 1.0,
            ..Default::default()
        };
        let place = async || {
            let shown = hub.snapshot().await;
            shown.estimated_position_ms(Utc::now().timestamp_millis())
        };
        let is_near = |position_ms: i64, wanted_ms: i64| (position_ms - wanted_ms).abs() < 500;
        hub.apply_soloist_snapshot(&soloist).await;
        assert!(is_near(place().await, 12_880));

        // It stops there, and the player still counts from 0.
        let stopped = SoloistPlaybackSnapshot {
            status: "paused".to_string(),
            is_playing: false,
            is_paused: true,
            position_ms: 3_020,
            position_timestamp_ms: start_ms + 3_000,
            ..soloist.playback.clone()
        };
        let playing = std::mem::replace(&mut soloist.playback, stopped);
        hub.apply_soloist_snapshot(&soloist).await;
        assert!(is_near(place().await, 12_880));

        // Somebody goes back to the start, and there it is right.
        soloist.playback = SoloistPlaybackSnapshot {
            position_ms: 0,
            position_timestamp_ms: start_ms + 3_000,
            ..playing
        };
        hub.apply_soloist_snapshot(&soloist).await;
        assert!(is_near(place().await, 0));
    }

    #[tokio::test]
    async fn smart_shuffle_is_there_once_spotify_said_so() {
        let hub = PlayerHub::new(false);
        let plays = |uri: &str| PlayerSnapshot {
            context: Some(PlayerContext {
                uri: uri.to_string(),
                name: Some("Mine".to_string()),
                ..PlayerContext::liked_songs()
            }),
            ..fades_in(0)
        };
        let is_offered = async || hub.snapshot().await.restrictions.can_smart_shuffle;
        let learn = async |uri: &str, is_offered: bool, plays_as: Option<&str>| {
            let answer = SmartShuffle {
                is_offered,
                plays_as: plays_as.map(str::to_string),
            };
            hub.learn_smart_shuffle(uri.to_string(), answer).await;
        };

        hub.publish(plays("spotify:playlist:mine")).await;
        assert!(!is_offered().await);
        assert_eq!(hub.unknown_smart_shuffles().await, ["spotify:playlist:mine", LIKED_SONGS_URI]);
        learn(LIKED_SONGS_URI, true, Some("spotify:playlist:mirror")).await;
        assert_eq!(hub.unknown_smart_shuffles().await, ["spotify:playlist:mine"]);
        learn("spotify:playlist:mine", false, None).await;
        assert!(!is_offered().await);
        assert!(hub.unknown_smart_shuffles().await.is_empty());

        // A no is asked again after a while, a yes is not.
        for (_, until) in hub.lock_smart_shuffles().values_mut() {
            *until = Instant::now();
        }
        assert_eq!(hub.unknown_smart_shuffles().await, ["spotify:playlist:mine"]);
        learn("spotify:playlist:mine", true, None).await;
        assert!(is_offered().await);
        assert!(hub.unknown_smart_shuffles().await.is_empty());

        hub.publish(plays("spotify:album:some")).await;
        assert!(!is_offered().await);
        assert!(hub.unknown_smart_shuffles().await.is_empty());

        // Liked Songs are played under another address then, and stay Liked Songs.
        hub.publish(plays("spotify:playlist:mirror")).await;
        assert_eq!(hub.snapshot().await.context, Some(PlayerContext::liked_songs()));
        assert!(is_offered().await);
    }

    #[tokio::test]
    async fn a_song_that_waits_for_data_in_soloist_is_still_played() {
        use crate::soloist::SoloistStateSnapshot;

        let hub = PlayerHub::new(false);
        let mut base = fades_in(0);
        base.active_device_id = Some("soloist-dev-1".to_string());
        hub.publish(base).await;
        let mut soloist = SoloistStateSnapshot::unavailable();
        soloist.device_id = Some("soloist-dev-1".to_string());
        for (kind, status) in [("device_changed", ""), ("playback_changed", "buffering")] {
            soloist.playback.track_uri = Some("spotify:track:0".to_string());
            soloist.playback.apply_event(
                &serde_json::json!({ "type": kind, "is_active": true, "status": status }),
                1_000,
            );
        }
        hub.apply_soloist_snapshot(&soloist).await;
        let shown = hub.snapshot().await;
        // A Jam would take anything else for a pause.
        assert!(shown.is_playing && shown.is_buffering && !shown.is_paused);
    }
}
