use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use chrono::Utc;
use futures_util::StreamExt;
use librespot_core::{
    Error as LibrespotError, dealer::protocol::Message as DealerMessage, session::Session,
};
use librespot_protocol::{
    connect::{
        Capabilities, Cluster, ClusterUpdate, Device, DeviceInfo, MemberType, PutStateReason,
        PutStateRequest,
    },
    devices::DeviceType,
};
use protobuf::{Message, MessageField};
use tokio::sync::{Mutex, Notify, broadcast, watch};

use super::crossfade::{full_duration_ms, skipped_intro_ms};
use super::models::{
    FriendActivity, FriendTrack, FriendUser, NamedUri, SPOTIFY_VOICE_CLIP_PREFIX, TrackContext,
    canonical_spotify_dj_uri, classify_context_type, is_spotify_dj_context, normalize_context_uri,
};
use super::player::{
    PlayerSnapshot, cluster_to_player_snapshot, cover_url_of, is_made_of_liked_songs,
};
use super::server_clock::ServerClock;
use super::social_connect::{
    SOCIAL_CONNECT_DEALER_URI, SocialConnectEvent, SocialConnectSession,
    parse_dealer_message as parse_social_connect_message,
};

const PUSHER_CONNECTIONS_URI: &str = "hm://pusher/v1/connections/";
const CONNECT_CLUSTER_URI: &str = "hm://connect-state/v1/cluster";
const TIMESTAMP_STABILIZE_WINDOW_MS: i64 = 20_000;
const PLAYER_BROADCAST_CAPACITY: usize = 32;
pub(super) const SOCIAL_CONNECT_BROADCAST_CAPACITY: usize = 32;
const DELETE_STATE_TIMEOUT: Duration = Duration::from_secs(5);

/// What it takes to read the times in a [`Cluster`].
#[derive(Default)]
struct Times {
    clock: ServerClock,
    changed_ms: i64,
    server_ms: i64,
    /// When we asked for the cluster, if it is an answer.
    asked_ms: Option<i64>,
    /// How many seconds our clock is behind Spotify's, from signing in.
    behind_secs: i64,
}

impl Times {
    // Registration replies and Dealer pushes share a timeline. The socket
    // can already contain older pushes when the registration request returns.
    fn accept(&mut self, cluster: &Cluster) -> bool {
        let changed = cluster.changed_timestamp_ms;
        let server = cluster.server_timestamp_ms;
        if (changed > 0 && changed < self.changed_ms)
            || (changed <= self.changed_ms && server > 0 && server < self.server_ms)
        {
            return false;
        }
        self.changed_ms = self.changed_ms.max(changed);
        self.server_ms = self.server_ms.max(server);
        true
    }
}

#[derive(Debug, Clone)]
struct OwnProfile {
    user_uri: String,
    display_name: String,
    image_url: Option<String>,
}

pub struct OwnPlaybackObserver {
    session: Session,
    latest: Arc<RwLock<Option<FriendActivity>>>,
    latest_player: Arc<RwLock<PlayerSnapshot>>,
    latest_social_connect: Arc<RwLock<Option<SocialConnectSession>>>,
    profile: Arc<RwLock<OwnProfile>>,
    #[allow(dead_code)]
    updates_rx: watch::Receiver<u64>,
    player_tx: broadcast::Sender<PlayerSnapshot>,
    social_connect_tx: broadcast::Sender<SocialConnectEvent>,
    shutdown_tx: watch::Sender<bool>,
    refresh: Arc<Notify>,
    running: Arc<AtomicBool>,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl OwnPlaybackObserver {
    pub fn spawn(session: Session, user_name: String, user_image_url: Option<String>) -> Self {
        let (social_connect_tx, _) = broadcast::channel(SOCIAL_CONNECT_BROADCAST_CAPACITY);
        Self::spawn_with_social_connect(session, user_name, user_image_url, social_connect_tx)
    }

    pub(super) fn spawn_with_social_connect(
        session: Session,
        user_name: String,
        user_image_url: Option<String>,
        social_connect_tx: broadcast::Sender<SocialConnectEvent>,
    ) -> Self {
        let username = session.username();
        let display_name = if user_name.trim().is_empty() {
            username.clone()
        } else {
            user_name
        };
        let profile = Arc::new(RwLock::new(OwnProfile {
            user_uri: format!("spotify:user:{username}"),
            display_name,
            image_url: user_image_url,
        }));
        let latest = Arc::new(RwLock::new(None));
        let latest_player = Arc::new(RwLock::new(PlayerSnapshot::default()));
        let latest_social_connect = Arc::new(RwLock::new(None));
        let (updates_tx, updates_rx) = watch::channel(0u64);
        let (player_tx, _) = broadcast::channel(PLAYER_BROADCAST_CAPACITY);
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let running = Arc::new(AtomicBool::new(true));

        let refresh = Arc::new(Notify::new());
        let loop_running = Arc::clone(&running);
        let observer_loop = run_observer_loop(
            session.clone(),
            Arc::clone(&latest),
            Arc::clone(&latest_player),
            Arc::clone(&latest_social_connect),
            Arc::clone(&profile),
            updates_tx,
            player_tx.clone(),
            social_connect_tx.clone(),
            refresh.clone(),
            shutdown_rx,
        );
        let task = tokio::spawn(async move {
            observer_loop.await;
            loop_running.store(false, Ordering::Release);
        });

        Self {
            session,
            latest,
            latest_player,
            latest_social_connect,
            profile,
            updates_rx,
            player_tx,
            social_connect_tx,
            shutdown_tx,
            refresh,
            running,
            task: Mutex::new(Some(task)),
        }
    }

    /// An observer with no background loop, for exercising code that supervises observers.
    #[cfg(test)]
    pub(super) fn detached(session: Session, running: bool) -> Self {
        let (_updates_tx, updates_rx) = watch::channel(0u64);
        let (player_tx, _) = broadcast::channel(PLAYER_BROADCAST_CAPACITY);
        let (social_connect_tx, _) = broadcast::channel(SOCIAL_CONNECT_BROADCAST_CAPACITY);
        let (shutdown_tx, _) = watch::channel(false);
        Self {
            profile: Arc::new(RwLock::new(OwnProfile {
                user_uri: format!("spotify:user:{}", session.username()),
                display_name: session.username(),
                image_url: None,
            })),
            session,
            latest: Arc::new(RwLock::new(None)),
            latest_player: Arc::new(RwLock::new(PlayerSnapshot::default())),
            latest_social_connect: Arc::new(RwLock::new(None)),
            updates_rx,
            player_tx,
            social_connect_tx,
            shutdown_tx,
            refresh: Arc::default(),
            running: Arc::new(AtomicBool::new(running)),
            task: Mutex::new(None),
        }
    }

    /// False once the observer loop has ended (dealer failed to start or its streams closed).
    /// A stopped observer never resumes; the session has to be rebuilt.
    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }

