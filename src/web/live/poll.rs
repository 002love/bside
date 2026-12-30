use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use chrono::Utc;
use librespot_core::session::Session;
use tokio::sync::{broadcast, watch};

use super::crossfade_watch::spawn_crossfade_watch;
use super::liked_sync::spawn_liked_sync;
use super::order_watch::spawn_order_watch;
use super::smart_shuffle_watch::spawn_smart_shuffle_watch;
use super::{AccountProfile, LiveFriendItem, LiveHub, LiveSnapshot, sort_live_friends};
use crate::background::AbortOnDrop;
use crate::db::{Database, ProfileDiff};
use crate::history_import::spawn_history_import;
use crate::listen_along::{ListenAlongManager, LiveTargetObservation};
use crate::spotify::{
    ActivityEvent, FriendActivity, NameCache, OWN_SESSION_CHECK_INTERVAL, OwnPlaybackObserver,
    OwnSession, OwnSessionStatus, PlayerSnapshot, SocialConnectEvent, StreamConfig,
    TransportPreference, UserProfileSnapshot, apply_known_names, cached_username, enrich_activity,
    enrich_player_snapshot, fetch_user_followers, fetch_user_following, fetch_user_profile,
    spawn_activity_stream_with_targets,
};
use crate::tracker::{ActivityOutcome, PlayTracker};
use crate::web::MIN_POLL_INTERVAL_SECS;
use crate::web::api::auth::has_cached_credentials;
use crate::web::player_hub::{
    PlayerHub, carry_names, live_friend_to_observation, player_snapshot_to_observation,
};

const DEFAULT_RESYNC_INTERVAL_SECS: u64 = 60;
const PROFILE_SYNC_INTERVAL: Duration = Duration::from_secs(1800);
const MAX_INFERRED_REPEATS: u32 = 0;

fn enrich_own_context_from_db(db_path: &Path, activity: &mut FriendActivity) {
    let Some(ctx) = activity.track.context.as_mut() else {
        return;
    };
    let needs_name = ctx.name.is_empty();
    let needs_image = ctx.image_url.as_deref().is_none_or(str::is_empty);
    if !needs_name && !needs_image {
        return;
    }
    let Ok(db) = Database::open_read_only(db_path).or_else(|_| Database::open(db_path)) else {
        return;
    };
    let Ok(Some((name, owner_name, image_url))) = db.lookup_public_playlist_by_uri(&ctx.uri) else {
        return;
    };
    if needs_name && !name.is_empty() {
        ctx.name = name;
    }
    if ctx.owner.is_none() {
        ctx.owner = owner_name;
    }
    if needs_image && image_url.as_deref().is_some_and(|s| !s.is_empty()) {
        ctx.image_url = image_url;
    }
}

fn log_poll_activities_to_db(
    db_path: &Path,
    activities: Vec<FriendActivity>,
    tracker: &mut PlayTracker,
    now_ms: i64,
    check_missed_polls: bool,
) -> Result<Vec<ActivityOutcome>> {
    let db = Database::open(db_path)?;

    let outcomes = if check_missed_polls {
        tracker.handle_full_snapshot(&db, activities, now_ms).0
    } else {
        activities
            .into_iter()
            .map(|item| tracker.handle_friend_updated(&db, item, now_ms))
            .collect()
    };

    let _ = tracker.check_maintenance(&db, now_ms);
    Ok(outcomes)
}

