use std::collections::{BTreeSet, HashMap};
use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use axum::Json;
use axum::Router;
use axum::extract::{Query, State};
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use chrono::Utc;
use futures_util::stream::{self, Stream, StreamExt};
use librespot_core::session::Session;
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Notify, RwLock, broadcast, oneshot, watch};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;
use url::Url;

use crate::db::{
    ContextSummary, Database, FriendSummary, ListenRecord, OverlapReport, ProfileEvent,
    RebuiltTrack, SocialNetworkSummary, StatsSummary, StoredProfile, UserSocialReport,
    spotify_uri_to_url,
};
use crate::listen_along::{
    BoxFuture, ListenAlongError, ListenAlongErrorCode, ListenAlongManager, ListenAlongPlayCommand,
    ListenAlongPlayerAdapter, ListenAlongState, LiveTargetObservation, OwnPlayerObservation,
    ResyncListenAlongRequest, StartListenAlongRequest, StopListenAlongRequest,
    UpdateListenAlongSettingsRequest, normalize_target_user_uri,
};
use crate::spotify::{
    ActivityEvent, AuthCompletionInput, FriendActivity, NameCache, OwnPlaybackObserver,
    PendingOAuthSession, PlayRequest, PlayerDevice, PlayerError, PlayerErrorCode, PlayerSnapshot,
    RepeatMode, StreamConfig, TransportPreference, begin_oauth_session, connect_cached,
    connect_with_access_token, enrich_activity, enrich_player_snapshot, exchange_oauth_code,
    fetch_user_followers, fetch_user_following, fetch_user_profile, open_cache,
    parse_auth_completion_input, player as spotify_player, spawn_activity_stream_with_targets,
};
use crate::tracker::PlayTracker;

const MIN_POLL_INTERVAL_SECS: u64 = 10;
const DEFAULT_RESYNC_INTERVAL_SECS: u64 = 60;
const MANUAL_REFRESH_COOLDOWN: Duration = Duration::from_secs(5);
const MANUAL_REFRESH_WAIT: Duration = Duration::from_secs(3);
const SSE_KEEP_ALIVE_SECS: u64 = 15;
const PROFILE_SYNC_INTERVAL: Duration = Duration::from_secs(1800);
const OAUTH_LOGIN_TIMEOUT_SECS: u64 = 600;
const MAX_INFERRED_REPEATS: u32 = 0;

#[derive(Embed)]
#[folder = "web/dist"]
struct WebAssets;

pub struct UiConfig {
    pub cache_dir: PathBuf,
    pub db_path: PathBuf,
    pub host: String,
    pub port: u16,
    pub open_browser: bool,
    pub poll_interval_secs: u64,
    pub offline: bool,
    pub log_to_db: bool,
    pub transport: TransportPreference,
    pub debug_push: bool,
}

impl UiConfig {
    pub fn desktop_default() -> Self {
        let data_dir = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("bside");
        Self {
            cache_dir: data_dir.join("cache"),
            db_path: data_dir.join("history.db"),
            host: "127.0.0.1".to_string(),
            port: 0,
            open_browser: false,
            poll_interval_secs: 15,
            offline: false,
            log_to_db: true,
            transport: TransportPreference::Auto,
            debug_push: false,
        }
    }
}

