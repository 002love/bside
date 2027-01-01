//! Native Spotify Jam (`social-connect/v2`) state management, event handling, and
//! mapping into bside's unified [`JamState`] / [`JamLook`] representations.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::follow::Sync;
use super::{
    JamConnection, JamEnd, JamFace, JamLook, JamPersonView, JamProtocol, JamRole, JamSong,
    JamState, JamTrack, LookStatus,
};
use crate::party::{PartyError, PartyErrorCode};
use crate::spotify::social_connect::{
    SocialConnectMember, SocialConnectReason, SocialConnectSession, SocialConnectUpdate,
    is_inactive_background_session,
};
use crate::spotify::{PlayerSnapshot, QueuedSong, ServiceError, TrackSource};

/// An active native Spotify Jam tracked by bside.
#[derive(Debug, Clone)]
pub struct ActiveSpotifyJam {
    pub session: SocialConnectSession,
    /// `true` when bside explicitly started or joined this session, vs auto-detected externally.
    pub started_by_bside: bool,
    /// Local Connect device ID we started or joined with, if known.
    pub local_device_id: Option<String>,
    /// When we paused only for ourselves here. Spotify may not say so, or only later.
    pub paused_here: Option<Instant>,
}

/// Outcome of applying a live Dealer update or fetched session snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionUpdateEffect {
    /// Nothing changed.
    Unchanged,
    /// Active Spotify Jam state was adopted or updated (clear any previous `ended` flag).
    Updated,
    /// Active Spotify Jam ended; caller should record the given [`JamEnd`] reason.
    Ended(JamEnd),
}

impl ActiveSpotifyJam {
    pub fn shared_speaker(&self) -> bool {
        !self.session.is_session_owner && self.session.is_listening == Some(false)
    }

    /// Whether we follow somebody else's Jam on a device of our own.
    pub fn is_own_listener(&self) -> bool {
        !self.session.is_session_owner && !self.shared_speaker()
    }

    /// Whether we stopped only our own player, so that play means coming back.
    pub fn is_on_a_break(&self, player: &PlayerSnapshot) -> bool {
        self.is_own_listener()
            && player.active_device_id.is_some()
            && (player.is_paused || !player.is_playing)
            && self.session.is_jam_paused != Some(true)
            && (self.paused_here.is_some() || self.session.is_paused == Some(true))
    }

    /// The Jam as bside shows it.
    pub fn state(&self, player: &PlayerSnapshot, preferred_protocol: JamProtocol) -> JamState {
        let mut state = map_session_to_jam_state(&self.session, player, preferred_protocol);
        if self.is_on_a_break(player) {
            state.on_a_break = true;
            state.sync = Sync::SteppedOut;
            for you in state.people.iter_mut().filter(|person| person.is_you) {
                you.sync = Some(Sync::SteppedOut);
            }
        }
        state
    }

    pub fn can_control(&self) -> bool {
        self.session.is_session_owner
            || !self
                .session
                .queue_only_mode
                .unwrap_or(!self.session.is_controlling)
    }

    fn host_device(&self) -> Option<&str> {
        self.session
            .host_active_device_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .or_else(|| {
                self.session
                    .host_device_info
                    .as_ref()?
                    .device_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
            })
    }

    /// A guest's cluster can still describe their own output while joining. Only
    /// expose playback if it belongs to this Jam. Never transfer to an idle player.
    pub fn speaker_view(&self, mut snap: PlayerSnapshot) -> PlayerSnapshot {
        if !self.shared_speaker() {
            return snap;
        }
        let social = format!("social-connect-{}", self.session.session_id);
        let host = self.host_device();
        let active = snap.active_device_id.as_deref();
        let target = active.filter(|id| {
            *id == social
                || Some(*id) == host
                || (host.is_none()
                    && !id.starts_with("social-connect-")
                    && snap
                        .devices
                        .iter()
                        .any(|d| d.is_social_connect && d.id == *id))
        });
        let speaker = target.map(str::to_owned);
        if target.is_none() {
            snap = PlayerSnapshot {
                connected: snap.connected,
                updated_at_ms: snap.updated_at_ms,
                devices: snap.devices,
                ..Default::default()
            };
        }
        snap.devices.retain(|d| Some(&d.id) == speaker.as_ref());
        for device in &mut snap.devices {
            device.is_active = true;
            device.supports_volume &=
                !device.is_offline && self.session.volume_control_enabled == Some(true);
        }
        snap.active_device_id = speaker;
        snap.restrictions.can_transfer = false;
        snap
    }
}

/// What a Jam put into the queue of our own player. It stays there when the Jam is over, and
/// would play before everything else from then on. Spotify's own apps clear it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct JamSongs {
    /// All that was to come, as a player can put the rest of a list into the queue at the end.
    uris: HashSet<String>,
    context: Option<String>,
}

impl JamSongs {
    fn of(player: &PlayerSnapshot) -> Self {
        let next = player.next.iter().map(|song| &song.uri);
        let shown = player.queue_next.iter().map(|item| &item.uri);
        Self {
            uris: next.chain(shown).cloned().collect(),
            context: player.context.as_ref().map(|context| context.uri.clone()),
        }
    }

    fn still_in(&self, player: &PlayerSnapshot) -> LeftOver {
        let mut songs = player.queued_songs();
        songs.retain(|(_, uri)| self.uris.contains(uri));
        let mut next = player.next.iter();
        let is_ours = |uri: &str| !self.uris.contains(uri);
        if songs.is_empty() {
            LeftOver::Nothing
        } else if player.queued().any(|item| is_ours(&item.uri))
            || next.any(|song| song.source == TrackSource::Queue && is_ours(&song.uri))
        {
            LeftOver::Songs(songs)
        } else {
            LeftOver::Everything
        }
    }
}

/// What is in the queue of our player that belongs to a Jam which is over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LeftOver {
    Nothing,
    Everything,
    /// The others were put there by somebody who wants to hear them.
    Songs(Vec<QueuedSong>),
}

struct Pending {
    songs: JamSongs,
    since: Instant,
    /// Spotify may still be busy with the end of the Jam, or may have refused the last time.
    not_before: Instant,
    tries: u8,
}

impl Pending {
    fn new(songs: JamSongs) -> Self {
        let now = Instant::now();
        Self {
            songs,
            since: now,
            not_before: now + SETTLES_IN,
            tries: 0,
        }
    }
}