async fn log_activities_with_state(
    db_path: &Path,
    activities: Vec<FriendActivity>,
    tracker: &mut PlayTracker,
    now_ms: i64,
    grace_ms: i64,
    check_missed_polls: bool,
) -> Vec<ActivityOutcome> {
    if activities.is_empty() && !check_missed_polls {
        return Vec::new();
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
        Ok((returned_tracker, Ok(outcomes))) => {
            *tracker = returned_tracker;
            outcomes
        }
        Ok((returned_tracker, Err(err))) => {
            *tracker = returned_tracker;
            eprintln!("[warn] Failed to log live listens to SQLite: {err:#}");
            Vec::new()
        }
        Err(err) => {
            eprintln!("[warn] Live DB logging task panicked: {err}");
            Vec::new()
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

async fn wait_own_update(rx: &mut Option<watch::Receiver<u64>>) -> bool {
    match rx {
        Some(r) => r.changed().await.is_ok(),
        None => std::future::pending().await,
    }
}

async fn latest_player_update(
    rx: &mut broadcast::Receiver<PlayerSnapshot>,
) -> Option<PlayerSnapshot> {
    loop {
        match rx.recv().await {
            Ok(snap) if rx.is_empty() => return Some(snap),
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => return None,
        }
    }
}

async fn wait_social_connect_event(
    rx: &mut broadcast::Receiver<SocialConnectEvent>,
) -> Option<SocialConnectEvent> {
    match rx.recv().await {
        Ok(event) => Some(event),
        Err(broadcast::error::RecvError::Lagged(_)) => Some(SocialConnectEvent::Reconnected),
        Err(broadcast::error::RecvError::Closed) => None,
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

/// The account's profile as last stored, falling back to its username.
async fn load_stored_account_profile(db_path: &Path, username: &str) -> AccountProfile {
    let user_uri = format!("spotify:user:{username}");
    let db_path = db_path.to_path_buf();
    let lookup_uri = user_uri.clone();
    let stored = tokio::task::spawn_blocking(move || {
        Database::open(&db_path)
            .ok()
            .and_then(|db| db.get_profile_by_uri(&lookup_uri).ok().flatten())
    })
    .await
    .ok()
    .flatten();
    let (display_name, image_url) = match stored {
        Some(p) if !p.user_name.trim().is_empty() => (p.user_name, p.image_url),
        Some(p) => (username.to_string(), p.image_url),
        None => (username.to_string(), None),
    };
    AccountProfile {
        user_uri,
        username: username.to_string(),
        display_name,
        image_url,
    }
}

fn spawn_own_liked_sync(
    log_to_db: bool,
    session: Option<&Session>,
    db_path: &Path,
    live: &LiveHub,
) -> Option<AbortOnDrop> {
    let session = session.filter(|_| log_to_db)?;
    Some(spawn_liked_sync(
        session.clone(),
        db_path.to_path_buf(),
        live.notifications(),
    ))
}

fn spawn_own_history_import(
    log_to_db: bool,
    session: Option<&Session>,
    db_path: &Path,
    live: &Arc<LiveHub>,
) -> Option<AbortOnDrop> {
    let session = session.filter(|_| log_to_db)?;
    let live = Arc::clone(live);
    Some(spawn_history_import(
        session.clone(),
        db_path.to_path_buf(),
        move |_| live.notify_history_added(),
    ))
}

const NAME_GRACE: Duration = Duration::from_millis(400);

/// The first song, playing or queued, that Spotify gave no name for.
fn unnamed_track(snap: &PlayerSnapshot) -> Option<String> {
    let playing = snap.track.iter().map(|track| (&track.name, &track.uri));
    let queued = snap.queue_next.iter().map(|row| (&row.name, &row.uri));
    playing
        .chain(queued)
        .find(|(name, _)| name.starts_with("spotify:"))
        .map(|(_, uri)| uri.clone())
}

fn same_metadata(a: &PlayerSnapshot, b: &PlayerSnapshot) -> bool {
    a.active_device_id == b.active_device_id
        && a.track_instance == b.track_instance
        && a.track.as_ref().map(|t| &t.uri) == b.track.as_ref().map(|t| &t.uri)
        && a.queue_next
            .iter()
            .map(|t| &t.uri)
            .eq(b.queue_next.iter().map(|t| &t.uri))
}

/// Subscribes to a freshly started own-playback observer and publishes its current player.
/// Keep playback and Jam pushes independent of the friends feed and metadata
/// lookups. Position and volume changes do not restart a slow name lookup.
fn attach_own_observer(
    own: &OwnSession,
    hub: &Arc<PlayerHub>,
    listen: &Arc<ListenAlongManager>,
) -> (Option<watch::Receiver<u64>>, Option<AbortOnDrop>) {
    let (Some(session), Some(observer)) = (own.session(), own.observer()) else {
        return (None, None);
    };
    let mut player_rx = observer.subscribe_player();
    let mut social_rx = own.subscribe_social_connect();
    let refresh = observer.refresh_signal();
    let mut generation = hub.subscribe_session();
    let mut snap = observer.latest_player();
    let session = session.clone();
    let hub = hub.clone();
    let listen = listen.clone();
    let task = tokio::spawn(async move {
        let social = async {
            while let Some(event) = wait_social_connect_event(&mut social_rx).await {
                hub.publish_social_connect(event);
            }
        };
        let refresh_player = async {
            loop {
                hub.refresh_player.notified().await;
                // Give Connect time to settle, coalescing slider/Dealer bursts.
                tokio::time::sleep(Duration::from_millis(450)).await;
                refresh.notify_one();
                tokio::time::sleep(Duration::from_millis(900)).await;
            }
        };
        let playback = async {
            let mut names = NameCache::default();
            let mut waited_for = None;
            'playback: loop {
                hub.observe_order(&mut snap);
                apply_known_names(&mut snap, &names);
                let mut enriched = snap.clone();
                let delayed;
                {
                    let lookup = enrich_player_snapshot(&session, &mut enriched, &mut names);
                    tokio::pin!(lookup);
                    // Most names arrive at once. Showing a URI first would only flicker,
                    // but a slow lookup must not hold up the song itself.
                    let unnamed = unnamed_track(&snap).filter(|uri| waited_for.as_ref() != Some(uri));
                    delayed = if unnamed.is_some() {
                        waited_for = unnamed;
                        tokio::time::timeout(NAME_GRACE, &mut lookup).await.is_err()
                    } else {
                        futures_util::poll!(&mut lookup).is_pending()
                    };
                    if delayed {
                        loop {
                            let now = Utc::now().timestamp_millis();
                            let obs = player_snapshot_to_observation(&snap, now);
                            hub.publish(snap.clone()).await;
                            listen.on_player_update(obs, now).await;
                            tokio::select! {
                                biased;
                                () = &mut lookup => break,
                                next = latest_player_update(&mut player_rx) => {
                                    let Some(next) = next else { return };
                                    let same = same_metadata(&snap, &next);
                                    let known = std::mem::replace(&mut snap, next);
                                    if !same {
                                        continue 'playback;
                                    }
                                    carry_names(&known, &mut snap);
                                    hub.observe_order(&mut snap);
                                }
                            }
                        }
                    }
                }
                if delayed {
                    hub.publish_metadata(enriched).await;
                } else {
                    let now = Utc::now().timestamp_millis();
                    let obs = player_snapshot_to_observation(&enriched, now);
                    hub.publish(enriched).await;
                    listen.on_player_update(obs, now).await;
                }
                let Some(next) = latest_player_update(&mut player_rx).await else {
                    return;
                };
                snap = next;
            }
        };
        tokio::select! {
            biased;
            _ = generation.changed() => {}
            _ = social => {}
            _ = refresh_player => {}
            _ = playback => {}
        }
    });
    (Some(observer.subscribe_updates()), Some(AbortOnDrop(task)))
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

/// Reads the profiles of all these people again, and says what the one of the account looks like now.
async fn sync_profiles(
    session: Session,
    uris: Vec<String>,
    own_uri: Option<String>,
    db_path: PathBuf,
    live: Arc<LiveHub>,
) -> Option<UserProfileSnapshot> {
    let mut own_profile = None;
    for uri in uris {
        let Ok(profile) = fetch_user_profile(&session, &uri).await else {
            continue;
        };
        if own_uri.as_deref().is_some_and(|own| own.eq_ignore_ascii_case(&uri)) {
            own_profile = Some(profile.clone());
        }
        let name = profile.user_name.clone();
        let db = db_path.clone();
        let diff = tokio::task::spawn_blocking(move || -> Result<ProfileDiff> {
            Database::open(&db)?.upsert_profile(&profile)
        })
        .await;
        if let Ok(Ok(diff)) = diff {
            live.notifications()
                .handle_profile_diff(own_uri.as_deref(), &uri, &name, &diff);
        }
        sync_user_social_relations(&session, &db_path, &uri, &name).await;
    }
    own_profile
}

#[allow(clippy::too_many_arguments)]
pub(in crate::web) fn spawn_live_stream(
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
        let mut signed_in = live.sign_ins();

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

            // Someone just signed in: stop asking for it while the first snapshot is on its way.
            // It may be another account, so nothing of the last one stays.
            let sign_ins = live.sign_ins();
            let is_new = std::mem::replace(&mut signed_in, sign_ins) != sign_ins;
            let prev = live.snapshot().await;
            if is_new || prev.status == "unauthenticated" {
                live.set_account_profile(None).await;
                live.publish(LiveSnapshot {
                    connected: false,
                    status: "connecting".to_string(),
                    transport: None,
                    message: Some("Connecting to Spotify...".to_string()),
                    account: None,
                    account_uri: None,
                    account_profile: None,
                    updated_at_ms: Some(Utc::now().timestamp_millis()),
                    poll_interval_secs: interval_secs,
                    friends: Vec::new(),
                })
                .await;
            }

            // The account's own session drives its player, playback controls and Liked Songs
            // sync. `own_check` rebuilds it whenever it fails to connect or breaks later on.
            let cached_account = cached_username(&cache_dir);
            let mut stored_profile = match &cached_account {
                Some(username) => Some(load_stored_account_profile(&db_path, username).await),
                None => None,
            };
            let mut own = OwnSession::new(cache_dir.clone());
            own.ensure(
                stored_profile.as_ref().map_or("", |p| p.display_name.as_str()),
                stored_profile.as_ref().and_then(|p| p.image_url.as_deref()),
            )
            .await;
            let mut own_check = tokio::time::interval(OWN_SESSION_CHECK_INTERVAL);
            own_check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            player_hub.set_session(own.session().cloned()).await;
            let (mut own_updates_rx, mut _own_player) =
                attach_own_observer(&own, &player_hub, &listen_along);
            // Dropped (and aborted) when the session is replaced or this iteration of the loop ends.
            let mut _liked_sync = spawn_own_liked_sync(log_to_db, own.session(), &db_path, &live);
            let mut _history_import =
                spawn_own_history_import(log_to_db, own.session(), &db_path, &live);

            let watch_crossfade = |session: &Session| {
                spawn_crossfade_watch(session.clone(), Arc::clone(&player_hub))
            };
            let mut _crossfade_watch = own.session().map(watch_crossfade);
            let _order_watch = spawn_order_watch(Arc::clone(&player_hub));
            let watch_smart_shuffle = |session: &Session| {
                spawn_smart_shuffle_watch(session.clone(), Arc::clone(&player_hub))
            };
            let mut _smart_shuffle_watch = own.session().map(watch_smart_shuffle);

            let mut current_account: Option<String> = own
                .session()
                .map(|s| s.username())
                .filter(|s| !s.is_empty())
                .or(cached_account);
            let mut account_uri = current_account
                .as_ref()
                .map(|u| format!("spotify:user:{u}"));
            if let Some(uri) = &account_uri {
                known_friend_uris.insert(uri.clone());
            }

            let mut account_profile: Option<AccountProfile> = if let (Some(username), Some(own_uri)) =
                (&current_account, &account_uri)
            {
                let fetched = if let Some(session) = own.session() {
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
                        if let Some(session) = own.session() {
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
                    None => match stored_profile.take().filter(|p| p.user_uri == *own_uri) {
                        Some(stored) => Some(stored),
                        None => Some(load_stored_account_profile(&db_path, username).await),
                    },
                }
            } else {
                None
            };

            live.set_account_profile(account_profile.clone()).await;

            if let (Some(observer), Some(p)) = (own.observer(), account_profile.as_ref()) {
                observer.update_profile(p.display_name.clone(), p.image_url.clone());
            }

            let mut profile_sync: Option<AbortOnDrop<Option<UserProfileSnapshot>>> = None;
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
                    own.shutdown().await;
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
                            own.shutdown().await;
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
                        // After a new sign-in everything starts again with it.
                        if !still_auth || live.sign_ins() != signed_in {
                            let _ = stream_shutdown_tx.send(true);
                            let _ = tokio::time::timeout(Duration::from_secs(2), stream_handle).await;
                            listen_along.handle_disconnect_or_logout().await;
                            // Its answers are about this account.
                            _smart_shuffle_watch = None;
                            player_hub.set_session(None).await;
                            close_open_sessions(&db_path, &mut play_tracker, grace_ms).await;
                            play_tracker.clear();
                            own.shutdown().await;
                            break;
                        }
                    }
                    synced = async { (&mut profile_sync.as_mut().expect("checked").0).await }, if profile_sync.is_some() => {
                        profile_sync = None;
                        if let (Ok(Some(own_profile)), Some(username)) = (synced, &current_account) {
                            let updated = AccountProfile {
                                user_uri: own_profile.user_uri,
                                username: username.clone(),
                                display_name: match own_profile.user_name.trim() {
                                    "" => username.clone(),
                                    _ => own_profile.user_name,
                                },
                                image_url: own_profile.image_url,
                            };
                            if let Some(observer) = own.observer() {
                                observer.update_profile(
                                    updated.display_name.clone(),
                                    updated.image_url.clone(),
                                );
                            }
                            account_profile = Some(updated.clone());
                            live.set_account_profile(Some(updated)).await;
                        }
                    }
                    _ = own_check.tick() => {
                        let had_session = own.session().is_some();
                        let (own_name, own_image) = account_profile
                            .as_ref()
                            .map_or(("", None), |p| (p.display_name.as_str(), p.image_url.as_deref()));
                        match own.ensure(own_name, own_image).await {
                            OwnSessionStatus::Healthy => {}
                            OwnSessionStatus::Reconnected => {
                                player_hub.set_session(own.session().cloned()).await;
                                _liked_sync =
                                    spawn_own_liked_sync(log_to_db, own.session(), &db_path, &live);
                                _history_import =
                                    spawn_own_history_import(log_to_db, own.session(), &db_path, &live);
                                _crossfade_watch = own.session().map(watch_crossfade);
                                _smart_shuffle_watch = own.session().map(watch_smart_shuffle);
                                (own_updates_rx, _own_player) =
                                    attach_own_observer(&own, &player_hub, &listen_along);
                            }
                            OwnSessionStatus::Unavailable if had_session => {
                                // Drop the dead session's controls and stale player state until
                                // a reconnect succeeds.
                                _smart_shuffle_watch = None;
                                player_hub.set_session(None).await;
                                _liked_sync = None;
                                _history_import = None;
                                _crossfade_watch = None;
                            }
                            OwnSessionStatus::Unavailable => {}
                        }
                    }
                    updated = wait_own_update(&mut own_updates_rx) => {
                        if !updated {
                            own_updates_rx = None;
                        } else if let Some(own_activity) = prepare_own_activity(
                            own.observer(),
                            own.session(),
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
                                let outcomes = log_activities_with_state(
                                    &db_path,
                                    vec![own_activity],
                                    &mut play_tracker,
                                    now_ms,
                                    grace_ms,
                                    false,
                                )
                                .await;
                                live.notifications()
                                    .handle_activity(account_uri.as_deref(), &outcomes, now_ms);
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
                            _smart_shuffle_watch = None;
                            player_hub.set_session(None).await;
                            own.shutdown().await;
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
                                    own.observer(),
                                    own.session(),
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
                                    let outcomes = log_activities_with_state(
                                        &db_path,
                                        friends,
                                        &mut play_tracker,
                                        now_ms,
                                        grace_ms,
                                        true,
                                    )
                                    .await;
                                    live.notifications()
                                        .handle_activity(account_uri.as_deref(), &outcomes, now_ms);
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

                                // Periodic profile sync (every 30 min) when logging to SQLite. It
                                // takes a while, and what plays must not wait for it.
                                if log_to_db
                                    && profile_sync.is_none()
                                    && !known_friend_uris.is_empty()
                                    && last_profile_sync
                                        .is_none_or(|t| t.elapsed() >= PROFILE_SYNC_INTERVAL)
                                    && let Some(session) = own.session().filter(|s| !s.is_invalid())
                                {
                                    last_profile_sync = Some(Instant::now());
                                    profile_sync = Some(AbortOnDrop(tokio::spawn(sync_profiles(
                                        session.clone(),
                                        known_friend_uris.iter().cloned().collect(),
                                        account_uri.clone(),
                                        db_path.clone(),
                                        Arc::clone(&live),
                                    ))));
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
                                    let outcomes = log_activities_with_state(
                                        &db_path,
                                        vec![activity],
                                        &mut play_tracker,
                                        now_ms,
                                        grace_ms,
                                        false,
                                    )
                                    .await;
                                    live.notifications()
                                        .handle_activity(account_uri.as_deref(), &outcomes, now_ms);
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
                                    _smart_shuffle_watch = None;
                                    player_hub.set_session(None).await;
                                    close_open_sessions(&db_path, &mut play_tracker, grace_ms).await;
                                    play_tracker.clear();
                                    own.shutdown().await;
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

#[cfg(test)]
mod tests {
    use super::*;

    use crate::spotify::{FriendTrack, FriendUser};
    use crate::web::tests::make_temp_db_path;

    #[test]
    fn volume_and_position_do_not_cancel_a_track_lookup() {
        let first = PlayerSnapshot {
            active_device_id: Some("speaker".into()),
            track: Some(crate::spotify::PlayerTrack {
                uri: "spotify:track:song".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let mut next = first.clone();
        next.position_ms += 1_000;
        next.is_paused = true;
        next.updated_at_ms += 1_000;
        assert!(same_metadata(&first, &next));
        next.track.as_mut().unwrap().uri = "spotify:track:next".into();
        assert!(!same_metadata(&first, &next));
        next.track = first.track.clone();
        next.active_device_id = Some("phone".into());
        assert!(!same_metadata(&first, &next));
    }

    #[test]
    fn a_new_position_keeps_the_names_that_are_known() {
        let row = |name: &str| crate::spotify::PlayerQueueItem {
            uri: "spotify:track:next".into(),
            name: name.into(),
            ..Default::default()
        };
        let mut raw = PlayerSnapshot {
            track: Some(crate::spotify::PlayerTrack {
                uri: "spotify:track:song".into(),
                name: "spotify:track:song".into(),
                ..Default::default()
            }),
            queue_next: vec![row("spotify:track:next")],
            ..Default::default()
        };
        assert_eq!(unnamed_track(&raw).as_deref(), Some("spotify:track:song"));
        let mut known = raw.clone();
        known.track.as_mut().unwrap().name = "Bags".into();
        known.queue_next = vec![row("Sofia")];
        raw.position_ms = 5_000;
        carry_names(&known, &mut raw);
        assert_eq!(unnamed_track(&raw), None);
        raw.queue_next.push(row("spotify:track:next"));
        assert_eq!(unnamed_track(&raw).as_deref(), Some("spotify:track:next"));
        assert_eq!(raw.queue_next[0].name, "Sofia");
        assert_eq!(raw.position_ms, 5_000);
    }

    #[test]
    fn log_poll_activities_returns_tracker_outcomes() {
        let db_path = make_temp_db_path("log-poll-outcomes");
        let mut tracker = PlayTracker::new(Vec::new(), MAX_INFERRED_REPEATS, 25_000);
        let now_ms = Utc::now().timestamp_millis();
        let activity = FriendActivity {
            timestamp: now_ms - 5_000,
            playing: true,
            user: FriendUser {
                uri: "spotify:user:alice".to_string(),
                name: "Alice".to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: "spotify:track:t1".to_string(),
                name: "Song".to_string(),
                duration_ms: Some(200_000),
                item_type: "track".to_string(),
                ..Default::default()
            },
        };

        let outcomes =
            log_poll_activities_to_db(&db_path, vec![activity], &mut tracker, now_ms, false)
                .expect("log activities");
        assert_eq!(outcomes.len(), 1);
        assert_eq!(outcomes[0].user_uri.as_deref(), Some("spotify:user:alice"));
        assert_eq!(outcomes[0].inserted_live.len(), 1);

        let _ = std::fs::remove_file(&db_path);
    }
}