    pub fn latest(&self) -> Option<FriendActivity> {
        self.latest
            .read()
            .ok()
            .and_then(|guard| guard.clone())
    }

    pub fn latest_player(&self) -> PlayerSnapshot {
        self.latest_player
            .read()
            .ok()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    #[allow(dead_code)]
    pub fn subscribe_updates(&self) -> watch::Receiver<u64> {
        self.updates_rx.clone()
    }

    pub fn subscribe_player(&self) -> broadcast::Receiver<PlayerSnapshot> {
        self.player_tx.subscribe()
    }

    pub fn subscribe_social_connect(&self) -> broadcast::Receiver<SocialConnectEvent> {
        self.social_connect_tx.subscribe()
    }

    pub fn latest_social_connect(&self) -> Option<SocialConnectSession> {
        self.latest_social_connect
            .read()
            .ok()
            .and_then(|guard| guard.clone())
    }

    pub(crate) fn refresh_signal(&self) -> Arc<Notify> {
        self.refresh.clone()
    }

    pub fn session(&self) -> &Session {
        &self.session
    }

    pub fn update_profile(&self, display_name: String, image_url: Option<String>) {
        let trimmed = display_name.trim().to_string();
        let updated_name = if let Ok(mut guard) = self.profile.write() {
            if !trimmed.is_empty() {
                guard.display_name = trimmed;
            }
            guard.image_url = image_url.clone();
            guard.display_name.clone()
        } else {
            return;
        };

        if let Ok(mut guard) = self.latest.write()
            && let Some(activity) = guard.as_mut()
        {
            activity.user.name = updated_name;
            activity.user.image_url = image_url;
        }
    }

    pub async fn shutdown(&self) {
        // Read before signalling: the loop clears the flag as soon as it sees the shutdown.
        let was_running = self.is_running();
        let _ = self.shutdown_tx.send(true);
        let disconnected = PlayerSnapshot::default();
        if let Ok(mut guard) = self.latest_player.write() {
            *guard = disconnected.clone();
        }
        if let Ok(mut guard) = self.latest_social_connect.write() {
            *guard = None;
        }
        let _ = self.player_tx.send(disconnected);
        // A stopped loop has no registered device left to remove, and a dead connection
        // must not stall the caller while it reconnects.
        if was_running && !self.session.is_invalid() {
            let _ = tokio::time::timeout(
                DELETE_STATE_TIMEOUT,
                self.session.spclient().delete_connect_state_request(),
            )
            .await;
        }
        self.session.dealer().close().await;
        if let Some(handle) = self.task.lock().await.take() {
            handle.abort();
        }
    }
}

fn extract_connection_id(msg: DealerMessage) -> Result<String, LibrespotError> {
    msg.headers
        .get("Spotify-Connection-Id")
        .or_else(|| {
            msg.headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("spotify-connection-id"))
                .map(|(_, v)| v)
        })
        .cloned()
        .ok_or_else(|| LibrespotError::failed_precondition("missing Spotify-Connection-Id header"))
}

fn build_put_state_request(
    device_id: &str,
    reason: PutStateReason,
    client_side_timestamp: u64,
) -> PutStateRequest {
    let capabilities = Capabilities {
        can_be_player: false,
        hidden: true,
        is_observable: false,
        is_controllable: false,
        needs_full_player_state: true,
        supports_gzip_pushes: true,
        ..Default::default()
    };

    let device_info = DeviceInfo {
        can_play: false,
        device_id: device_id.to_string(),
        name: "bside".to_string(),
        device_type: DeviceType::OBSERVER.into(),
        capabilities: MessageField::some(capabilities),
        ..Default::default()
    };

    let device = Device {
        device_info: MessageField::some(device_info),
        ..Default::default()
    };

    PutStateRequest {
        member_type: MemberType::CONNECT_STATE.into(),
        is_active: false,
        put_state_reason: reason.into(),
        client_side_timestamp,
        device: MessageField::some(device),
        ..Default::default()
    }
}

fn register(
    session: &Session,
    reason: PutStateReason,
) -> futures_util::future::BoxFuture<'_, Result<(Cluster, i64), LibrespotError>> {
    Box::pin(async move {
        let asked = Utc::now().timestamp_millis();
        let request = build_put_state_request(session.device_id(), reason, asked.max(0) as u64);
        let bytes = tokio::time::timeout(
            Duration::from_secs(15),
            session.spclient().put_connect_state_request(&request),
        )
        .await
        .map_err(|_| LibrespotError::unavailable("Connect registration timed out"))??;
        Ok((Cluster::parse_from_bytes(&bytes)?, asked))
    })
}

/// What Spotify says about the player right now, with everything a change of the queue needs.
pub(super) async fn read_cluster(session: &Session) -> Result<Cluster, LibrespotError> {
    let now_ms = Utc::now().timestamp_millis().max(0) as u64;
    let request = build_put_state_request(session.device_id(), PutStateReason::NEW_DEVICE, now_ms);
    let answer = session.spclient().put_connect_state_request(&request).await?;
    Ok(Cluster::parse_from_bytes(&answer)?)
}

