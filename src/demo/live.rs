//! Simulated "On Air" layer: keeps several made-up friends listening in real time,
//! publishes snapshots through the real `LiveHub`, feeds `ListenAlongManager`, and logs
//! the plays into the demo archive with the real `PlayTracker` (so History grows live).

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use tokio::sync::{Mutex, Notify, watch};

use crate::db::Database;
use crate::listen_along::{ListenAlongManager, ListenAlongStatus, LiveTargetObservation};
use crate::spotify::FriendActivity;
use crate::tracker::PlayTracker;
use crate::web::{
    AccountProfile, LiveFriendItem, LiveHub, LiveSnapshot, live_friend_to_observation,
    sort_live_friends,
};

use super::dataset::{Catalog, HISTORY_DAYS, OWNER};
use super::player::DemoPlayer;
use super::rng::Rng;
use super::seed::{LastPlay, PlayContext};

const TICK: Duration = Duration::from_millis(1000);
const HEARTBEAT_MS: i64 = 30_000;
const MIN_ON_AIR: usize = 4;
const MAX_ON_AIR: usize = 6;
const TRACKER_GRACE_MS: i64 = 25_000;

/// Friends on air when the demo starts, and how many seconds are left on their current
/// track — staggered so something changes within the first seconds of a screen recording.
const INITIAL_ON_AIR: &[(usize, i64)] = &[(4, 9), (2, 22), (1, 48), (6, 115), (7, 170)];

#[derive(Debug, Clone, Copy, PartialEq)]
enum Presence {
    Playing,
    Paused { resume_at_ms: i64, position_ms: i64 },
    Offline,
}

struct FriendLive {
    person: usize,
    presence: Presence,
    track: usize,
    context: PlayContext,
    started_ms: i64,
    planned_ms: i64,
    queue: VecDeque<usize>,
    next_event_ms: i64,
    session_end_ms: i64,
}

struct SimState {
    friends: Vec<FriendLive>,
    rng: Rng,
    last_fingerprint: String,
    last_publish_ms: i64,
}

pub struct LiveSim {
    cat: Arc<Catalog>,
    live: Arc<LiveHub>,
    player: Arc<DemoPlayer>,
    listen_along: Arc<ListenAlongManager>,
    db_path: PathBuf,
    account: AccountProfile,
    pace: f64,
    state: Mutex<SimState>,
    tracker: Arc<std::sync::Mutex<PlayTracker>>,
    wake: Arc<Notify>,
}

