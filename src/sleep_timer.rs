use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;

use crate::spotify::{PlayerError, PlayerSnapshot};

pub type SleepTimerFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Minimum supported duration for a sleep timer (1 second, primarily useful in tests).
pub const MIN_DURATION_MS: i64 = 1_000;
/// Maximum supported duration for a sleep timer (24 hours).
pub const MAX_DURATION_MS: i64 = 24 * 60 * 60 * 1_000;
/// Maximum minutes accepted via the `minutes` field (24 hours).
pub const MAX_MINUTES: u32 = 24 * 60;
/// Pause slightly before the reported track end so the next track does not bleed in.
const END_OF_TRACK_LEAD_MS: i64 = 250;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SleepTimerMode {
    Duration,
    EndOfTrack,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SleepTimerState {
    pub active: bool,
    pub mode: Option<SleepTimerMode>,
    /// Epoch milliseconds when a `duration` timer will fire.
    pub ends_at_ms: Option<i64>,
    /// Remaining milliseconds as of `updated_at_ms` for a `duration` timer.
    pub remaining_ms: Option<i64>,
    /// Original duration in milliseconds for a `duration` timer.
    pub duration_ms: Option<i64>,
    /// Track URI waited on in `end_of_track` mode.
    pub track_uri: Option<String>,
    /// Track name waited on in `end_of_track` mode.
    pub track_name: Option<String>,
    /// Epoch milliseconds when this state snapshot was produced.
    pub updated_at_ms: i64,
}

impl SleepTimerState {
    pub fn inactive(now_ms: i64) -> Self {
        Self {
            active: false,
            mode: None,
            ends_at_ms: None,
            remaining_ms: None,
            duration_ms: None,
            track_uri: None,
            track_name: None,
            updated_at_ms: now_ms,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SleepTimerError {
    InvalidDuration(String),
    NoActiveTrack,
}

impl std::fmt::Display for SleepTimerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidDuration(msg) => f.write_str(msg),
            Self::NoActiveTrack => f.write_str("Nothing is playing right now"),
        }
    }
}

impl std::error::Error for SleepTimerError {}

/// Playback adapter used by [`SleepTimerManager`] so production, demo, and unit tests can share
/// the exact same timer state machine.
pub trait SleepTimerPlayer: Send + Sync {
    fn snapshot(&self) -> SleepTimerFuture<'_, PlayerSnapshot>;
    fn subscribe(&self) -> broadcast::Receiver<PlayerSnapshot>;
    fn pause(&self) -> SleepTimerFuture<'_, Result<(), PlayerError>>;
}

#[derive(Clone)]
enum ActiveTimer {
    Duration {
        ends_at_ms: i64,
        duration_ms: i64,
    },
    EndOfTrack {
        track_uri: String,
        track_name: String,
    },
}

impl ActiveTimer {
    fn to_state(&self, now_ms: i64) -> SleepTimerState {
        match self {
            Self::Duration {
                ends_at_ms,
                duration_ms,
            } => SleepTimerState {
                active: true,
                mode: Some(SleepTimerMode::Duration),
                ends_at_ms: Some(*ends_at_ms),
                remaining_ms: Some((*ends_at_ms - now_ms).max(0)),
                duration_ms: Some(*duration_ms),
                track_uri: None,
                track_name: None,
                updated_at_ms: now_ms,
            },
            Self::EndOfTrack {
                track_uri,
                track_name,
            } => SleepTimerState {
                active: true,
                mode: Some(SleepTimerMode::EndOfTrack),
                ends_at_ms: None,
                remaining_ms: None,
                duration_ms: None,
                track_uri: Some(track_uri.clone()),
                track_name: Some(track_name.clone()),
                updated_at_ms: now_ms,
            },
        }
    }
}

#[derive(Default)]
struct Inner {
    generation: u64,
    active: Option<ActiveTimer>,
    task: Option<JoinHandle<()>>,
}

pub struct SleepTimerManager {
    player: Arc<dyn SleepTimerPlayer>,
    inner: Arc<Mutex<Inner>>,
    tx: broadcast::Sender<SleepTimerState>,
}

impl Drop for SleepTimerManager {
    fn drop(&mut self) {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(task) = guard.task.take() {
            task.abort();
        }
    }
}

impl SleepTimerManager {
    pub fn new(player: Arc<dyn SleepTimerPlayer>) -> Self {
        let (tx, _rx) = broadcast::channel(32);
        Self {
            player,
            inner: Arc::new(Mutex::new(Inner::default())),
            tx,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<SleepTimerState> {
        self.tx.subscribe()
    }

    pub fn state(&self) -> SleepTimerState {
        let now_ms = Utc::now().timestamp_millis();
        let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        match &guard.active {
            Some(active) => active.to_state(now_ms),
            None => SleepTimerState::inactive(now_ms),
        }
    }

    /// Starts or replaces a duration-based sleep timer.
    pub fn set_duration(&self, duration_ms: i64) -> Result<SleepTimerState, SleepTimerError> {
        if !(MIN_DURATION_MS..=MAX_DURATION_MS).contains(&duration_ms) {
            return Err(SleepTimerError::InvalidDuration(format!(
                "Sleep timer duration must be between 1 and {MAX_MINUTES} minutes"
            )));
        }

        let now_ms = Utc::now().timestamp_millis();
        let ends_at_ms = now_ms + duration_ms;
        let deadline = Instant::now() + Duration::from_millis(duration_ms as u64);
        let active = ActiveTimer::Duration {
            ends_at_ms,
            duration_ms,
        };
        let state = active.to_state(now_ms);

        let inner = Arc::clone(&self.inner);
        let player = Arc::clone(&self.player);
        let tx = self.tx.clone();

        {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(prev) = guard.task.take() {
                prev.abort();
            }
            guard.generation = guard.generation.wrapping_add(1);
            let generation = guard.generation;
            guard.active = Some(active);
            guard.task = Some(tokio::spawn(async move {
                tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
                if !clear_if_current(&inner, generation, &tx) {
                    return;
                }
                if let Err(err) = player.pause().await {
                    log::warn!("Sleep timer could not pause playback: {err}");
                }
            }));
        }

        let _ = self.tx.send(state.clone());
        Ok(state)
    }

    /// Starts or replaces an end-of-track sleep timer for the currently loaded track.
    pub async fn set_end_of_track(&self) -> Result<SleepTimerState, SleepTimerError> {
        // Subscribe before reading the snapshot so a track transition right after cannot be missed.
        let mut rx = self.player.subscribe();
        let initial = self.player.snapshot().await;
        let Some(track) = initial.track.clone() else {
            return Err(SleepTimerError::NoActiveTrack);
        };

        let now_ms = Utc::now().timestamp_millis();
        let active = ActiveTimer::EndOfTrack {
            track_uri: track.uri.clone(),
            track_name: track.name.clone(),
        };
        let state = active.to_state(now_ms);

        let inner = Arc::clone(&self.inner);
        let player = Arc::clone(&self.player);
        let tx = self.tx.clone();
        let target_uri = track.uri;

        {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(prev) = guard.task.take() {
                prev.abort();
            }
            guard.generation = guard.generation.wrapping_add(1);
            let generation = guard.generation;
            guard.active = Some(active);
            guard.task = Some(tokio::spawn(async move {
                watch_end_of_track(initial, &target_uri, &mut rx, &player, &inner, generation, &tx)
                    .await;
            }));
        }

        let _ = self.tx.send(state.clone());
        Ok(state)
    }

    /// Cancels any active sleep timer and broadcasts the inactive state if one was running.
    pub fn cancel(&self) -> SleepTimerState {
        let now_ms = Utc::now().timestamp_millis();
        let state = SleepTimerState::inactive(now_ms);
        let was_active = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            guard.generation = guard.generation.wrapping_add(1);
            if let Some(prev) = guard.task.take() {
                prev.abort();
            }
            guard.active.take().is_some()
        };
        if was_active {
            let _ = self.tx.send(state.clone());
        }
        state
    }
}

fn clear_if_current(
    inner: &Mutex<Inner>,
    generation: u64,
    tx: &broadcast::Sender<SleepTimerState>,
) -> bool {
    let cleared = {
        let mut guard = inner.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.generation != generation || guard.active.is_none() {
            return false;
        }
        guard.active = None;
        guard.task = None;
        true
    };
    if cleared {
        let _ = tx.send(SleepTimerState::inactive(Utc::now().timestamp_millis()));
    }
    cleared
}

fn remaining_until_track_end(snap: &PlayerSnapshot, now_ms: i64) -> Option<Duration> {
    if !snap.is_playing || snap.is_paused || snap.is_buffering {
        return None;
    }
    let end_ms = snap
        .plays_until_ms
        .filter(|&u| u > 0)
        .unwrap_or_else(|| {
            if snap.duration_ms > 0 {
                snap.duration_ms
            } else {
                snap.track.as_ref().map_or(0, |t| t.duration_ms)
            }
        });
    if end_ms <= 0 {
        return None;
    }
    let pos_ms = snap.estimated_position_ms(now_ms);
    let target_ms = if end_ms > 2_000 {
        end_ms.saturating_sub(END_OF_TRACK_LEAD_MS)
    } else {
        end_ms
    };
    let remaining_track_ms = (target_ms - pos_ms).max(0) as f64;
    let speed = if snap.playback_speed.is_finite() && snap.playback_speed > 0.0 {
        snap.playback_speed
    } else {
        1.0
    };
    let wall_ms = (remaining_track_ms / speed).ceil() as u64;
    Some(Duration::from_millis(wall_ms))
}

fn track_looped(prev_max_pos_ms: i64, next: &PlayerSnapshot) -> bool {
    if !next.is_playing || next.is_paused {
        return false;
    }
    let duration_ms = if next.duration_ms > 0 {
        next.duration_ms
    } else {
        next.track.as_ref().map_or(0, |t| t.duration_ms)
    };
    if duration_ms <= 0 {
        return false;
    }
    let near_end = (duration_ms * 3 / 4).max(duration_ms.saturating_sub(10_000));
    prev_max_pos_ms >= near_end && next.position_ms < 3_000
}

async fn watch_end_of_track(
    mut current: PlayerSnapshot,
    target_uri: &str,
    rx: &mut broadcast::Receiver<PlayerSnapshot>,
    player: &Arc<dyn SleepTimerPlayer>,
    inner: &Mutex<Inner>,
    generation: u64,
    tx: &broadcast::Sender<SleepTimerState>,
) {
    let mut max_seen_pos_ms = current.estimated_position_ms(Utc::now().timestamp_millis());

    loop {
        let current_uri = current.track.as_ref().map(|t| t.uri.as_str());
        if current_uri != Some(target_uri) {
            if clear_if_current(inner, generation, tx)
                && current.is_playing
                && !current.is_paused
                && let Err(err) = player.pause().await
            {
                log::warn!("Sleep timer could not pause playback at end of track: {err}");
            }
            return;
        }

        let now_ms = Utc::now().timestamp_millis();
        max_seen_pos_ms = max_seen_pos_ms.max(current.estimated_position_ms(now_ms));

        let next_snap = match remaining_until_track_end(&current, now_ms) {
            Some(wait) => {
                tokio::select! {
                    () = tokio::time::sleep(wait) => {
                        if clear_if_current(inner, generation, tx)
                            && let Err(err) = player.pause().await
                        {
                            log::warn!("Sleep timer could not pause playback at end of track: {err}");
                        }
                        return;
                    }
                    recv = rx.recv() => recv,
                }
            }
            None => rx.recv().await,
        };

        match next_snap {
            Ok(snap) => {
                let same_track = snap.track.as_ref().map(|t| t.uri.as_str()) == Some(target_uri);
                if same_track && track_looped(max_seen_pos_ms, &snap) {
                    if clear_if_current(inner, generation, tx)
                        && let Err(err) = player.pause().await
                    {
                        log::warn!("Sleep timer could not pause looped track: {err}");
                    }
                    return;
                }
                current = snap;
            }
            Err(broadcast::error::RecvError::Lagged(_)) => {
                current = player.snapshot().await;
            }
            Err(broadcast::error::RecvError::Closed) => {
                let _ = clear_if_current(inner, generation, tx);
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use tokio::sync::RwLock;

    use super::*;
    use crate::spotify::PlayerTrack;

    struct FakePlayer {
        snap: RwLock<PlayerSnapshot>,
        tx: broadcast::Sender<PlayerSnapshot>,
        pauses: AtomicUsize,
    }

    impl FakePlayer {
        fn new(snap: PlayerSnapshot) -> Arc<Self> {
            let (tx, _rx) = broadcast::channel(16);
            Arc::new(Self {
                snap: RwLock::new(snap),
                tx,
                pauses: AtomicUsize::new(0),
            })
        }

        async fn publish(&self, snap: PlayerSnapshot) {
            *self.snap.write().await = snap.clone();
            let _ = self.tx.send(snap);
        }

        fn pause_count(&self) -> usize {
            self.pauses.load(Ordering::SeqCst)
        }
    }

    impl SleepTimerPlayer for FakePlayer {
        fn snapshot(&self) -> SleepTimerFuture<'_, PlayerSnapshot> {
            Box::pin(async move { self.snap.read().await.clone() })
        }

        fn subscribe(&self) -> broadcast::Receiver<PlayerSnapshot> {
            self.tx.subscribe()
        }

        fn pause(&self) -> SleepTimerFuture<'_, Result<(), PlayerError>> {
            Box::pin(async move {
                self.pauses.fetch_add(1, Ordering::SeqCst);
                let mut guard = self.snap.write().await;
                guard.is_playing = false;
                guard.is_paused = true;
                let _ = self.tx.send(guard.clone());
                Ok(())
            })
        }
    }

    fn playing_snapshot(uri: &str, name: &str, position_ms: i64, duration_ms: i64) -> PlayerSnapshot {
        let now_ms = Utc::now().timestamp_millis();
        PlayerSnapshot {
            connected: true,
            updated_at_ms: now_ms,
            is_playing: true,
            is_paused: false,
            playback_speed: 1.0,
            position_ms,
            position_timestamp_ms: now_ms,
            duration_ms,
            track: Some(PlayerTrack {
                uri: uri.to_string(),
                name: name.to_string(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            ..PlayerSnapshot::default()
        }
    }

    #[tokio::test]
    async fn duration_timer_pauses_and_clears_when_expired() {
        let player = FakePlayer::new(playing_snapshot("spotify:track:a", "Song A", 10_000, 180_000));
        let timer = SleepTimerManager::new(player.clone());
        let mut events = timer.subscribe();

        let state = timer.set_duration(1_000).expect("valid duration");
        assert!(state.active);
        assert_eq!(state.mode, Some(SleepTimerMode::Duration));
        assert!(state.ends_at_ms.is_some());
        assert!(state.remaining_ms.unwrap_or(0) > 0);

        let started = events.recv().await.expect("started event");
        assert!(started.active);

        let finished = tokio::time::timeout(Duration::from_secs(3), events.recv())
            .await
            .expect("timer should fire")
            .expect("finished event");
        assert!(!finished.active);
        assert_eq!(finished.mode, None);

        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(player.pause_count(), 1);
        assert!(!timer.state().active);
    }

    #[tokio::test]
    async fn cancel_prevents_pause_and_broadcasts_inactive() {
        let player = FakePlayer::new(playing_snapshot("spotify:track:a", "Song A", 10_000, 180_000));
        let timer = SleepTimerManager::new(player.clone());
        let mut events = timer.subscribe();

        timer.set_duration(1_000).expect("valid duration");
        let _ = events.recv().await.expect("started event");

        let cancelled = timer.cancel();
        assert!(!cancelled.active);
        let cancelled_event = events.recv().await.expect("cancelled event");
        assert!(!cancelled_event.active);

        tokio::time::sleep(Duration::from_millis(1_150)).await;
        assert_eq!(player.pause_count(), 0);
        assert!(!timer.state().active);
    }

    #[tokio::test]
    async fn invalid_durations_are_rejected() {
        let player = FakePlayer::new(PlayerSnapshot::default());
        let timer = SleepTimerManager::new(player);

        assert!(matches!(
            timer.set_duration(0),
            Err(SleepTimerError::InvalidDuration(_))
        ));
        assert!(matches!(
            timer.set_duration(-5_000),
            Err(SleepTimerError::InvalidDuration(_))
        ));
        assert!(matches!(
            timer.set_duration(MAX_DURATION_MS + 1),
            Err(SleepTimerError::InvalidDuration(_))
        ));
    }

    #[tokio::test]
    async fn end_of_track_requires_loaded_track() {
        let player = FakePlayer::new(PlayerSnapshot::default());
        let timer = SleepTimerManager::new(player);

        assert_eq!(
            timer.set_end_of_track().await,
            Err(SleepTimerError::NoActiveTrack)
        );
    }

    #[tokio::test]
    async fn end_of_track_pauses_when_next_track_starts() {
        let player = FakePlayer::new(playing_snapshot("spotify:track:a", "Song A", 60_000, 200_000));
        let timer = SleepTimerManager::new(player.clone());
        let mut events = timer.subscribe();

        let state = timer.set_end_of_track().await.expect("set end of track");
        assert!(state.active);
        assert_eq!(state.mode, Some(SleepTimerMode::EndOfTrack));
        assert_eq!(state.track_uri.as_deref(), Some("spotify:track:a"));
        assert_eq!(state.track_name.as_deref(), Some("Song A"));
        let _ = events.recv().await.expect("started event");

        // Next track begins playing.
        player
            .publish(playing_snapshot("spotify:track:b", "Song B", 0, 180_000))
            .await;

        let finished = tokio::time::timeout(Duration::from_secs(2), events.recv())
            .await
            .expect("should clear on track change")
            .expect("inactive event");
        assert!(!finished.active);

        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(player.pause_count(), 1);
    }

    #[tokio::test]
    async fn end_of_track_pauses_at_track_deadline_without_track_change() {
        // Track has 450 ms left.
        let player = FakePlayer::new(playing_snapshot("spotify:track:a", "Song A", 179_550, 180_000));
        let timer = SleepTimerManager::new(player.clone());
        let mut events = timer.subscribe();

        timer.set_end_of_track().await.expect("set end of track");
        let _ = events.recv().await.expect("started event");

        let finished = tokio::time::timeout(Duration::from_secs(2), events.recv())
            .await
            .expect("should fire near track end")
            .expect("inactive event");
        assert!(!finished.active);

        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(player.pause_count(), 1);
    }

    #[tokio::test]
    async fn end_of_track_does_not_fire_while_paused() {
        let mut snap = playing_snapshot("spotify:track:a", "Song A", 179_800, 180_000);
        snap.is_playing = false;
        snap.is_paused = true;
        let player = FakePlayer::new(snap);
        let timer = SleepTimerManager::new(player.clone());

        timer.set_end_of_track().await.expect("set end of track");
        tokio::time::sleep(Duration::from_millis(350)).await;
        assert!(timer.state().active);
        assert_eq!(player.pause_count(), 0);
    }

    #[tokio::test]
    async fn end_of_track_pauses_on_single_track_repeat_loop() {
        let player = FakePlayer::new(playing_snapshot("spotify:track:a", "Song A", 175_000, 180_000));
        let timer = SleepTimerManager::new(player.clone());
        let mut events = timer.subscribe();

        timer.set_end_of_track().await.expect("set end of track");
        let _ = events.recv().await.expect("started event");

        // Same track loops back to position 0.
        player
            .publish(playing_snapshot("spotify:track:a", "Song A", 200, 180_000))
            .await;

        let finished = tokio::time::timeout(Duration::from_secs(2), events.recv())
            .await
            .expect("should fire on loop")
            .expect("inactive event");
        assert!(!finished.active);

        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(player.pause_count(), 1);
    }
}