/// How long Spotify has to put our player in order by itself.
const SETTLES_IN: Duration = Duration::from_secs(2);
const TRY_AGAIN_IN: Duration = Duration::from_secs(10);
const MOST_TRIES: u8 = 5;
/// Later than this, a song with the same place in the queue is another one.
const LEFT_OVER_FOR: Duration = Duration::from_secs(12 * 60 * 60);
/// What the player says can be older than our pause.
const PAUSES_IN: Duration = Duration::from_secs(3);

#[derive(Default)]
struct State {
    active: Option<ActiveSpotifyJam>,
    songs: JamSongs,
    left_over: Option<Pending>,
    // A buffered membership update must not re-open the Jam we just left.
    departed: Option<String>,
    // A previous speaker can still be active in Connect after leaving. It may also be
    // one the guest uses without a Jam, so they get it back after a while.
    former_hosts: HashMap<String, Instant>,
    revision: u64,
}

const FORMER_HOST_FOR: Duration = Duration::from_secs(60);

impl State {
    fn leave_behind(&mut self, host: Option<&str>) {
        self.former_hosts
            .extend(host.map(|id| (id.to_owned(), Instant::now())));
    }

    fn is_former_host(&self, id: &str) -> bool {
        self.former_hosts.contains_key(id)
    }

    fn take(&mut self) -> Option<ActiveSpotifyJam> {
        self.revision += 1;
        let old = self.active.take()?;
        let songs = std::mem::take(&mut self.songs);
        if old.shared_speaker() {
            self.leave_behind(old.host_device());
        } else if old.is_own_listener() && songs != JamSongs::default() {
            self.left_over = Some(Pending::new(songs));
        }
        self.departed = Some(old.session.session_id.clone());
        Some(old)
    }

    fn adopt(&mut self, mut session: SocialConnectSession, fetched: bool) -> SessionUpdateEffect {
        session.normalize();
        let id = &session.session_id;
        let previous = self.active.as_ref().filter(|a| a.session.session_id == *id);
        let started_by_bside = previous.is_some_and(|a| a.started_by_bside);
        if let Some(old) = previous {
            if older(session.timestamp, old.session.timestamp) {
                return SessionUpdateEffect::Unchanged;
            }
            session.queue_only_mode = session.queue_only_mode.or(old.session.queue_only_mode);
            session.volume_control_enabled = session
                .volume_control_enabled
                .or(old.session.volume_control_enabled);
            session.timestamp = session.timestamp.or(old.session.timestamp);
            session.is_listening = session.is_listening.or(old.session.is_listening);
            session.is_paused = session.is_paused.or(old.session.is_paused);
            session.is_jam_paused = session.is_jam_paused.or(old.session.is_jam_paused);
            if !session.session_members.iter().any(|m| m.is_current_user)
                && let Some(me) = old
                    .session
                    .session_members
                    .iter()
                    .find(|m| m.is_current_user && !m.id.is_empty())
                && let Some(member) = session.session_members.iter_mut().find(|m| m.id == me.id)
            {
                member.is_current_user = true;
            }
            if !fetched {
                session.host_device_info = session
                    .host_device_info
                    .or_else(|| old.session.host_device_info.clone());
                session.host_active_device_id = session
                    .host_active_device_id
                    .or_else(|| old.session.host_active_device_id.clone());
                if session.join_token().is_none() {
                    session.join_session_token = old.session.join_token();
                }
            }
        }
        if is_inactive_background_session(&session, started_by_bside) {
            if previous.is_some() && (session.is_active == Some(false) || !started_by_bside) {
                self.take();
                return SessionUpdateEffect::Ended(JamEnd::Over);
            }
            return SessionUpdateEffect::Unchanged;
        }
        let local_device_id = previous.and_then(|a| a.local_device_id.clone());
        let paused_here = previous.and_then(|a| a.paused_here);
        if let Some(old) = previous {
            // The host can move playback while the old cluster is still visible.
            if old.shared_speaker() {
                let host = old.host_device().map(str::to_owned);
                self.leave_behind(host.as_deref());
            }
        } else {
            self.take();
            // The new Jam brings a queue of its own.
            self.left_over = None;
        }
        self.active = Some(ActiveSpotifyJam {
            session,
            started_by_bside,
            local_device_id,
            paused_here,
        });
        self.revision += 1;
        SessionUpdateEffect::Updated
    }
}

fn older(incoming: Option<i64>, current: Option<i64>) -> bool {
    matches!((incoming, current), (Some(a), Some(b)) if a > 0 && a < b)
}

/// Keep membership and its revision under the same lock. Never held across I/O.
#[derive(Default)]
pub struct SpotifyJam {
    state: StdMutex<State>,
}