pub struct EmbeddedServerHandle {
    pub addr: std::net::SocketAddr,
    shutdown_tx: tokio::sync::watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl EmbeddedServerHandle {
    pub async fn shutdown(self) {
        let _ = self.shutdown_tx.send(true);
        let _ = self.task.await;
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountProfile {
    pub user_uri: String,
    pub username: String,
    pub display_name: String,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveFriendItem {
    pub user_uri: String,
    pub user_name: String,
    pub user_image_url: Option<String>,
    pub playing: bool,
    pub timestamp_ms: i64,
    pub item_type: String,
    pub track_uri: String,
    pub track_name: String,
    pub all_artists: String,
    pub album_name: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
    pub popularity: Option<i32>,
    pub explicit: Option<bool>,
    pub release_date: Option<String>,
    pub context_name: Option<String>,
    pub context_uri: Option<String>,
    pub context_type: Option<String>,
    pub context_owner: Option<String>,
    pub context_is_private: bool,
    pub context_image_url: Option<String>,
    pub spotify_url: String,
    pub is_self: bool,
}

impl From<&FriendActivity> for LiveFriendItem {
    fn from(a: &FriendActivity) -> Self {
        let cover_url = a
            .track
            .cover_url
            .clone()
            .or_else(|| a.track.image_url.clone());

        Self {
            user_uri: a.user.uri.clone(),
            user_name: a.user.name.clone(),
            user_image_url: a.user.image_url.clone(),
            playing: a.playing,
            timestamp_ms: a.timestamp,
            item_type: a.item_type().to_string(),
            track_uri: a.track.uri.clone(),
            track_name: a.track.name.clone(),
            all_artists: a.all_artists_display(),
            album_name: a.album_name().map(str::to_string),
            cover_url,
            duration_ms: a.duration_ms(),
            popularity: a.track.popularity,
            explicit: a.track.explicit,
            release_date: a.track.release_date.clone(),
            context_name: a.context_name().map(str::to_string),
            context_uri: a.context_uri().map(str::to_string),
            context_type: a.context_type().map(str::to_string),
            context_owner: a.context_owner().map(str::to_string),
            context_is_private: a.is_private_context(),
            context_image_url: a.context_image_url().map(str::to_string),
            spotify_url: crate::format::spotify_uri_to_url(&a.track.uri),
            is_self: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveSnapshot {
    pub connected: bool,
    pub status: String, // "live" | "connecting" | "offline" | "unauthenticated" | "error"
    pub transport: Option<String>, // "dealer_push" | "mercury_push" | "http_polling" | "offline" | null
    pub message: Option<String>,
    pub account: Option<String>,
    pub account_uri: Option<String>,
    pub account_profile: Option<AccountProfile>,
    pub updated_at_ms: Option<i64>,
    pub poll_interval_secs: u64,
    pub friends: Vec<LiveFriendItem>,
}

fn sort_live_friends(friends: &mut [LiveFriendItem]) {
    friends.sort_by(|a, b| {
        b.playing
            .cmp(&a.playing)
            .then_with(|| b.timestamp_ms.cmp(&a.timestamp_ms))
            .then_with(|| a.user_name.to_lowercase().cmp(&b.user_name.to_lowercase()))
    });
}

pub struct LiveHub {
    latest: RwLock<LiveSnapshot>,
    account_profile: Arc<RwLock<Option<AccountProfile>>>,
    tx: broadcast::Sender<LiveSnapshot>,
    refresh_notify: Arc<Notify>,
    auth_notify: Arc<Notify>,
    auth_in_progress: Arc<AtomicBool>,
    last_manual_refresh: Mutex<Option<Instant>>,
    offline: bool,
}

impl LiveHub {
    pub fn new(poll_interval_secs: u64, offline: bool) -> Self {
        let interval = poll_interval_secs.max(MIN_POLL_INTERVAL_SECS);
        let initial = if offline {
            LiveSnapshot {
                connected: false,
                status: "offline".to_string(),
                transport: Some("offline".to_string()),
                message: Some("Running in offline archive mode".to_string()),
                account: None,
                account_uri: None,
                account_profile: None,
                updated_at_ms: None,
                poll_interval_secs: interval,
                friends: Vec::new(),
            }
        } else {
            LiveSnapshot {
                connected: false,
                status: "connecting".to_string(),
                transport: None,
                message: Some("Connecting to Spotify...".to_string()),
                account: None,
                account_uri: None,
                account_profile: None,
                updated_at_ms: None,
                poll_interval_secs: interval,
                friends: Vec::new(),
            }
        };

        let (tx, _rx) = broadcast::channel(32);
        Self {
            latest: RwLock::new(initial),
            account_profile: Arc::new(RwLock::new(None)),
            tx,
            refresh_notify: Arc::new(Notify::new()),
            auth_notify: Arc::new(Notify::new()),
            auth_in_progress: Arc::new(AtomicBool::new(false)),
            last_manual_refresh: Mutex::new(None),
            offline,
        }
    }

    pub fn notify_auth_changed(&self) {
        self.auth_notify.notify_waiters();
    }

    pub fn auth_in_progress_handle(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.auth_in_progress)
    }

    pub async fn set_account_profile(&self, profile: Option<AccountProfile>) {
        let mut guard = self.account_profile.write().await;
        *guard = profile;
    }

    pub fn account_profile_handle(&self) -> Arc<RwLock<Option<AccountProfile>>> {
        Arc::clone(&self.account_profile)
    }

    pub async fn snapshot(&self) -> LiveSnapshot {
        self.latest.read().await.clone()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<LiveSnapshot> {
        self.tx.subscribe()
    }

    pub async fn publish(&self, snapshot: LiveSnapshot) {
        {
            let mut guard = self.latest.write().await;
            *guard = snapshot.clone();
        }
        let _ = self.tx.send(snapshot);
    }

    pub async fn request_refresh(&self) -> LiveSnapshot {
        if self.offline {
            return self.snapshot().await;
        }

        {
            let mut last = self.last_manual_refresh.lock().await;
            let now = Instant::now();
            if let Some(prev) = *last
                && now.duration_since(prev) < MANUAL_REFRESH_COOLDOWN
            {
                return self.snapshot().await;
            }
            *last = Some(now);
        }

        let mut rx = self.subscribe();
        self.refresh_notify.notify_one();

        let wait_result = tokio::time::timeout(MANUAL_REFRESH_WAIT, async {
            loop {
                match rx.recv().await {
                    Ok(snapshot) => return Some(snapshot),
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => return None,
                }
            }
        })
        .await;

        match wait_result {
            Ok(Some(snapshot)) => snapshot,
            _ => self.snapshot().await,
        }
    }
    pub fn is_offline(&self) -> bool {
        self.offline
    }
}

pub struct PlayerHub {
    latest: RwLock<PlayerSnapshot>,
    tx: broadcast::Sender<PlayerSnapshot>,
    session: RwLock<Option<Session>>,
    offline: bool,
}

impl PlayerHub {
    pub fn new(offline: bool) -> Self {
        let (tx, _rx) = broadcast::channel(32);
        Self {
            latest: RwLock::new(PlayerSnapshot::default()),
            tx,
            session: RwLock::new(None),
            offline,
        }
    }

    pub fn is_offline(&self) -> bool {
        self.offline
    }

    pub async fn snapshot(&self) -> PlayerSnapshot {
        self.latest.read().await.clone()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PlayerSnapshot> {
        self.tx.subscribe()
    }

    pub async fn publish(&self, snapshot: PlayerSnapshot) {
        {
            let mut guard = self.latest.write().await;
            *guard = snapshot.clone();
        }
        let _ = self.tx.send(snapshot);
    }

    async fn update_optimistic(
        &self,
        mutator: impl FnOnce(&mut PlayerSnapshot, i64),
    ) -> PlayerSnapshot {
        let now_ms = Utc::now().timestamp_millis();
        let next = {
            let mut guard = self.latest.write().await;
            mutator(&mut guard, now_ms);
            guard.updated_at_ms = now_ms;
            guard.clone()
        };
        let _ = self.tx.send(next.clone());
        next
    }

    pub async fn set_session(&self, session: Option<Session>) {
        let cleared = session.is_none();
        {
            let mut guard = self.session.write().await;
            *guard = session;
        }
        if cleared {
            self.publish(PlayerSnapshot::default()).await;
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

    async fn resolve_session_and_device(
        &self,
        requested_device_id: Option<&str>,
    ) -> Result<(Session, String), PlayerError> {
        let session = self.resolve_session_only().await?;
        let snap = self.snapshot().await;
        let device_id = snap
            .resolve_target_device_id(requested_device_id)
            .ok_or_else(|| {
                PlayerError::no_active_device(
                    "No active Spotify device found. Open Spotify on any device and try again.",
                )
            })?;
        Ok((session, device_id))
    }

    pub async fn play(&self, req: PlayRequest) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, device_id) = self
            .resolve_session_and_device(req.device_id.as_deref())
            .await?;
        spotify_player::play_with_context_fallback(&session, &device_id, &req).await?;
        Ok((device_id, self.snapshot().await))
    }

    pub async fn pause(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        spotify_player::pause(&session, &target_device_id).await?;
        let updated = self
            .update_optimistic(|snap, now_ms| {
                snap.position_ms = snap.estimated_position_ms(now_ms);
                snap.position_timestamp_ms = now_ms;
                snap.is_playing = false;
                snap.is_paused = true;
                snap.is_buffering = false;
            })
            .await;
        Ok((target_device_id, updated))
    }

    pub async fn resume(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        spotify_player::resume(&session, &target_device_id).await?;
        let updated = self
            .update_optimistic(|snap, now_ms| {
                snap.position_timestamp_ms = now_ms;
                snap.is_playing = true;
                snap.is_paused = false;
                snap.is_buffering = false;
            })
            .await;
        Ok((target_device_id, updated))
    }

    pub async fn toggle(
        &self,
        device_id: Option<&str>,
    ) -> Result<(&'static str, String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        let snap = self.snapshot().await;
        let (action, updated) = if snap.is_playing && !snap.is_paused {
            spotify_player::pause(&session, &target_device_id).await?;
            let next = self
                .update_optimistic(|s, now_ms| {
                    s.position_ms = s.estimated_position_ms(now_ms);
                    s.position_timestamp_ms = now_ms;
                    s.is_playing = false;
                    s.is_paused = true;
                    s.is_buffering = false;
                })
                .await;
            ("paused", next)
        } else {
            spotify_player::resume(&session, &target_device_id).await?;
            let next = self
                .update_optimistic(|s, now_ms| {
                    s.position_timestamp_ms = now_ms;
                    s.is_playing = true;
                    s.is_paused = false;
                    s.is_buffering = false;
                })
                .await;
            ("resumed", next)
        };
        Ok((action, target_device_id, updated))
    }

    pub async fn next(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        spotify_player::skip_next(&session, &target_device_id).await?;
        Ok((target_device_id, self.snapshot().await))
    }

    pub async fn previous(
        &self,
        device_id: Option<&str>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        spotify_player::skip_prev(&session, &target_device_id).await?;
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
        let snap = self.snapshot().await;
        let clamped = if snap.duration_ms > 0 {
            position_ms.min(snap.duration_ms)
        } else {
            position_ms
        };
        spotify_player::seek(&session, &target_device_id, clamped).await?;
        let updated = self
            .update_optimistic(|s, now_ms| {
                s.position_ms = clamped;
                s.position_timestamp_ms = now_ms;
            })
            .await;
        Ok((clamped, target_device_id, updated))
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
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        spotify_player::set_volume(&session, &target_device_id, pct).await?;
        let raw = spotify_player::percent_to_spotify_volume(pct);
        let dev_id_clone = target_device_id.clone();
        let updated = self
            .update_optimistic(|s, _| {
                for device in &mut s.devices {
                    if device.id == dev_id_clone {
                        device.volume_percent = pct;
                        device.volume_raw = raw;
                    }
                }
            })
            .await;
        Ok((pct, target_device_id, updated))
    }

    pub async fn set_shuffle(
        &self,
        enabled: bool,
        device_id: Option<&str>,
    ) -> Result<(bool, String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        spotify_player::set_shuffle(&session, &target_device_id, enabled).await?;
        let updated = self
            .update_optimistic(|s, _| {
                s.shuffle = enabled;
            })
            .await;
        Ok((enabled, target_device_id, updated))
    }

    pub async fn set_repeat(
        &self,
        mode: RepeatMode,
        device_id: Option<&str>,
    ) -> Result<(RepeatMode, String, PlayerSnapshot), PlayerError> {
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        spotify_player::set_repeat(&session, &target_device_id, mode).await?;
        let updated = self
            .update_optimistic(|s, _| {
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
        let (session, target_device_id) = self.resolve_session_and_device(device_id).await?;
        spotify_player::add_to_queue(&session, &target_device_id, uri).await?;
        Ok((uri.to_string(), target_device_id, self.snapshot().await))
    }

    pub async fn transfer(
        &self,
        device_id: &str,
        play: Option<bool>,
    ) -> Result<(String, PlayerSnapshot), PlayerError> {
        let target_device_id = device_id.trim();
        if target_device_id.is_empty() {
            return Err(PlayerError::invalid_input("device_id must not be empty"));
        }
        let session = self.resolve_session_only().await?;
        spotify_player::transfer(&session, target_device_id, play).await?;
        Ok((target_device_id.to_string(), self.snapshot().await))
    }
}

fn player_error_to_listen_along_error(err: PlayerError) -> ListenAlongError {
    let code = match err.code {
        PlayerErrorCode::NoActiveDevice => ListenAlongErrorCode::NoActiveDevice,
        PlayerErrorCode::Unauthenticated => ListenAlongErrorCode::Unauthenticated,
        PlayerErrorCode::Offline => ListenAlongErrorCode::Offline,
        PlayerErrorCode::InvalidInput => ListenAlongErrorCode::InvalidInput,
        PlayerErrorCode::CommandFailed => ListenAlongErrorCode::CommandFailed,
    };
    ListenAlongError::new(code, err.message)
}

fn player_snapshot_to_observation(snap: &PlayerSnapshot, now_ms: i64) -> OwnPlayerObservation {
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

fn live_friend_to_observation(item: &LiveFriendItem) -> LiveTargetObservation {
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

struct HubPlayerAdapter {
    player: Arc<PlayerHub>,
}

impl HubPlayerAdapter {
    fn new(player: Arc<PlayerHub>) -> Self {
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

struct PendingAuthFlow {
    session: PendingOAuthSession,
    created_at: Instant,
    local_listener_active: bool,
    cancel_tx: Option<oneshot::Sender<()>>,
}

impl PendingAuthFlow {
    fn is_expired(&self) -> bool {
        self.created_at.elapsed() >= Duration::from_secs(OAUTH_LOGIN_TIMEOUT_SECS)
    }

    fn remaining_secs(&self) -> u64 {
        OAUTH_LOGIN_TIMEOUT_SECS.saturating_sub(self.created_at.elapsed().as_secs())
    }
}

#[derive(Clone)]
struct AppState {
    db_path: Arc<PathBuf>,
    cache_dir: Arc<PathBuf>,
    live: Arc<LiveHub>,
    player: Arc<PlayerHub>,
    listen_along: Arc<ListenAlongManager>,
    account_profile: Arc<RwLock<Option<AccountProfile>>>,
    auth_in_progress: Arc<AtomicBool>,
    pending_auth: Arc<Mutex<Option<PendingAuthFlow>>>,
}

#[derive(Debug, Serialize)]
struct ApiError {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
}

fn internal_error(err: anyhow::Error) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(ApiError {
            error: format!("{err:#}"),
            code: None,
        }),
    )
}

fn player_error_response(err: PlayerError) -> (StatusCode, Json<ApiError>) {
    let status = match err.code {
        PlayerErrorCode::InvalidInput => StatusCode::BAD_REQUEST,
        PlayerErrorCode::Unauthenticated => StatusCode::UNAUTHORIZED,
        PlayerErrorCode::NoActiveDevice => StatusCode::CONFLICT,
        PlayerErrorCode::Offline => StatusCode::SERVICE_UNAVAILABLE,
        PlayerErrorCode::CommandFailed => StatusCode::BAD_GATEWAY,
    };
    (
        status,
        Json(ApiError {
            error: err.message,
            code: Some(err.code.as_str().to_string()),
        }),
    )
}

fn listen_along_error_response(err: ListenAlongError) -> (StatusCode, Json<ApiError>) {
    let status = match err.code {
        ListenAlongErrorCode::InvalidInput | ListenAlongErrorCode::SelfTarget => {
            StatusCode::BAD_REQUEST
        }
        ListenAlongErrorCode::Unauthenticated => StatusCode::UNAUTHORIZED,
        ListenAlongErrorCode::NoActiveDevice | ListenAlongErrorCode::NotActive => {
            StatusCode::CONFLICT
        }
        ListenAlongErrorCode::Offline => StatusCode::SERVICE_UNAVAILABLE,
        ListenAlongErrorCode::CommandFailed => StatusCode::BAD_GATEWAY,
    };
    (
        status,
        Json(ApiError {
            error: err.message,
            code: Some(err.code.as_str().to_string()),
        }),
    )
}

#[derive(Debug, Serialize)]
struct ApiListenRecord {
    #[serde(flatten)]
    record: ListenRecord,
    spotify_url: String,
    user_image_url: Option<String>,
}

#[derive(Debug, Serialize)]
struct ApiHistoryResponse {
    items: Vec<ApiListenRecord>,
    total: i64,
    limit: usize,
    offset: usize,
    has_more: bool,
}

#[derive(Debug, Serialize)]
struct ApiFriendSummary {
    #[serde(flatten)]
    friend: FriendSummary,
    is_self: bool,
}

#[derive(Debug, Serialize)]
struct ApiStoredProfile {
    #[serde(flatten)]
    profile: StoredProfile,
    is_self: bool,
}

#[derive(Debug, Serialize)]
struct OverviewResponse {
    stats: StatsSummary,
    friends_summary: Vec<ApiFriendSummary>,
    recent_listens: Vec<ApiListenRecord>,
}

#[derive(Debug, Deserialize)]
struct OverviewQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
}

#[derive(Debug, Deserialize)]
struct HistoryQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    limit: Option<String>,
    offset: Option<String>,
    q: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ContextsQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    private_only: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RebuildQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    context: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OverlapQuery {
    days: Option<String>,
    users: Option<String>,
    friends: Option<String>,
    friend: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ProfilesQuery {
    users: Option<String>,
    friend: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChangesQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    limit: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SocialQuery {
    user: Option<String>,
    days: Option<String>,
    include_artists: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SocialNetworkQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
}

fn clean_opt_str(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn parse_users_filter(friend: Option<String>, users: Option<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in [users, friend].into_iter().flatten() {
        for part in raw.split(',') {
            let trimmed = part.trim();
            if !trimmed.is_empty() && !out.iter().any(|x| x.eq_ignore_ascii_case(trimmed)) {
                out.push(trimmed.to_string());
            }
        }
    }
    out
}

fn parse_opt_i64(v: Option<String>) -> Option<i64> {
    clean_opt_str(v).and_then(|s| s.parse::<i64>().ok()).filter(|&n| n > 0)
}

fn parse_opt_usize(v: Option<String>) -> Option<usize> {
    clean_opt_str(v).and_then(|s| s.parse::<usize>().ok()).filter(|&n| n > 0)
}

fn parse_offset_usize(v: Option<String>) -> usize {
    clean_opt_str(v)
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0)
}

fn parse_bool(v: Option<String>) -> bool {
    clean_opt_str(v)
        .map(|s| matches!(s.to_lowercase().as_str(), "1" | "true" | "yes" | "on"))
        .unwrap_or(false)
}

fn enrich_listen_records(
    db: &Database,
    records: Vec<ListenRecord>,
) -> Result<Vec<ApiListenRecord>> {
    if records.is_empty() {
        return Ok(Vec::new());
    }

    let profiles = db.query_profiles(None)?;
    let mut user_images: HashMap<String, String> = HashMap::new();
    let mut playlist_images: HashMap<String, String> = HashMap::new();

    for p in profiles {
        if let Some(img) = p.image_url.filter(|s| !s.is_empty()) {
            user_images.insert(p.user_uri.to_lowercase(), img);
        }
        for pl in p.public_playlists {
            if let Some(img) = pl.image_url.filter(|s| !s.is_empty()) {
                playlist_images.entry(pl.uri.to_lowercase()).or_insert(img);
            }
        }
    }

    let enriched = records
        .into_iter()
        .map(|mut record| {
            let has_ctx_img = record
                .context_image_url
                .as_deref()
                .is_some_and(|s| !s.is_empty());
            if !has_ctx_img
                && let Some(ctx_uri) = record.context_uri.as_deref()
                && let Some(img) = playlist_images.get(&ctx_uri.to_lowercase())
            {
                record.context_image_url = Some(img.clone());
            }
            let user_image_url = user_images.get(&record.user_uri.to_lowercase()).cloned();
            let spotify_url = spotify_uri_to_url(&record.track_uri);
            ApiListenRecord {
                record,
                spotify_url,
                user_image_url,
            }
        })
        .collect();

    Ok(enriched)
}

fn build_friends_summary(
    db: &Database,
    account_profile: Option<&AccountProfile>,
) -> Result<Vec<ApiFriendSummary>> {
    let account_uri = account_profile.map(|p| p.user_uri.as_str());
    let mut items: Vec<ApiFriendSummary> = db
        .query_friends_summary()?
        .into_iter()
        .map(|friend| {
            let is_self = account_uri
                .is_some_and(|uri| friend.user_uri.eq_ignore_ascii_case(uri));
            ApiFriendSummary { friend, is_self }
        })
        .collect();

    if let Some(acct) = account_profile
        && !items.iter().any(|item| item.is_self)
        && let Some(stored) = db.get_profile_by_uri(&acct.user_uri)?
    {
        items.push(ApiFriendSummary {
            friend: FriendSummary {
                user_uri: stored.user_uri,
                user_name: if stored.user_name.is_empty() {
                    acct.display_name.clone()
                } else {
                    stored.user_name
                },
                image_url: stored.image_url.or_else(|| acct.image_url.clone()),
                total_plays: 0,
                last_active_ms: 0,
                last_active_local: String::new(),
                latest_track_uri: String::new(),
                latest_track_name: String::new(),
                latest_artist_name: String::new(),
                latest_cover_url: None,
                latest_spotify_url: String::new(),
                is_live: false,
            },
            is_self: true,
        });
    }

    Ok(items)
}

async fn run_db<T, F>(db_path: Arc<PathBuf>, f: F) -> Result<T, (StatusCode, Json<ApiError>)>
where
    T: Send + 'static,
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let db = Database::open(&db_path)?;
        f(&db)
    })
    .await
    .map_err(|e| internal_error(anyhow::anyhow!("Database task panicked: {e}")))?
    .map_err(internal_error)
}

async fn api_overview(
    State(state): State<AppState>,
    Query(query): Query<OverviewQuery>,
) -> Result<Json<OverviewResponse>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let account_profile = state.account_profile.read().await.clone();

    let data = run_db(state.db_path, move |db| {
        let stats = db.query_stats_for_users(&users, days)?;
        let friends_summary = build_friends_summary(db, account_profile.as_ref())?;
        let page = db.query_history_paginated(&users, days, None, 10, 0)?;
        let recent_listens = enrich_listen_records(db, page.items)?;
        Ok(OverviewResponse {
            stats,
            friends_summary,
            recent_listens,
        })
    })
    .await?;

    Ok(Json(data))
}

async fn api_friends(
    State(state): State<AppState>,
) -> Result<Json<Vec<ApiFriendSummary>>, (StatusCode, Json<ApiError>)> {
    let account_profile = state.account_profile.read().await.clone();
    let friends = run_db(state.db_path, move |db| {
        build_friends_summary(db, account_profile.as_ref())
    })
    .await?;
    Ok(Json(friends))
}

async fn api_history(
    State(state): State<AppState>,
    Query(query): Query<HistoryQuery>,
) -> Result<Json<ApiHistoryResponse>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let limit = parse_opt_usize(query.limit).unwrap_or(50).min(200);
    let offset = parse_offset_usize(query.offset);
    let q = clean_opt_str(query.q);

    let response = run_db(state.db_path, move |db| {
        let page = db.query_history_paginated(&users, days, q.as_deref(), limit, offset)?;
        let items = enrich_listen_records(db, page.items)?;
        Ok(ApiHistoryResponse {
            items,
            total: page.total,
            limit: page.limit,
            offset: page.offset,
            has_more: page.has_more,
        })
    })
    .await?;

    Ok(Json(response))
}

async fn api_contexts(
    State(state): State<AppState>,
    Query(query): Query<ContextsQuery>,
) -> Result<Json<Vec<ContextSummary>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let private_only = parse_bool(query.private_only);

    let rows = run_db(state.db_path, move |db| {
        db.query_contexts_for_users(&users, days, private_only)
    })
    .await?;

    Ok(Json(rows))
}

async fn api_rebuild(
    State(state): State<AppState>,
    Query(query): Query<RebuildQuery>,
) -> Result<Json<Vec<RebuiltTrack>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let Some(context) = clean_opt_str(query.context) else {
        return Ok(Json(Vec::new()));
    };

    let rows = run_db(state.db_path, move |db| {
        db.rebuild_playlist_for_users(&users, days, &context)
    })
    .await?;

    Ok(Json(rows))
}

async fn api_overlap(
    State(state): State<AppState>,
    Query(query): Query<OverlapQuery>,
) -> Result<Json<OverlapReport>, (StatusCode, Json<ApiError>)> {
    let days = parse_opt_i64(query.days);
    let mut friends = parse_users_filter(query.friend, query.users);
    for extra in parse_users_filter(query.friends, None) {
        if !friends.iter().any(|x| x.eq_ignore_ascii_case(&extra)) {
            friends.push(extra);
        }
    }

    let report = run_db(state.db_path, move |db| db.query_overlap(days, &friends)).await?;
    Ok(Json(report))
}

async fn api_profiles(
    State(state): State<AppState>,
    Query(query): Query<ProfilesQuery>,
) -> Result<Json<Vec<ApiStoredProfile>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let account_uri = state
        .account_profile
        .read()
        .await
        .as_ref()
        .map(|p| p.user_uri.clone());

    let profiles = run_db(state.db_path, move |db| {
        let rows = db.query_profiles_for_users(&users)?;
        Ok(rows
            .into_iter()
            .map(|profile| {
                let is_self = account_uri
                    .as_deref()
                    .is_some_and(|uri| profile.user_uri.eq_ignore_ascii_case(uri));
                ApiStoredProfile { profile, is_self }
            })
            .collect())
    })
    .await?;
    Ok(Json(profiles))
}

async fn api_changes(
    State(state): State<AppState>,
    Query(query): Query<ChangesQuery>,
) -> Result<Json<Vec<ProfileEvent>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let limit = parse_opt_usize(query.limit).unwrap_or(100).min(1000);

    let events = run_db(state.db_path, move |db| {
        db.query_profile_events_for_users(&users, days, limit)
    })
    .await?;

    Ok(Json(events))
}

async fn api_social(
    State(state): State<AppState>,
    Query(query): Query<SocialQuery>,
) -> Result<Json<UserSocialReport>, (StatusCode, Json<ApiError>)> {
    let days = parse_opt_i64(query.days);
    let include_artists = parse_bool(query.include_artists);
    let target_user = match clean_opt_str(query.user) {
        Some(u) => u,
        None => {
            let acct_uri = state
                .account_profile
                .read()
                .await
                .as_ref()
                .map(|p| p.user_uri.clone());
            match acct_uri {
                Some(u) => u,
                None => {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        Json(ApiError {
                            error: "Missing required 'user' query parameter".to_string(),
                            code: Some("invalid_input".to_string()),
                        }),
                    ));
                }
            }
        }
    };

    let report = run_db(state.db_path, move |db| {
        db.query_user_social(&target_user, days, include_artists)
    })
    .await?;

    Ok(Json(report))
}

async fn api_social_network(
    State(state): State<AppState>,
    Query(query): Query<SocialNetworkQuery>,
) -> Result<Json<SocialNetworkSummary>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);

    let summary = run_db(state.db_path, move |db| {
        db.query_social_network(&users, days)
    })
    .await?;

    Ok(Json(summary))
}

fn snapshot_to_sse_event(snapshot: &LiveSnapshot) -> Event {
    let data = serde_json::to_string(snapshot).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("snapshot").data(data)
}

async fn api_live(State(state): State<AppState>) -> Json<LiveSnapshot> {
    Json(state.live.snapshot().await)
}

async fn api_live_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = std::result::Result<Event, Infallible>>> {
    let rx = state.live.subscribe();
    let initial = state.live.snapshot().await;

    let initial_stream = stream::once(async move {
        Ok::<Event, Infallible>(snapshot_to_sse_event(&initial))
    });

    let updates_stream = BroadcastStream::new(rx).filter_map(|item| async move {
        match item {
            Ok(snapshot) => Some(Ok::<Event, Infallible>(snapshot_to_sse_event(&snapshot))),
            Err(BroadcastStreamRecvError::Lagged(_)) => None,
        }
    });

    let stream = initial_stream.chain(updates_stream);

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}

async fn api_live_refresh(State(state): State<AppState>) -> Json<LiveSnapshot> {
    Json(state.live.request_refresh().await)
}

