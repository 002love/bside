mod crossfade_watch;
mod liked_sync;
mod poll;
mod order_watch;
mod smart_shuffle_watch;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::{Mutex, Notify, RwLock, broadcast};

use super::MIN_POLL_INTERVAL_SECS;
use crate::notify::NotificationHub;
use crate::spotify::{FriendActivity, NamedUri};

pub(super) use poll::spawn_live_stream;

const MANUAL_REFRESH_COOLDOWN: Duration = Duration::from_secs(5);
const MANUAL_REFRESH_WAIT: Duration = Duration::from_secs(3);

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
    /// The artists with their addresses, as far as they are known.
    pub artists: Vec<NamedUri>,
    pub album_name: Option<String>,
    pub album_uri: Option<String>,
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
            artists: match a.track.artists.is_empty() {
                true => a.track.artist.iter().cloned().collect(),
                false => a.track.artists.clone(),
            },
            album_name: a.album_name().map(str::to_string),
            album_uri: a
                .track
                .album
                .as_ref()
                .map(|album| album.uri.clone())
                .filter(|uri| !uri.is_empty()),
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

pub(crate) fn sort_live_friends(friends: &mut [LiveFriendItem]) {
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
    history_tx: broadcast::Sender<()>,
    refresh_notify: Arc<Notify>,
    auth_notify: Arc<Notify>,
    genre_wakeup: Arc<Notify>,
    /// How many sign-ins were finished since bside runs.
    sign_ins: AtomicU64,
    auth_in_progress: Arc<AtomicBool>,
    last_manual_refresh: Mutex<Option<Instant>>,
    offline: bool,
    notifications: Arc<NotificationHub>,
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
        let (history_tx, _rx) = broadcast::channel(8);
        Self {
            latest: RwLock::new(initial),
            account_profile: Arc::new(RwLock::new(None)),
            tx,
            history_tx,
            refresh_notify: Arc::new(Notify::new()),
            auth_notify: Arc::new(Notify::new()),
            genre_wakeup: Arc::new(Notify::new()),
            sign_ins: AtomicU64::new(0),
            auth_in_progress: Arc::new(AtomicBool::new(false)),
            last_manual_refresh: Mutex::new(None),
            offline,
            notifications: Arc::new(NotificationHub::default()),
        }
    }

    pub fn with_notifications(mut self, notifications: Arc<NotificationHub>) -> Self {
        self.notifications = notifications;
        self
    }

    pub fn notifications(&self) -> Arc<NotificationHub> {
        Arc::clone(&self.notifications)
    }

    pub fn notify_signed_out(&self) {
        self.auth_notify.notify_waiters();
    }

    /// There is a new sign-in, also if there was an account before.
    pub fn notify_signed_in(&self) {
        self.sign_ins.fetch_add(1, Ordering::SeqCst);
        self.auth_notify.notify_waiters();
        self.genre_wakeup.notify_one();
    }

    pub fn genre_wakeup_handle(&self) -> Arc<Notify> {
        Arc::clone(&self.genre_wakeup)
    }

    pub fn sign_ins(&self) -> u64 {
        self.sign_ins.load(Ordering::SeqCst)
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

    /// Tells open dashboards that past plays were added, so they load their numbers again.
    pub fn notify_history_added(&self) {
        let _ = self.history_tx.send(());
        self.genre_wakeup.notify_one();
    }

    pub fn subscribe_history_added(&self) -> broadcast::Receiver<()> {
        self.history_tx.subscribe()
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