impl SpotifyJam {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|broken| broken.into_inner())
    }

    pub fn active(&self) -> Option<ActiveSpotifyJam> {
        self.lock().active.clone()
    }

    /// Takes in what Connect says about our player.
    pub(crate) fn observe(&self, snap: &PlayerSnapshot) {
        {
            let mut state = self.lock();
            let has_player = snap.active_device_id.is_some() && snap.track.is_some();
            if let Some(jam) = state.active.as_mut().filter(|jam| jam.is_own_listener())
                && has_player
            {
                let plays = snap.is_playing && !snap.is_paused;
                if plays && jam.paused_here.is_some_and(|at| at.elapsed() >= PAUSES_IN) {
                    jam.paused_here = None;
                }
                state.songs = JamSongs::of(snap);
            }
        }
        self.observe_devices(snap);
    }

    /// The session our own player follows, if `device_id` is that player. What is meant for
    /// everyone goes there. The player itself would only leave the others behind.
    pub(crate) fn room_of(&self, device_id: &str, player: &PlayerSnapshot) -> Option<String> {
        let state = self.lock();
        let jam = state.active.as_ref().filter(|jam| jam.is_own_listener())?;
        (player.active_device_id.as_deref() == Some(device_id))
            .then(|| jam.session.session_id.clone())
    }

    /// We paused only for ourselves, or go on again.
    pub(crate) fn set_paused_here(&self, is_paused: bool) {
        let mut state = self.lock();
        if let Some(jam) = state.active.as_mut().filter(|jam| jam.is_own_listener()) {
            jam.paused_here = is_paused.then(Instant::now);
            if !is_paused {
                jam.session.is_paused = None;
            }
            state.revision += 1;
        }
    }

    /// The songs of the guests stay in our queue after a bside Jam of ours too.
    pub(crate) fn leave_songs(&self, uris: Vec<String>, player: &PlayerSnapshot) {
        let context = player.context.as_ref().map(|context| context.uri.clone());
        let uris = uris.into_iter().collect();
        self.lock().left_over = Some(Pending::new(JamSongs { uris, context }));
    }

    /// What to take out of our queue after a Jam, once it is time to.
    pub(crate) fn left_over_in(&self, player: &PlayerSnapshot) -> LeftOver {
        let mut state = self.lock();
        let is_in_another = state.active.is_some();
        let Some(left) = &state.left_over else {
            return LeftOver::Nothing;
        };
        if is_in_another || left.since.elapsed() >= LEFT_OVER_FOR || left.tries >= MOST_TRIES {
            state.left_over = None;
            return LeftOver::Nothing;
        }
        let has_player = player.active_device_id.is_some() && player.track.is_some();
        if !has_player || Instant::now() < left.not_before {
            return LeftOver::Nothing;
        }
        let songs = left.songs.still_in(player);
        let context = player.context.as_ref().map(|context| &context.uri);
        // Something else plays already, and they did not come along.
        if songs == LeftOver::Nothing && context != left.songs.context.as_ref() {
            state.left_over = None;
        }
        songs
    }

    /// Whether the songs from [`Self::left_over_in`] could be taken out.
    pub(crate) fn took_out_left_over(&self, worked: bool) {
        let mut state = self.lock();
        match state.left_over.as_mut() {
            Some(left) if !worked => {
                left.tries += 1;
                left.not_before = Instant::now() + TRY_AGAIN_IN;
            }
            _ => state.left_over = None,
        }
    }

    /// When to look at the queue again without any news.
    pub(crate) fn left_over_due_in(&self) -> Option<Duration> {
        let state = self.lock();
        let wait = state.left_over.as_ref()?.not_before;
        Some(wait.saturating_duration_since(Instant::now())).filter(|wait| !wait.is_zero())
    }

    /// Once the old speaker has disappeared from Connect it may become
    /// available again as an ordinary device, including on another account.
    fn observe_devices(&self, snap: &PlayerSnapshot) {
        let mut state = self.lock();
        // Only forgotten with news from Connect. What is shown until then may still be the Jam.
        state
            .former_hosts
            .retain(|_, left| left.elapsed() < FORMER_HOST_FOR);
        if !snap.connected {
            state.former_hosts.clear();
        } else if !state
            .active
            .as_ref()
            .is_some_and(ActiveSpotifyJam::shared_speaker)
            && let Some(active) = &snap.active_device_id
            && !state.is_former_host(active)
            && !active.starts_with("social-connect-")
            && !snap
                .devices
                .iter()
                .any(|d| d.is_social_connect && d.id == *active)
        {
            state
                .former_hosts
                .retain(|host, _| snap.devices.iter().any(|d| d.id == *host));
        }
    }

    /// When to ask Connect again, as an idle account sends no news by itself.
    pub(crate) fn former_speaker_returns_in(&self) -> Option<Duration> {
        let state = self.lock();
        let left = state.former_hosts.values().min()?.elapsed();
        Some(FORMER_HOST_FOR.saturating_sub(left))
    }

    pub(crate) fn former_speaker(&self, id: &str) -> bool {
        let state = self.lock();
        !state
            .active
            .as_ref()
            .is_some_and(ActiveSpotifyJam::shared_speaker)
            && (state.is_former_host(id) || id.starts_with("social-connect-"))
    }

    pub(crate) fn player_view(&self, mut snap: PlayerSnapshot) -> PlayerSnapshot {
        let state = self.lock();
        if let Some(jam) = state.active.as_ref().filter(|jam| jam.shared_speaker()) {
            return jam.speaker_view(snap);
        }
        // Never reinterpret the last shared cluster as the guest's own player.
        let personal =
            |id: &str| !state.is_former_host(id) && !id.starts_with("social-connect-");
        if snap.active_device_id.as_deref().is_some_and(|id| {
            !personal(id)
                || snap
                    .devices
                    .iter()
                    .any(|d| d.id == id && d.is_social_connect)
        }) {
            snap = PlayerSnapshot {
                connected: snap.connected,
                updated_at_ms: snap.updated_at_ms,
                devices: snap.devices,
                ..Default::default()
            };
        }
        snap.devices
            .retain(|d| personal(&d.id) && !d.is_social_connect);
        snap
    }

    pub fn revision(&self) -> u64 {
        self.lock().revision
    }

    pub fn is_active(&self) -> bool {
        self.lock().active.is_some()
    }

    pub fn matches_token_or_id(&self, token_or_session_id: &str) -> bool {
        let target = token_or_session_id.trim();
        !target.is_empty()
            && self.lock().active.as_ref().is_some_and(|active| {
                active.session.session_id == target
                    || active.session.join_token().as_deref() == Some(target)
            })
    }

    pub fn set_active(
        &self,
        mut session: SocialConnectSession,
        started_by_bside: bool,
        local_device_id: Option<String>,
    ) {
        session.normalize();
        let mut state = self.lock();
        state.revision += 1;
        state.songs = JamSongs::default();
        state.left_over = None;
        state.active = Some(ActiveSpotifyJam {
            session,
            started_by_bside,
            local_device_id,
            paused_here: None,
        });
    }

    /// Spotify did not let us go, so we are still in the Jam that was just taken.
    pub fn put_back(&self, jam: ActiveSpotifyJam) {
        let mut state = self.lock();
        if state.active.is_none() && state.departed.as_ref() == Some(&jam.session.session_id) {
            state.departed = None;
            state.songs = state.left_over.take().map(|left| left.songs).unwrap_or_default();
            state.active = Some(jam);
            state.revision += 1;
        }
    }

    pub fn take(&self) -> Option<ActiveSpotifyJam> {
        self.lock().take()
    }

    /// For when the account is gone.
    pub fn clear(&self) -> bool {
        let mut state = self.lock();
        let was_in = state.take().is_some();
        state.left_over = None;
        was_in
    }

    pub fn set_queue_only_optimistic(&self, id: &str, queue_only: bool) {
        let mut state = self.lock();
        if let Some(active) = state.active.as_mut().filter(|a| a.session.session_id == id) {
            active.session.queue_only_mode = Some(queue_only);
            state.revision += 1;
        }
    }

    pub fn remove_member_optimistic(&self, id: &str, member_id: &str) -> bool {
        let mut state = self.lock();
        if let Some(active) = state.active.as_mut().filter(|a| a.session.session_id == id) {
            let members = &mut active.session.session_members;
            let before = members.len();
            members.retain(|m| m.id.trim() != member_id.trim());
            if before != members.len() {
                state.revision += 1;
                return true;
            }
        }
        false
    }

    pub fn apply_session_update(
        &self,
        update: SocialConnectUpdate,
        bside_active: bool,
    ) -> SessionUpdateEffect {
        if bside_active {
            return SessionUpdateEffect::Unchanged;
        }
        let mut state = self.lock();
        let current = state.active.as_ref().map(|a| &a.session);
        let id = update
            .session
            .as_ref()
            .map(|s| s.session_id.trim())
            .filter(|id| !id.is_empty());
        let timestamp = update
            .timestamp
            .or_else(|| update.session.as_ref()?.timestamp);
        if let Some(old) = current {
            if id.is_some_and(|id| id != old.session_id) {
                if older(timestamp, old.timestamp) {
                    return SessionUpdateEffect::Unchanged;
                }
                if !matches!(
                    update.reason,
                    SocialConnectReason::YouJoined | SocialConnectReason::NewSession
                ) {
                    return SessionUpdateEffect::Unchanged;
                }
            } else if older(timestamp, old.timestamp) {
                return SessionUpdateEffect::Unchanged;
            }
        }
        if update.reason.is_session_ended() {
            if state.take().is_none() {
                return SessionUpdateEffect::Unchanged;
            }
            return SessionUpdateEffect::Ended(match update.reason {
                SocialConnectReason::YouWereKicked
                | SocialConnectReason::YouWereRemovedUnsupportedContent => JamEnd::Removed,
                _ => JamEnd::Over,
            });
        }
        let Some(mut session) = update.session else {
            return SessionUpdateEffect::Unchanged;
        };
        if state.departed.as_ref() == Some(&session.session_id)
            && current.is_none_or(|old| old.session_id != session.session_id)
        {
            // Even YOU_JOINED may be a buffered acknowledgement. A fresh
            // REST snapshot or an explicit local join can reopen this Jam.
            return SessionUpdateEffect::Unchanged;
        }
        session.timestamp = timestamp;
        state.adopt(session, false)
    }

    pub fn apply_fetched_session(
        &self,
        fetched: Option<SocialConnectSession>,
        bside_active: bool,
        revision: u64,
    ) -> SessionUpdateEffect {
        let mut state = self.lock();
        if bside_active || revision != state.revision {
            return SessionUpdateEffect::Unchanged;
        }
        match fetched {
            Some(session) => state.adopt(session, true),
            None if state.take().is_some() => SessionUpdateEffect::Ended(JamEnd::Over),
            None => SessionUpdateEffect::Unchanged,
        }
    }
}