#[allow(clippy::too_many_arguments)]
fn apply_cluster_update(
    cluster: &Cluster,
    times: &mut Times,
    self_device_id: &str,
    latest: &Arc<RwLock<Option<FriendActivity>>>,
    latest_player: &Arc<RwLock<PlayerSnapshot>>,
    profile: &Arc<RwLock<OwnProfile>>,
    updates_tx: &watch::Sender<u64>,
    player_tx: &broadcast::Sender<PlayerSnapshot>,
) {
    if !times.accept(cluster) {
        return;
    }
    let now_ms = Utc::now().timestamp_millis();

    let mut player_snap = cluster_to_player_snapshot(cluster, self_device_id, now_ms);
    let asked_ms = times.asked_ms.take();
    times
        .clock
        .learn(cluster.server_timestamp_ms, asked_ms, now_ms);
    // Whoever shows or shares the position compares this with our clock.
    player_snap.position_timestamp_ms = times.clock.to_local(
        player_snap.position_timestamp_ms,
        times.behind_secs.saturating_mul(-1_000),
    );
    if let Ok(mut guard) = latest_player.write() {
        *guard = player_snap.clone();
    }
    let _ = player_tx.send(player_snap);

    let prof = match profile.read() {
        Ok(guard) => guard.clone(),
        Err(_) => return,
    };

    let updated = if let Ok(mut guard) = latest.write() {
        let next = cluster_to_activity(
            cluster,
            &prof.user_uri,
            &prof.display_name,
            prof.image_url.as_deref(),
            guard.as_ref(),
            now_ms,
        );
        if *guard != next {
            *guard = next;
            true
        } else {
            false
        }
    } else {
        false
    };

    if updated {
        let next_ver = updates_tx.borrow().wrapping_add(1);
        let _ = updates_tx.send(next_ver);
    }
}

fn parse_social_connect_dealer_msg(msg: DealerMessage) -> Result<SocialConnectEvent, LibrespotError> {
    parse_social_connect_message(&msg)
        .map_err(|err| LibrespotError::failed_precondition(err.to_string()))
}

fn apply_social_connect_event(
    event: SocialConnectEvent,
    latest_social_connect: &Arc<RwLock<Option<SocialConnectSession>>>,
    social_connect_tx: &broadcast::Sender<SocialConnectEvent>,
) {
    if let SocialConnectEvent::SessionUpdate(ref update) = event
        && let Ok(mut guard) = latest_social_connect.write()
    {
        if update.reason.is_session_ended() {
            *guard = None;
        } else if let Some(session) = update.session.as_ref() {
            *guard = Some(session.clone());
        }
    }
    let _ = social_connect_tx.send(event);
}

#[allow(clippy::too_many_arguments)]
async fn run_observer_loop(
    session: Session,
    latest: Arc<RwLock<Option<FriendActivity>>>,
    latest_player: Arc<RwLock<PlayerSnapshot>>,
    latest_social_connect: Arc<RwLock<Option<SocialConnectSession>>>,
    profile: Arc<RwLock<OwnProfile>>,
    updates_tx: watch::Sender<u64>,
    player_tx: broadcast::Sender<PlayerSnapshot>,
    social_connect_tx: broadcast::Sender<SocialConnectEvent>,
    refresh: Arc<Notify>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let mut conn_id_stream = match session
        .dealer()
        .listen_for(PUSHER_CONNECTIONS_URI, extract_connection_id)
    {
        Ok(stream) => stream,
        Err(e) => {
            eprintln!("[warn] Own playback observer failed to subscribe to connection id: {e}");
            return;
        }
    };

    let mut cluster_stream = match session
        .dealer()
        .listen_for(CONNECT_CLUSTER_URI, DealerMessage::from_raw::<ClusterUpdate>)
    {
        Ok(stream) => stream,
        Err(e) => {
            eprintln!("[warn] Own playback observer failed to subscribe to cluster updates: {e}");
            return;
        }
    };

    // IMPORTANT: `social-connect/v2` MUST NOT carry an `hm://` prefix.
    let mut social_connect_stream = match session
        .dealer()
        .listen_for(SOCIAL_CONNECT_DEALER_URI, parse_social_connect_dealer_msg)
    {
        Ok(stream) => Some(stream),
        Err(e) => {
            eprintln!(
                "[warn] Own playback observer failed to subscribe to social-connect updates: {e}"
            );
            None
        }
    };

    if let Err(e) = session.dealer().start().await {
        eprintln!("[warn] Own playback observer failed to start dealer: {e}");
        return;
    }

    let mut registration = None;
    let mut refreshing = false;
    let mut retry_at = None;
    let mut has_connected = false;
    let mut times = Times::default();

    loop {
        if *shutdown_rx.borrow() {
            break;
        }

        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    break;
                }
            }
            maybe_conn = conn_id_stream.next() => {
                match maybe_conn {
                    Some(Ok(conn_id)) => {
                        session.set_connection_id(&conn_id);
                        let is_reconnect = has_connected;
                        let reason = if is_reconnect {
                            PutStateReason::NEW_CONNECTION
                        } else {
                            PutStateReason::NEW_DEVICE
                        };
                        has_connected = true;

                        refreshing = false;
                        retry_at = None;
                        registration = Some(register(&session, reason));
                    }
                    Some(Err(e)) => {
                        eprintln!("[warn] Own playback observer connection-id error: {e}");
                    }
                    None => break,
                }
            }
            _ = refresh.notified(), if has_connected && registration.is_none() && retry_at.is_none() => {
                refreshing = true;
                registration = Some(register(&session, PutStateReason::PICKER_OPENED));
            }
            result = async { registration.as_mut().expect("registered").await }, if registration.is_some() => {
                registration = None;
                match result {
                    Ok((cluster, asked_ms)) => {
                        times.asked_ms = Some(asked_ms);
                        times.behind_secs = session.time_delta();
                        apply_cluster_update(
                            &cluster, &mut times, session.device_id(), &latest, &latest_player,
                            &profile, &updates_tx, &player_tx,
                        );
                        if !refreshing {
                            let _ = social_connect_tx.send(SocialConnectEvent::Reconnected);
                        }
                    }
                    Err(err) if refreshing => log::debug!("Could not refresh Connect: {err}"),
                    Err(err) => {
                        log::warn!("Could not register playback observer: {err}");
                        retry_at = Some(tokio::time::Instant::now() + Duration::from_secs(10));
                    }
                }
            }
            _ = async { tokio::time::sleep_until(retry_at.expect("retry scheduled")).await }, if retry_at.is_some() => {
                retry_at = None;
                registration = Some(register(&session, PutStateReason::NEW_CONNECTION));
            }
            maybe_cluster = cluster_stream.next() => {
                match maybe_cluster {
                    Some(Ok(update)) => {
                        if let Some(cluster) = update.cluster.as_ref() {
                            times.asked_ms = None;
                            times.behind_secs = session.time_delta();
                            apply_cluster_update(
                                cluster,
                                &mut times,
                                session.device_id(),
                                &latest,
                                &latest_player,
                                &profile,
                                &updates_tx,
                                &player_tx,
                            );
                        }
                    }
                    Some(Err(e)) => {
                        eprintln!("[warn] Own playback observer cluster update error: {e}");
                    }
                    None => break,
                }
            }
            maybe_social = async {
                match social_connect_stream.as_mut() {
                    Some(stream) => stream.next().await,
                    None => std::future::pending().await,
                }
            } => {
                match maybe_social {
                    Some(Ok(event)) => {
                        apply_social_connect_event(
                            event,
                            &latest_social_connect,
                            &social_connect_tx,
                        );
                    }
                    Some(Err(e)) => {
                        eprintln!("[warn] Own playback observer social-connect update error: {e}");
                    }
                    None => {
                        social_connect_stream = None;
                    }
                }
            }
        }
    }
}

