//! Keeps the signed-in account's own Spotify session and playback observer alive.
//!
//! librespot never revives a [`Session`] once its access-point connection drops, and a stopped
//! [`OwnPlaybackObserver`] never resumes, so long-running loops have to notice either and rebuild
//! both. Without that, one failed connect (DNS still down right after a restart, say) left the
//! account's own playback untracked and its player uncontrollable until the process restarted.

use std::path::PathBuf;
use std::time::Duration;

use anyhow::anyhow;
use librespot_core::session::Session;
use tokio::sync::broadcast;
use tokio::time::Instant;

use super::own_observer::SOCIAL_CONNECT_BROADCAST_CAPACITY;
use super::realtime::is_missing_credentials_error;
use super::social_connect::{SocialConnectEvent, SocialConnectSession};
use super::{OwnPlaybackObserver, connect_cached};

/// How often callers should run [`OwnSession::ensure`].
pub const OWN_SESSION_CHECK_INTERVAL: Duration = Duration::from_secs(10);
const RETRY_BASE_DELAY: Duration = Duration::from_secs(5);
const RETRY_MAX_DELAY: Duration = Duration::from_secs(60);
/// `ensure` runs inline in the callers' event loops, so a hung connect must not stall them.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OwnSessionStatus {
    /// The session and observer are running; nothing changed.
    Healthy,
    /// A new session and observer replaced a missing or broken pair.
    Reconnected,
    /// There is no working session; another attempt is scheduled.
    Unavailable,
}

#[derive(Debug, Default)]
struct RetrySchedule {
    failures: u32,
    next_attempt_at: Option<Instant>,
}

impl RetrySchedule {
    fn is_due(&self, now: Instant) -> bool {
        self.next_attempt_at.is_none_or(|at| now >= at)
    }

    /// Schedules the next attempt 5s, 10s, 20s, 40s, then every 60s after `now`.
    fn record_failure(&mut self, now: Instant) -> Duration {
        let delay = RETRY_BASE_DELAY
            .saturating_mul(1 << self.failures.min(4))
            .min(RETRY_MAX_DELAY);
        self.failures = self.failures.saturating_add(1);
        self.next_attempt_at = Some(now + delay);
        delay
    }

    fn reset(&mut self) {
        *self = Self::default();
    }
}

/// The account's own session plus the observer that reads its playback from it.
pub struct OwnSession {
    cache_dir: PathBuf,
    session: Option<Session>,
    observer: Option<OwnPlaybackObserver>,
    social_connect_tx: broadcast::Sender<SocialConnectEvent>,
    retry: RetrySchedule,
    /// Set after a loss or failed connect, so the next success is reported.
    recovering: bool,
}

impl OwnSession {
    pub fn new(cache_dir: PathBuf) -> Self {
        let (social_connect_tx, _) = broadcast::channel(SOCIAL_CONNECT_BROADCAST_CAPACITY);
        Self {
            cache_dir,
            session: None,
            observer: None,
            social_connect_tx,
            retry: RetrySchedule::default(),
            recovering: false,
        }
    }

    pub fn session(&self) -> Option<&Session> {
        self.session.as_ref()
    }

    pub fn observer(&self) -> Option<&OwnPlaybackObserver> {
        self.observer.as_ref()
    }

    /// Subscribes to live `social-connect/v2` Dealer events.
    ///
    /// The returned receiver stays attached across [`OwnSession::ensure`] reconnects;
    /// each fresh Dealer connection emits [`SocialConnectEvent::Reconnected`].
    pub fn subscribe_social_connect(&self) -> broadcast::Receiver<SocialConnectEvent> {
        self.social_connect_tx.subscribe()
    }

    /// Returns the most recent `SocialConnectSession` pushed by Dealer on the active observer.
    pub fn latest_social_connect(&self) -> Option<SocialConnectSession> {
        self.observer
            .as_ref()
            .and_then(OwnPlaybackObserver::latest_social_connect)
    }

    /// Returns the active Dealer `Spotify-Connection-Id`, if connected.
    pub fn connection_id(&self) -> Option<String> {
        self.session
            .as_ref()
            .map(Session::connection_id)
            .filter(|id| !id.trim().is_empty())
    }

    /// Connects when there is no session, and rebuilds the session and observer when the
    /// session was closed or the observer stopped. Failed connects are retried on later calls
    /// after a backoff, so callers can run this on every tick.
    pub async fn ensure(&mut self, display_name: &str, image_url: Option<&str>) -> OwnSessionStatus {
        if let Some(reason) = self.broken_reason() {
            eprintln!("[warn] Own playback session lost ({reason}); reconnecting");
            self.recovering = true;
            self.teardown().await;
        }
        if self.session.is_some() {
            return OwnSessionStatus::Healthy;
        }
        if !self.retry.is_due(Instant::now()) {
            return OwnSessionStatus::Unavailable;
        }

        let connected = tokio::time::timeout(CONNECT_TIMEOUT, connect_cached(&self.cache_dir))
            .await
            .unwrap_or_else(|_| {
                Err(anyhow!(
                    "Spotify did not answer within {}s",
                    CONNECT_TIMEOUT.as_secs()
                ))
            });
        match connected {
            Ok(session) => {
                let observer = OwnPlaybackObserver::spawn_with_social_connect(
                    session.clone(),
                    display_name.to_string(),
                    image_url.map(str::to_string),
                    self.social_connect_tx.clone(),
                );
                if self.recovering {
                    eprintln!("[info] Own playback session reconnected");
                }
                self.recovering = false;
                self.retry.reset();
                self.session = Some(session);
                self.observer = Some(observer);
                OwnSessionStatus::Reconnected
            }
            Err(err) => {
                let delay = self.retry.record_failure(Instant::now());
                if !is_missing_credentials_error(&err) {
                    self.recovering = true;
                    eprintln!(
                        "[warn] Own playback session connect failed (retrying in {}s): {err:#}",
                        delay.as_secs()
                    );
                }
                OwnSessionStatus::Unavailable
            }
        }
    }