/// Human-friendly room title for a native Spotify Jam.
pub fn session_display_name(session: &SocialConnectSession) -> String {
    if let Some(host) = session.host_member() {
        let name = host.effective_display_name().trim();
        if !name.is_empty() {
            return format!("{name}'s Jam");
        }
    }
    "Spotify Jam".to_string()
}

/// Orders members with the session host first while preserving relative order for others.
fn ordered_members(session: &SocialConnectSession) -> Vec<&SocialConnectMember> {
    let mut hosts = Vec::new();
    let mut guests = Vec::new();
    for member in &session.session_members {
        if session.is_member_owner(member) {
            hosts.push(member);
        } else {
            guests.push(member);
        }
    }
    hosts.extend(guests);
    hosts
}

/// Maps a native Spotify Jam session + live [`PlayerSnapshot`] into bside's unified [`JamState`].
pub fn map_session_to_jam_state(
    session: &SocialConnectSession,
    player: &PlayerSnapshot,
    preferred_protocol: JamProtocol,
) -> JamState {
    let role = if session.is_session_owner {
        JamRole::Host
    } else {
        JamRole::Member
    };

    let everyone_controls = !session.queue_only_mode.unwrap_or(!session.is_controlling);
    let can_control = session.is_session_owner || everyone_controls;

    let members = ordered_members(session);
    let any_marked_you = members.iter().any(|m| m.is_current_user);

    let people: Vec<JamPersonView> = members
        .into_iter()
        .enumerate()
        .map(|(index, member)| {
            let is_host = session.is_member_owner(member);
            let is_you =
                member.is_current_user || (!any_marked_you && session.is_session_owner && is_host);
            let name = {
                let raw = member.effective_display_name().trim();
                if raw.is_empty() {
                    "Listener".to_string()
                } else {
                    raw.to_string()
                }
            };
            let guest_id =
                (!is_host && !member.id.trim().is_empty()).then(|| member.id.trim().to_string());
            JamPersonView {
                id: Some((index + 1) as u32),
                name,
                image_url: member.best_image_url().map(str::to_string),
                sync: member.is_listening.then_some(Sync::InSync),
                is_host,
                is_you,
                guest_id,
            }
        })
        .collect();

    let is_playing = player.is_playing && !player.is_paused;
    let sync = if player.active_device_id.is_none() {
        Sync::NoDevice
    } else if player.is_paused || (player.track.is_some() && !player.is_playing) {
        Sync::Paused
    } else {
        Sync::InSync
    };

    let track = player.track.as_ref().map(|track| JamTrack {
        uri: track.uri.clone(),
        name: track.name.clone(),
        artist_name: track.all_artists.clone(),
        artists: track.artists.clone(),
        album_name: track.album.as_ref().map(|a| a.name.clone()),
        album_uri: track
            .album
            .as_ref()
            .map(|a| a.uri.clone())
            .filter(|u| !u.is_empty()),
        cover_url: track.cover_url.clone(),
        duration_ms: Some(track.duration_ms).filter(|ms| *ms > 0),
    });

    let queue = player
        .queue_next
        .iter()
        .map(|item| JamSong {
            id: None,
            track: JamTrack {
                uri: item.uri.clone(),
                name: item.name.clone(),
                artist_name: item.artist_name.clone(),
                artists: item.artists.clone(),
                album_name: item.album_name.clone(),
                album_uri: item.album_uri.clone(),
                cover_url: item.cover_url.clone(),
                duration_ms: item.duration_ms,
            },
            is_queued: item.is_queued,
            added_by: None,
            is_mine: false,
            queue_id: item.queue_id.clone(),
            context_uid: item.context_uid.clone(),
            is_pick: item.is_pick,
        })
        .collect();

    JamState {
        role,
        protocol: Some(JamProtocol::Spotify),
        preferred_protocol,
        can_start_bside: false,
        can_start_spotify: true,
        can_start: true,
        connection: if !player.connected {
            JamConnection::Reconnecting
        } else if !session.is_session_owner
            && session.is_listening == Some(false)
            && player.active_device_id.is_none()
        {
            JamConnection::Connecting
        } else {
            JamConnection::Online
        },
        message: None,
        ended: None,
        link: session.share_url(),
        name: session_display_name(session),
        everyone_controls,
        can_control,
        shared_speaker: !session.is_session_owner && session.is_listening == Some(false),
        people,
        track,
        added_by: None,
        is_playing,
        position_ms: player.position_ms,
        position_timestamp_ms: player.position_timestamp_ms,
        context: player.context.clone(),
        shuffle: player.shuffle,
        smart_shuffle: player.smart_shuffle,
        can_smart_shuffle: player.restrictions.can_smart_shuffle,
        repeat_mode: player.repeat_mode,
        queue,
        sync,
        on_a_break: false,
        drift_ms: None,
    }
}