#[derive(Debug, Serialize)]
struct AuthStatusResponse {
    authenticated: bool,
    in_progress: bool,
    account: Option<String>,
    account_profile: Option<AccountProfile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    auth_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    redirect_uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_in_secs: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_listener_active: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
struct AuthLoginRequest {
    #[serde(default)]
    restart: bool,
}

#[derive(Debug, Serialize)]
struct AuthLoginResponse {
    started: bool,
    in_progress: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    auth_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    redirect_uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_in_secs: Option<u64>,
    local_listener_active: bool,
}

#[derive(Debug, Default, Deserialize)]
struct AuthCompleteRequest {
    input: Option<String>,
    redirect_url: Option<String>,
    code: Option<String>,
    access_token: Option<String>,
}

#[derive(Debug, Serialize)]
struct AuthCompleteResponse {
    ok: bool,
    authenticated: bool,
    account: Option<String>,
}

#[derive(Debug, Serialize)]
struct AuthCancelResponse {
    ok: bool,
    in_progress: bool,
}

#[derive(Debug, Serialize)]
struct AuthLogoutResponse {
    ok: bool,
    authenticated: bool,
}

fn bad_request_error(msg: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::BAD_REQUEST,
        Json(ApiError {
            error: msg.into(),
            code: Some("invalid_auth_input".to_string()),
        }),
    )
}

async fn cancel_pending_auth(
    pending_auth: &Arc<Mutex<Option<PendingAuthFlow>>>,
    auth_in_progress: &Arc<AtomicBool>,
) {
    let prev = {
        let mut guard = pending_auth.lock().await;
        guard.take()
    };
    if let Some(mut flow) = prev
        && let Some(cancel_tx) = flow.cancel_tx.take()
    {
        let _ = cancel_tx.send(());
    }
    auth_in_progress.store(false, Ordering::SeqCst);
}

fn callback_socket_addr(redirect_uri: &str) -> Option<SocketAddr> {
    let url = Url::parse(redirect_uri).ok()?;
    if url.scheme() != "http" || url.port().is_none() {
        return None;
    }
    url.socket_addrs(|| None).ok()?.into_iter().next()
}

fn build_callback_html(title: &str, body: &str, ok: bool) -> String {
    let accent = if ok { "#1db954" } else { "#ef4444" };
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"/><title>{title}</title>\
         <style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0e;\
         color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;}}\
         .card{{max-width:420px;padding:28px 32px;border-radius:16px;background:#141418;\
         border:1px solid rgba(255,255,255,0.09);text-align:center;}}\
         .dot{{width:12px;height:12px;border-radius:999px;background:{accent};margin:0 auto 14px;}}\
         h1{{margin:0 0 8px;font-size:18px;}}p{{margin:0;color:#a1a1aa;font-size:14px;line-height:1.5;}}</style>\
         </head><body><div class=\"card\"><div class=\"dot\"></div><h1>{title}</h1><p>{body}</p></div></body></html>"
    )
}

async fn write_http_html(
    stream: &mut tokio::net::TcpStream,
    status_line: &str,
    html: &str,
) {
    let resp = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn complete_oauth_with_code(
    cache_dir: &Path,
    pending_session: &PendingOAuthSession,
    code: &str,
    expected_state: Option<&str>,
) -> Result<String, (StatusCode, Json<ApiError>)> {
    if let Some(received_state) = expected_state
        && received_state != pending_session.state
    {
        return Err(bad_request_error(
            "This redirect URL does not match the active login session. Open the latest Spotify login link and try again.",
        ));
    }

    let access_token = exchange_oauth_code(pending_session, code)
        .await
        .map_err(|e| bad_request_error(format!("{e:#}")))?;

    let session = connect_with_access_token(cache_dir, access_token)
        .await
        .map_err(|e| bad_request_error(format!("{e:#}")))?;

    let username = session.username();
    session.shutdown();
    Ok(username)
}

fn has_cached_credentials(cache_dir: &Path) -> bool {
    open_cache(cache_dir)
        .ok()
        .and_then(|cache| cache.credentials())
        .is_some()
}

fn remove_cached_credentials(cache_dir: &Path) -> Result<()> {
    let cred_path = cache_dir.join("credentials.json");
    match std::fs::remove_file(&cred_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(anyhow::anyhow!(
            "Failed to remove cached credentials at {}: {err}",
            cred_path.display()
        )),
    }
}

async fn api_auth_status(State(state): State<AppState>) -> Json<AuthStatusResponse> {
    let snapshot = state.live.snapshot().await;
    let cache_dir = (*state.cache_dir).clone();
    let has_creds = tokio::task::spawn_blocking(move || has_cached_credentials(&cache_dir))
        .await
        .unwrap_or(false);
    let authenticated = has_creds || (snapshot.connected && snapshot.status == "live");

    let pending_info = {
        let mut guard = state.pending_auth.lock().await;
        if let Some(flow) = guard.as_ref() {
            if flow.is_expired() {
                if let Some(mut expired) = guard.take()
                    && let Some(tx) = expired.cancel_tx.take()
                {
                    let _ = tx.send(());
                }
                state.auth_in_progress.store(false, Ordering::SeqCst);
                None
            } else {
                Some((
                    flow.session.auth_url.clone(),
                    flow.session.redirect_uri.clone(),
                    flow.remaining_secs(),
                    flow.local_listener_active,
                ))
            }
        } else {
            None
        }
    };

    let in_progress = pending_info.is_some() || state.auth_in_progress.load(Ordering::SeqCst);
    let account_profile = state
        .account_profile
        .read()
        .await
        .clone()
        .or(snapshot.account_profile);

    let (auth_url, redirect_uri, expires_in_secs, local_listener_active) = match pending_info {
        Some((url, redirect, rem, local)) => (Some(url), Some(redirect), Some(rem), Some(local)),
        None => (None, None, None, None),
    };

    Json(AuthStatusResponse {
        authenticated,
        in_progress,
        account: snapshot.account,
        account_profile,
        auth_url,
        redirect_uri,
        expires_in_secs,
        local_listener_active,
    })
}

async fn api_auth_login(
    State(state): State<AppState>,
    body: Option<Json<AuthLoginRequest>>,
) -> Result<Json<AuthLoginResponse>, (StatusCode, Json<ApiError>)> {
    let restart = body.map(|Json(b)| b.restart).unwrap_or(false);

    if !restart {
        let mut guard = state.pending_auth.lock().await;
        if let Some(flow) = guard.as_ref() {
            if !flow.is_expired() {
                return Ok(Json(AuthLoginResponse {
                    started: false,
                    in_progress: true,
                    auth_url: Some(flow.session.auth_url.clone()),
                    redirect_uri: Some(flow.session.redirect_uri.clone()),
                    expires_in_secs: Some(flow.remaining_secs()),
                    local_listener_active: flow.local_listener_active,
                }));
            }
            if let Some(mut expired) = guard.take()
                && let Some(tx) = expired.cancel_tx.take()
            {
                let _ = tx.send(());
            }
        }
    } else {
        cancel_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
    }

    let pending_session = begin_oauth_session(None).map_err(internal_error)?;
    let auth_url = pending_session.auth_url.clone();
    let redirect_uri = pending_session.redirect_uri.clone();

    let listener = match callback_socket_addr(&redirect_uri) {
        Some(addr) => match TcpListener::bind(addr).await {
            Ok(l) => Some(l),
            Err(err) => {
                eprintln!(
                    "[info] Local OAuth callback listener on {addr} unavailable ({err}); manual redirect URL paste remains active."
                );
                None
            }
        },
        None => None,
    };

    let local_listener_active = listener.is_some();
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();

    {
        let mut guard = state.pending_auth.lock().await;
        if let Some(mut prev) = guard.take()
            && let Some(tx) = prev.cancel_tx.take()
        {
            let _ = tx.send(());
        }
        *guard = Some(PendingAuthFlow {
            session: pending_session.clone(),
            created_at: Instant::now(),
            local_listener_active,
            cancel_tx: Some(cancel_tx),
        });
    }
    state.auth_in_progress.store(true, Ordering::SeqCst);

    let cache_dir = (*state.cache_dir).clone();
    let live = Arc::clone(&state.live);
    let pending_auth = Arc::clone(&state.pending_auth);
    let auth_in_progress = Arc::clone(&state.auth_in_progress);
    let expected_session_state = pending_session.state.clone();

    tokio::spawn(async move {
        let timeout = tokio::time::sleep(Duration::from_secs(OAUTH_LOGIN_TIMEOUT_SECS));
        tokio::pin!(timeout);

        if let Some(listener) = listener {
            loop {
                tokio::select! {
                    _ = &mut cancel_rx => {
                        break;
                    }
                    _ = &mut timeout => {
                        let mut guard = pending_auth.lock().await;
                        if guard
                            .as_ref()
                            .is_some_and(|f| f.session.state == expected_session_state)
                        {
                            *guard = None;
                            auth_in_progress.store(false, Ordering::SeqCst);
                        }
                        break;
                    }
                    accept_res = listener.accept() => {
                        let Ok((mut stream, _)) = accept_res else {
                            continue;
                        };
                        let mut reader = BufReader::new(&mut stream);
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).await.is_err() {
                            continue;
                        }
                        let Some(path) = request_line.split_whitespace().nth(1) else {
                            continue;
                        };
                        if !path.starts_with("/login") {
                            write_http_html(
                                &mut stream,
                                "404 Not Found",
                                &build_callback_html("Not found", "Waiting for Spotify callback on /login.", false),
                            )
                            .await;
                            continue;
                        }

                        let parsed = parse_auth_completion_input(&format!("http://127.0.0.1{path}"));
                        match parsed {
                            Ok(AuthCompletionInput::AuthorizationCode { code, state: cb_state }) => {
                                match complete_oauth_with_code(
                                    &cache_dir,
                                    &pending_session,
                                    &code,
                                    cb_state.as_deref(),
                                )
                                .await
                                {
                                    Ok(_username) => {
                                        write_http_html(
                                            &mut stream,
                                            "200 OK",
                                            &build_callback_html(
                                                "Spotify connected",
                                                "Authorization successful! You can close this tab and return to bside.",
                                                true,
                                            ),
                                        )
                                        .await;
                                        let mut guard = pending_auth.lock().await;
                                        if guard
                                            .as_ref()
                                            .is_some_and(|f| f.session.state == expected_session_state)
                                        {
                                            *guard = None;
                                        }
                                        auth_in_progress.store(false, Ordering::SeqCst);
                                        live.notify_auth_changed();
                                        break;
                                    }
                                    Err((_, Json(err))) => {
                                        write_http_html(
                                            &mut stream,
                                            "400 Bad Request",
                                            &build_callback_html("Spotify login failed", &err.error, false),
                                        )
                                        .await;
                                    }
                                }
                            }
                            Ok(AuthCompletionInput::AccessToken(_)) => {
                                write_http_html(
                                    &mut stream,
                                    "400 Bad Request",
                                    &build_callback_html(
                                        "Invalid callback",
                                        "Expected an OAuth authorization code from Spotify.",
                                        false,
                                    ),
                                )
                                .await;
                            }
                            Err(err) => {
                                write_http_html(
                                    &mut stream,
                                    "400 Bad Request",
                                    &build_callback_html("Spotify login failed", &format!("{err:#}"), false),
                                )
                                .await;
                            }
                        }
                    }
                }
            }
        } else {
            tokio::select! {
                _ = &mut cancel_rx => {}
                _ = &mut timeout => {
                    let mut guard = pending_auth.lock().await;
                    if guard
                        .as_ref()
                        .is_some_and(|f| f.session.state == expected_session_state)
                    {
                        *guard = None;
                        auth_in_progress.store(false, Ordering::SeqCst);
                    }
                }
            }
        }
    });

    Ok(Json(AuthLoginResponse {
        started: true,
        in_progress: true,
        auth_url: Some(auth_url),
        redirect_uri: Some(redirect_uri),
        expires_in_secs: Some(OAUTH_LOGIN_TIMEOUT_SECS),
        local_listener_active,
    }))
}

async fn api_auth_complete(
    State(state): State<AppState>,
    Json(body): Json<AuthCompleteRequest>,
) -> Result<Json<AuthCompleteResponse>, (StatusCode, Json<ApiError>)> {
    let parsed = if let Some(token) = body
        .access_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        AuthCompletionInput::AccessToken(token.to_string())
    } else if let Some(code) = body
        .code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        AuthCompletionInput::AuthorizationCode {
            code: code.to_string(),
            state: None,
        }
    } else if let Some(raw) = body
        .redirect_url
        .as_deref()
        .or(body.input.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parse_auth_completion_input(raw).map_err(|e| bad_request_error(format!("{e:#}")))?
    } else {
        return Err(bad_request_error(
            "Paste the Spotify redirect URL (http://127.0.0.1:8898/login?code=...) or an access token.",
        ));
    };

    let cache_dir = (*state.cache_dir).clone();
    let username = match parsed {
        AuthCompletionInput::AccessToken(token) => {
            let session = connect_with_access_token(&cache_dir, token)
                .await
                .map_err(|e| bad_request_error(format!("{e:#}")))?;
            let username = session.username();
            session.shutdown();
            username
        }
        AuthCompletionInput::AuthorizationCode {
            code,
            state: received_state,
        } => {
            let pending_session = {
                let mut guard = state.pending_auth.lock().await;
                match guard.as_ref() {
                    Some(flow) if !flow.is_expired() => flow.session.clone(),
                    Some(_) => {
                        if let Some(mut expired) = guard.take()
                            && let Some(tx) = expired.cancel_tx.take()
                        {
                            let _ = tx.send(());
                        }
                        state.auth_in_progress.store(false, Ordering::SeqCst);
                        return Err(bad_request_error(
                            "The Spotify login session expired. Generate a fresh login link and try again.",
                        ));
                    }
                    None => {
                        return Err(bad_request_error(
                            "No active Spotify login session. Click 'Open Spotify Login' to generate a fresh link, or paste a Spotify access token directly.",
                        ));
                    }
                }
            };

            complete_oauth_with_code(
                &cache_dir,
                &pending_session,
                &code,
                received_state.as_deref(),
            )
            .await?
        }
    };

    cancel_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
    state.live.notify_auth_changed();

    Ok(Json(AuthCompleteResponse {
        ok: true,
        authenticated: true,
        account: Some(username),
    }))
}

async fn api_auth_cancel(State(state): State<AppState>) -> Json<AuthCancelResponse> {
    cancel_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
    Json(AuthCancelResponse {
        ok: true,
        in_progress: false,
    })
}

async fn api_auth_logout(
    State(state): State<AppState>,
) -> Result<Json<AuthLogoutResponse>, (StatusCode, Json<ApiError>)> {
    cancel_pending_auth(&state.pending_auth, &state.auth_in_progress).await;
    let cache_dir = (*state.cache_dir).clone();
    tokio::task::spawn_blocking(move || remove_cached_credentials(&cache_dir))
        .await
        .map_err(|e| internal_error(anyhow::anyhow!("Logout task panicked: {e}")))?
        .map_err(internal_error)?;

    state.listen_along.handle_disconnect_or_logout().await;
    state.player.set_session(None).await;
    state.live.set_account_profile(None).await;
    let prev = state.live.snapshot().await;
    state
        .live
        .publish(LiveSnapshot {
            connected: false,
            status: "unauthenticated".to_string(),
            transport: None,
            message: Some("Signed out of Spotify".to_string()),
            account: None,
            account_uri: None,
            account_profile: None,
            updated_at_ms: Some(Utc::now().timestamp_millis()),
            poll_interval_secs: prev.poll_interval_secs,
            friends: Vec::new(),
        })
        .await;
    state.live.notify_auth_changed();

    Ok(Json(AuthLogoutResponse {
        ok: true,
        authenticated: false,
    }))
}

#[derive(Debug, Serialize)]
struct PlayerDevicesResponse {
    active_device_id: Option<String>,
    devices: Vec<PlayerDevice>,
}