    pub async fn shutdown(&mut self) {
        self.teardown().await;
    }

    fn broken_reason(&self) -> Option<&'static str> {
        let session = self.session.as_ref()?;
        if session.is_invalid() {
            Some("Spotify closed the connection")
        } else if !self.observer.as_ref().is_some_and(OwnPlaybackObserver::is_running) {
            Some("playback observer stopped")
        } else {
            None
        }
    }

    async fn teardown(&mut self) {
        if let Some(observer) = self.observer.take() {
            observer.shutdown().await;
        }
        if let Some(session) = self.session.take() {
            session.shutdown();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use librespot_core::config::SessionConfig;

    use super::*;

    fn empty_cache_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "bside-own-session-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create cache dir");
        dir
    }

    fn unconnected_session() -> Session {
        Session::new(SessionConfig::default(), None)
    }

    #[test]
    fn retry_schedule_backs_off_up_to_a_minute_and_resets() {
        let start = Instant::now();
        let mut retry = RetrySchedule::default();
        assert!(retry.is_due(start));

        let delays: Vec<u64> = (0..7)
            .map(|_| retry.record_failure(start).as_secs())
            .collect();
        assert_eq!(delays, vec![5, 10, 20, 40, 60, 60, 60]);
        assert!(!retry.is_due(start));
        assert!(!retry.is_due(start + Duration::from_secs(59)));
        assert!(retry.is_due(start + Duration::from_secs(60)));

        retry.reset();
        assert!(retry.is_due(start));
        assert_eq!(retry.record_failure(start), RETRY_BASE_DELAY);
    }

    #[tokio::test(start_paused = true)]
    async fn ensure_keeps_retrying_after_a_failed_connect() {
        // No cached credentials, so every connect attempt fails without touching the network.
        let mut own = OwnSession::new(empty_cache_dir("retry"));

        assert_eq!(own.ensure("", None).await, OwnSessionStatus::Unavailable);
        assert_eq!(own.retry.failures, 1);

        // Within the backoff window no new attempt is made.
        tokio::time::advance(Duration::from_secs(4)).await;
        assert_eq!(own.ensure("", None).await, OwnSessionStatus::Unavailable);
        assert_eq!(own.retry.failures, 1);

        // Once it elapses the connect is tried again instead of being given up on.
        tokio::time::advance(Duration::from_secs(1)).await;
        assert_eq!(own.ensure("", None).await, OwnSessionStatus::Unavailable);
        assert_eq!(own.retry.failures, 2);
        assert!(own.session().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn ensure_replaces_a_closed_session() {
        let closed = unconnected_session();
        let observer = OwnPlaybackObserver::detached(closed.clone(), true);
        closed.shutdown();
        let mut own = OwnSession {
            session: Some(closed.clone()),
            observer: Some(observer),
            ..OwnSession::new(empty_cache_dir("closed"))
        };

        assert_eq!(own.ensure("", None).await, OwnSessionStatus::Unavailable);
        assert!(own.session().is_none());
        assert!(own.observer().is_none());
        assert_eq!(own.retry.failures, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn ensure_rebuilds_when_the_observer_stopped() {
        let session = unconnected_session();
        let mut own = OwnSession {
            session: Some(session.clone()),
            observer: Some(OwnPlaybackObserver::detached(session.clone(), false)),
            ..OwnSession::new(empty_cache_dir("stopped"))
        };

        assert_eq!(own.ensure("", None).await, OwnSessionStatus::Unavailable);
        assert!(own.session().is_none());
        assert!(
            session.is_invalid(),
            "the abandoned session should be shut down"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn ensure_leaves_a_working_session_alone() {
        let session = unconnected_session();
        let mut own = OwnSession {
            session: Some(session.clone()),
            observer: Some(OwnPlaybackObserver::detached(session.clone(), true)),
            ..OwnSession::new(empty_cache_dir("healthy"))
        };

        assert_eq!(own.ensure("", None).await, OwnSessionStatus::Healthy);
        assert!(own.session().is_some());
        assert!(!session.is_invalid());
        assert_eq!(own.retry.failures, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn shutdown_closes_the_session() {
        let session = unconnected_session();
        let mut own = OwnSession {
            session: Some(session.clone()),
            // Stopped, so shutdown skips the connect-state DELETE and stays offline.
            observer: Some(OwnPlaybackObserver::detached(session.clone(), false)),
            ..OwnSession::new(empty_cache_dir("shutdown"))
        };

        own.shutdown().await;
        assert!(own.session().is_none());
        assert!(own.observer().is_none());
        assert!(session.is_invalid());
    }
}
