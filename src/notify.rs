//! Friend activity notifications: decides which tracker/profile events deserve a toast
//! and fans them out to whoever is listening (the desktop shell).

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, RwLock};

use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, broadcast};

use crate::db::ProfileDiff;
use crate::spotify::FriendActivity;
use crate::tracker::ActivityOutcome;

/// `app_settings` key holding [`NotificationSettings`].
pub const SETTINGS_KEY: &str = "notifications";
/// `app_settings` key holding the last successful Liked Songs sync time (ms).
pub const LIKED_SYNCED_AT_KEY: &str = "liked_synced_at_ms";
/// Allowed "Repeat after" values for the friend-started toast, in minutes.
pub const ALLOWED_STARTED_COOLDOWNS_MIN: [u32; 4] = [15, 30, 60, 120];

const DEFAULT_STARTED_COOLDOWN_MIN: u32 = 30;
const LIKED_TRACK_COOLDOWN_MS: i64 = 6 * 60 * 60 * 1000;
const BROADCAST_CAPACITY: usize = 64;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct NotificationSettings {
    pub enabled: bool,
    pub friend_started: bool,
    pub started_cooldown_min: u32,
    pub playlist_removed: bool,
    pub liked_track: bool,
    pub muted_users: Vec<String>,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            friend_started: true,
            started_cooldown_min: DEFAULT_STARTED_COOLDOWN_MIN,
            playlist_removed: true,
            liked_track: true,
            muted_users: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct NotificationSettingsPatch {
    pub enabled: Option<bool>,
    pub friend_started: Option<bool>,
    pub started_cooldown_min: Option<u32>,
    pub playlist_removed: Option<bool>,
    pub liked_track: Option<bool>,
    pub muted_users: Option<Vec<String>>,
}

impl NotificationSettings {
    /// Snaps the cooldown to the nearest allowed value (ties go to the shorter one;
    /// zero falls back to the default) and drops blank/duplicate muted entries.
    pub fn normalized(mut self) -> Self {
        self.started_cooldown_min = if self.started_cooldown_min == 0 {
            DEFAULT_STARTED_COOLDOWN_MIN
        } else {
            let wanted = self.started_cooldown_min;
            ALLOWED_STARTED_COOLDOWNS_MIN
                .iter()
                .copied()
                .min_by_key(|allowed| (allowed.abs_diff(wanted), *allowed))
                .unwrap_or(DEFAULT_STARTED_COOLDOWN_MIN)
        };
        let mut seen = HashSet::new();
        self.muted_users = self
            .muted_users
            .into_iter()
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty() && seen.insert(u.to_lowercase()))
            .collect();
        self
    }

    pub fn apply(&self, patch: NotificationSettingsPatch) -> Self {
        Self {
            enabled: patch.enabled.unwrap_or(self.enabled),
            friend_started: patch.friend_started.unwrap_or(self.friend_started),
            started_cooldown_min: patch
                .started_cooldown_min
                .unwrap_or(self.started_cooldown_min),
            playlist_removed: patch.playlist_removed.unwrap_or(self.playlist_removed),
            liked_track: patch.liked_track.unwrap_or(self.liked_track),
            muted_users: patch
                .muted_users
                .unwrap_or_else(|| self.muted_users.clone()),
        }
        .normalized()
    }

    fn is_muted(&self, user_uri: &str, user_name: &str) -> bool {
        self.muted_users.iter().any(|m| {
            m.eq_ignore_ascii_case(user_uri)
                || (!user_name.is_empty() && m.eq_ignore_ascii_case(user_name))
        })
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NotificationKind {
    FriendStarted,
    PlaylistRemoved,
    LikedTrack,
    Test,
}

#[derive(Clone, Debug, Serialize)]
pub struct Notification {
    pub kind: NotificationKind,
    pub title: String,
    pub body: String,
    pub user_uri: Option<String>,
    pub track_uri: Option<String>,
}

fn is_own(own_uri: Option<&str>, user_uri: &str) -> bool {
    own_uri.is_some_and(|own| own.eq_ignore_ascii_case(user_uri))
}

fn track_line(item: &FriendActivity) -> String {
    let artists = item.all_artists_display();
    if artists.trim().is_empty() {
        item.track.name.clone()
    } else {
        format!("{} — {}", item.track.name, artists)
    }
}

/// Pure decision logic: no I/O, owns only the per-friend cooldown clocks.
#[derive(Debug, Default)]
pub struct NotificationEngine {
    started_at: HashMap<String, i64>,
    liked_at: HashMap<(String, String), i64>,
}

impl NotificationEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn on_activity(
        &mut self,
        settings: &NotificationSettings,
        liked: &HashSet<String>,
        own_uri: Option<&str>,
        outcome: &ActivityOutcome,
        now_ms: i64,
    ) -> Vec<Notification> {
        let mut out = Vec::new();
        // First sighting (app start, re-login): the friend was already listening, so
        // nothing here is news; toasting it would burst on every launch.
        if !settings.enabled || outcome.first_sighting {
            return out;
        }
        let Some(user_uri) = outcome.user_uri.as_deref() else {
            return out;
        };
        if is_own(own_uri, user_uri) {
            return out;
        }
        let user_key = user_uri.to_lowercase();

        if settings.liked_track {
            let latest_liked = outcome
                .inserted_live
                .iter()
                .rev()
                .find(|a| a.playing && liked.contains(&a.track.uri));
            if let Some(item) = latest_liked
                && !settings.is_muted(user_uri, &item.user.name)
            {
                let key = (user_key.clone(), item.track.uri.clone());
                let cooled = self
                    .liked_at
                    .get(&key)
                    .is_none_or(|last| now_ms - last >= LIKED_TRACK_COOLDOWN_MS);
                if cooled {
                    self.liked_at.insert(key, now_ms);
                    if outcome.session_started {
                        // The liked toast already tells the user this friend is listening.
                        self.started_at.insert(user_key.clone(), now_ms);
                    }
                    out.push(Notification {
                        kind: NotificationKind::LikedTrack,
                        title: format!("{} is playing a song you liked", item.user.name),
                        body: track_line(item),
                        user_uri: Some(user_uri.to_string()),
                        track_uri: Some(item.track.uri.clone()),
                    });
                    return out;
                }
            }
        }

        if settings.friend_started
            && outcome.session_started
            && let Some(item) = outcome.session_item.as_ref()
            && item.playing
            && !settings.is_muted(user_uri, &item.user.name)
        {
            let cooldown_ms = i64::from(settings.started_cooldown_min) * 60_000;
            let cooled = self
                .started_at
                .get(&user_key)
                .is_none_or(|last| now_ms - last >= cooldown_ms);
            if cooled {
                self.started_at.insert(user_key, now_ms);
                out.push(Notification {
                    kind: NotificationKind::FriendStarted,
                    title: format!("{} is listening", item.user.name),
                    body: track_line(item),
                    user_uri: Some(user_uri.to_string()),
                    track_uri: Some(item.track.uri.clone()),
                });
            }
        }

        out
    }

    pub fn on_profile_diff(
        &mut self,
        settings: &NotificationSettings,
        own_uri: Option<&str>,
        user_uri: &str,
        user_name: &str,
        diff: &ProfileDiff,
    ) -> Vec<Notification> {
        if !settings.enabled
            || !settings.playlist_removed
            || is_own(own_uri, user_uri)
            || settings.is_muted(user_uri, user_name)
        {
            return Vec::new();
        }
        let name = if user_name.trim().is_empty() {
            user_uri
        } else {
            user_name
        };
        diff.removed_playlists
            .iter()
            .map(|playlist| Notification {
                kind: NotificationKind::PlaylistRemoved,
                title: format!("{name} removed a playlist"),
                body: format!("\"{playlist}\" is gone from their profile"),
                user_uri: Some(user_uri.to_string()),
                track_uri: None,
            })
            .collect()
    }
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct LikedSyncStatus {
    pub count: usize,
    pub synced_at_ms: Option<i64>,
    pub syncing: bool,
    pub error: Option<String>,
}

/// Shared notification state for one embedded server: settings, the account's liked
/// tracks, the decision engine and the broadcast channel the desktop shell listens to.
pub struct NotificationHub {
    settings: RwLock<NotificationSettings>,
    liked: RwLock<HashSet<String>>,
    liked_status: RwLock<LikedSyncStatus>,
    engine: Mutex<NotificationEngine>,
    tx: broadcast::Sender<Notification>,
    sync_requested: Notify,
}

impl Default for NotificationHub {
    fn default() -> Self {
        Self::new(NotificationSettings::default(), HashSet::new(), None)
    }
}

impl NotificationHub {
    pub fn new(
        settings: NotificationSettings,
        liked: HashSet<String>,
        liked_synced_at_ms: Option<i64>,
    ) -> Self {
        let (tx, _rx) = broadcast::channel(BROADCAST_CAPACITY);
        Self {
            settings: RwLock::new(settings.normalized()),
            liked: RwLock::new(liked),
            liked_status: RwLock::new(LikedSyncStatus {
                synced_at_ms: liked_synced_at_ms,
                ..Default::default()
            }),
            engine: Mutex::new(NotificationEngine::new()),
            tx,
            sync_requested: Notify::new(),
        }
    }

    pub fn settings(&self) -> NotificationSettings {
        self.settings.read().map(|s| s.clone()).unwrap_or_default()
    }

    pub fn set_settings(&self, settings: NotificationSettings) {
        if let Ok(mut guard) = self.settings.write() {
            *guard = settings.normalized();
        }
    }

    pub fn set_liked(&self, liked: HashSet<String>, synced_at_ms: i64) {
        if let Ok(mut guard) = self.liked.write() {
            *guard = liked;
        }
        if let Ok(mut status) = self.liked_status.write() {
            status.synced_at_ms = Some(synced_at_ms);
            status.error = None;
        }
    }

    pub fn liked_status(&self) -> LikedSyncStatus {
        let mut status = self
            .liked_status
            .read()
            .map(|s| s.clone())
            .unwrap_or_default();
        status.count = self.liked.read().map(|l| l.len()).unwrap_or(0);
        status
    }

    pub fn set_liked_syncing(&self, syncing: bool) {
        if let Ok(mut status) = self.liked_status.write() {
            status.syncing = syncing;
        }
    }

    pub fn set_liked_error(&self, error: Option<String>) {
        if let Ok(mut status) = self.liked_status.write() {
            status.error = error;
        }
    }

    pub fn request_liked_sync(&self) {
        self.sync_requested.notify_one();
    }

    pub async fn liked_sync_requested(&self) {
        self.sync_requested.notified().await;
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Notification> {
        self.tx.subscribe()
    }

    /// True when something (the desktop shell) is subscribed to show toasts.
    pub fn delivery_available(&self) -> bool {
        self.tx.receiver_count() > 0
    }

    fn emit(&self, notifications: Vec<Notification>) {
        for notification in notifications {
            let _ = self.tx.send(notification);
        }
    }

    pub fn handle_activity(
        &self,
        own_uri: Option<&str>,
        outcomes: &[ActivityOutcome],
        now_ms: i64,
    ) {
        if outcomes.is_empty() {
            return;
        }
        let settings = self.settings();
        let notifications = {
            let (Ok(liked), Ok(mut engine)) = (self.liked.read(), self.engine.lock()) else {
                return;
            };
            outcomes
                .iter()
                .flat_map(|outcome| engine.on_activity(&settings, &liked, own_uri, outcome, now_ms))
                .collect::<Vec<_>>()
        };
        self.emit(notifications);
    }

    pub fn handle_profile_diff(
        &self,
        own_uri: Option<&str>,
        user_uri: &str,
        user_name: &str,
        diff: &ProfileDiff,
    ) {
        if diff.removed_playlists.is_empty() {
            return;
        }
        let settings = self.settings();
        let notifications = match self.engine.lock() {
            Ok(mut engine) => engine.on_profile_diff(&settings, own_uri, user_uri, user_name, diff),
            Err(_) => return,
        };
        self.emit(notifications);
    }

    /// Sends a test toast; returns whether anyone is listening for it.
    pub fn send_test(&self) -> bool {
        self.tx
            .send(Notification {
                kind: NotificationKind::Test,
                title: "bside".to_string(),
                body: "Notifications are working".to_string(),
                user_uri: None,
                track_uri: None,
            })
            .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::{FriendTrack, FriendUser, NamedUri};

    const MIN: i64 = 60_000;
    const T0: i64 = 1_700_000_000_000;

    fn item(user_id: &str, name: &str, track_id: &str, playing: bool) -> FriendActivity {
        FriendActivity {
            timestamp: T0,
            playing,
            user: FriendUser {
                uri: format!("spotify:user:{user_id}"),
                name: name.to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: format!("spotify:track:{track_id}"),
                name: format!("Song {track_id}"),
                artist: Some(NamedUri {
                    uri: "spotify:artist:a1".to_string(),
                    name: "Artist".to_string(),
                }),
                artists: vec![NamedUri {
                    uri: "spotify:artist:a1".to_string(),
                    name: "Artist".to_string(),
                }],
                duration_ms: Some(200_000),
                item_type: "track".to_string(),
                ..Default::default()
            },
        }
    }

    fn started(a: FriendActivity) -> ActivityOutcome {
        ActivityOutcome {
            user_uri: Some(a.user.uri.clone()),
            inserted_live: vec![a.clone()],
            session_started: true,
            session_item: Some(a),
            ..Default::default()
        }
    }

    fn track_change(a: FriendActivity) -> ActivityOutcome {
        ActivityOutcome {
            user_uri: Some(a.user.uri.clone()),
            inserted_live: vec![a],
            ..Default::default()
        }
    }

    fn liked(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|id| format!("spotify:track:{id}")).collect()
    }

    #[test]
    fn started_emits_once_within_cooldown() {
        let settings = NotificationSettings::default();
        let mut engine = NotificationEngine::new();
        let none = HashSet::new();
        let alice = item("alice", "Alice", "t1", true);

        let first = engine.on_activity(&settings, &none, None, &started(alice.clone()), T0);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].kind, NotificationKind::FriendStarted);
        assert_eq!(first[0].title, "Alice is listening");
        assert_eq!(first[0].body, "Song t1 — Artist");
        assert_eq!(first[0].user_uri.as_deref(), Some("spotify:user:alice"));

        let again = engine.on_activity(
            &settings,
            &none,
            None,
            &started(alice.clone()),
            T0 + 10 * MIN,
        );
        assert!(again.is_empty());

        let later = engine.on_activity(&settings, &none, None, &started(alice), T0 + 31 * MIN);
        assert_eq!(later.len(), 1);
    }

    #[test]
    fn track_change_without_new_session_is_silent() {
        let settings = NotificationSettings::default();
        let mut engine = NotificationEngine::new();
        let out = engine.on_activity(
            &settings,
            &HashSet::new(),
            None,
            &track_change(item("alice", "Alice", "t2", true)),
            T0,
        );
        assert!(out.is_empty());
    }

    #[test]
    fn liked_track_wins_over_started() {
        let settings = NotificationSettings::default();
        let mut engine = NotificationEngine::new();
        let out = engine.on_activity(
            &settings,
            &liked(&["t1"]),
            None,
            &started(item("alice", "Alice", "t1", true)),
            T0,
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].kind, NotificationKind::LikedTrack);
        assert_eq!(out[0].title, "Alice is playing a song you liked");
        assert_eq!(out[0].body, "Song t1 — Artist");
        assert_eq!(out[0].track_uri.as_deref(), Some("spotify:track:t1"));
    }

    #[test]
    fn first_sighting_never_notifies() {
        let settings = NotificationSettings::default();
        let mut engine = NotificationEngine::new();
        let mut outcome = started(item("alice", "Alice", "t1", true));
        outcome.first_sighting = true;
        assert!(engine
            .on_activity(&settings, &liked(&["t1"]), None, &outcome, T0)
            .is_empty());
    }

    #[test]
    fn liked_track_cooldown_six_hours() {
        let settings = NotificationSettings::default();
        let mut engine = NotificationEngine::new();
        let set = liked(&["t1"]);
        let alice = item("alice", "Alice", "t1", true);

        assert_eq!(
            engine
                .on_activity(&settings, &set, None, &track_change(alice.clone()), T0)
                .len(),
            1
        );
        assert!(
            engine
                .on_activity(
                    &settings,
                    &set,
                    None,
                    &track_change(alice.clone()),
                    T0 + 60 * MIN
                )
                .is_empty()
        );
        let after = engine.on_activity(&settings, &set, None, &track_change(alice), T0 + 361 * MIN);
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].kind, NotificationKind::LikedTrack);
    }

    #[test]
    fn liked_track_ignores_paused_items_and_disabled_type() {
        let mut settings = NotificationSettings::default();
        let mut engine = NotificationEngine::new();
        let set = liked(&["t1"]);

        let paused = engine.on_activity(
            &settings,
            &set,
            None,
            &track_change(item("alice", "Alice", "t1", false)),
            T0,
        );
        assert!(paused.is_empty());

        settings.liked_track = false;
        let off = engine.on_activity(
            &settings,
            &set,
            None,
            &track_change(item("alice", "Alice", "t1", true)),
            T0,
        );
        assert!(off.is_empty());
    }

    #[test]
    fn muted_by_uri_or_name_and_master_off_suppress_all() {
        let set = liked(&["t1"]);
        let diff = ProfileDiff {
            removed_playlists: vec!["Late Night".to_string()],
            ..Default::default()
        };

        let muted_by_name = NotificationSettings {
            muted_users: vec!["alice".to_string()],
            ..Default::default()
        };
        let muted_by_uri = NotificationSettings {
            muted_users: vec!["SPOTIFY:USER:ALICE".to_string()],
            ..Default::default()
        };
        let master_off = NotificationSettings {
            enabled: false,
            ..Default::default()
        };

        for settings in [muted_by_name, muted_by_uri, master_off] {
            let mut engine = NotificationEngine::new();
            assert!(
                engine
                    .on_activity(
                        &settings,
                        &set,
                        None,
                        &started(item("alice", "Alice", "t1", true)),
                        T0
                    )
                    .is_empty()
            );
            assert!(
                engine
                    .on_activity(
                        &settings,
                        &set,
                        None,
                        &started(item("alice", "Alice", "t2", true)),
                        T0
                    )
                    .is_empty()
            );
            assert!(
                engine
                    .on_profile_diff(&settings, None, "spotify:user:alice", "Alice", &diff)
                    .is_empty()
            );
        }
    }

    #[test]
    fn own_account_never_notifies() {
        let settings = NotificationSettings::default();
        let mut engine = NotificationEngine::new();
        let own = Some("spotify:user:me");
        let me = item("me", "Me", "t1", true);
        assert!(
            engine
                .on_activity(&settings, &liked(&["t1"]), own, &started(me), T0)
                .is_empty()
        );
        let diff = ProfileDiff {
            removed_playlists: vec!["Mine".to_string()],
            ..Default::default()
        };
        assert!(
            engine
                .on_profile_diff(&settings, own, "spotify:user:me", "Me", &diff)
                .is_empty()
        );
    }

    #[test]
    fn playlist_removed_one_per_name() {
        let mut engine = NotificationEngine::new();
        let diff = ProfileDiff {
            removed_playlists: vec!["Late Night".to_string(), "Gym".to_string()],
            ..Default::default()
        };
        let out = engine.on_profile_diff(
            &NotificationSettings::default(),
            None,
            "spotify:user:bob",
            "Bob",
            &diff,
        );
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].kind, NotificationKind::PlaylistRemoved);
        assert_eq!(out[0].title, "Bob removed a playlist");
        assert_eq!(out[0].body, "\"Late Night\" is gone from their profile");
        assert_eq!(out[1].body, "\"Gym\" is gone from their profile");

        let off = NotificationSettings {
            playlist_removed: false,
            ..Default::default()
        };
        assert!(
            engine
                .on_profile_diff(&off, None, "spotify:user:bob", "Bob", &diff)
                .is_empty()
        );
    }

    #[test]
    fn settings_normalize_and_patch() {
        let snap = |min| {
            NotificationSettings {
                started_cooldown_min: min,
                ..Default::default()
            }
            .normalized()
            .started_cooldown_min
        };
        assert_eq!(snap(45), 30);
        assert_eq!(snap(50), 60);
        assert_eq!(snap(0), 30);
        assert_eq!(snap(500), 120);
        assert_eq!(snap(15), 15);

        let base = NotificationSettings::default();
        let patched = base.apply(NotificationSettingsPatch {
            liked_track: Some(false),
            ..Default::default()
        });
        assert!(!patched.liked_track);
        assert!(patched.friend_started && patched.playlist_removed && patched.enabled);
        assert_eq!(patched.started_cooldown_min, 30);

        let parsed: NotificationSettings =
            serde_json::from_str(r#"{"friend_started":false}"#).expect("partial json");
        assert!(!parsed.friend_started);
        assert!(parsed.liked_track);
    }

    #[test]
    fn hub_send_test_requires_receiver() {
        let hub = NotificationHub::default();
        assert!(!hub.delivery_available());
        assert!(!hub.send_test());

        let mut rx = hub.subscribe();
        assert!(hub.delivery_available());
        assert!(hub.send_test());
        let got = rx.try_recv().expect("test notification");
        assert_eq!(got.kind, NotificationKind::Test);
        assert_eq!(got.title, "bside");
        assert_eq!(got.body, "Notifications are working");
    }

    #[test]
    fn hub_routes_activity_to_subscribers() {
        let hub = NotificationHub::default();
        let mut rx = hub.subscribe();
        hub.handle_activity(None, &[started(item("alice", "Alice", "t1", true))], T0);
        assert_eq!(
            rx.try_recv().expect("toast").kind,
            NotificationKind::FriendStarted
        );
    }

    #[test]
    fn liked_sync_error_keeps_previous_set() {
        let hub = NotificationHub::default();
        hub.set_liked(liked(&["a"]), T0);
        hub.set_liked_syncing(true);
        assert!(hub.liked_status().syncing);
        hub.set_liked_error(Some("boom".to_string()));
        hub.set_liked_syncing(false);

        let status = hub.liked_status();
        assert_eq!(status.count, 1);
        assert_eq!(status.synced_at_ms, Some(T0));
        assert_eq!(status.error.as_deref(), Some("boom"));
        assert!(!status.syncing);

        hub.set_liked(liked(&["a", "b"]), T0 + 1);
        let status = hub.liked_status();
        assert_eq!(status.count, 2);
        assert_eq!(status.error, None);
    }
}