fn normalize_spotify_image_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(id) = trimmed.strip_prefix("spotify:image:") {
        if id.is_empty() {
            None
        } else {
            Some(format!("https://i.scdn.co/image/{id}"))
        }
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn idle_from_prev(
    prev: Option<&FriendActivity>,
    user_uri: &str,
    user_name: &str,
    user_image_url: Option<&str>,
    now_ms: i64,
) -> Option<FriendActivity> {
    prev.map(|p| {
        let mut cloned = p.clone();
        if cloned.playing {
            cloned.timestamp = now_ms;
        }
        cloned.playing = false;
        cloned.user = FriendUser {
            uri: user_uri.to_string(),
            name: user_name.to_string(),
            image_url: user_image_url.map(str::to_string),
        };
        cloned
    })
}

pub(crate) fn cluster_to_activity(
    cluster: &Cluster,
    user_uri: &str,
    user_name: &str,
    user_image_url: Option<&str>,
    prev: Option<&FriendActivity>,
    now_ms: i64,
) -> Option<FriendActivity> {
    let Some(player_state) = cluster.player_state.as_ref() else {
        return idle_from_prev(prev, user_uri, user_name, user_image_url, now_ms);
    };
    let Some(track) = player_state.track.as_ref() else {
        return idle_from_prev(prev, user_uri, user_name, user_image_url, now_ms);
    };

    let track_uri = track.uri.trim();
    if track_uri.is_empty()
        || track_uri.starts_with("spotify:ad:")
        || track_uri.starts_with("spotify:delimiter")
        || track_uri.starts_with(SPOTIFY_VOICE_CLIP_PREFIX)
    {
        return idle_from_prev(prev, user_uri, user_name, user_image_url, now_ms);
    }

    let playing = player_state.is_playing && !player_state.is_paused;

    let meta = &track.metadata;
    let track_name = meta
        .get("title")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(track_uri)
        .to_string();

    let mut artists: Vec<NamedUri> = Vec::new();
    let primary_artist_name = meta
        .get("artist_name")
        .map(String::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let primary_artist_uri = if !track.artist_uri.trim().is_empty() {
        track.artist_uri.trim()
    } else {
        meta.get("artist_uri")
            .map(String::as_str)
            .map(str::trim)
            .unwrap_or_default()
    };
    if !primary_artist_name.is_empty() || !primary_artist_uri.is_empty() {
        artists.push(NamedUri {
            uri: primary_artist_uri.to_string(),
            name: primary_artist_name.to_string(),
        });
    }
    for idx in 1..=10 {
        let name_key = format!("artist_name:{idx}");
        let uri_key = format!("artist_uri:{idx}");
        let extra_name = meta
            .get(&name_key)
            .map(String::as_str)
            .map(str::trim)
            .unwrap_or_default();
        let extra_uri = meta
            .get(&uri_key)
            .map(String::as_str)
            .map(str::trim)
            .unwrap_or_default();
        if extra_name.is_empty() && extra_uri.is_empty() {
            break;
        }
        artists.push(NamedUri {
            uri: extra_uri.to_string(),
            name: extra_name.to_string(),
        });
    }
    let artist = artists.first().cloned();

    let album_name = meta
        .get("album_title")
        .map(String::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let album_uri = if !track.album_uri.trim().is_empty() {
        track.album_uri.trim()
    } else {
        meta.get("album_uri")
            .map(String::as_str)
            .map(str::trim)
            .unwrap_or_default()
    };
    let album = if !album_name.is_empty() || !album_uri.is_empty() {
        Some(NamedUri {
            uri: album_uri.to_string(),
            name: album_name.to_string(),
        })
    } else {
        None
    };

    let cover_url = cover_url_of(track);

    let duration_ms =
        Some(full_duration_ms(track, player_state.duration.max(0))).filter(|&d| d > 0);

    let item_type = if track_uri.starts_with("spotify:episode:") {
        "episode".to_string()
    } else {
        "track".to_string()
    };

    let raw_ctx = player_state.context_uri.trim();
    let context = if !raw_ctx.is_empty() {
        let ctx_uri = normalize_context_uri(raw_ctx);
        let ctx_meta_title = player_state
            .context_metadata
            .get("context_description")
            .or_else(|| player_state.context_metadata.get("title"))
            .map(String::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let is_liked_songs = ctx_uri.eq_ignore_ascii_case("spotify:collection")
            || ctx_uri.ends_with(":collection")
            || ctx_uri.contains(":collection:")
            || is_made_of_liked_songs(player_state);
        let is_dj = is_spotify_dj_context(Some(&ctx_uri), None);

        if is_liked_songs || is_dj {
            let uid = user_uri
                .strip_prefix("spotify:user:")
                .unwrap_or(user_uri)
                .trim();
            let owner_name = if user_name.trim().is_empty() {
                uid.to_string()
            } else {
                user_name.trim().to_string()
            };
            if is_liked_songs {
                Some(TrackContext {
                    uri: format!("spotify:user:{uid}:collection"),
                    name: "Liked Songs".to_string(),
                    index: None,
                    context_type: "liked_songs".to_string(),
                    owner: Some(owner_name),
                    is_private: true,
                    image_url: None,
                })
            } else {
                Some(TrackContext {
                    uri: canonical_spotify_dj_uri(user_uri),
                    name: "DJ".to_string(),
                    index: None,
                    context_type: "dj".to_string(),
                    owner: Some(owner_name),
                    is_private: true,
                    image_url: None,
                })
            }
        } else {
            let is_album_ctx = album.as_ref().is_some_and(|a| a.uri == ctx_uri);
            let ctx_name = if is_album_ctx {
                album
                    .as_ref()
                    .map(|a| a.name.clone())
                    .filter(|s| !s.is_empty())
                    .or_else(|| ctx_meta_title.map(str::to_string))
                    .unwrap_or_default()
            } else if let Some(a) = artists.iter().find(|a| a.uri == ctx_uri) {
                a.name.clone()
            } else if ctx_uri == track_uri {
                track_name.clone()
            } else {
                ctx_meta_title.unwrap_or_default().to_string()
            };

            let context_type = classify_context_type(&ctx_uri, &ctx_name).to_string();
            let is_private = context_type == "liked_songs";
            let ctx_image_url = if is_album_ctx {
                cover_url.clone()
            } else {
                player_state
                    .context_metadata
                    .get("image_url")
                    .and_then(|v| normalize_spotify_image_url(v))
            };

            Some(TrackContext {
                uri: ctx_uri,
                name: ctx_name,
                index: None,
                context_type,
                owner: None,
                is_private,
                image_url: ctx_image_url,
            })
        }
    } else {
        None
    };

    let pos_ms = player_state.position_as_of_timestamp.max(0);
    let estimated_start = if player_state.timestamp > 0 {
        player_state.timestamp.saturating_sub(pos_ms)
    } else if let Some(started) = cluster.started_playing_at_timestamp.filter(|&ts| ts > 0) {
        started as i64
    } else {
        now_ms
    };

    let event_time_ms = if player_state.timestamp > 0 {
        player_state.timestamp
    } else {
        now_ms
    };

    let timestamp = if !playing {
        // When paused/stopped, report the pause/event time (matching Spotify's friend feed
        // semantics) so PlayTracker records real listened_ms instead of 0:00. Keep the
        // existing pause timestamp across subsequent idle updates on the same track.
        if let Some(prev_act) = prev
            && !prev_act.playing
            && prev_act.track.uri == track_uri
        {
            prev_act.timestamp
        } else {
            event_time_ms
        }
    } else if let Some(prev_act) = prev
        && prev_act.track.uri == track_uri
    {
        if prev_act.playing {
            // While continuously playing the same track, only emit a new timestamp on a
            // genuine restart/loop near the beginning of the track — not on jitter or
            // mid-track seeks.
            let is_near_start = pos_ms < 15_000;
            let replay_min_elapsed = duration_ms
                .filter(|&d| d > 0)
                .map(|d| (d / 2).max(TIMESTAMP_STABILIZE_WINDOW_MS))
                .unwrap_or(TIMESTAMP_STABILIZE_WINDOW_MS);
            if is_near_start && (estimated_start - prev_act.timestamp) >= replay_min_elapsed {
                estimated_start
            } else if (estimated_start - prev_act.timestamp).abs() <= TIMESTAMP_STABILIZE_WINDOW_MS {
                prev_act.timestamp
            } else {
                // Mid-track seek on the same play: keep anchored to original start time.
                prev_act.timestamp
            }
        } else {
            // Resuming from pause on the same track: use `estimated_start` (so UI progress
            // stays accurate; PlayTracker merges same-track resumes cleanly).
            estimated_start
        }
    } else {
        estimated_start
    };

    let skipped_intro_ms = match prev {
        Some(prev) if playing && prev.track.uri != track_uri => skipped_intro_ms(track, pos_ms),
        Some(prev) if playing && prev.playing && prev.timestamp == timestamp => {
            prev.track.skipped_intro_ms
        }
        _ => 0,
    };

    Some(FriendActivity {
        timestamp,
        playing,
        user: FriendUser {
            uri: user_uri.to_string(),
            name: user_name.to_string(),
            image_url: user_image_url.map(str::to_string),
        },
        track: FriendTrack {
            uri: track_uri.to_string(),
            name: track_name,
            image_url: cover_url.clone(),
            album,
            artist,
            context,
            item_type,
            artists,
            duration_ms,
            cover_url,
            skipped_intro_ms,
            ..Default::default()
        },
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use librespot_protocol::connect::Cluster;
    use librespot_protocol::player::{PlayerState, ProvidedTrack};
    use protobuf::MessageField;

    use super::cluster_to_activity;
    use crate::spotify::models::FriendActivity;

    #[test]
    fn delayed_registration_or_queued_old_push_cannot_rewind_connect() {
        let mut times = super::Times::default();
        let cluster = |changed_timestamp_ms, server_timestamp_ms| Cluster {
            changed_timestamp_ms,
            server_timestamp_ms,
            ..Default::default()
        };
        assert!(times.accept(&cluster(200, 300)));
        assert!(!times.accept(&cluster(190, 310)));
        assert!(!times.accept(&cluster(200, 290)));
        assert!(times.accept(&cluster(200, 320)));
        assert!(times.accept(&cluster(330, 340)));
    }

    #[test]
    fn a_planned_mix_does_not_shorten_the_song_we_write_down() {
        let mut cluster = sample_cluster(
            "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
            true,
            false,
            1_700_000_000_000,
            0,
            "spotify:playlist:37i9dQZF1DX4WYpdgoIcn6",
        );
        // With a mix planned, Spotify gives the place where the next song comes in.
        cluster.player_state.as_mut().unwrap().duration = 231_000;
        let activity =
            cluster_to_activity(&cluster, "spotify:user:me", "Me", None, None, 1_700_000_000_000)
                .unwrap();
        assert_eq!(activity.track.duration_ms, Some(243_000));
    }

    #[test]
    fn a_planned_mix_may_leave_out_the_beginning_of_a_song() {
        let at = |uri: &str, timestamp: i64, position_ms: i64, prev: Option<&FriendActivity>| {
            let mut cluster = sample_cluster(uri, true, false, timestamp, position_ms, "");
            let state = cluster.player_state.as_mut().unwrap();
            state.track.as_mut().unwrap().metadata.insert(
                "audio.fade_in_start_time".to_string(),
                "9546".to_string(),
            );
            cluster_to_activity(&cluster, "spotify:user:me", "Me", None, prev, timestamp).unwrap()
        };
        const NOW: i64 = 1_700_000_000_000;
        let before = at("spotify:track:before", NOW, 0, None);
        let mixed_in = at("spotify:track:mixed", NOW + 148_500, 9_546, Some(&before));
        assert_eq!(mixed_in.timestamp, NOW + 148_500 - 9_546, "the bar starts at 0:09");
        assert_eq!(mixed_in.heard_from_ms(), NOW + 148_500);
        let later = at("spotify:track:mixed", NOW + 158_500, 19_546, Some(&mixed_in));
        assert_eq!(later.heard_from_ms(), NOW + 148_500);

        // Picked by hand, the same song starts at its beginning.
        let picked = at("spotify:track:mixed", NOW + 60_000, 0, Some(&before));
        assert_eq!(picked.heard_from_ms(), NOW + 60_000);
    }

    fn sample_cluster(
        uri: &str,
        is_playing: bool,
        is_paused: bool,
        timestamp: i64,
        position_ms: i64,
        context_uri: &str,
    ) -> Cluster {
        let mut metadata = HashMap::new();
        metadata.insert("title".to_string(), "Midnight City".to_string());
        metadata.insert("artist_name".to_string(), "M83".to_string());
        metadata.insert("album_title".to_string(), "Hurry Up, We're Dreaming".to_string());
        metadata.insert(
            "image_url".to_string(),
            "spotify:image:ab67616d0000b273123456".to_string(),
        );
        metadata.insert("duration".to_string(), "243000".to_string());

        let track = ProvidedTrack {
            uri: uri.to_string(),
            artist_uri: "spotify:artist:63MQldklfxkjYDoUE4Tppz".to_string(),
            album_uri: "spotify:album:6R0ynY7RF20ofs9GJR5TXR".to_string(),
            metadata,
            ..Default::default()
        };

        let player_state = PlayerState {
            timestamp,
            position_as_of_timestamp: position_ms,
            duration: 243_000,
            is_playing,
            is_paused,
            context_uri: context_uri.to_string(),
            track: MessageField::some(track),
            ..Default::default()
        };

        Cluster {
            player_state: MessageField::some(player_state),
            ..Default::default()
        }
    }

    #[test]
    fn cluster_to_activity_parses_playing_track_and_context() {
        let cluster = sample_cluster(
            "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
            true,
            false,
            1_700_000_050_000,
            50_000,
            "spotify:playlist:37i9dQZF1DXcBWIGoYBM5M",
        );

        let act = cluster_to_activity(
            &cluster,
            "spotify:user:roma",
            "Roma",
            Some("https://i.scdn.co/image/avatar"),
            None,
            1_700_000_055_000,
        )
        .expect("expected activity");

        assert!(act.playing);
        assert_eq!(act.timestamp, 1_700_000_000_000);
        assert_eq!(act.user.uri, "spotify:user:roma");
        assert_eq!(act.user.name, "Roma");
        assert_eq!(
            act.user.image_url.as_deref(),
            Some("https://i.scdn.co/image/avatar")
        );
        assert_eq!(act.track.uri, "spotify:track:1eyzqe2QqGZUmfcPZtrIyt");
        assert_eq!(act.track.name, "Midnight City");
        assert_eq!(act.all_artists_display(), "M83");
        assert_eq!(act.album_name(), Some("Hurry Up, We're Dreaming"));
        assert_eq!(act.duration_ms(), Some(243_000));
        assert_eq!(
            act.track.cover_url.as_deref(),
            Some("https://i.scdn.co/image/ab67616d0000b273123456")
        );
        assert_eq!(
            act.context_uri(),
            Some("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M")
        );
        assert_eq!(act.context_type(), Some("playlist"));
    }

    #[test]
    fn cluster_to_activity_handles_paused_state() {
        let cluster = sample_cluster(
            "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
            true,
            true,
            1_700_000_050_000,
            50_000,
            "spotify:user:roma:collection",
        );

        let act = cluster_to_activity(
            &cluster,
            "spotify:user:roma",
            "Roma",
            None,
            None,
            1_700_000_055_000,
        )
        .expect("expected paused activity");

        assert!(!act.playing);
        assert_eq!(act.context_type(), Some("liked_songs"));
        assert_eq!(act.context_name(), Some("Liked Songs"));
        assert!(act.is_private_context());
    }

    #[test]
    fn liked_songs_stay_liked_songs_while_a_playlist_stands_in_for_them() {
        let mut cluster =
            sample_cluster("spotify:track:1", true, false, 1_000, 0, "spotify:playlist:mirror");
        let state = cluster.player_state.as_mut().expect("state");
        for (key, value) in [("format_list_type", "liked-songs"), ("context_description", "Lieblingssongs")]
        {
            state.context_metadata.insert(key.to_string(), value.to_string());
        }
        let act = cluster_to_activity(&cluster, "spotify:user:roma", "Roma", None, None, 2_000)
            .expect("activity");
        assert_eq!(act.context_type(), Some("liked_songs"));
        assert!(act.is_private_context());
        let shown = crate::spotify::player::cluster_to_player_snapshot(&cluster, "self", 2_000);
        assert_eq!(shown.context, Some(crate::spotify::PlayerContext::liked_songs()));
    }

    #[test]
    fn cluster_to_activity_scopes_spotify_dj_per_user_and_private() {
        let cluster = sample_cluster(
            "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
            true,
            false,
            1_700_000_050_000,
            50_000,
            "spotify:playlist:37i9dQZF1EYkqdzj48dyYq",
        );

        let act = cluster_to_activity(
            &cluster,
            "spotify:user:roma",
            "Roma",
            None,
            None,
            1_700_000_055_000,
        )
        .expect("expected DJ activity");

        assert!(act.playing);
        assert_eq!(act.context_uri(), Some("spotify:user:roma:dj"));
        assert_eq!(act.context_type(), Some("dj"));
        assert_eq!(act.context_name(), Some("DJ"));
        assert_eq!(act.context_owner(), Some("Roma"));
        assert!(act.is_private_context());
        assert!(act.context_image_url().is_none());
    }

    #[test]
    fn cluster_to_activity_ignores_ads_and_delimiters() {
        let prev = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                false,
                1_700_000_050_000,
                50_000,
                "",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            None,
            1_700_000_055_000,
        )
        .unwrap();

        let ad_cluster = sample_cluster(
            "spotify:ad:12345",
            true,
            false,
            1_700_000_060_000,
            1_000,
            "",
        );
        assert!(
            cluster_to_activity(
                &ad_cluster,
                "spotify:user:roma",
                "Roma",
                None,
                None,
                1_700_000_060_000,
            )
            .is_none()
        );

        let idle_after_ad = cluster_to_activity(
            &ad_cluster,
            "spotify:user:roma",
            "Roma",
            None,
            Some(&prev),
            1_700_000_060_000,
        )
        .expect("should retain previous track as paused/idle");
        assert!(!idle_after_ad.playing);
        assert_eq!(idle_after_ad.track.uri, prev.track.uri);

        let delim_cluster = sample_cluster(
            "spotify:delimiter",
            true,
            false,
            1_700_000_070_000,
            0,
            "",
        );
        let idle_after_delim = cluster_to_activity(
            &delim_cluster,
            "spotify:user:roma",
            "Roma",
            None,
            Some(&prev),
            1_700_000_070_000,
        )
        .expect("should retain previous track as paused/idle");
        assert!(!idle_after_delim.playing);
        assert_eq!(idle_after_delim.track.uri, prev.track.uri);
    }

    #[test]
    fn cluster_to_activity_ignores_dj_media_voice_breaks() {
        let prev = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                false,
                1_700_000_050_000,
                50_000,
                "spotify:playlist:37i9dQZF1EYkqdzj48dyYq",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            None,
            1_700_000_055_000,
        )
        .unwrap();

        let media_cluster = sample_cluster(
            "spotify:media:dj-voice-break-up-next-123",
            true,
            false,
            1_700_000_060_000,
            2_000,
            "spotify:playlist:37i9dQZF1EYkqdzj48dyYq",
        );

        assert!(
            cluster_to_activity(
                &media_cluster,
                "spotify:user:roma",
                "Roma",
                None,
                None,
                1_700_000_060_000,
            )
            .is_none()
        );

        let idle_after_media = cluster_to_activity(
            &media_cluster,
            "spotify:user:roma",
            "Roma",
            None,
            Some(&prev),
            1_700_000_060_000,
        )
        .expect("should retain previous track as paused/idle");
        assert!(!idle_after_media.playing);
        assert_eq!(idle_after_media.track.uri, prev.track.uri);
        assert_eq!(idle_after_media.timestamp, 1_700_000_060_000);
    }

    #[test]
    fn cluster_to_activity_stabilizes_timestamp_across_position_updates() {
        let first = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                false,
                1_700_000_050_000,
                50_000,
                "",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            None,
            1_700_000_050_000,
        )
        .unwrap();
        assert_eq!(first.timestamp, 1_700_000_000_000);

        // 15s later with 3s of clock/position jitter => estimated start is +3s (within ±20s)
        let second = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                false,
                1_700_000_068_000,
                65_000,
                "",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            Some(&first),
            1_700_000_068_000,
        )
        .unwrap();
        assert_eq!(second.timestamp, first.timestamp);

        // Replay of the same track 250s later near the start => gets new timestamp
        let replay = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                false,
                1_700_000_255_000,
                5_000,
                "",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            Some(&second),
            1_700_000_255_000,
        )
        .unwrap();
        assert_eq!(replay.timestamp, 1_700_000_250_000);
    }

    #[test]
    fn cluster_to_activity_reports_pause_event_time_and_stabilizes_seeks() {
        let playing = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                false,
                1_700_000_010_000,
                10_000,
                "",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            None,
            1_700_000_010_000,
        )
        .unwrap();
        assert_eq!(playing.timestamp, 1_700_000_000_000);

        // Seeking forward by 90s on the same track must keep anchored to original start time.
        let sought = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                false,
                1_700_000_020_000,
                110_000,
                "",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            Some(&playing),
            1_700_000_020_000,
        )
        .unwrap();
        assert_eq!(sought.timestamp, playing.timestamp);

        // Pausing at +60s reports the pause event timestamp (not track start), so elapsed > 0.
        let paused = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                true,
                1_700_000_060_000,
                150_000,
                "",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            Some(&sought),
            1_700_000_060_000,
        )
        .unwrap();
        assert!(!paused.playing);
        assert_eq!(paused.timestamp, 1_700_000_060_000);

        // Subsequent idle update keeps the original pause timestamp.
        let still_paused = cluster_to_activity(
            &sample_cluster(
                "spotify:track:1eyzqe2QqGZUmfcPZtrIyt",
                true,
                true,
                1_700_000_120_000,
                150_000,
                "",
            ),
            "spotify:user:roma",
            "Roma",
            None,
            Some(&paused),
            1_700_000_120_000,
        )
        .unwrap();
        assert_eq!(still_paused.timestamp, paused.timestamp);
    }

    #[test]
    fn apply_cluster_update_skips_updates_tx_on_volume_seek_and_heartbeat() {
        use std::sync::{Arc, RwLock};
        use librespot_protocol::connect::DeviceInfo;
        use tokio::sync::{broadcast, watch};

        use super::{OwnProfile, Times, apply_cluster_update};
        use crate::spotify::player::PlayerSnapshot;

        let latest = Arc::new(RwLock::new(None));
        let latest_player = Arc::new(RwLock::new(PlayerSnapshot::default()));
        let profile = Arc::new(RwLock::new(OwnProfile {
            user_uri: "spotify:user:me".to_string(),
            display_name: "Me".to_string(),
            image_url: None,
        }));
        let (updates_tx, updates_rx) = watch::channel(0u64);
        let (player_tx, _) = broadcast::channel(16);
        let mut times = Times::default();

        let make_cluster =
            |changed: i64, uri: &str, playing: bool, paused: bool, pos: i64, ctx: &str, vol: u32| {
                let mut c = sample_cluster(uri, playing, paused, changed, pos, ctx);
                c.changed_timestamp_ms = changed;
                c.server_timestamp_ms = changed;
                c.active_device_id = "dev-1".to_string();
                c.device.insert(
                    "dev-1".to_string(),
                    DeviceInfo {
                        device_id: "dev-1".to_string(),
                        name: "Laptop".to_string(),
                        volume: vol,
                        ..Default::default()
                    },
                );
                c
            };

        let apply = |times: &mut Times, c: &Cluster| {
            apply_cluster_update(
                c,
                times,
                "self-observer",
                &latest,
                &latest_player,
                &profile,
                &updates_tx,
                &player_tx,
            );
        };

        // 1. Initial playing cluster triggers an update.
        let c1 = make_cluster(
            1_700_000_010_000,
            "spotify:track:1",
            true,
            false,
            10_000,
            "spotify:playlist:pl1",
            30_000,
        );
        apply(&mut times, &c1);
        assert_eq!(*updates_rx.borrow(), 1);

        // 2. Volume-only update on same track must NOT bump updates_tx.
        let c_vol = make_cluster(
            1_700_000_015_000,
            "spotify:track:1",
            true,
            false,
            15_000,
            "spotify:playlist:pl1",
            50_000,
        );
        apply(&mut times, &c_vol);
        assert_eq!(*updates_rx.borrow(), 1);

        // 3. Mid-track seek on same track must NOT bump updates_tx.
        let c_seek = make_cluster(
            1_700_000_020_000,
            "spotify:track:1",
            true,
            false,
            110_000,
            "spotify:playlist:pl1",
            50_000,
        );
        apply(&mut times, &c_seek);
        assert_eq!(*updates_rx.borrow(), 1);

        // 4. Plain heartbeat on same track must NOT bump updates_tx.
        let c_hb = make_cluster(
            1_700_000_035_000,
            "spotify:track:1",
            true,
            false,
            125_000,
            "spotify:playlist:pl1",
            50_000,
        );
        apply(&mut times, &c_hb);
        assert_eq!(*updates_rx.borrow(), 1);

        // 5. Pause MUST bump updates_tx.
        let c_pause = make_cluster(
            1_700_000_040_000,
            "spotify:track:1",
            true,
            true,
            130_000,
            "spotify:playlist:pl1",
            50_000,
        );
        apply(&mut times, &c_pause);
        assert_eq!(*updates_rx.borrow(), 2);

        // 6. Paused heartbeat must NOT bump updates_tx.
        let c_pause_hb = make_cluster(
            1_700_000_060_000,
            "spotify:track:1",
            true,
            true,
            130_000,
            "spotify:playlist:pl1",
            40_000,
        );
        apply(&mut times, &c_pause_hb);
        assert_eq!(*updates_rx.borrow(), 2);

        // 7. Context change MUST bump updates_tx.
        let c_ctx = make_cluster(
            1_700_000_065_000,
            "spotify:track:1",
            true,
            true,
            130_000,
            "spotify:playlist:pl2",
            40_000,
        );
        apply(&mut times, &c_ctx);
        assert_eq!(*updates_rx.borrow(), 3);

        // 8. Track change MUST bump updates_tx.
        let c_track = make_cluster(
            1_700_000_070_000,
            "spotify:track:2",
            true,
            false,
            0,
            "spotify:playlist:pl2",
            40_000,
        );
        apply(&mut times, &c_track);
        assert_eq!(*updates_rx.borrow(), 4);
    }
}