/// Maps `get_session_info` metadata into a [`JamLook`] preview for `JamDoor`.
pub fn map_session_to_jam_look(session: &SocialConnectSession) -> JamLook {
    let people = ordered_members(session)
        .into_iter()
        .map(|member| {
            let name = {
                let raw = member.effective_display_name().trim();
                if raw.is_empty() {
                    "Listener".to_string()
                } else {
                    raw.to_string()
                }
            };
            JamFace {
                name,
                image_url: member.best_image_url().map(str::to_string),
                is_host: session.is_member_owner(member),
            }
        })
        .collect();

    JamLook {
        status: LookStatus::Open,
        protocol: JamProtocol::Spotify,
        name: session_display_name(session),
        people,
        track: None,
        is_playing: false,
        position_ms: 0,
        position_timestamp_ms: 0,
    }
}

/// Translates a `social-connect` [`ServiceError`] into a [`PartyError`] for HTTP responses.
pub fn service_error_to_party_error(err: ServiceError) -> PartyError {
    match err {
        ServiceError::NotFound => PartyError::new(
            PartyErrorCode::RoomNotFound,
            "This Spotify Jam could not be found or has already ended.",
        ),
        ServiceError::NotAllowed => PartyError::new(
            PartyErrorCode::NotAllowed,
            "Spotify did not allow this Jam action.",
        ),
        ServiceError::Busy(pause) => {
            let secs = pause.as_secs().max(1);
            PartyError::rate_limited(
                format!("Spotify rate-limited Jam requests. Try again in {secs} seconds."),
                secs,
            )
        }
        ServiceError::Outdated => PartyError::new(
            PartyErrorCode::CommandFailed,
            "Spotify changed how Jam requests work. Check for a newer version of bside.",
        ),
        ServiceError::Refused(status) => PartyError::new(
            PartyErrorCode::CommandFailed,
            format!("Spotify refused the Jam request ({status})."),
        ),
        ServiceError::NoAnswer(reason) => PartyError::new(
            PartyErrorCode::Offline,
            format!("Spotify did not answer: {reason}"),
        ),
        ServiceError::Unreadable(reason) => PartyError::new(PartyErrorCode::InvalidInput, reason),
    }
}