#[derive(Debug, Default, Deserialize)]
struct DeviceCommandBody {
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SeekCommandBody {
    position_ms: i64,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct VolumeCommandBody {
    volume_percent: u16,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ShuffleCommandBody {
    enabled: bool,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RepeatCommandBody {
    mode: RepeatMode,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct QueueCommandBody {
    track_uri: String,
    device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TransferCommandBody {
    device_id: String,
    play: Option<bool>,
}

#[derive(Debug, Serialize)]
struct PlayerCommandResponse {
    ok: bool,
    device_id: String,
    player: PlayerSnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    volume_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<RepeatMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    track_uri: Option<String>,
}

fn player_snapshot_to_sse_event(snapshot: &PlayerSnapshot) -> Event {
    let data = serde_json::to_string(snapshot).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("player").data(data)
}

fn listen_along_to_sse_event(state: &ListenAlongState) -> Event {
    let data = serde_json::to_string(state).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("listen_along").data(data)
}

async fn api_player_state(State(state): State<AppState>) -> Json<PlayerSnapshot> {
    Json(state.player.snapshot().await)
}

async fn api_player_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = std::result::Result<Event, Infallible>>> {
    let rx = state.player.subscribe();
    let initial = state.player.snapshot().await;

    let initial_stream = stream::once(async move {
        Ok::<Event, Infallible>(player_snapshot_to_sse_event(&initial))
    });

    let updates_stream = BroadcastStream::new(rx).filter_map(|item| async move {
        match item {
            Ok(snapshot) => Some(Ok::<Event, Infallible>(player_snapshot_to_sse_event(
                &snapshot,
            ))),
            Err(BroadcastStreamRecvError::Lagged(_)) => None,
        }
    });

    Sse::new(initial_stream.chain(updates_stream)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}

async fn api_player_devices(State(state): State<AppState>) -> Json<PlayerDevicesResponse> {
    let snap = state.player.snapshot().await;
    Json(PlayerDevicesResponse {
        active_device_id: snap.active_device_id,
        devices: snap.devices,
    })
}

async fn api_player_play(
    State(state): State<AppState>,
    body: Option<Json<PlayRequest>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let (device_id, player) = state.player.play(req).await.map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_pause(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (device_id, player) = state
        .player
        .pause(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: Some("paused"),
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_resume(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (device_id, player) = state
        .player
        .resume(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: Some("resumed"),
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_toggle(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (action, device_id, player) = state
        .player
        .toggle(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: Some(action),
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_next(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (device_id, player) = state
        .player
        .next(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_previous(
    State(state): State<AppState>,
    body: Option<Json<DeviceCommandBody>>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let device = body.and_then(|Json(v)| v.device_id);
    let (device_id, player) = state
        .player
        .previous(device.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_seek(
    State(state): State<AppState>,
    Json(body): Json<SeekCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (position_ms, device_id, player) = state
        .player
        .seek(body.position_ms, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: Some(position_ms),
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_volume(
    State(state): State<AppState>,
    Json(body): Json<VolumeCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (volume_percent, device_id, player) = state
        .player
        .set_volume(body.volume_percent, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: Some(volume_percent),
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_shuffle(
    State(state): State<AppState>,
    Json(body): Json<ShuffleCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (enabled, device_id, player) = state
        .player
        .set_shuffle(body.enabled, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: Some(enabled),
        mode: None,
        track_uri: None,
    }))
}

async fn api_player_repeat(
    State(state): State<AppState>,
    Json(body): Json<RepeatCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (mode, device_id, player) = state
        .player
        .set_repeat(body.mode, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: Some(mode),
        track_uri: None,
    }))
}

async fn api_player_queue(
    State(state): State<AppState>,
    Json(body): Json<QueueCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (track_uri, device_id, player) = state
        .player
        .add_to_queue(&body.track_uri, body.device_id.as_deref())
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: Some(track_uri),
    }))
}

async fn api_player_transfer(
    State(state): State<AppState>,
    Json(body): Json<TransferCommandBody>,
) -> Result<Json<PlayerCommandResponse>, (StatusCode, Json<ApiError>)> {
    let (device_id, player) = state
        .player
        .transfer(&body.device_id, body.play)
        .await
        .map_err(player_error_response)?;
    Ok(Json(PlayerCommandResponse {
        ok: true,
        device_id,
        player,
        action: None,
        position_ms: None,
        volume_percent: None,
        enabled: None,
        mode: None,
        track_uri: None,
    }))
}

async fn api_listen_along_state(State(state): State<AppState>) -> Json<ListenAlongState> {
    Json(state.listen_along.state().await)
}

async fn api_listen_along_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = std::result::Result<Event, Infallible>>> {
    let rx = state.listen_along.subscribe();
    let initial = state.listen_along.state().await;

    let initial_stream = stream::once(async move {
        Ok::<Event, Infallible>(listen_along_to_sse_event(&initial))
    });

    let updates_stream = BroadcastStream::new(rx).filter_map(|item| async move {
        match item {
            Ok(la_state) => Some(Ok::<Event, Infallible>(listen_along_to_sse_event(
                &la_state,
            ))),
            Err(BroadcastStreamRecvError::Lagged(_)) => None,
        }
    });

    Sse::new(initial_stream.chain(updates_stream)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}

async fn api_listen_along_start(
    State(state): State<AppState>,
    Json(req): Json<StartListenAlongRequest>,
) -> Result<Json<ListenAlongState>, (StatusCode, Json<ApiError>)> {
    let live_snap = state.live.snapshot().await;
    let offline = state.live.is_offline() || state.player.is_offline();
    let cache_dir = (*state.cache_dir).clone();
    let has_creds = tokio::task::spawn_blocking(move || has_cached_credentials(&cache_dir))
        .await
        .unwrap_or(false);
    let authenticated = has_creds
        || (live_snap.connected && live_snap.status == "live")
        || state.player.snapshot().await.connected;

    let own_user_uri = state
        .account_profile
        .read()
        .await
        .as_ref()
        .map(|p| p.user_uri.clone())
        .or_else(|| live_snap.account_uri.clone());

    let current_target = normalize_target_user_uri(&req.user_uri)
        .ok()
        .and_then(|normalized| {
            live_snap
                .friends
                .iter()
                .find(|f| f.user_uri.eq_ignore_ascii_case(&normalized))
                .map(live_friend_to_observation)
        });

    let la_state = state
        .listen_along
        .start(
            req,
            own_user_uri.as_deref(),
            current_target,
            offline,
            authenticated,
        )
        .await
        .map_err(listen_along_error_response)?;

    Ok(Json(la_state))
}

async fn api_listen_along_stop(
    State(state): State<AppState>,
    body: Option<Json<StopListenAlongRequest>>,
) -> Json<ListenAlongState> {
    let req = body.map(|Json(v)| v).unwrap_or_default();
    Json(state.listen_along.stop(req).await)
}

async fn api_listen_along_resync(
    State(state): State<AppState>,
    body: Option<Json<ResyncListenAlongRequest>>,
) -> Result<Json<ListenAlongState>, (StatusCode, Json<ApiError>)> {
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let current_la = state.listen_along.state().await;
    let live_snap = state.live.snapshot().await;
    let current_target = current_la.target.as_ref().and_then(|t| {
        live_snap
            .friends
            .iter()
            .find(|f| f.user_uri.eq_ignore_ascii_case(&t.user_uri))
            .map(live_friend_to_observation)
    });

    let la_state = state
        .listen_along
        .resync(req, current_target)
        .await
        .map_err(listen_along_error_response)?;
    Ok(Json(la_state))
}

async fn api_listen_along_settings(
    State(state): State<AppState>,
    Json(req): Json<UpdateListenAlongSettingsRequest>,
) -> Result<Json<ListenAlongState>, (StatusCode, Json<ApiError>)> {
    let la_state = state
        .listen_along
        .update_settings(req)
        .await
        .map_err(listen_along_error_response)?;
    Ok(Json(la_state))
}

async fn api_not_found() -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::NOT_FOUND,
        Json(ApiError {
            error: "API endpoint not found".to_string(),
            code: None,
        }),
    )
}

async fn serve_static(uri: Uri) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };

    if path != ".gitkeep"
        && let Some(asset) = WebAssets::get(path)
    {
        return asset_response(path, asset.data.into_owned());
    }

    // SPA fallback for client-side routes (only when not requesting a missing file with an extension)
    if !path.contains('.')
        && let Some(index) = WebAssets::get("index.html")
    {
        return asset_response("index.html", index.data.into_owned());
    }

    (
        StatusCode::NOT_FOUND,
        "Web UI assets not built. Run `npm install && npm run build` inside `web/`.",
    )
        .into_response()
}

fn asset_response(path: &str, bytes: Vec<u8>) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let mut response = (StatusCode::OK, bytes).into_response();
    if let Ok(value) = HeaderValue::from_str(mime.as_ref()) {
        response.headers_mut().insert(header::CONTENT_TYPE, value);
    }
    response
}

fn enrich_own_context_from_db(db_path: &Path, activity: &mut FriendActivity) {
    let Some(ctx) = activity.track.context.as_mut() else {
        return;
    };
    let needs_name = ctx.name.is_empty();
    let needs_image = ctx.image_url.as_deref().is_none_or(str::is_empty);
    if !needs_name && !needs_image {
        return;
    }
    let Ok(db) = Database::open(db_path) else {
        return;
    };
    let Ok(profiles) = db.query_profiles(None) else {
        return;
    };
    for profile in profiles {
        if let Some(pl) = profile
            .public_playlists
            .into_iter()
            .find(|p| p.uri.eq_ignore_ascii_case(&ctx.uri))
        {
            if needs_name && !pl.name.is_empty() {
                ctx.name = pl.name;
            }
            if ctx.owner.is_none() {
                ctx.owner = pl.owner_name;
            }
            if needs_image && pl.image_url.as_deref().is_some_and(|s| !s.is_empty()) {
                ctx.image_url = pl.image_url;
            }
            break;
        }
    }
}

fn log_poll_activities_to_db(
    db_path: &Path,
    activities: Vec<FriendActivity>,
    tracker: &mut PlayTracker,
    now_ms: i64,
    check_missed_polls: bool,
) -> Result<()> {
    let db = Database::open(db_path)?;

    if check_missed_polls {
        let _ = tracker.handle_full_snapshot(&db, activities, now_ms);
    } else {
        for item in activities {
            let _ = tracker.handle_friend_updated(&db, item, now_ms);
        }
    }

    let _ = tracker.check_maintenance(&db, now_ms);
    Ok(())
}

async fn log_activities_with_state(
    db_path: &Path,
    activities: Vec<FriendActivity>,
    tracker: &mut PlayTracker,
    now_ms: i64,
    grace_ms: i64,
    check_missed_polls: bool,
) {
    if activities.is_empty() && !check_missed_polls {
        return;
    }
    let db_path_clone = db_path.to_path_buf();
    let mut tracker_for_task = std::mem::replace(
        tracker,
        PlayTracker::new(Vec::new(), MAX_INFERRED_REPEATS, grace_ms),
    );
    let log_res = tokio::task::spawn_blocking(move || {
        let res = log_poll_activities_to_db(
            &db_path_clone,
            activities,
            &mut tracker_for_task,
            now_ms,
            check_missed_polls,
        );
        (tracker_for_task, res)
    })
    .await;
    match log_res {
        Ok((returned_tracker, Ok(()))) => {
            *tracker = returned_tracker;
        }
        Ok((returned_tracker, Err(err))) => {
            *tracker = returned_tracker;
            eprintln!("[warn] Failed to log live listens to SQLite: {err:#}");
        }
        Err(err) => {
            eprintln!("[warn] Live DB logging task panicked: {err}");
        }
    }
}

async fn close_open_sessions(db_path: &Path, tracker: &mut PlayTracker, grace_ms: i64) {
    if tracker
        .active_plays()
        .values()
        .all(|state| state.session_id.is_none())
    {
        return;
    }
    let db_path_owned = db_path.to_path_buf();
    let end_now_ms = Utc::now().timestamp_millis();
    let mut tracker_for_task = std::mem::replace(
        tracker,
        PlayTracker::new(Vec::new(), MAX_INFERRED_REPEATS, grace_ms),
    );
    let res = tokio::task::spawn_blocking(move || {
        if let Ok(db) = Database::open(&db_path_owned) {
            tracker_for_task.close_all_sessions(&db, end_now_ms);
        }
        tracker_for_task
    })
    .await;
    if let Ok(returned) = res {
        *tracker = returned;
    }
}

fn build_sorted_live_friends(
    friends_map: &HashMap<String, FriendActivity>,
    account_uri: Option<&str>,
) -> Vec<LiveFriendItem> {
    let mut friends: Vec<LiveFriendItem> = friends_map
        .values()
        .map(|a| {
            let mut item = LiveFriendItem::from(a);
            item.is_self =
                account_uri.is_some_and(|u| item.user_uri.eq_ignore_ascii_case(u));
            item
        })
        .collect();
    sort_live_friends(&mut friends);
    friends
}

fn format_transport_banner(transport: TransportPreference, poll_interval_secs: u64) -> String {
    match transport {
        TransportPreference::Auto => {
            format!("auto (realtime push -> {poll_interval_secs}s poll fallback)")
        }
        TransportPreference::Dealer => {
            format!("dealer (Dealer WS push -> {poll_interval_secs}s poll fallback)")
        }
        TransportPreference::Mercury => {
            format!("mercury (Mercury push -> {poll_interval_secs}s poll fallback)")
        }
        TransportPreference::Poll => format!("poll ({poll_interval_secs}s HTTP polling)"),
    }
}

async fn wait_own_update(rx: &mut Option<watch::Receiver<u64>>) -> bool {
    match rx {
        Some(r) => r.changed().await.is_ok(),
        None => std::future::pending().await,
    }
}

async fn wait_own_player_update(
    rx: &mut Option<broadcast::Receiver<PlayerSnapshot>>,
) -> Option<PlayerSnapshot> {
    match rx {
        Some(r) => loop {
            match r.recv().await {
                Ok(snap) => return Some(snap),
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        },
        None => std::future::pending().await,
    }
}

async fn prepare_own_activity(
    own_observer: Option<&OwnPlaybackObserver>,
    own_session: Option<&librespot_core::session::Session>,
    own_name_cache: &mut NameCache,
    account_uri: Option<&str>,
    play_tracker: &PlayTracker,
    db_path: &Path,
) -> Option<FriendActivity> {
    let mut own_activity = own_observer?.latest()?;
    if let Some(session) = own_session {
        enrich_activity(session, &mut own_activity, own_name_cache).await;
    }
    if own_activity.playing
        && let Some(own_uri) = account_uri
        && let Some(prev) = play_tracker.active_plays().get(own_uri)
        && prev.is_playing
        && prev.track_uri == own_activity.track.uri
        && (own_activity.timestamp - prev.cycle_started_at_ms).abs() <= 20_000
    {
        own_activity.timestamp = prev.cycle_started_at_ms;
    }
    let db_path_clone = db_path.to_path_buf();
    let enriched = tokio::task::spawn_blocking(move || {
        enrich_own_context_from_db(&db_path_clone, &mut own_activity);
        own_activity
    })
    .await
    .ok()?;
    Some(enriched)
}

async fn sync_user_social_relations(
    session: &Session,
    db_path: &Path,
    user_uri: &str,
    user_name: &str,
) {
    match fetch_user_followers(session, user_uri).await {
        Ok(social_snap) => {
            let db_path_clone = db_path.to_path_buf();
            let owner_name = user_name.to_string();
            let res = tokio::task::spawn_blocking(move || -> Result<()> {
                let db = Database::open(&db_path_clone)?;
                let _ = db.upsert_social_relations(&owner_name, &social_snap)?;
                Ok(())
            })
            .await;
            if let Ok(Err(e)) = res {
                eprintln!("[warn] upsert_social_relations (followers) failed for {user_uri}: {e}");
            }
        }
        Err(e) => {
            eprintln!("[warn] Followers sync failed for {user_uri}: {e}");
        }
    }

    match fetch_user_following(session, user_uri).await {
        Ok(social_snap) => {
            let db_path_clone = db_path.to_path_buf();
            let owner_name = user_name.to_string();
            let res = tokio::task::spawn_blocking(move || -> Result<()> {
                let db = Database::open(&db_path_clone)?;
                let _ = db.upsert_social_relations(&owner_name, &social_snap)?;
                Ok(())
            })
            .await;
            if let Ok(Err(e)) = res {
                eprintln!("[warn] upsert_social_relations (following) failed for {user_uri}: {e}");
            }
        }
        Err(e) => {
            eprintln!("[warn] Following sync failed for {user_uri}: {e}");
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_live_stream(
    live: Arc<LiveHub>,
    player_hub: Arc<PlayerHub>,
    listen_along: Arc<ListenAlongManager>,
    cache_dir: PathBuf,
    db_path: PathBuf,
    poll_interval_secs: u64,
    transport_pref: TransportPreference,
    debug_push: bool,
    log_to_db: bool,
    mut shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    let interval_secs = poll_interval_secs.max(MIN_POLL_INTERVAL_SECS);
    let grace_ms = ((interval_secs as i64) * 1000).max(25_000);

    tokio::spawn(async move {
        let mut own_name_cache = NameCache::default();
        let mut play_tracker = PlayTracker::new(Vec::new(), MAX_INFERRED_REPEATS, grace_ms);
        let mut known_friend_uris: BTreeSet<String> = BTreeSet::new();
        let mut last_profile_sync: Option<Instant> = None;

        loop {
            if *shutdown_rx.borrow() {
                listen_along.handle_disconnect_or_logout().await;
                player_hub.set_session(None).await;
                close_open_sessions(&db_path, &mut play_tracker, grace_ms).await;
                return;
            }

            // Register wakeup before checking credentials so a concurrent login notify is never missed.
            let auth_notified = live.auth_notify.notified();
            tokio::pin!(auth_notified);
            auth_notified.as_mut().enable();

            let cache_dir_check = cache_dir.clone();
            let has_credentials =
                tokio::task::spawn_blocking(move || has_cached_credentials(&cache_dir_check))
                    .await
                    .unwrap_or(false);

            if !has_credentials {
                listen_along.handle_disconnect_or_logout().await;
                player_hub.set_session(None).await;
                close_open_sessions(&db_path, &mut play_tracker, grace_ms).await;
                play_tracker.clear();
                live.set_account_profile(None).await;
                let prev = live.snapshot().await;
                if prev.status != "unauthenticated" || prev.connected || prev.account.is_some() {
                    live.publish(LiveSnapshot {
                        connected: false,
                        status: "unauthenticated".to_string(),
                        transport: None,
                        message: Some(
                            "Connect your Spotify account to enable live activity".to_string(),
                        ),
                        account: None,
                        account_uri: None,
                        account_profile: None,
                        updated_at_ms: Some(Utc::now().timestamp_millis()),
                        poll_interval_secs: interval_secs,
                        friends: Vec::new(),
                    })
                    .await;
                }

                tokio::select! {
                    _ = auth_notified => {}
                    _ = shutdown_rx.changed() => {
                        return;
                    }
                }
                continue;
            }

            let own_session = match connect_cached(&cache_dir).await {
                Ok(session) => Some(session),
                Err(err) => {
                    let err_msg = format!("{err:#}");
                    if err_msg.contains("No cached Spotify credentials") {
                        continue;
                    }
                    eprintln!("[warn] Own playback observer session connect failed: {err_msg}");
                    None
                }
            };
            player_hub.set_session(own_session.clone()).await;

            let mut current_account: Option<String> = own_session
                .as_ref()
                .map(|s| s.username())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    open_cache(&cache_dir)
                        .ok()
                        .and_then(|cache| cache.credentials())
                        .and_then(|creds| creds.username)
                        .filter(|s| !s.is_empty())
                });
            let mut account_uri = current_account
                .as_ref()
                .map(|u| format!("spotify:user:{u}"));
            if let Some(uri) = &account_uri {
                known_friend_uris.insert(uri.clone());
            }

            let mut account_profile: Option<AccountProfile> = if let (Some(username), Some(own_uri)) =
                (&current_account, &account_uri)
            {
                let fetched = if let Some(session) = own_session.as_ref() {
                    fetch_user_profile(session, own_uri).await.ok()
                } else {
                    None
                };
                match fetched {
                    Some(snap) => {
                        let display_name = if snap.user_name.trim().is_empty() {
                            username.clone()
                        } else {
                            snap.user_name.clone()
                        };
                        let image_url = snap.image_url.clone();
                        let db_path_clone = db_path.clone();
                        let snap_clone = snap.clone();
                        let _ = tokio::task::spawn_blocking(move || -> Result<()> {
                            let db = Database::open(&db_path_clone)?;
                            let _ = db.upsert_profile(&snap_clone)?;
                            Ok(())
                        })
                        .await;
                        if let Some(session) = own_session.as_ref() {
                            sync_user_social_relations(session, &db_path, own_uri, &display_name)
                                .await;
                        }
                        Some(AccountProfile {
                            user_uri: own_uri.clone(),
                            username: username.clone(),
                            display_name,
                            image_url,
                        })
                    }
                    None => {
                        let db_path_clone = db_path.clone();
                        let own_uri_clone = own_uri.clone();
                        let stored = tokio::task::spawn_blocking(move || -> Option<StoredProfile> {
                            Database::open(&db_path_clone)
                                .ok()
                                .and_then(|db| db.get_profile_by_uri(&own_uri_clone).ok().flatten())
                        })
                        .await
                        .ok()
                        .flatten();

                        match stored {
                            Some(p) => Some(AccountProfile {
                                user_uri: own_uri.clone(),
                                username: username.clone(),
                                display_name: if p.user_name.trim().is_empty() {
                                    username.clone()
                                } else {
                                    p.user_name
                                },
                                image_url: p.image_url,
                            }),
                            None => Some(AccountProfile {
                                user_uri: own_uri.clone(),
                                username: username.clone(),
                                display_name: username.clone(),
                                image_url: None,
                            }),
                        }
                    }
                }
            } else {
                None
            };

            live.set_account_profile(account_profile.clone()).await;

            let mut own_observer: Option<OwnPlaybackObserver> = None;
            let mut own_updates_rx: Option<watch::Receiver<u64>> = None;
            let mut own_player_rx: Option<broadcast::Receiver<PlayerSnapshot>> = None;
            if let Some(session) = own_session.as_ref() {
                let (own_name, own_image) = match &account_profile {
                    Some(p) => (p.display_name.clone(), p.image_url.clone()),
                    None => (session.username(), None),
                };
                let obs = OwnPlaybackObserver::spawn(session.clone(), own_name, own_image);
                own_updates_rx = Some(obs.subscribe_updates());
                own_player_rx = Some(obs.subscribe_player());
                let mut initial_player = obs.latest_player();
                enrich_player_snapshot(session, &mut initial_player, &mut own_name_cache).await;
                player_hub.publish(initial_player).await;
                own_observer = Some(obs);
            }

            let mut friends_map: HashMap<String, FriendActivity> = HashMap::new();
            let mut current_transport: Option<String> = None;

            let (stream_shutdown_tx, stream_shutdown_rx) = watch::channel(false);
            let stream_config = StreamConfig {
                poll_interval_secs: interval_secs,
                resync_interval_secs: DEFAULT_RESYNC_INTERVAL_SECS,
                transport: transport_pref,
                debug_push,
            };

            let (mut event_rx, stream_handle) = spawn_activity_stream_with_targets(
                cache_dir.clone(),
                stream_config,
                Arc::clone(&live.refresh_notify),
                stream_shutdown_rx,
                listen_along.subscribe_extra_targets(),
            );

            loop {
                if *shutdown_rx.borrow() {
                    let _ = stream_shutdown_tx.send(true);
                    let _ = tokio::time::timeout(Duration::from_secs(2), stream_handle).await;
                    listen_along.handle_disconnect_or_logout().await;
                    player_hub.set_session(None).await;
                    close_open_sessions(&db_path, &mut play_tracker, grace_ms).await;
                    if let Some(obs) = own_observer.take() {
                        obs.shutdown().await;
                    }
                    if let Some(session) = own_session {
                        session.shutdown();
                    }
                    return;
                }

                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            let _ = stream_shutdown_tx.send(true);
                            let _ = tokio::time::timeout(Duration::from_secs(2), stream_handle).await;
                            listen_along.handle_disconnect_or_logout().await;
                            player_hub.set_session(None).await;
                            close_open_sessions(&db_path, &mut play_tracker, grace_ms).await;
                            if let Some(obs) = own_observer.take() {
                                obs.shutdown().await;
                            }
                            if let Some(session) = own_session {
                                session.shutdown();
                            }
                            return;
                        }
                    }
                    _ = live.auth_notify.notified() => {
                        let cache_dir_check = cache_dir.clone();
                        let still_auth = tokio::task::spawn_blocking(move || {
                            has_cached_credentials(&cache_dir_check)
                        })
                        .await
                        .unwrap_or(true);
                        if !still_auth {
                            let _ = stream_shutdown_tx.send(true);
                            let _ = tokio::time::timeout(Duration::from_secs(2), stream_handle).await;
                            listen_along.handle_disconnect_or_logout().await;
                            player_hub.set_session(None).await;
                            close_open_sessions(&db_path, &mut play_tracker, grace_ms).await;
                            play_tracker.clear();
                            if let Some(obs) = own_observer.take() {
                                obs.shutdown().await;
                            }
                            if let Some(session) = own_session {
                                session.shutdown();
                            }
                            break;
                        }
                    }
                    maybe_player = wait_own_player_update(&mut own_player_rx) => {
                        match maybe_player {
                            Some(mut player_snap) => {
                                if let Some(session) = own_session.as_ref() {
                                    enrich_player_snapshot(session, &mut player_snap, &mut own_name_cache).await;
                                }
                                let now_ms = Utc::now().timestamp_millis();
                                let obs = player_snapshot_to_observation(&player_snap, now_ms);
                                player_hub.publish(player_snap).await;
                                listen_along.on_player_update(obs, now_ms).await;
                            }
                            None => {
                                own_player_rx = None;
                            }
                        }
                    }
                    updated = wait_own_update(&mut own_updates_rx) => {
                        if !updated {
                            own_updates_rx = None;
                        } else if let Some(own_activity) = prepare_own_activity(
                            own_observer.as_ref(),
                            own_session.as_ref(),
                            &mut own_name_cache,
                            account_uri.as_deref(),
                            &play_tracker,
                            &db_path,
                        )
                        .await
                        {
                            let now_ms = Utc::now().timestamp_millis();
                            known_friend_uris.insert(own_activity.user.uri.clone());
                            friends_map.insert(own_activity.user.uri.clone(), own_activity.clone());

                            if log_to_db {
                                log_activities_with_state(
                                    &db_path,
                                    vec![own_activity],
                                    &mut play_tracker,
                                    now_ms,
                                    grace_ms,
                                    false,
                                )
                                .await;
                            }

                            let prev = live.snapshot().await;
                            if prev.connected && prev.status == "live" {
                                let sorted =
                                    build_sorted_live_friends(&friends_map, account_uri.as_deref());
                                live.publish(LiveSnapshot {
                                    connected: true,
                                    status: "live".to_string(),
                                    transport: current_transport.clone().or(prev.transport),
                                    message: None,
                                    account: current_account.clone(),
                                    account_uri: account_uri.clone(),
                                    account_profile: account_profile.clone(),
                                    updated_at_ms: Some(now_ms),
                                    poll_interval_secs: interval_secs,
                                    friends: sorted,
                                })
                                .await;
                            }
                        }
                    }
                    ev = event_rx.recv() => {
                        let Some(event) = ev else {
                            let _ = stream_shutdown_tx.send(true);
                            let _ = tokio::time::timeout(Duration::from_secs(2), stream_handle).await;
                            player_hub.set_session(None).await;
                            if let Some(obs) = own_observer.take() {
                                obs.shutdown().await;
                            }
                            if let Some(session) = own_session {
                                session.shutdown();
                            }
                            break;
                        };

                        match event {
                            ActivityEvent::SessionReconnected { account } => {
                                if let Some(acc) = account {
                                    account_uri = Some(format!("spotify:user:{acc}"));
                                    current_account = Some(acc);
                                }
                            }
                            ActivityEvent::TransportChanged { mode, .. } => {
                                current_transport = Some(mode.as_str().to_string());
                                let prev = live.snapshot().await;
                                if prev.connected && prev.status == "live" {
                                    live.publish(LiveSnapshot {
                                        transport: current_transport.clone(),
                                        ..prev
                                    })
                                    .await;
                                }
                            }
                            ActivityEvent::FullSnapshot { mut friends, transport } => {
                                let now_ms = Utc::now().timestamp_millis();
                                current_transport = Some(transport.as_str().to_string());

                                if let Some(own_activity) = prepare_own_activity(
                                    own_observer.as_ref(),
                                    own_session.as_ref(),
                                    &mut own_name_cache,
                                    account_uri.as_deref(),
                                    &play_tracker,
                                    &db_path,
                                )
                                .await
                                {
                                    friends.retain(|a| {
                                        !a.user.uri.eq_ignore_ascii_case(&own_activity.user.uri)
                                    });
                                    friends.push(own_activity);
                                }

                                friends_map.clear();
                                for item in &friends {
                                    known_friend_uris.insert(item.user.uri.clone());
                                    friends_map.insert(item.user.uri.clone(), item.clone());
                                }

                                if log_to_db {
                                    log_activities_with_state(
                                        &db_path,
                                        friends,
                                        &mut play_tracker,
                                        now_ms,
                                        grace_ms,
                                        true,
                                    )
                                    .await;
                                }

                                let sorted =
                                    build_sorted_live_friends(&friends_map, account_uri.as_deref());
                                let observations: Vec<LiveTargetObservation> =
                                    sorted.iter().map(live_friend_to_observation).collect();
                                live.publish(LiveSnapshot {
                                    connected: true,
                                    status: "live".to_string(),
                                    transport: current_transport.clone(),
                                    message: None,
                                    account: current_account.clone(),
                                    account_uri: account_uri.clone(),
                                    account_profile: account_profile.clone(),
                                    updated_at_ms: Some(now_ms),
                                    poll_interval_secs: interval_secs,
                                    friends: sorted,
                                })
                                .await;
                                listen_along.on_live_update(&observations, now_ms).await;

                                // Periodic profile sync (every 30 min) when logging to SQLite
                                if log_to_db
                                    && !known_friend_uris.is_empty()
                                    && last_profile_sync
                                        .is_none_or(|t| t.elapsed() >= PROFILE_SYNC_INTERVAL)
                                    && let Some(session) = own_session.as_ref().filter(|s| !s.is_invalid())
                                {
                                    let uris_to_sync: Vec<String> =
                                        known_friend_uris.iter().cloned().collect();
                                    for uri in uris_to_sync {
                                        if *shutdown_rx.borrow() {
                                            break;
                                        }
                                        if let Ok(snap) = fetch_user_profile(session, &uri).await {
                                            if account_uri
                                                .as_deref()
                                                .is_some_and(|own| own.eq_ignore_ascii_case(&uri))
                                                && let Some(username) = &current_account
                                            {
                                                let display_name = if snap.user_name.trim().is_empty() {
                                                    username.clone()
                                                } else {
                                                    snap.user_name.clone()
                                                };
                                                let updated = AccountProfile {
                                                    user_uri: uri.clone(),
                                                    username: username.clone(),
                                                    display_name: display_name.clone(),
                                                    image_url: snap.image_url.clone(),
                                                };
                                                if let Some(obs) = own_observer.as_ref() {
                                                    obs.update_profile(
                                                        display_name,
                                                        snap.image_url.clone(),
                                                    );
                                                }
                                                account_profile = Some(updated.clone());
                                                live.set_account_profile(Some(updated)).await;
                                            }
                                            let owner_name_for_social = snap.user_name.clone();
                                            let db_path_clone = db_path.clone();
                                            let _ = tokio::task::spawn_blocking(move || -> Result<()> {
                                                let db = Database::open(&db_path_clone)?;
                                                let _ = db.upsert_profile(&snap)?;
                                                Ok(())
                                            })
                                            .await;
                                            sync_user_social_relations(
                                                session,
                                                &db_path,
                                                &uri,
                                                &owner_name_for_social,
                                            )
                                            .await;
                                        }
                                    }
                                    last_profile_sync = Some(Instant::now());
                                }
                            }
                            ActivityEvent::FriendUpdated {
                                activity,
                                transport,
                            } => {
                                let now_ms = Utc::now().timestamp_millis();
                                current_transport = Some(transport.as_str().to_string());
                                known_friend_uris.insert(activity.user.uri.clone());
                                friends_map.insert(activity.user.uri.clone(), activity.clone());

                                if log_to_db {
                                    log_activities_with_state(
                                        &db_path,
                                        vec![activity],
                                        &mut play_tracker,
                                        now_ms,
                                        grace_ms,
                                        false,
                                    )
                                    .await;
                                }

                                let sorted =
                                    build_sorted_live_friends(&friends_map, account_uri.as_deref());
                                let observations: Vec<LiveTargetObservation> =
                                    sorted.iter().map(live_friend_to_observation).collect();
                                live.publish(LiveSnapshot {
                                    connected: true,
                                    status: "live".to_string(),
                                    transport: current_transport.clone(),
                                    message: None,
                                    account: current_account.clone(),
                                    account_uri: account_uri.clone(),
                                    account_profile: account_profile.clone(),
                                    updated_at_ms: Some(now_ms),
                                    poll_interval_secs: interval_secs,
                                    friends: sorted,
                                })
                                .await;
                                listen_along.on_live_update(&observations, now_ms).await;
                            }
                            ActivityEvent::Error {
                                message,
                                consecutive_errors,
                            } => {
                                if message.contains("No cached Spotify credentials") {
                                    let _ = stream_shutdown_tx.send(true);
                                    let _ = tokio::time::timeout(
                                        Duration::from_secs(2),
                                        stream_handle,
                                    )
                                    .await;
                                    listen_along.handle_disconnect_or_logout().await;
                                    player_hub.set_session(None).await;
                                    close_open_sessions(&db_path, &mut play_tracker, grace_ms).await;
                                    play_tracker.clear();
                                    if let Some(obs) = own_observer.take() {
                                        obs.shutdown().await;
                                    }
                                    if let Some(session) = own_session {
                                        session.shutdown();
                                    }
                                    live.set_account_profile(None).await;
                                    live.publish(LiveSnapshot {
                                        connected: false,
                                        status: "unauthenticated".to_string(),
                                        transport: None,
                                        message: Some(
                                            "Connect your Spotify account to enable live activity"
                                                .to_string(),
                                        ),
                                        account: None,
                                        account_uri: None,
                                        account_profile: None,
                                        updated_at_ms: Some(Utc::now().timestamp_millis()),
                                        poll_interval_secs: interval_secs,
                                        friends: Vec::new(),
                                    })
                                    .await;
                                    break;
                                }

                                eprintln!(
                                    "[warn] Live feed stream error (#{consecutive_errors}): {message}"
                                );
                                let prev = live.snapshot().await;
                                live.publish(LiveSnapshot {
                                    connected: false,
                                    status: "error".to_string(),
                                    transport: prev.transport,
                                    message: Some(format!("Stream error: {message}")),
                                    account: prev.account.or_else(|| current_account.clone()),
                                    account_uri: prev.account_uri.or_else(|| account_uri.clone()),
                                    account_profile: prev
                                        .account_profile
                                        .or_else(|| account_profile.clone()),
                                    updated_at_ms: prev.updated_at_ms,
                                    poll_interval_secs: interval_secs,
                                    friends: prev.friends,
                                })
                                .await;
                            }
                        }
                    }
                }
            }
        }
    })
}

pub fn build_router(db_path: PathBuf, live: Arc<LiveHub>) -> Router {
    let cache_dir = db_path
        .parent()
        .map(|p| p.join("cache"))
        .unwrap_or_else(|| PathBuf::from("cache"));
    build_router_with_cache(db_path, cache_dir, live)
}

pub fn build_router_with_cache(db_path: PathBuf, cache_dir: PathBuf, live: Arc<LiveHub>) -> Router {
    let player = Arc::new(PlayerHub::new(live.is_offline()));
    let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
        Arc::clone(&player),
    ))));
    build_router_with_hubs(db_path, cache_dir, live, player, listen_along)
}

pub fn build_router_with_hubs(
    db_path: PathBuf,
    cache_dir: PathBuf,
    live: Arc<LiveHub>,
    player: Arc<PlayerHub>,
    listen_along: Arc<ListenAlongManager>,
) -> Router {
    let account_profile = live.account_profile_handle();
    let auth_in_progress = live.auth_in_progress_handle();
    let state = AppState {
        db_path: Arc::new(db_path),
        cache_dir: Arc::new(cache_dir),
        live,
        player,
        listen_along,
        account_profile,
        auth_in_progress,
        pending_auth: Arc::new(Mutex::new(None)),
    };

    let api_router = Router::new()
        .route("/overview", get(api_overview))
        .route("/friends", get(api_friends))
        .route("/history", get(api_history))
        .route("/contexts", get(api_contexts))
        .route("/rebuild", get(api_rebuild))
        .route("/overlap", get(api_overlap))
        .route("/profiles", get(api_profiles))
        .route("/changes", get(api_changes))
        .route("/social", get(api_social))
        .route("/social/network", get(api_social_network))
        .route("/live", get(api_live))
        .route("/live/stream", get(api_live_stream))
        .route("/live/refresh", post(api_live_refresh))
        .route("/auth/status", get(api_auth_status))
        .route("/auth/login", post(api_auth_login))
        .route("/auth/complete", post(api_auth_complete))
        .route("/auth/cancel", post(api_auth_cancel))
        .route("/auth/logout", post(api_auth_logout))
        .route("/player", get(api_player_state))
        .route("/player/stream", get(api_player_stream))
        .route("/player/devices", get(api_player_devices))
        .route("/player/play", post(api_player_play))
        .route("/player/pause", post(api_player_pause))
        .route("/player/resume", post(api_player_resume))
        .route("/player/toggle", post(api_player_toggle))
        .route("/player/next", post(api_player_next))
        .route("/player/previous", post(api_player_previous))
        .route("/player/seek", post(api_player_seek))
        .route("/player/volume", post(api_player_volume))
        .route("/player/shuffle", post(api_player_shuffle))
        .route("/player/repeat", post(api_player_repeat))
        .route("/player/queue", post(api_player_queue))
        .route("/player/transfer", post(api_player_transfer))
        .route("/listen-along", get(api_listen_along_state))
        .route("/listen-along/stream", get(api_listen_along_stream))
        .route("/listen-along/start", post(api_listen_along_start))
        .route("/listen-along/stop", post(api_listen_along_stop))
        .route("/listen-along/resync", post(api_listen_along_resync))
        .route(
            "/listen-along/settings",
            patch(api_listen_along_settings).post(api_listen_along_settings),
        )
        .fallback(api_not_found);

    Router::new()
        .nest("/api", api_router)
        .fallback(serve_static)
        .with_state(state)
}

pub async fn start_embedded_server(config: UiConfig) -> anyhow::Result<EmbeddedServerHandle> {
    // Ensure database file and schema are initialized up front
    let _ = Database::open(&config.db_path)?;

    let ip: IpAddr = config
        .host
        .parse()
        .with_context(|| format!("Invalid bind host IP address: '{}'", config.host))?;
    let bind_addr = SocketAddr::new(ip, config.port);

    let listener = tokio::net::TcpListener::bind(bind_addr)
        .await
        .with_context(|| format!("Failed to bind web server on {bind_addr}"))?;
    let addr = listener
        .local_addr()
        .context("Failed to read local address for embedded web server")?;

    let poll_interval_secs = config.poll_interval_secs.max(MIN_POLL_INTERVAL_SECS);
    let live = Arc::new(LiveHub::new(poll_interval_secs, config.offline));
    let player = Arc::new(PlayerHub::new(config.offline));
    let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
        Arc::clone(&player),
    ))));
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    let stream_handle = if !config.offline {
        Some(spawn_live_stream(
            Arc::clone(&live),
            Arc::clone(&player),
            Arc::clone(&listen_along),
            config.cache_dir.clone(),
            config.db_path.clone(),
            poll_interval_secs,
            config.transport,
            config.debug_push,
            config.log_to_db,
            shutdown_rx.clone(),
        ))
    } else {
        None
    };

    let app = build_router_with_hubs(config.db_path, config.cache_dir, live, player, listen_along);
    let mut server_shutdown_rx = shutdown_rx;
    let task = tokio::spawn(async move {
        let shutdown_fut = async move {
            if *server_shutdown_rx.borrow() {
                return;
            }
            let _ = server_shutdown_rx.changed().await;
        };

        if let Err(err) = axum::serve(listener, app)
            .with_graceful_shutdown(shutdown_fut)
            .await
        {
            eprintln!("[error] Embedded web server exited with error: {err:#}");
        }

        if let Some(handle) = stream_handle {
            let _ = tokio::time::timeout(Duration::from_secs(3), handle).await;
        }
    });

    Ok(EmbeddedServerHandle {
        addr,
        shutdown_tx,
        task,
    })
}

pub async fn run_server(config: UiConfig) -> Result<()> {
    let open_browser = config.open_browser;
    let offline = config.offline;
    let log_to_db = config.log_to_db;
    let transport = config.transport;
    let poll_interval_secs = config.poll_interval_secs.max(MIN_POLL_INTERVAL_SECS);

    let handle = start_embedded_server(config).await?;
    let ip = handle.addr.ip();
    let port = handle.addr.port();

    let display_host = match ip {
        IpAddr::V4(v4) if v4.is_unspecified() => "127.0.0.1".to_string(),
        IpAddr::V6(v6) if v6.is_unspecified() => "[::1]".to_string(),
        IpAddr::V6(v6) => format!("[{v6}]"),
        IpAddr::V4(v4) => v4.to_string(),
    };
    let url = format!("http://{display_host}:{port}");
    println!("bside UI running at {url}");
    if offline {
        println!("Mode: offline archive only");
    } else {
        println!(
            "Mode: {} (SQLite logging: {})",
            format_transport_banner(transport, poll_interval_secs),
            if log_to_db { "on" } else { "off" }
        );
    }
    println!("Press Ctrl+C to stop.");

    if open_browser && let Err(err) = open::that(&url) {
        eprintln!("Could not open browser automatically: {err}");
    }

    shutdown_signal().await;
    handle.shutdown().await;

    println!("\nbside UI stopped.");
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::path::Path;
    use std::time::{SystemTime, UNIX_EPOCH};

    use axum::body::Body;
    use axum::http::{Method, Request};
    use chrono::Utc;
    use serde_json::Value;
    use tower::ServiceExt;

    use crate::spotify::{
        FriendActivity, FriendTrack, FriendUser, NamedUri, PublicPlaylist, TrackContext,
        TransportMode, UserProfileSnapshot,
    };

    fn make_temp_db_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "bside-web-test-{label}-{}-{nanos}.db",
            std::process::id()
        ))
    }

    fn seed_sample_db(path: &Path) {
        let db = Database::open(path).expect("open db");
        let now_ms = Utc::now().timestamp_millis();

        let alice_track_1 = FriendActivity {
            timestamp: now_ms - 60_000,
            playing: true,
            user: FriendUser {
                uri: "spotify:user:alice".to_string(),
                name: "Alice".to_string(),
                image_url: Some("https://example.com/alice.jpg".to_string()),
            },
            track: FriendTrack {
                uri: "spotify:track:111".to_string(),
                name: "Midnight City".to_string(),
                image_url: Some("https://example.com/cover1.jpg".to_string()),
                album: Some(NamedUri {
                    uri: "spotify:album:a1".to_string(),
                    name: "Hurry Up, We're Dreaming".to_string(),
                }),
                artist: Some(NamedUri {
                    uri: "spotify:artist:m83".to_string(),
                    name: "M83".to_string(),
                }),
                artists: vec![NamedUri {
                    uri: "spotify:artist:m83".to_string(),
                    name: "M83".to_string(),
                }],
                context: Some(TrackContext {
                    uri: "spotify:user:alice:collection".to_string(),
                    name: "Liked Songs".to_string(),
                    index: None,
                    context_type: "liked_songs".to_string(),
                    owner: Some("Alice".to_string()),
                    is_private: true,
                    image_url: None,
                }),
                item_type: "track".to_string(),
                duration_ms: Some(243_000),
                popularity: Some(78),
                explicit: Some(false),
                track_number: Some(2),
                disc_number: Some(1),
                isrc: Some("FR1234567890".to_string()),
                album_type: Some("album".to_string()),
                release_date: Some("2011-10-18".to_string()),
                album_label: Some("Naïve".to_string()),
                cover_url: Some("https://example.com/cover1.jpg".to_string()),
            },
        };

        let bob_track_1 = FriendActivity {
            timestamp: now_ms - 120_000,
            playing: false,
            user: FriendUser {
                uri: "spotify:user:bob".to_string(),
                name: "Bob".to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: "spotify:track:111".to_string(),
                name: "Midnight City".to_string(),
                image_url: Some("https://example.com/cover1.jpg".to_string()),
                album: Some(NamedUri {
                    uri: "spotify:album:a1".to_string(),
                    name: "Hurry Up, We're Dreaming".to_string(),
                }),
                artist: Some(NamedUri {
                    uri: "spotify:artist:m83".to_string(),
                    name: "M83".to_string(),
                }),
                artists: vec![NamedUri {
                    uri: "spotify:artist:m83".to_string(),
                    name: "M83".to_string(),
                }],
                context: Some(TrackContext {
                    uri: "spotify:playlist:pub1".to_string(),
                    name: "Synthwave Night".to_string(),
                    index: None,
                    context_type: "playlist".to_string(),
                    owner: Some("Bob".to_string()),
                    is_private: false,
                    image_url: None,
                }),
                item_type: "track".to_string(),
                duration_ms: Some(243_000),
                popularity: Some(78),
                explicit: Some(false),
                track_number: Some(2),
                disc_number: Some(1),
                isrc: Some("FR1234567890".to_string()),
                album_type: Some("album".to_string()),
                release_date: Some("2011-10-18".to_string()),
                album_label: Some("Naïve".to_string()),
                cover_url: Some("https://example.com/cover1.jpg".to_string()),
            },
        };

        db.insert_listen(&alice_track_1).expect("insert alice");
        db.insert_listen(&bob_track_1).expect("insert bob");

        let profile_v1 = UserProfileSnapshot {
            user_uri: "spotify:user:alice".to_string(),
            user_name: "Alice".to_string(),
            image_url: Some("https://example.com/alice.jpg".to_string()),
            color: Some(123456),
            followers_count: Some(10),
            following_count: Some(20),
            recently_played_artists: vec![NamedUri {
                uri: "spotify:artist:m83".to_string(),
                name: "M83".to_string(),
            }],
            public_playlists: vec![PublicPlaylist {
                uri: "spotify:playlist:p1".to_string(),
                name: "Late Night".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_uri: Some("spotify:user:alice".to_string()),
                followers_count: Some(3),
                image_url: None,
            }],
            ..Default::default()
        };
        let mut profile_v2 = profile_v1.clone();
        profile_v2.followers_count = Some(12);
        profile_v2.public_playlists.push(PublicPlaylist {
            uri: "spotify:playlist:p2".to_string(),
            name: "Morning Coffee".to_string(),
            owner_name: Some("Alice".to_string()),
            owner_uri: Some("spotify:user:alice".to_string()),
            followers_count: Some(1),
            image_url: None,
        });

        db.upsert_profile(&profile_v1).expect("upsert v1");
        db.upsert_profile(&profile_v2).expect("upsert v2");
    }

    async fn get_json(app: &Router, uri: &str) -> (StatusCode, Value) {
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .expect("router response");
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .expect("read body");
        let json: Value = serde_json::from_slice(&bytes).expect("valid json");
        (status, json)
    }

    async fn post_json(app: &Router, uri: &str) -> (StatusCode, Value) {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(uri)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("router response");
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .expect("read body");
        let json: Value = serde_json::from_slice(&bytes).expect("valid json");
        (status, json)
    }

    #[tokio::test]
    async fn test_api_endpoints_return_valid_json() {
        let db_path = make_temp_db_path("all-endpoints");
        seed_sample_db(&db_path);
        let live = Arc::new(LiveHub::new(15, true));
        let app = build_router(db_path.clone(), Arc::clone(&live));

        let (status, overview) = get_json(&app, "/api/overview?friend=&days=30").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(overview["stats"]["total_plays"], 2);
        assert_eq!(overview["friends_summary"].as_array().unwrap().len(), 2);
        assert_eq!(overview["recent_listens"].as_array().unwrap().len(), 2);

        let (status, friends) = get_json(&app, "/api/friends").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(friends.as_array().unwrap().len(), 2);
        assert_eq!(friends[0]["user_name"], "Alice");
        assert_eq!(friends[0]["is_live"], true);

        let (status, history) =
            get_json(&app, "/api/history?friend=alice&days=30&limit=50&offset=0&q=midnight").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(history["total"], 1);
        assert_eq!(history["limit"], 50);
        assert_eq!(history["offset"], 0);
        assert_eq!(history["has_more"], false);
        let hist_arr = history["items"].as_array().unwrap();
        assert_eq!(hist_arr.len(), 1);
        assert_eq!(
            hist_arr[0]["spotify_url"],
            "https://open.spotify.com/track/111"
        );
        assert_eq!(
            hist_arr[0]["user_image_url"],
            "https://example.com/alice.jpg"
        );

        let (status, multi_history) =
            get_json(&app, "/api/history?users=spotify:user:alice,spotify:user:bob&limit=1&offset=0")
                .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(multi_history["total"], 2);
        assert_eq!(multi_history["items"].as_array().unwrap().len(), 1);
        assert_eq!(multi_history["has_more"], true);

        let (status, contexts) = get_json(&app, "/api/contexts?private_only=true&days=30").await;
        assert_eq!(status, StatusCode::OK);
        let ctx_arr = contexts.as_array().unwrap();
        assert_eq!(ctx_arr.len(), 1);
        assert_eq!(ctx_arr[0]["is_private"], true);
        assert_eq!(ctx_arr[0]["listeners"].as_array().unwrap().len(), 1);

        let (status, rebuilt) =
            get_json(&app, "/api/rebuild?friend=alice&days=30&context=liked_songs").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(rebuilt.as_array().unwrap().len(), 1);
        assert_eq!(rebuilt[0]["track_name"], "Midnight City");
        assert_eq!(rebuilt[0]["cover_url"], "https://example.com/cover1.jpg");

        let (status, overlap) = get_json(&app, "/api/overlap?days=30&friends=").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(overlap["friend_pairs"].as_array().unwrap().len(), 1);
        assert_eq!(overlap["shared_tracks"].as_array().unwrap().len(), 1);
        assert_eq!(overlap["shared_tracks"][0]["first_player_name"], "Bob");

        let (status, profiles) = get_json(&app, "/api/profiles?friend=alice").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(profiles.as_array().unwrap().len(), 1);
        assert_eq!(profiles[0]["public_playlists"].as_array().unwrap().len(), 2);
        assert_eq!(profiles[0]["is_self"], false);

        // Set connected account profile and verify is_self flags
        live.set_account_profile(Some(AccountProfile {
            user_uri: "spotify:user:alice".to_string(),
            username: "alice".to_string(),
            display_name: "Alice".to_string(),
            image_url: Some("https://example.com/alice.jpg".to_string()),
        }))
        .await;
        let (status, friends_with_self) = get_json(&app, "/api/friends").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(friends_with_self[0]["is_self"], true);
        assert_eq!(friends_with_self[1]["is_self"], false);
        let (status, profiles_with_self) = get_json(&app, "/api/profiles?users=spotify:user:alice").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(profiles_with_self[0]["is_self"], true);

        let (status, changes) = get_json(&app, "/api/changes?friend=alice&days=30&limit=20").await;
        assert_eq!(status, StatusCode::OK);
        assert!(changes.as_array().unwrap().len() >= 2);

        let (status, not_found) = get_json(&app, "/api/does-not-exist").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert!(not_found["error"].as_str().is_some());

        // Insert Spotify DJ listens for two users and verify /api/contexts and /api/rebuild isolate them
        {
            let db = Database::open(&db_path).unwrap();
            let now_ms = Utc::now().timestamp_millis();
            for (uid, uname, track_id, track_name, offset) in [
                ("alice", "Alice", "dj_t1", "Alice DJ Song", 5_000i64),
                ("bob", "Bob", "dj_t2", "Bob DJ Song", 4_000i64),
            ] {
                db.insert_listen(&FriendActivity {
                    timestamp: now_ms - offset,
                    playing: true,
                    user: FriendUser {
                        uri: format!("spotify:user:{uid}"),
                        name: uname.to_string(),
                        image_url: None,
                    },
                    track: FriendTrack {
                        uri: format!("spotify:track:{track_id}"),
                        name: track_name.to_string(),
                        artist: Some(NamedUri {
                            uri: "spotify:artist:dj_art".to_string(),
                            name: "DJ Artist".to_string(),
                        }),
                        context: Some(TrackContext {
                            uri: "spotify:playlist:37i9dQZF1EYkqdzj48dyYq".to_string(),
                            name: "DJ".to_string(),
                            index: None,
                            context_type: "playlist".to_string(),
                            owner: Some("spotify".to_string()),
                            is_private: false,
                            image_url: None,
                        }),
                        ..Default::default()
                    },
                })
                .unwrap();
            }
        }

        let (status, dj_contexts) = get_json(&app, "/api/contexts?private_only=true&days=30").await;
        assert_eq!(status, StatusCode::OK);
        let dj_arr: Vec<&serde_json::Value> = dj_contexts
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["context_type"] == "dj")
            .collect();
        assert_eq!(dj_arr.len(), 2);
        assert!(dj_arr.iter().all(|c| c["is_private"] == true && c["context_name"] == "DJ"));
        assert!(dj_arr.iter().any(|c| c["context_uri"] == "spotify:user:alice:dj"));
        assert!(dj_arr.iter().any(|c| c["context_uri"] == "spotify:user:bob:dj"));

        let (status, alice_dj_rebuilt) =
            get_json(&app, "/api/rebuild?days=30&context=spotify:user:alice:dj").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(alice_dj_rebuilt.as_array().unwrap().len(), 1);
        assert_eq!(alice_dj_rebuilt[0]["track_name"], "Alice DJ Song");

        let (status, bob_dj_rebuilt) =
            get_json(&app, "/api/rebuild?days=30&context=spotify:user:bob:dj").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(bob_dj_rebuilt.as_array().unwrap().len(), 1);
        assert_eq!(bob_dj_rebuilt[0]["track_name"], "Bob DJ Song");

        let _ = std::fs::remove_file(&db_path);
    }

    #[tokio::test]
    async fn test_live_endpoints_offline_and_contract() {
        let db_path = make_temp_db_path("live-endpoints");
        let _ = Database::open(&db_path).expect("open db");
        let live = Arc::new(LiveHub::new(5, true));
        let app = build_router(db_path.clone(), Arc::clone(&live));

        let (status, snap) = get_json(&app, "/api/live").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(snap["connected"], false);
        assert_eq!(snap["status"], "offline");
        assert_eq!(snap["transport"], "offline");
        assert_eq!(snap["message"], "Running in offline archive mode");
        assert!(snap["account"].is_null());
        assert!(snap["updated_at_ms"].is_null());
        // Minimum poll interval is clamped to 10 seconds
        assert_eq!(snap["poll_interval_secs"], 10);
        assert_eq!(snap["friends"].as_array().unwrap().len(), 0);

        let (status, refreshed) = post_json(&app, "/api/live/refresh").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(refreshed["connected"], false);
        assert_eq!(refreshed["status"], "offline");
        assert_eq!(refreshed["transport"], "offline");
        assert_eq!(refreshed["message"], "Running in offline archive mode");

        // Publish a live snapshot with mixed playing/paused items and verify sorting + JSON keys
        let mut items = vec![
            LiveFriendItem::from(&FriendActivity {
                timestamp: 3000,
                playing: false,
                user: FriendUser {
                    uri: "spotify:user:bob".to_string(),
                    name: "Bob".to_string(),
                    image_url: None,
                },
                track: FriendTrack {
                    uri: "spotify:track:bob1".to_string(),
                    name: "Paused Newer".to_string(),
                    artist: Some(NamedUri {
                        uri: "spotify:artist:1".to_string(),
                        name: "Artist B".to_string(),
                    }),
                    ..Default::default()
                },
            }),
            LiveFriendItem::from(&FriendActivity {
                timestamp: 1000,
                playing: true,
                user: FriendUser {
                    uri: "spotify:user:carol".to_string(),
                    name: "Carol".to_string(),
                    image_url: None,
                },
                track: FriendTrack {
                    uri: "spotify:track:carol1".to_string(),
                    name: "Playing Older".to_string(),
                    artist: Some(NamedUri {
                        uri: "spotify:artist:2".to_string(),
                        name: "Artist C".to_string(),
                    }),
                    ..Default::default()
                },
            }),
            LiveFriendItem::from(&FriendActivity {
                timestamp: 2000,
                playing: true,
                user: FriendUser {
                    uri: "spotify:user:alice".to_string(),
                    name: "Alice".to_string(),
                    image_url: Some("https://example.com/alice.jpg".to_string()),
                },
                track: FriendTrack {
                    uri: "spotify:track:alice1".to_string(),
                    name: "Playing Newer".to_string(),
                    album: Some(NamedUri {
                        uri: "spotify:album:a1".to_string(),
                        name: "Album A".to_string(),
                    }),
                    artists: vec![
                        NamedUri {
                            uri: "spotify:artist:a".to_string(),
                            name: "Artist A".to_string(),
                        },
                        NamedUri {
                            uri: "spotify:artist:f".to_string(),
                            name: "Feat".to_string(),
                        },
                    ],
                    context: Some(TrackContext {
                        uri: "spotify:user:alice:collection".to_string(),
                        name: "Liked Songs".to_string(),
                        index: None,
                        context_type: "liked_songs".to_string(),
                        owner: Some("Alice".to_string()),
                        is_private: true,
                        image_url: None,
                    }),
                    item_type: "track".to_string(),
                    duration_ms: Some(210_000),
                    popularity: Some(82),
                    explicit: Some(true),
                    release_date: Some("2024-05-01".to_string()),
                    cover_url: Some("https://example.com/cover.jpg".to_string()),
                    ..Default::default()
                },
            }),
        ];
        sort_live_friends(&mut items);

        live.publish(LiveSnapshot {
            connected: true,
            status: "live".to_string(),
            transport: Some(TransportMode::DealerPush.as_str().to_string()),
            message: None,
            account: Some("tester".to_string()),
            account_uri: Some("spotify:user:tester".to_string()),
            account_profile: Some(AccountProfile {
                user_uri: "spotify:user:tester".to_string(),
                username: "tester".to_string(),
                display_name: "Tester".to_string(),
                image_url: None,
            }),
            updated_at_ms: Some(9_999),
            poll_interval_secs: 15,
            friends: items,
        })
        .await;

        let (status, live_json) = get_json(&app, "/api/live").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(live_json["connected"], true);
        assert_eq!(live_json["status"], "live");
        assert_eq!(live_json["transport"], "dealer_push");
        assert_eq!(live_json["account"], "tester");
        assert_eq!(live_json["account_uri"], "spotify:user:tester");
        assert_eq!(live_json["account_profile"]["display_name"], "Tester");
        assert_eq!(live_json["updated_at_ms"], 9_999);

        let friends = live_json["friends"].as_array().unwrap();
        assert_eq!(friends.len(), 3);
        // Playing items first sorted by timestamp DESC, then non-playing sorted by timestamp DESC
        assert_eq!(friends[0]["user_name"], "Alice");
        assert_eq!(friends[1]["user_name"], "Carol");
        assert_eq!(friends[2]["user_name"], "Bob");

        // Verify all LiveFriendItem fields exist with expected values
        let alice = &friends[0];
        assert_eq!(alice["user_uri"], "spotify:user:alice");
        assert_eq!(alice["user_image_url"], "https://example.com/alice.jpg");
        assert_eq!(alice["playing"], true);
        assert_eq!(alice["timestamp_ms"], 2000);
        assert_eq!(alice["item_type"], "track");
        assert_eq!(alice["track_uri"], "spotify:track:alice1");
        assert_eq!(alice["track_name"], "Playing Newer");
        assert_eq!(alice["all_artists"], "Artist A, Feat");
        assert_eq!(alice["album_name"], "Album A");
        assert_eq!(alice["cover_url"], "https://example.com/cover.jpg");
        assert_eq!(alice["duration_ms"], 210_000);
        assert_eq!(alice["popularity"], 82);
        assert_eq!(alice["explicit"], true);
        assert_eq!(alice["release_date"], "2024-05-01");
        assert_eq!(alice["context_name"], "Liked Songs");
        assert_eq!(alice["context_uri"], "spotify:user:alice:collection");
        assert_eq!(alice["context_type"], "liked_songs");
        assert_eq!(alice["context_owner"], "Alice");
        assert_eq!(alice["context_is_private"], true);
        assert_eq!(alice["spotify_url"], "https://open.spotify.com/track/alice1");

        // Verify SSE endpoint emits initial snapshot event
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/live/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("sse response");
        assert_eq!(resp.status(), StatusCode::OK);
        let content_type = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(content_type.starts_with("text/event-stream"));

        let mut body_stream = resp.into_body().into_data_stream();
        let first_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("sse timeout")
            .expect("sse chunk")
            .expect("sse bytes");
        let chunk_text = String::from_utf8(first_chunk.to_vec()).expect("utf8");
        assert!(chunk_text.contains("event: snapshot"));
        assert!(chunk_text.contains("\"status\":\"live\""));
        assert!(chunk_text.contains("\"transport\":\"dealer_push\""));

        // Verify connecting LiveHub starts with null transport and accepts transport flips
        let connecting_hub = Arc::new(LiveHub::new(15, false));
        let connecting_app = build_router(db_path.clone(), Arc::clone(&connecting_hub));
        let (status, conn_json) = get_json(&connecting_app, "/api/live").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(conn_json["status"], "connecting");
        assert!(conn_json["transport"].is_null());

        let _cfg_check = UiConfig {
            cache_dir: db_path.clone(),
            db_path: db_path.clone(),
            host: "127.0.0.1".to_string(),
            port: 8787,
            open_browser: false,
            poll_interval_secs: 15,
            offline: true,
            log_to_db: false,
            transport: TransportPreference::Auto,
            debug_push: false,
        };

        let _ = std::fs::remove_file(&db_path);
    }

    #[tokio::test]
    async fn test_auth_endpoints_and_embedded_server_lifecycle() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time")
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!(
            "bside-embedded-test-{}-{nanos}",
            std::process::id()
        ));
        let cache_dir = temp_dir.join("cache");
        let db_path = temp_dir.join("history.db");
        std::fs::create_dir_all(&cache_dir).expect("create cache dir");

        let default_cfg = UiConfig::desktop_default();
        assert_eq!(default_cfg.host, "127.0.0.1");
        assert_eq!(default_cfg.port, 0);
        assert_eq!(default_cfg.poll_interval_secs, 15);
        assert!(default_cfg.log_to_db);
        assert!(!default_cfg.open_browser);
        assert!(!default_cfg.offline);

        // Router auth status + logout tests
        let _ = Database::open(&db_path).expect("open db");
        let live = Arc::new(LiveHub::new(15, false));
        let app = build_router_with_cache(db_path.clone(), cache_dir.clone(), Arc::clone(&live));

        let (status, auth_status) = get_json(&app, "/api/auth/status").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(auth_status["authenticated"], false);
        assert_eq!(auth_status["in_progress"], false);
        assert!(auth_status["account"].is_null());

        // Starting login returns an interactive Spotify PKCE auth_url and marks in_progress
        let (status, login_resp) = post_json(&app, "/api/auth/login").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(login_resp["started"], true);
        assert_eq!(login_resp["in_progress"], true);
        let auth_url = login_resp["auth_url"]
            .as_str()
            .expect("auth_url string");
        assert!(auth_url.starts_with("https://accounts.spotify.com/authorize?"));
        assert_eq!(login_resp["redirect_uri"], "http://127.0.0.1:8898/login");

        // Second login call without restart reuses the active PKCE session
        let (status, login_resp_2) = post_json(&app, "/api/auth/login").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(login_resp_2["started"], false);
        assert_eq!(login_resp_2["auth_url"], auth_url);

        // Status exposes active auth_url while in progress
        let (status, auth_status_2) = get_json(&app, "/api/auth/status").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(auth_status_2["in_progress"], true);
        assert_eq!(auth_status_2["auth_url"], auth_url);

        // Completing with a mismatched state returns 400 Bad Request
        let (status, bad_complete) = send_json_body(
            &app,
            Method::POST,
            "/api/auth/complete",
            serde_json::json!({
                "input": "http://127.0.0.1:8898/login?code=AQTestCode&state=wrong-state"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(
            bad_complete["error"]
                .as_str()
                .unwrap_or("")
                .contains("does not match")
        );

        // Cancelling clears pending session and releases port 8898
        let (status, cancel_resp) = post_json(&app, "/api/auth/cancel").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(cancel_resp["ok"], true);
        assert_eq!(cancel_resp["in_progress"], false);

        // Completing with a code after cancel returns 400 (no active session)
        let (status, no_session) = send_json_body(
            &app,
            Method::POST,
            "/api/auth/complete",
            serde_json::json!({ "input": "AQTestCode" }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(
            no_session["error"]
                .as_str()
                .unwrap_or("")
                .contains("No active Spotify login session")
        );

        // Write dummy credentials.json and verify logout removes it and sets unauthenticated
        let cred_file = cache_dir.join("credentials.json");
        std::fs::write(&cred_file, b"{}").expect("write dummy cred");
        assert!(cred_file.exists());

        let (status, logout_resp) = post_json(&app, "/api/auth/logout").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(logout_resp["ok"], true);
        assert_eq!(logout_resp["authenticated"], false);
        assert!(!cred_file.exists());
        assert_eq!(live.snapshot().await.status, "unauthenticated");

        // Embedded server binds an ephemeral port and shuts down cleanly even with wakeable poller
        let handle = start_embedded_server(UiConfig {
            cache_dir: cache_dir.clone(),
            db_path: db_path.clone(),
            host: "127.0.0.1".to_string(),
            port: 0,
            open_browser: false,
            poll_interval_secs: 15,
            offline: false,
            log_to_db: true,
            transport: TransportPreference::Auto,
            debug_push: false,
        })
        .await
        .expect("start embedded server");
        assert_ne!(handle.addr.port(), 0);
        handle.shutdown().await;

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    async fn send_json_body(
        app: &Router,
        method: Method,
        uri: &str,
        body: Value,
    ) -> (StatusCode, Value) {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .expect("router response");
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .expect("read body");
        let json: Value = serde_json::from_slice(&bytes).expect("valid json");
        (status, json)
    }

    struct MockWebListenAlongPlayer {
        played: Mutex<Vec<ListenAlongPlayCommand>>,
        paused: Mutex<u32>,
        seeks: Mutex<Vec<i64>>,
    }

    impl MockWebListenAlongPlayer {
        fn new() -> Self {
            Self {
                played: Mutex::new(Vec::new()),
                paused: Mutex::new(0),
                seeks: Mutex::new(Vec::new()),
            }
        }
    }

    impl ListenAlongPlayerAdapter for MockWebListenAlongPlayer {
        fn play(
            &self,
            cmd: ListenAlongPlayCommand,
        ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
            Box::pin(async move {
                let dev = cmd
                    .device_id
                    .clone()
                    .unwrap_or_else(|| "dev-mock-1".to_string());
                self.played.lock().await.push(cmd);
                Ok(dev)
            })
        }

        fn pause(
            &self,
            device_id: Option<&str>,
        ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
            let dev = device_id.unwrap_or("dev-mock-1").to_string();
            Box::pin(async move {
                *self.paused.lock().await += 1;
                Ok(dev)
            })
        }

        fn resume(
            &self,
            device_id: Option<&str>,
        ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
            let dev = device_id.unwrap_or("dev-mock-1").to_string();
            Box::pin(async move { Ok(dev) })
        }

        fn seek(
            &self,
            position_ms: i64,
            device_id: Option<&str>,
        ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
            let dev = device_id.unwrap_or("dev-mock-1").to_string();
            Box::pin(async move {
                self.seeks.lock().await.push(position_ms);
                Ok(dev)
            })
        }

        fn current_observation(&self, _now_ms: i64) -> BoxFuture<'_, OwnPlayerObservation> {
            Box::pin(async move {
                OwnPlayerObservation {
                    connected: true,
                    active_device_id: Some("dev-mock-1".to_string()),
                    has_playable_device: true,
                    is_playing: true,
                    is_paused: false,
                    track_uri: Some("spotify:track:alice1".to_string()),
                    estimated_position_ms: 15_000,
                }
            })
        }
    }

    #[tokio::test]
    async fn test_player_endpoints_and_sse_contract() {
        let db_path = make_temp_db_path("player-endpoints");
        let _ = Database::open(&db_path).expect("open db");

        // Offline mode: read endpoints succeed, control endpoints return 503 offline
        let offline_live = Arc::new(LiveHub::new(15, true));
        let offline_app = build_router(db_path.clone(), Arc::clone(&offline_live));

        let (status, snap) = get_json(&offline_app, "/api/player").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(snap["connected"], false);
        assert_eq!(snap["repeat_mode"], "off");
        assert_eq!(snap["devices"].as_array().unwrap().len(), 0);

        let (status, devices) = get_json(&offline_app, "/api/player/devices").await;
        assert_eq!(status, StatusCode::OK);
        assert!(devices["active_device_id"].is_null());
        assert_eq!(devices["devices"].as_array().unwrap().len(), 0);

        let (status, err) = post_json(&offline_app, "/api/player/pause").await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(err["code"], "offline");

        // Online unauthenticated mode + published snapshot + SSE + validation
        let live = Arc::new(LiveHub::new(15, false));
        let player = Arc::new(PlayerHub::new(false));
        let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
            Arc::clone(&player),
        ))));
        let cache_dir = db_path.parent().unwrap().join("player-test-cache");
        let app = build_router_with_hubs(
            db_path.clone(),
            cache_dir,
            Arc::clone(&live),
            Arc::clone(&player),
            Arc::clone(&listen_along),
        );

        player
            .publish(PlayerSnapshot {
                connected: true,
                updated_at_ms: 1_700_000_000_000,
                active_device_id: Some("dev-mac".to_string()),
                devices: vec![PlayerDevice {
                    id: "dev-mac".to_string(),
                    name: "MacBook Pro".to_string(),
                    device_type: "computer".to_string(),
                    is_active: true,
                    is_private_session: false,
                    is_restricted: false,
                    is_offline: false,
                    volume_percent: 65,
                    volume_raw: 42598,
                    supports_volume: true,
                    volume_steps: 64,
                }],
                is_playing: true,
                is_paused: false,
                is_buffering: false,
                playback_speed: 1.0,
                position_ms: 12_000,
                position_timestamp_ms: 1_700_000_000_000,
                duration_ms: 200_000,
                shuffle: true,
                repeat_mode: RepeatMode::Context,
                track: None,
                context: None,
                queue_next: Vec::new(),
                restrictions: Default::default(),
            })
            .await;

        let (status, devices_json) = get_json(&app, "/api/player/devices").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(devices_json["active_device_id"], "dev-mac");
        assert_eq!(devices_json["devices"][0]["name"], "MacBook Pro");
        assert_eq!(devices_json["devices"][0]["volume_percent"], 65);

        // Input validation returns 400 invalid_input
        let (status, bad_vol) = send_json_body(
            &app,
            Method::POST,
            "/api/player/volume",
            serde_json::json!({ "volume_percent": 150 }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(bad_vol["code"], "invalid_input");

        let (status, bad_seek) = send_json_body(
            &app,
            Method::POST,
            "/api/player/seek",
            serde_json::json!({ "position_ms": -5 }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(bad_seek["code"], "invalid_input");

        let (status, bad_queue) = send_json_body(
            &app,
            Method::POST,
            "/api/player/queue",
            serde_json::json!({ "track_uri": "   " }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(bad_queue["code"], "invalid_input");

        let (status, bad_transfer) = send_json_body(
            &app,
            Method::POST,
            "/api/player/transfer",
            serde_json::json!({ "device_id": "" }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(bad_transfer["code"], "invalid_input");

        // Control command without active Spotify session returns 401 unauthenticated
        let (status, unauth) = post_json(&app, "/api/player/next").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(unauth["code"], "unauthenticated");

        // Verify /api/player/stream SSE emits event: player
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/player/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("player sse response");
        assert_eq!(resp.status(), StatusCode::OK);
        let mut body_stream = resp.into_body().into_data_stream();
        let first_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("player sse timeout")
            .expect("player sse chunk")
            .expect("player sse bytes");
        let chunk_text = String::from_utf8(first_chunk.to_vec()).expect("utf8");
        assert!(chunk_text.contains("event: player"));
        assert!(chunk_text.contains("\"active_device_id\":\"dev-mac\""));

        let _ = std::fs::remove_file(&db_path);
    }

    #[tokio::test]
    async fn test_listen_along_endpoints_and_sse_flow() {
        let db_path = make_temp_db_path("listen-along-endpoints");
        let _ = Database::open(&db_path).expect("open db");

        let live = Arc::new(LiveHub::new(15, false));
        let player = Arc::new(PlayerHub::new(false));
        let mock_adapter = Arc::new(MockWebListenAlongPlayer::new());
        let listen_along = Arc::new(ListenAlongManager::new(mock_adapter.clone()));
        let cache_dir = db_path.parent().unwrap().join("la-test-cache-missing");

        let app = build_router_with_hubs(
            db_path.clone(),
            cache_dir,
            Arc::clone(&live),
            Arc::clone(&player),
            Arc::clone(&listen_along),
        );

        // Initial state is idle
        let (status, initial) = get_json(&app, "/api/listen-along").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(initial["active"], false);
        assert_eq!(initial["status"], "idle");

        // Unauthenticated start rejected with 401
        let (status, unauth) = send_json_body(
            &app,
            Method::POST,
            "/api/listen-along/start",
            serde_json::json!({ "user_uri": "alice" }),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(unauth["code"], "unauthenticated");

        // Seed connected live snapshot with self ("me") and friend ("alice") playing
        let now_ms = Utc::now().timestamp_millis();
        live.set_account_profile(Some(AccountProfile {
            user_uri: "spotify:user:me".to_string(),
            username: "me".to_string(),
            display_name: "Me".to_string(),
            image_url: None,
        }))
        .await;
        live.publish(LiveSnapshot {
            connected: true,
            status: "live".to_string(),
            transport: Some("dealer_push".to_string()),
            message: None,
            account: Some("me".to_string()),
            account_uri: Some("spotify:user:me".to_string()),
            account_profile: None,
            updated_at_ms: Some(now_ms),
            poll_interval_secs: 15,
            friends: vec![LiveFriendItem {
                user_uri: "spotify:user:alice".to_string(),
                user_name: "Alice".to_string(),
                user_image_url: Some("https://example.com/alice.jpg".to_string()),
                playing: true,
                timestamp_ms: now_ms - 15_000,
                item_type: "track".to_string(),
                track_uri: "spotify:track:alice1".to_string(),
                track_name: "Midnight City".to_string(),
                all_artists: "M83".to_string(),
                album_name: Some("Hurry Up, We're Dreaming".to_string()),
                cover_url: Some("https://example.com/cover.jpg".to_string()),
                duration_ms: Some(243_000),
                popularity: Some(80),
                explicit: Some(false),
                release_date: Some("2011-10-18".to_string()),
                context_name: Some("Liked Songs".to_string()),
                context_uri: Some("spotify:user:alice:collection".to_string()),
                context_type: Some("liked_songs".to_string()),
                context_owner: Some("Alice".to_string()),
                context_is_private: true,
                context_image_url: None,
                spotify_url: "https://open.spotify.com/track/alice1".to_string(),
                is_self: false,
            }],
        })
        .await;

        // Self-target rejected with 400 self_target
        let (status, self_err) = send_json_body(
            &app,
            Method::POST,
            "/api/listen-along/start",
            serde_json::json!({ "user_uri": "me" }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(self_err["code"], "self_target");

        // Start listen-along targeting Alice -> immediately syncs and drops private context
        let (status, started) = send_json_body(
            &app,
            Method::POST,
            "/api/listen-along/start",
            serde_json::json!({ "user_uri": "alice", "device_id": "dev-custom" }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(started["active"], true);
        assert_eq!(started["status"], "synced");
        assert_eq!(started["target"]["user_uri"], "spotify:user:alice");
        assert_eq!(started["resolved_device_id"], "dev-custom");
        assert_eq!(started["sync_count"], 1);
        {
            let played = mock_adapter.played.lock().await;
            assert_eq!(played.len(), 1);
            assert_eq!(played[0].track_uri, "spotify:track:alice1");
            assert!(played[0].context_uri.is_none()); // Liked Songs is private
            assert_eq!(played[0].device_id.as_deref(), Some("dev-custom"));
        }

        // PATCH /api/listen-along/settings updates settings and allows clearing device_id to null
        let (status, patched) = send_json_body(
            &app,
            Method::PATCH,
            "/api/listen-along/settings",
            serde_json::json!({ "device_id": null, "drift_threshold_ms": 9000, "sync_pause": false }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(patched["settings"]["device_id"].is_null());
        assert_eq!(patched["settings"]["drift_threshold_ms"], 9000);
        assert_eq!(patched["settings"]["sync_pause"], false);

        // POST /api/listen-along/settings also supported
        let (status, posted) = send_json_body(
            &app,
            Method::POST,
            "/api/listen-along/settings",
            serde_json::json!({ "auto_resync": false }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(posted["settings"]["auto_resync"], false);

        // SSE /api/listen-along/stream emits event: listen_along
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/listen-along/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("la sse response");
        assert_eq!(resp.status(), StatusCode::OK);
        let mut body_stream = resp.into_body().into_data_stream();
        let first_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("la sse timeout")
            .expect("la sse chunk")
            .expect("la sse bytes");
        let chunk_text = String::from_utf8(first_chunk.to_vec()).expect("utf8");
        assert!(chunk_text.contains("event: listen_along"));
        assert!(chunk_text.contains("\"status\":\"synced\""));

        // Resync works while active
        let (status, resynced) = post_json(&app, "/api/listen-along/resync").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(resynced["status"], "synced");

        // Stop with pause_playback: true pauses mock player and returns idle
        let (status, stopped) = send_json_body(
            &app,
            Method::POST,
            "/api/listen-along/stop",
            serde_json::json!({ "pause_playback": true }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(stopped["active"], false);
        assert_eq!(stopped["status"], "idle");
        assert_eq!(*mock_adapter.paused.lock().await, 1);

        let _ = std::fs::remove_file(&db_path);
    }

    #[tokio::test]
    async fn social_and_social_network_endpoints_return_expected_reports() {
        use crate::spotify::{SocialProfileItem, SocialRelationSnapshot};

        let db_path = make_temp_db_path("social_api");
        {
            let db = Database::open(&db_path).expect("open db");
            for (uri, name) in [
                ("spotify:user:alice", "Alice"),
                ("spotify:user:bob", "Bob"),
            ] {
                db.upsert_profile(&UserProfileSnapshot {
                    user_uri: uri.to_string(),
                    user_name: name.to_string(),
                    ..Default::default()
                })
                .expect("upsert profile");
            }
            db.upsert_social_relations(
                "Alice",
                &SocialRelationSnapshot {
                    user_uri: "spotify:user:alice".to_string(),
                    relation_type: "follower".to_string(),
                    items: vec![SocialProfileItem {
                        uri: "spotify:user:bob".to_string(),
                        name: "Bob".to_string(),
                        image_url: None,
                        color: None,
                        followers_count: None,
                        following_count: None,
                        target_type: "user".to_string(),
                    }],
                    list_present: true,
                },
            )
            .expect("upsert alice followers");
            db.upsert_social_relations(
                "Alice",
                &SocialRelationSnapshot {
                    user_uri: "spotify:user:alice".to_string(),
                    relation_type: "following".to_string(),
                    items: vec![
                        SocialProfileItem {
                            uri: "spotify:user:bob".to_string(),
                            name: "Bob".to_string(),
                            image_url: None,
                            color: None,
                            followers_count: None,
                            following_count: None,
                            target_type: "user".to_string(),
                        },
                        SocialProfileItem {
                            uri: "spotify:artist:daft".to_string(),
                            name: "Daft Punk".to_string(),
                            image_url: None,
                            color: None,
                            followers_count: None,
                            following_count: None,
                            target_type: "artist".to_string(),
                        },
                    ],
                    list_present: true,
                },
            )
            .expect("upsert alice following");
            db.upsert_social_relations(
                "Bob",
                &SocialRelationSnapshot {
                    user_uri: "spotify:user:bob".to_string(),
                    relation_type: "following".to_string(),
                    items: vec![SocialProfileItem {
                        uri: "spotify:user:alice".to_string(),
                        name: "Alice".to_string(),
                        image_url: None,
                        color: None,
                        followers_count: None,
                        following_count: None,
                        target_type: "user".to_string(),
                    }],
                    list_present: true,
                },
            )
            .expect("upsert bob following");
        }

        let live = Arc::new(LiveHub::new(15, true));
        let app = build_router(db_path.clone(), live);

        // Missing user param with no account_profile -> 400
        let (status, _) = get_json(&app, "/api/social").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // GET /api/social?user=spotify:user:alice
        let (status, social) = get_json(&app, "/api/social?user=spotify:user:alice").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(social["user_uri"], "spotify:user:alice");
        assert_eq!(social["counts"]["followers_active"], 1);
        assert_eq!(social["counts"]["following_active"], 1);
        assert_eq!(social["counts"]["mutuals"], 1);

        // include_artists=true includes Daft Punk
        let (status, social_artists) =
            get_json(&app, "/api/social?user=alice&include_artists=true").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(social_artists["counts"]["following_active"], 2);

        // GET /api/social/network
        let (status, network) = get_json(&app, "/api/social/network?days=30").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(network["tracked_user_count"], 2);
        assert_eq!(network["connections"].as_array().unwrap().len(), 2);
        assert!(network["connections"].as_array().unwrap().iter().all(|e| e["is_mutual"] == true));

        let _ = std::fs::remove_file(&db_path);
    }
}