impl LiveSim {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        cat: Arc<Catalog>,
        live: Arc<LiveHub>,
        player: Arc<DemoPlayer>,
        listen_along: Arc<ListenAlongManager>,
        db_path: PathBuf,
        last_plays: &[Option<LastPlay>],
        pace: f64,
        wake: Arc<Notify>,
        now_ms: i64,
    ) -> Arc<Self> {
        let pace = if pace.is_finite() {
            pace.clamp(0.1, 20.0)
        } else {
            1.0
        };
        let mut rng = Rng::derive(cat.seed, "live");
        let owner = cat.owner();
        let account = AccountProfile {
            user_uri: owner.uri.clone(),
            username: owner.id.clone(),
            display_name: owner.name.clone(),
            image_url: Some(cat.avatar_url(OWNER)),
        };

        let mut friends = Vec::new();
        for (person, last_play) in last_plays.iter().enumerate().take(cat.people.len()) {
            if person == OWNER {
                continue;
            }
            let initial = INITIAL_ON_AIR
                .iter()
                .find(|(p, _)| *p == person)
                .map(|(_, r)| *r);
            let mut f = match last_play {
                Some(last) => FriendLive {
                    person,
                    presence: Presence::Offline,
                    track: last.track,
                    context: last.context.clone(),
                    started_ms: last.played_at_ms,
                    planned_ms: cat.tracks[last.track].duration_ms,
                    queue: VecDeque::new(),
                    next_event_ms: now_ms + rng.range(20_000, 90_000),
                    session_end_ms: 0,
                },
                None => {
                    let track = cat.people[person].liked.first().copied().unwrap_or(0);
                    FriendLive {
                        person,
                        presence: Presence::Offline,
                        track,
                        context: PlayContext::Liked(person),
                        started_ms: now_ms - 3_600_000,
                        planned_ms: cat.tracks[track].duration_ms,
                        queue: VecDeque::new(),
                        next_event_ms: now_ms + rng.range(20_000, 90_000),
                        session_end_ms: 0,
                    }
                }
            };
            if let Some(remaining_s) = initial {
                Self::start_session(&cat, &mut f, now_ms, pace, &mut rng);
                let dur = cat.tracks[f.track].duration_ms;
                f.planned_ms = dur;
                f.started_ms = now_ms - (dur - remaining_s * 1000).max(0);
            }
            friends.push(f);
        }

        Arc::new(Self {
            cat,
            live,
            player,
            listen_along,
            db_path,
            account,
            pace,
            state: Mutex::new(SimState {
                friends,
                rng,
                last_fingerprint: String::new(),
                last_publish_ms: 0,
            }),
            tracker: Arc::new(std::sync::Mutex::new(PlayTracker::new(
                Vec::new(),
                0,
                TRACKER_GRACE_MS,
            ))),
            wake,
        })
    }

    pub fn account(&self) -> &AccountProfile {
        &self.account
    }

    fn event_gap(rng: &mut Rng, mean_ms: f64, pace: f64) -> i64 {
        let u = rng.f64().max(1e-6);
        ((-u.ln() * mean_ms / pace) as i64).clamp(4_000, 15 * 60_000)
    }

    fn plan_listen(cat: &Catalog, person: usize, track: usize, pace: f64, rng: &mut Rng) -> i64 {
        let dur = cat.tracks[track].duration_ms;
        let skip_p = (cat.people[person].def().skip_rate * pace).min(0.6);
        if rng.chance(skip_p) {
            (dur as f64 * rng.range_f64(0.18, 0.45)) as i64
        } else {
            dur
        }
    }

    fn start_session(cat: &Catalog, f: &mut FriendLive, now_ms: i64, pace: f64, rng: &mut Rng) {
        let day = HISTORY_DAYS - 1;
        let mut ctx = cat.pick_context(f.person, day, rng);
        let mut queue: VecDeque<usize> = cat.pick_sequence(f.person, &ctx, 24, day, rng).into();
        if queue.len() < 3 {
            ctx = PlayContext::Liked(f.person);
            queue = cat.pick_sequence(f.person, &ctx, 24, day, rng).into();
        }
        if let Some(track) = queue.pop_front() {
            f.track = track;
            f.context = ctx;
        }
        f.queue = queue;
        f.presence = Presence::Playing;
        f.started_ms = now_ms;
        f.planned_ms = Self::plan_listen(cat, f.person, f.track, pace, rng);
        f.next_event_ms = now_ms + Self::event_gap(rng, 100_000.0, pace);
        f.session_end_ms = now_ms + ((rng.range(14, 45) * 60_000) as f64 / pace) as i64;
    }

    fn next_track(cat: &Catalog, f: &mut FriendLive, start_ms: i64, pace: f64, rng: &mut Rng) {
        if f.queue.is_empty() {
            let day = HISTORY_DAYS - 1;
            if rng.chance(0.4) {
                f.context = cat.pick_context(f.person, day, rng);
            }
            f.queue = cat.pick_sequence(f.person, &f.context, 24, day, rng).into();
            if f.queue.is_empty() {
                f.context = PlayContext::Liked(f.person);
                f.queue = cat.pick_sequence(f.person, &f.context, 24, day, rng).into();
            }
        }
        if let Some(track) = f.queue.pop_front() {
            f.track = track;
        }
        f.started_ms = start_ms;
        f.planned_ms = Self::plan_listen(cat, f.person, f.track, pace, rng);
    }

    /// Advances every simulated friend to `now_ms`. Returns true when anything changed.
    fn advance_friends(&self, st: &mut SimState, now_ms: i64, followed: Option<usize>) -> bool {
        let cat = &self.cat;
        let pace = self.pace;
        let mut changed = false;
        let mut on_air = st
            .friends
            .iter()
            .filter(|f| f.presence != Presence::Offline)
            .count();
        let SimState { friends, rng, .. } = st;
        for f in friends.iter_mut() {
            let is_followed = followed == Some(f.person);
            match f.presence {
                Presence::Playing => {
                    let end = f.started_ms + f.planned_ms;
                    if now_ms >= end {
                        if now_ms >= f.session_end_ms && !is_followed && on_air > MIN_ON_AIR {
                            f.presence = Presence::Offline;
                            f.next_event_ms = now_ms + Self::event_gap(rng, 70_000.0, pace);
                            on_air -= 1;
                        } else {
                            let start = if now_ms - end > 30_000 {
                                now_ms
                            } else {
                                end + rng.range(200, 1200)
                            };
                            Self::next_track(cat, f, start, pace, rng);
                        }
                        changed = true;
                    } else if now_ms >= f.next_event_ms {
                        f.next_event_ms = now_ms + Self::event_gap(rng, 100_000.0, pace);
                        let position = now_ms - f.started_ms;
                        let remaining = end - now_ms;
                        let pause_p = if is_followed { 0.12 } else { 0.3 };
                        if position > 10_000 && remaining > 25_000 && rng.chance(pause_p) {
                            let resume_in =
                                rng.range(10_000, if is_followed { 20_000 } else { 50_000 });
                            f.presence = Presence::Paused {
                                resume_at_ms: now_ms + resume_in,
                                position_ms: position,
                            };
                            changed = true;
                        }
                    }
                }
                Presence::Paused {
                    resume_at_ms,
                    position_ms,
                } => {
                    if now_ms >= resume_at_ms {
                        f.started_ms = now_ms - position_ms;
                        f.presence = Presence::Playing;
                        changed = true;
                    }
                }
                Presence::Offline => {
                    let wants_on = on_air < MIN_ON_AIR
                        || (on_air < MAX_ON_AIR && now_ms >= f.next_event_ms && rng.chance(0.4));
                    if wants_on {
                        Self::start_session(cat, f, now_ms, pace, rng);
                        on_air += 1;
                        changed = true;
                    } else if now_ms >= f.next_event_ms {
                        f.next_event_ms = now_ms + Self::event_gap(rng, 70_000.0, pace);
                    }
                }
            }
        }
        changed
    }

    fn friend_activity(&self, f: &FriendLive) -> FriendActivity {
        let (playing, started) = match f.presence {
            Presence::Playing => (true, f.started_ms),
            Presence::Paused { .. } | Presence::Offline => (false, f.started_ms),
        };
        self.cat
            .activity(f.person, f.track, Some(&f.context), started, playing)
    }

    /// Runs one simulation step: friends, the owner's player, then publish/log if needed.
    pub async fn step(&self, now_ms: i64) {
        let la_state = self.listen_along.state().await;
        let followed = la_state
            .target
            .as_ref()
            .filter(|_| la_state.active)
            .and_then(|t| {
                self.cat
                    .people
                    .iter()
                    .position(|p| p.uri.eq_ignore_ascii_case(&t.user_uri))
            });
        let hold = la_state.active
            && matches!(
                la_state.status,
                ListenAlongStatus::Synced
                    | ListenAlongStatus::Syncing
                    | ListenAlongStatus::HostPaused
            );
        if self.player.tick(now_ms, hold).await {
            let obs = self.player.observation(now_ms).await;
            self.listen_along.on_player_update(obs, now_ms).await;
        }

        let (items, activities) = {
            let mut st = self.state.lock().await;
            self.advance_friends(&mut st, now_ms, followed);

            let mut activities: Vec<FriendActivity> =
                st.friends.iter().map(|f| self.friend_activity(f)).collect();
            if let Some((track, ctx, started, playing)) = self.player.owner_playback(now_ms).await {
                activities.push(
                    self.cat
                        .activity(OWNER, track, ctx.as_ref(), started, playing),
                );
            }
            let mut items: Vec<LiveFriendItem> = activities
                .iter()
                .map(|a| {
                    let mut item = LiveFriendItem::from(a);
                    item.is_self = a.user.uri.eq_ignore_ascii_case(&self.account.user_uri);
                    item
                })
                .collect();
            sort_live_friends(&mut items);

            let fingerprint: String = items
                .iter()
                .map(|i| {
                    format!(
                        "{}:{}:{}:{}|",
                        i.user_uri, i.track_uri, i.timestamp_ms, i.playing
                    )
                })
                .collect();
            let due = now_ms - st.last_publish_ms >= HEARTBEAT_MS;
            if fingerprint == st.last_fingerprint && !due {
                return;
            }
            let content_changed = fingerprint != st.last_fingerprint;
            st.last_fingerprint = fingerprint;
            st.last_publish_ms = now_ms;
            (items, content_changed.then_some(activities))
        };

        let observations: Vec<LiveTargetObservation> =
            items.iter().map(live_friend_to_observation).collect();
        self.live
            .publish(LiveSnapshot {
                connected: true,
                status: "live".to_string(),
                transport: Some("dealer_push".to_string()),
                message: None,
                account: Some(self.account.username.clone()),
                account_uri: Some(self.account.user_uri.clone()),
                account_profile: Some(self.account.clone()),
                updated_at_ms: Some(now_ms),
                poll_interval_secs: 15,
                friends: items,
            })
            .await;
        self.listen_along
            .on_live_update(&observations, now_ms)
            .await;

        if let Some(activities) = activities {
            self.log_to_db(activities, now_ms).await;
        }
    }

    async fn log_to_db(&self, activities: Vec<FriendActivity>, now_ms: i64) {
        let tracker = Arc::clone(&self.tracker);
        let db_path = self.db_path.clone();
        let res = tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            let db = Database::open(&db_path)?;
            let mut tracker = tracker
                .lock()
                .map_err(|_| anyhow::anyhow!("demo tracker lock poisoned"))?;
            let _ = tracker.handle_full_snapshot(&db, activities, now_ms);
            let _ = tracker.check_maintenance(&db, now_ms);
            Ok(())
        })
        .await;
        if let Ok(Err(err)) = res {
            eprintln!("[demo] failed to log simulated plays: {err:#}");
        }
    }

    /// Spawns the background loop; it stops when `shutdown` flips to true.
    pub fn spawn(
        self: &Arc<Self>,
        mut shutdown: watch::Receiver<bool>,
    ) -> tokio::task::JoinHandle<()> {
        let sim = Arc::clone(self);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(TICK);
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _ = interval.tick() => {}
                    _ = sim.wake.notified() => {}
                    changed = shutdown.changed() => {
                        if changed.is_err() || *shutdown.borrow() {
                            break;
                        }
                    }
                }
                sim.step(Utc::now().timestamp_millis()).await;
            }
            let db_path = sim.db_path.clone();
            let tracker = Arc::clone(&sim.tracker);
            let _ = tokio::task::spawn_blocking(move || {
                if let (Ok(db), Ok(mut tracker)) = (Database::open(&db_path), tracker.lock()) {
                    tracker.close_all_sessions(&db, Utc::now().timestamp_millis());
                }
            })
            .await;
        })
    }

    #[cfg(test)]
    pub(crate) async fn force_track_change(&self, person: usize, now_ms: i64) {
        let mut st = self.state.lock().await;
        let SimState { friends, rng, .. } = &mut *st;
        if let Some(f) = friends.iter_mut().find(|f| f.person == person) {
            f.presence = Presence::Playing;
            Self::next_track(&self.cat, f, now_ms, 1.0, rng);
            f.planned_ms = self.cat.tracks[f.track].duration_ms;
        }
    }

    #[cfg(test)]
    pub(crate) async fn on_air(&self) -> Vec<usize> {
        let st = self.state.lock().await;
        st.friends
            .iter()
            .filter(|f| f.presence != Presence::Offline)
            .map(|f| f.person)
            .collect()
    }
}