/// Builds a Connect player command payload suitable for `social_connect::send_session_command`.
pub fn build_session_command(name: &str, body: &Value, now_ms: i64) -> Option<Value> {
    use crate::spotify::{ShuffleMode, player};
    Some(match name {
        "pause" | "resume" => player::build_simple_command_json(name, now_ms),
        "next" => player::build_simple_command_json("skip_next", now_ms),
        "previous" => player::build_simple_command_json("skip_prev", now_ms),
        "seek" => {
            player::build_seek_command_json(body["position_ms"].as_u64()?.try_into().ok()?, now_ms)
        }
        "queue" => {
            let uri = body["track_uri"].as_str()?.trim();
            if !uri.starts_with("spotify:track:") && !uri.starts_with("spotify:episode:") {
                return None;
            }
            player::build_add_to_queue_command_json(uri, now_ms)
        }
        "shuffle" => player::build_shuffle_command_json(
            ShuffleMode::new(
                body["enabled"].as_bool()?,
                body["smart"].as_bool().unwrap_or(false),
            ),
            false,
            now_ms,
        ),
        "repeat" => player::build_repeat_command_json(
            serde_json::from_value(body["mode"].clone()).ok()?,
            now_ms,
        ),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::social_connect::SocialConnectSessionType;
    use crate::spotify::{
        NamedUri, NextSong, PlayerContext, PlayerQueueItem, PlayerTrack, RepeatMode,
    };

    fn sample_member(
        id: &str,
        name: &str,
        is_owner: bool,
        is_current_user: bool,
        is_listening: bool,
    ) -> SocialConnectMember {
        SocialConnectMember {
            playback_control: None,
            timestamp: Some(1_735_000_000_000),
            id: id.to_string(),
            username: name.to_lowercase(),
            display_name: name.to_string(),
            image_url: Some(format!("https://i.scdn.co/image/{id}")),
            large_image_url: None,
            is_current_user,
            is_listening,
            is_controlling: is_owner,
            is_owner,
        }
    }

    fn sample_session(is_owner: bool, queue_only_mode: bool) -> SocialConnectSession {
        let mut session = SocialConnectSession {
            timestamp: Some(1_735_000_000_000),
            session_id: "sess-abc".to_string(),
            join_session_token: Some("tok_xyz".to_string()),
            join_session_uri: Some("spotify:socialsession:tok_xyz".to_string()),
            join_session_url: Some("hm://social-connect/v2/sessions/join/tok_xyz".to_string()),
            session_owner_id: "u-host".to_string(),
            // Deliberately put guest first to verify host-first ordering.
            session_members: vec![
                sample_member("u-guest", "Bob", false, !is_owner, true),
                sample_member("u-host", "Alice", false, is_owner, true),
                sample_member("u-quiet", "Cara", false, false, false),
            ],
            is_session_owner: is_owner,
            is_active: Some(true),
            is_discoverable: true,
            is_listening: Some(true),
            is_controlling: !queue_only_mode,
            queue_only_mode: Some(queue_only_mode),
            initial_session_type: SocialConnectSessionType::Remote,
            host_active_device_id: Some("dev-1".to_string()),
            host_device_info: None,
            volume_control_enabled: Some(false),
            is_paused: None,
            is_jam_paused: None,
        };
        session.normalize();
        session
    }

    fn sample_player(playing: bool) -> PlayerSnapshot {
        PlayerSnapshot {
            connected: true,
            active_device_id: Some("dev-1".to_string()),
            is_playing: playing,
            is_paused: !playing,
            position_ms: 42_000,
            position_timestamp_ms: 1_735_000_050_000,
            duration_ms: 210_000,
            shuffle: true,
            smart_shuffle: false,
            repeat_mode: RepeatMode::Context,
            context: Some(PlayerContext {
                uri: "spotify:list:jam-list:sess-abc".to_string(),
                name: Some("Jam".to_string()),
                context_type: "playlist".to_string(),
                image_url: None,
            }),
            track: Some(PlayerTrack {
                uri: "spotify:track:111".to_string(),
                name: "Midnight City".to_string(),
                artists: vec![NamedUri {
                    name: "M83".to_string(),
                    uri: "spotify:artist:m83".to_string(),
                }],
                all_artists: "M83".to_string(),
                album: Some(NamedUri {
                    name: "Hurry Up, We're Dreaming".to_string(),
                    uri: "spotify:album:alb1".to_string(),
                }),
                cover_url: Some("https://i.scdn.co/image/cover1".to_string()),
                duration_ms: 243_000,
                item_type: "track".to_string(),
                spotify_url: "https://open.spotify.com/track/111".to_string(),
            }),
            queue_next: vec![PlayerQueueItem {
                uri: "spotify:track:222".to_string(),
                name: "Wait".to_string(),
                artist_name: "M83".to_string(),
                is_queued: true,
                queue_id: Some("q-222".to_string()),
                duration_ms: Some(343_000),
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn slow_rest_and_buffered_dealer_updates_cannot_undo_join_and_leave() {
        let jam = SpotifyJam::default();
        let before = jam.revision();
        let session = sample_session(false, true);
        jam.set_active(session.clone(), true, Some("local".into()));
        let joined = jam.revision();
        assert_eq!(
            jam.apply_fetched_session(None, false, before),
            SessionUpdateEffect::Unchanged
        );
        let mut old = sample_session(false, false);
        old.timestamp = Some(session.timestamp.unwrap() - 10);
        for reason in [
            SocialConnectReason::UserJoined,
            SocialConnectReason::SessionDeleted,
        ] {
            let update = SocialConnectUpdate {
                session: Some(old.clone()),
                reason,
                ..Default::default()
            };
            assert_eq!(
                jam.apply_session_update(update, false),
                SessionUpdateEffect::Unchanged
            );
        }
        assert!(!jam.active().unwrap().can_control());
        jam.take();
        assert_eq!(
            jam.apply_fetched_session(Some(session.clone()), false, joined),
            SessionUpdateEffect::Unchanged
        );
        for reason in [
            SocialConnectReason::UserJoined,
            SocialConnectReason::YouJoined,
            SocialConnectReason::NewSession,
        ] {
            let update = SocialConnectUpdate {
                session: Some(session.clone()),
                reason,
                ..Default::default()
            };
            assert_eq!(
                jam.apply_session_update(update, false),
                SessionUpdateEffect::Unchanged
            );
        }
        assert!(!jam.is_active());
    }

    #[test]
    fn leaving_after_a_speaker_switch_protects_both_outputs() {
        let jam = SpotifyJam::default();
        let mut session = sample_session(false, false);
        session.is_listening = Some(false);
        jam.set_active(session.clone(), true, None);
        session.host_active_device_id = Some("dev-2".into());
        jam.apply_fetched_session(Some(session), false, jam.revision());
        jam.take();
        for id in ["dev-1", "dev-2"] {
            let mut snap = sample_player(true);
            snap.active_device_id = Some(id.into());
            jam.observe(&snap);
            assert!(jam.player_view(snap).active_device_id.is_none());
            assert!(jam.former_speaker(id));
        }
        // The same speaker may play for the guest alone later on.
        for left in jam.lock().former_hosts.values_mut() {
            *left -= FORMER_HOST_FOR;
        }
        let mut snap = sample_player(true);
        snap.active_device_id = Some("dev-2".into());
        assert!(jam.player_view(snap.clone()).active_device_id.is_none());
        assert_eq!(jam.former_speaker_returns_in(), Some(Duration::ZERO));
        jam.observe(&snap);
        assert_eq!(jam.former_speaker_returns_in(), None);
        assert_eq!(jam.player_view(snap).active_device_id.as_deref(), Some("dev-2"));
        assert!(!jam.former_speaker("dev-2"));
    }

    #[test]
    fn binary_membership_update_preserves_rest_only_permissions() {
        use crate::spotify::social_connect::{SocialConnectEvent, parse_dealer_event};
        use librespot_protocol::social_connect_v2::{Session, SessionUpdate, SessionUpdateReason};
        use protobuf::{Message, MessageField};
        let jam = SpotifyJam::default();
        jam.set_active(sample_session(false, true), true, Some("observer".into()));
        let bytes = SessionUpdate {
            reason: SessionUpdateReason::USER_JOINED.into(),
            session: MessageField::some(Session {
                session_id: "sess-abc".into(),
                is_controlling: true,
                ..Default::default()
            }),
            ..Default::default()
        }
        .write_to_bytes()
        .unwrap();
        let SocialConnectEvent::SessionUpdate(update) =
            parse_dealer_event("social-connect/v2/session_update", &bytes).unwrap()
        else {
            panic!()
        };
        jam.apply_session_update(*update, false);
        let active = jam.active().unwrap();
        assert!(!active.can_control());
        assert!(!active.shared_speaker());
        assert_eq!(active.session.volume_control_enabled, Some(false));
        assert_eq!(active.local_device_id.as_deref(), Some("observer"));
        assert_eq!(active.session.join_token().as_deref(), Some("tok_xyz"));
    }

    #[test]
    fn session_commands_use_the_same_seek_and_repeat_as_connect() {
        let seek =
            build_session_command("seek", &serde_json::json!({"position_ms": 42}), 0).unwrap();
        assert_eq!(seek["command"]["position"], 42);
        assert!(build_session_command("seek", &Value::Null, 0).is_none());
        let repeat =
            build_session_command("repeat", &serde_json::json!({"mode": "track"}), 0).unwrap();
        assert_eq!(repeat["command"]["repeating_track"], true);
        assert_eq!(repeat["command"]["repeating_context"], false);
    }

    #[test]
    fn maps_host_session_and_player_to_jam_state() {
        let session = sample_session(true, false);
        let player = sample_player(true);

        let state = map_session_to_jam_state(&session, &player, JamProtocol::Spotify);
        assert_eq!(state.role, JamRole::Host);
        assert_eq!(state.protocol, Some(JamProtocol::Spotify));
        assert_eq!(state.preferred_protocol, JamProtocol::Spotify);
        assert_eq!(state.connection, JamConnection::Online);
        assert_eq!(
            state.link.as_deref(),
            Some("https://open.spotify.com/socialsession/tok_xyz")
        );
        assert_eq!(state.name, "Alice's Jam");
        assert!(state.everyone_controls);
        assert!(state.can_control);
        assert!(state.is_playing);
        assert_eq!(state.sync, Sync::InSync);
        assert!(!state.on_a_break);
        assert_eq!(state.drift_ms, None);

        // Host must be ordered first, with guest_id set only for non-host members.
        assert_eq!(state.people.len(), 3);
        assert_eq!(state.people[0].name, "Alice");
        assert!(state.people[0].is_host);
        assert!(state.people[0].is_you);
        assert_eq!(state.people[0].guest_id, None);
        assert_eq!(state.people[0].sync, Some(Sync::InSync));

        assert_eq!(state.people[1].name, "Bob");
        assert!(!state.people[1].is_host);
        assert!(!state.people[1].is_you);
        assert_eq!(state.people[1].guest_id.as_deref(), Some("u-guest"));
        assert_eq!(state.people[1].sync, Some(Sync::InSync));

        assert_eq!(state.people[2].name, "Cara");
        assert_eq!(state.people[2].sync, None);
        assert_eq!(state.people[2].guest_id.as_deref(), Some("u-quiet"));

        // Track and queue mirrored from live PlayerSnapshot.
        assert_eq!(state.track.as_ref().unwrap().name, "Midnight City");
        assert_eq!(state.queue.len(), 1);
        assert_eq!(state.queue[0].track.uri, "spotify:track:222");
        assert!(state.queue[0].is_queued);
        assert_eq!(state.queue[0].queue_id.as_deref(), Some("q-222"));
    }

    #[test]
    fn maps_member_queue_only_mode_and_paused_or_no_device_sync() {
        let session = sample_session(false, true);
        let paused_player = sample_player(false);

        let state = map_session_to_jam_state(&session, &paused_player, JamProtocol::Bside);
        assert_eq!(state.role, JamRole::Member);
        assert_eq!(state.protocol, Some(JamProtocol::Spotify));
        assert_eq!(state.preferred_protocol, JamProtocol::Bside);
        assert!(!state.everyone_controls);
        assert!(!state.can_control);
        assert!(!state.is_playing);
        assert_eq!(state.sync, Sync::Paused);
        assert!(state.people[0].is_host);
        assert!(!state.people[0].is_you);
        assert!(state.people[1].is_you);

        let mut no_device = paused_player;
        no_device.active_device_id = None;
        let state_no_dev = map_session_to_jam_state(&session, &no_device, JamProtocol::Bside);
        assert_eq!(state_no_dev.sync, Sync::NoDevice);
    }

    #[test]
    fn host_always_has_can_control_even_in_queue_only_mode() {
        let session = sample_session(true, true);
        let state = map_session_to_jam_state(&session, &sample_player(true), JamProtocol::Spotify);
        assert!(!state.everyone_controls);
        assert!(state.can_control);
    }

    #[test]
    fn member_cannot_control_in_queue_only_mode_even_when_is_controlling_is_true() {
        let mut session = sample_session(false, true);
        session.is_controlling = true;
        let state = map_session_to_jam_state(&session, &sample_player(true), JamProtocol::Spotify);
        assert!(!state.everyone_controls);
        assert!(!state.can_control);
    }

    #[test]
    fn maps_session_to_jam_look_with_host_first() {
        let session = sample_session(false, false);
        let look = map_session_to_jam_look(&session);
        assert_eq!(look.status, LookStatus::Open);
        assert_eq!(look.protocol, JamProtocol::Spotify);
        assert_eq!(look.name, "Alice's Jam");
        assert_eq!(look.people.len(), 3);
        assert_eq!(look.people[0].name, "Alice");
        assert!(look.people[0].is_host);
        assert_eq!(look.people[1].name, "Bob");
        assert!(!look.people[1].is_host);
    }

    #[test]
    fn inactive_background_session_does_not_hijack_idle_state() {
        let holder = SpotifyJam::default();
        let bg = SocialConnectSession {
            session_id: "bg-solo".to_string(),
            session_owner_id: "u-host".to_string(),
            session_members: vec![sample_member("u-host", "Alice", true, true, true)],
            is_session_owner: true,
            is_active: Some(true),
            is_discoverable: false,
            initial_session_type: SocialConnectSessionType::InPerson,
            ..Default::default()
        };

        let effect = holder.apply_fetched_session(Some(bg.clone()), false, 0);
        assert_eq!(effect, SessionUpdateEffect::Unchanged);
        assert!(!holder.is_active());

        let update = SocialConnectUpdate {
            session: Some(bg),
            reason: SocialConnectReason::NewSession,
            ..Default::default()
        };
        assert_eq!(
            holder.apply_session_update(update, false),
            SessionUpdateEffect::Unchanged
        );
        assert!(!holder.is_active());
    }

    #[test]
    fn external_spotify_update_does_not_clobber_active_bside_jam() {
        let holder = SpotifyJam::default();
        let update = SocialConnectUpdate {
            session: Some(sample_session(false, false)),
            reason: SocialConnectReason::YouJoined,
            ..Default::default()
        };
        assert_eq!(
            holder.apply_session_update(update.clone(), true),
            SessionUpdateEffect::Unchanged
        );
        assert!(!holder.is_active());

        // Once bside Jam is not active, the external Spotify Jam is adopted.
        assert_eq!(
            holder.apply_session_update(update, false),
            SessionUpdateEffect::Updated
        );
        assert!(holder.is_active());
    }

    #[test]
    fn session_ended_reasons_clear_state_and_report_removed_or_over() {
        let holder = SpotifyJam::default();
        holder.set_active(
            sample_session(false, false),
            true,
            Some("dev-1".to_string()),
        );
        assert!(holder.is_active());

        let kicked = SocialConnectUpdate {
            session: Some(sample_session(false, false)),
            reason: SocialConnectReason::YouWereKicked,
            ..Default::default()
        };
        assert_eq!(
            holder.apply_session_update(kicked, false),
            SessionUpdateEffect::Ended(JamEnd::Removed)
        );
        assert!(!holder.is_active());

        holder.set_active(sample_session(false, false), true, None);
        let deleted = SocialConnectUpdate {
            session: Some(sample_session(false, false)),
            reason: SocialConnectReason::SessionDeleted,
            ..Default::default()
        };
        assert_eq!(
            holder.apply_session_update(deleted, false),
            SessionUpdateEffect::Ended(JamEnd::Over)
        );
        assert!(!holder.is_active());
    }

    /// Our own player in the Jam of somebody else, with one song queued and one from their list.
    fn listener() -> (SpotifyJam, PlayerSnapshot) {
        let jam = SpotifyJam::default();
        jam.set_active(sample_session(false, false), true, Some("dev-1".into()));
        let mut player = sample_player(true);
        player.queue_next.push(PlayerQueueItem {
            uri: "spotify:track:333".to_string(),
            ..Default::default()
        });
        player.queued = 1;
        jam.observe(&player);
        (jam, player)
    }

    /// What plays once the Jam is over: a playlist of our own, behind what is queued.
    fn own_playlist(queued: &[(&str, &str)]) -> PlayerSnapshot {
        let mut player = sample_player(true);
        player.context.as_mut().unwrap().uri = "spotify:playlist:mine".to_string();
        player.queue_next = queued
            .iter()
            .map(|(id, uri)| PlayerQueueItem {
                uri: uri.to_string(),
                is_queued: true,
                queue_id: Some(id.to_string()),
                ..Default::default()
            })
            .collect();
        player.queued = queued.len();
        player
    }

    fn settle(jam: &SpotifyJam) {
        jam.lock().left_over.as_mut().unwrap().not_before = Instant::now();
    }

    #[test]
    fn only_a_listener_on_their_own_device_tells_the_room_what_to_play() {
        let (jam, player) = listener();
        assert_eq!(jam.room_of("dev-1", &player).as_deref(), Some("sess-abc"));
        // Somebody who wants to hear something on another device does not mean the others.
        assert_eq!(jam.room_of("kitchen", &player), None);

        let mut speaker = sample_session(false, false);
        speaker.is_listening = Some(false);
        for session in [speaker, sample_session(true, false)] {
            jam.set_active(session, true, None);
            assert_eq!(jam.room_of("dev-1", &player), None);
        }
        jam.take();
        assert_eq!(jam.room_of("dev-1", &player), None);
    }

    #[test]
    fn a_pause_of_ones_own_is_a_break_and_one_of_the_host_is_not() {
        let (jam, playing) = listener();
        let mut paused = playing.clone();
        (paused.is_playing, paused.is_paused) = (false, true);
        let sync = |player: &PlayerSnapshot| {
            let state = jam.active().unwrap().state(player, JamProtocol::Spotify);
            let you = state.people.iter().find(|person| person.is_you).unwrap();
            (state.sync, state.on_a_break, you.sync)
        };
        let in_sync = Some(Sync::InSync);
        // Nobody knows who stopped it.
        assert_eq!(sync(&paused), (Sync::Paused, false, in_sync));

        jam.set_paused_here(true);
        let on_a_break = (Sync::SteppedOut, true, Some(Sync::SteppedOut));
        assert_eq!(sync(&paused), on_a_break);
        // News from before the pause.
        jam.observe(&playing);
        assert_eq!(sync(&paused), on_a_break);
        assert_eq!(sync(&playing), (Sync::InSync, false, in_sync));

        // Started again in another app.
        jam.lock().active.as_mut().unwrap().paused_here = Some(Instant::now() - PAUSES_IN);
        jam.observe(&playing);
        assert_eq!(sync(&paused), (Sync::Paused, false, in_sync));

        // Spotify tells it as well, also of a pause in another app.
        let mut session = sample_session(false, false);
        session.is_paused = Some(true);
        jam.apply_fetched_session(Some(session.clone()), false, jam.revision());
        assert_eq!(sync(&paused), on_a_break);
        session.is_jam_paused = Some(true);
        jam.apply_fetched_session(Some(session), false, jam.revision());
        assert_eq!(sync(&paused), (Sync::Paused, false, in_sync));
    }

    #[test]
    fn songs_of_a_jam_that_is_over_are_found_in_the_own_queue() {
        let (jam, _) = listener();
        jam.take();
        // The second one was in the list of the host, and the last one is ours.
        let player = own_playlist(&[
            ("q-222", "spotify:track:222"),
            ("q-9", "spotify:track:333"),
            ("q-10", "spotify:track:mine"),
        ]);
        let theirs = LeftOver::Songs(player.queued_songs()[..2].to_vec());
        let nothing = LeftOver::Nothing;
        assert_eq!(jam.left_over_in(&player), nothing, "Spotify has a moment to do it");
        assert!(jam.left_over_due_in().is_some());
        settle(&jam);
        assert_eq!(jam.left_over_in(&PlayerSnapshot::default()), nothing);
        assert_eq!(jam.left_over_in(&player), theirs);

        jam.took_out_left_over(false);
        assert_eq!(jam.left_over_in(&player), nothing, "not right again");
        settle(&jam);
        assert_eq!(jam.left_over_in(&player), theirs);
        jam.took_out_left_over(true);
        assert_eq!(jam.left_over_in(&player), nothing);
    }

    #[test]
    fn a_queue_that_is_all_from_the_jam_goes_as_a_whole() {
        let (jam, _) = listener();
        jam.take();
        settle(&jam);
        let mut player = own_playlist(&[("q-222", "spotify:track:222")]);
        assert_eq!(jam.left_over_in(&player), LeftOver::Everything);
        // Further back than the part of the queue that shows.
        player.next.push(NextSong {
            uri: "spotify:track:mine".to_string(),
            source: TrackSource::Queue,
        });
        assert_eq!(
            jam.left_over_in(&player),
            LeftOver::Songs(player.queued_songs())
        );
    }

    #[test]
    fn what_was_queued_after_a_jam_stays() {
        let (jam, _) = listener();
        jam.take();
        settle(&jam);
        // They are gone already, and only then somebody queues the same song.
        assert_eq!(jam.left_over_in(&own_playlist(&[])), LeftOver::Nothing);
        let player = own_playlist(&[("q-20", "spotify:track:333")]);
        assert_eq!(jam.left_over_in(&player), LeftOver::Nothing);

        // The next Jam has a queue of its own, and a host keeps theirs.
        let (jam, player) = listener();
        jam.take();
        jam.set_active(sample_session(true, false), true, None);
        jam.observe(&player);
        jam.take();
        assert!(jam.lock().left_over.is_none());
    }

    #[test]
    fn a_jam_that_spotify_did_not_end_is_still_there() {
        let (jam, player) = listener();
        let active = jam.take().unwrap();
        jam.put_back(active.clone());
        assert!(jam.is_active());
        jam.take();
        settle(&jam);
        assert_eq!(jam.left_over_in(&player), LeftOver::Everything);

        let mut other = sample_session(false, false);
        other.session_id = "other".to_string();
        jam.set_active(other, true, None);
        jam.put_back(active);
        assert_eq!(jam.active().unwrap().session.session_id, "other");
    }
}
