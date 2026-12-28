//! A Jam from the host's side: a party whose guests may listen along with a bside of their own.
//!
//! The host's Spotify leads. Songs that people add wait here, where they can still be moved, and
//! go to Spotify one at a time, shortly before they are due. That way the playlist the host was
//! listening to simply goes on after them.

use std::collections::{HashMap, HashSet, VecDeque};
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use super::{
    GuestSelfStatus, GuestTrackMetadataHint, MAX_QUEUE_LOG_ENTRIES, MAX_SHOWN_REQUESTS, PartyError,
    PartyErrorCode, PartyGuestRoomSnapshot, PartyInner, PartyManager, PartyQueueEntry,
    PartyRelayStatus, PartyRequestStatus, PartyStatus, PlayerCommand, PublicPartyRequestItem,
    generate_room_code,
};
use crate::jam::app_queue::AppQueue;
use crate::jam::follow::Sync;
use crate::spotify::{
    PlayerQueueItem, PlayerSnapshot, RepeatMode, SearchTrackItem, TrackSource,
    parse_spotify_track_uri, spotify_track_web_url,
};

/// How many songs can wait at once.
pub const MAX_WAITING: usize = MAX_SHOWN_REQUESTS;
/// The host among the people of a Jam.
pub const HOST_PERSON: u32 = 0;
/// Whose songs the host's own ones are.
const HOST_ID: &str = "host";

/// How long before the end of a song Spotify gets the next one. It may fade into that one 12 seconds
/// early.
const HAND_OVER_MS: i64 = 15_000;
const RETRY_MS: i64 = 3_000;
/// Until Spotify must have shown a song we gave it.
const LOST_AFTER_MS: i64 = 6_000;
/// A song that is this far in was not started just now.
const JUST_STARTED_MS: i64 = 5_000;
/// How long guests are not told about a song that is about to be skipped.
const HOLD_MS: i64 = 3_000;
/// Members report every 20 seconds.
const SILENT_AFTER_MS: i64 = 65_000;

/// Everything somebody in a Jam can do besides adding songs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JamAct {
    Pause,
    Resume,
    Next,
    Previous,
    Seek(i64),
    Move { id: u64, before: Option<u64> },
    Remove(u64),
    Listening(Sync),
    Leave,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JamPerson {
    pub id: u32,
    pub name: String,
    pub image_url: Option<String>,
    pub sync: Sync,
}

/// What everyone in a Jam gets to see of it, besides what every party shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JamRoom {
    pub everyone_controls: bool,
    /// Who hears the music, the host first.
    pub people: Vec<JamPerson>,
    /// The song after this one, as soon as that is certain.
    pub next: Option<PlayerQueueItem>,
}

/// Somebody the host can remove.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JamGuest {
    pub guest_id: String,
    pub name: String,
    /// `None` for those who only opened the page.
    pub person: Option<u32>,
}

/// What only the host gets to see.
#[derive(Debug, Clone, PartialEq)]
pub struct JamHosting {
    pub relay: PartyRelayStatus,
    pub room: PartyGuestRoomSnapshot,
    pub guests: Vec<JamGuest>,
}

/// Who does something.
#[derive(Debug, Clone, Copy)]
pub enum By<'a> {
    Host,
    Guest(&'a str),
}

impl By<'_> {
    fn id(&self) -> &str {
        match self {
            Self::Host => HOST_ID,
            Self::Guest(id) => id,
        }
    }
}

struct Member {
    person: u32,
    sync: Sync,
    heard_at_ms: i64,
}

/// A song that Spotify has, and that has not started yet.
struct Handed {
    id: u64,
    at_ms: i64,
}

/// The part of a party that only Jams have.
pub(super) struct Jam {
    pub(super) everyone_controls: bool,
    members: HashMap<String, Member>,
    next_person: u32,
    handed: Vec<Handed>,
    /// Songs Spotify lost once already.
    lost: Vec<u64>,
    /// What everyone knows of the songs that Spotify has queued itself.
    app_queue: AppQueue,
    /// The queue of Spotify when we looked last, and the device that had it.
    queued: Vec<String>,
    device: Option<String>,
    /// Songs that were removed here but are still in the queue of Spotify.
    dropped: HashSet<String>,
    /// Whether Spotify went on with one of those.
    plays_dropped: bool,
    /// What the host's Spotify played when we looked last, and what it had planned next.
    track: Option<String>,
    planned: Option<String>,
    was_playing: bool,
    ends_at_ms: i64,
    /// Spotify has nothing left to play.
    is_idle: bool,
    /// Spotify went on with the playlist although songs are waiting here.
    must_skip: bool,
    hold_until_ms: i64,
    retry_at_ms: i64,
}

impl Jam {
    fn new(everyone_controls: bool) -> Self {
        Self {
            everyone_controls,
            members: HashMap::new(),
            next_person: HOST_PERSON + 1,
            handed: Vec::new(),
            lost: Vec::new(),
            app_queue: AppQueue::default(),
            queued: Vec::new(),
            device: None,
            dropped: HashSet::new(),
            plays_dropped: false,
            track: None,
            planned: None,
            was_playing: false,
            ends_at_ms: 0,
            is_idle: false,
            must_skip: false,
            hold_until_ms: 0,
            retry_at_ms: 0,
        }
    }

    pub(super) fn person_of(&self, guest_id: &str) -> Option<u32> {
        self.members.get(guest_id).map(|member| member.person)
    }

    pub(super) fn forget_member(&mut self, guest_id: &str) {
        self.members.remove(guest_id);
    }

    /// Whether guests should not be told what plays for a moment.
    pub(super) fn holds(&self, now_ms: i64) -> bool {
        now_ms < self.hold_until_ms
    }

    fn is_handed(&self, id: u64) -> bool {
        self.handed.iter().any(|handed| handed.id == id)
    }

    fn waits(&self, entry: &PartyQueueEntry) -> bool {
        entry.status == PartyRequestStatus::Pending && !self.is_handed(entry.id)
    }

    /// Takes in what the host's Spotify does. Returns whether that changes what people see.
    pub(super) fn follow(
        &mut self,
        requests: &mut VecDeque<PartyQueueEntry>,
        snap: &PlayerSnapshot,
        now_ms: i64,
    ) -> bool {
        let people = self.members.len();
        self.members
            .retain(|_, member| now_ms - member.heard_at_ms < SILENT_AFTER_MS);
        let mut has_changed = people != self.members.len();

        let uri = snap.track.as_ref().map(|track| track.uri.clone());
        let position_ms = snap.estimated_position_ms(now_ms);
        has_changed |= self.follow_app_queue(requests, snap, uri == self.track);
        if uri != self.track {
            has_changed = true;
            for entry in requests.iter_mut() {
                if entry.status == PartyRequestStatus::Playing {
                    entry.status = PartyRequestStatus::Played;
                }
            }
            let ours = self.handed.iter().position(|handed| {
                let mut entries = requests.iter();
                entries.any(|entry| entry.id == handed.id && plays(snap, entry))
            });
            let was_planned = uri.is_some() && uri == self.planned;
            let ours = match ours {
                Some(ours) => Some(self.handed.remove(ours).id),
                // Spotify had it queued as well, and got to it before we asked for it.
                None if self.handed.is_empty()
                    && (was_planned || snap.source == TrackSource::Queue) =>
                {
                    let first = requests.iter().find(|entry| self.waits(entry));
                    first
                        .filter(|entry| plays(snap, entry))
                        .map(|entry| entry.id)
                }
                None => None,
            };
            self.plays_dropped = uri.as_ref().is_some_and(|uri| self.dropped.remove(uri));
            if let Some(uri) = uri.as_ref().filter(|uri| !self.queued.contains(uri)) {
                self.app_queue.started(uri);
            }
            if let Some(id) = ours {
                if let Some(entry) = requests.iter_mut().find(|entry| entry.id == id) {
                    entry.status = PartyRequestStatus::Playing;
                }
                self.must_skip = false;
                self.hold_until_ms = 0;
            } else if was_planned
                && position_ms - snap.skipped_intro_ms < JUST_STARTED_MS
                && (self.plays_dropped
                    || requests
                        .iter()
                        .any(|e| e.status == PartyRequestStatus::Pending))
            {
                // The host skipped in the Spotify app, which knows nothing of the songs here.
                // Had they picked this song themselves, it would not have been the planned one.
                self.must_skip = true;
                self.hold_until_ms = now_ms + HOLD_MS;
            }
            self.track = uri;
        }
        self.planned = snap.queue_next.first().map(|track| track.uri.clone());

        let plays_on = snap.is_playing && !snap.is_paused;
        if plays_on {
            self.is_idle = false;
            self.ends_at_ms = now_ms + snap.end_ms(now_ms) - position_ms;
        } else if self.was_playing && now_ms + RETRY_MS >= self.ends_at_ms {
            self.is_idle = true;
        }
        self.was_playing = plays_on;

        // Another device took over, or Spotify does not have the song here.
        let has = |uri: &str| snap.queue_next.iter().any(|track| track.uri == uri);
        let mut lost = Vec::new();
        self.handed.retain(|handed| {
            let entry = requests.iter().find(|entry| entry.id == handed.id);
            let is_there = entry.is_some_and(|entry| has(&entry.track_uri));
            let is_late = snap.updated_at_ms > handed.at_ms + LOST_AFTER_MS;
            if is_late && !is_there {
                lost.push(handed.id);
            }
            !(is_late && !is_there)
        });
        for id in lost {
            has_changed = true;
            if self.lost.contains(&id) {
                if let Some(entry) = requests.iter_mut().find(|entry| entry.id == id) {
                    entry.status = PartyRequestStatus::Dismissed;
                }
            } else {
                self.lost.push(id);
            }
        }
        has_changed
    }

    /// Takes in what the host does with the queue of the Spotify app. Returns whether that
    /// changes what people see.
    fn follow_app_queue(
        &mut self,
        requests: &mut VecDeque<PartyQueueEntry>,
        snap: &PlayerSnapshot,
        is_same_track: bool,
    ) -> bool {
        let queued: Vec<String> = snap.queued().map(|t| t.uri.clone()).collect();
        let is_same_device =
            snap.active_device_id.is_some() && self.device == snap.active_device_id;
        // A long queue is not shown to the end, so songs at the end can also come and go.
        let got_shorter = queued.len() < self.queued.len();
        let mut has_changed = false;
        if is_same_track && is_same_device && got_shorter {
            for uri in self.queued.iter().filter(|uri| !queued.contains(uri)) {
                self.dropped.remove(uri);
                let mut entries = requests.iter_mut();
                if let Some(entry) = entries.find(|entry| {
                    entry.status == PartyRequestStatus::Pending && entry.track_uri == *uri
                }) {
                    entry.status = PartyRequestStatus::Dismissed;
                    self.handed.retain(|handed| handed.id != entry.id);
                    has_changed = true;
                }
            }
        }
        self.device = snap.active_device_id.clone();
        self.queued = queued;
        has_changed
    }

    fn room(
        &self,
        requests: &VecDeque<PartyQueueEntry>,
        host: &str,
        host_image_url: Option<&str>,
        snap: &PlayerSnapshot,
    ) -> JamRoom {
        let host_sync = match (&snap.track, snap.is_playing && !snap.is_paused) {
            (None, _) => Sync::Waiting,
            (_, true) => Sync::InSync,
            (_, false) => Sync::Paused,
        };
        JamRoom {
            everyone_controls: self.everyone_controls,
            people: vec![JamPerson {
                id: HOST_PERSON,
                name: host.to_string(),
                image_url: host_image_url.map(str::to_string),
                sync: host_sync,
            }],
            next: self
                .next(requests, snap)
                .filter(|_| snap.repeat_mode != RepeatMode::Track && !self.must_skip),
        }
    }

    /// The song after this one, if Spotify has it already.
    fn next(
        &self,
        requests: &VecDeque<PartyQueueEntry>,
        snap: &PlayerSnapshot,
    ) -> Option<PlayerQueueItem> {
        if let Some(handed) = self.handed.first() {
            let entry = requests.iter().find(|entry| entry.id == handed.id)?;
            let has = |track: &&PlayerQueueItem| track.uri == entry.track_uri;
            return snap.queue_next.iter().find(has).cloned();
        }
        if requests.iter().any(|entry| self.waits(entry)) {
            return None;
        }
        let mut planned = snap.queue_next.iter();
        planned
            .find(|track| !self.dropped.contains(&track.uri))
            .cloned()
    }
}

/// Whether the host's Spotify plays `entry`, or the release of it for the host's country.
fn plays(snap: &PlayerSnapshot, entry: &PartyQueueEntry) -> bool {
    snap.track
        .as_ref()
        .is_some_and(|track| is_release_of(entry, &track.uri, &track.name, Some(track.duration_ms)))
}

fn is_release_of(entry: &PartyQueueEntry, uri: &str, name: &str, duration_ms: Option<i64>) -> bool {
    let lengths = entry.duration_ms.zip(duration_ms);
    let is_as_long = lengths.is_none_or(|(a, b)| (a - b).abs() <= RETRY_MS);
    uri == entry.track_uri || (is_as_long && name.to_lowercase() == entry.track_name.to_lowercase())
}

/// What the queue needs from Spotify now.
#[derive(Debug, PartialEq, Eq)]
enum Step {
    Wait(Option<i64>),
    HandOver {
        id: u64,
        uri: String,
        then_skip: bool,
    },
    Skip,
    Start {
        id: u64,
        uri: String,
    },
}

impl PartyInner {
    pub(super) fn host_display_name(&self) -> String {
        let name = self.host_name.as_deref().filter(|name| !name.is_empty());
        name.unwrap_or("Host").to_string()
    }

    pub(super) fn jam_room(&self, snap: &PlayerSnapshot) -> Option<JamRoom> {
        let jam = self.jam.as_ref()?;
        let host_image_url = self.host_image_url.as_deref();
        let mut room = jam.room(
            &self.requests,
            &self.host_display_name(),
            host_image_url,
            snap,
        );
        let mut people: Vec<JamPerson> = jam
            .members
            .iter()
            .filter_map(|(guest_id, member)| {
                let guest = self.guests.get(guest_id)?;
                Some(JamPerson {
                    id: member.person,
                    name: guest.name.clone(),
                    image_url: guest.image_url.clone(),
                    sync: member.sync,
                })
            })
            .collect();
        people.sort_by_key(|person| person.id);
        room.people.extend(people);
        Some(room)
    }

    /// The queue as people see it: what plays, then what waits, in order.
    pub(super) fn jam_queue(&self) -> impl Iterator<Item = &PartyQueueEntry> {
        let with = |status| self.requests.iter().filter(move |e| e.status == status);
        with(PartyRequestStatus::Playing)
            .chain(with(PartyRequestStatus::Pending))
            .take(MAX_SHOWN_REQUESTS)
    }

    /// What comes next, whoever wanted it.
    pub(super) fn jam_upcoming(&self, snap: &PlayerSnapshot) -> Vec<PlayerQueueItem> {
        let waiting = self
            .requests
            .iter()
            .filter(|entry| entry.status == PartyRequestStatus::Pending)
            .map(|entry| PlayerQueueItem {
                uri: entry.track_uri.clone(),
                name: entry.track_name.clone(),
                artist_name: entry.artist_name.clone(),
                album_name: entry.album_name.clone(),
                cover_url: entry.cover_url.clone(),
                duration_ms: entry.duration_ms,
                item_type: "track".to_string(),
                ..Default::default()
            });
        let mut upcoming: Vec<PlayerQueueItem> = waiting.collect();
        // What Spotify has queued is among those already, unless it was removed here.
        for track in snap.queue_next.iter().filter(|item| !item.is_queued) {
            if !upcoming.iter().any(|item| item.uri == track.uri) {
                upcoming.push(track.clone());
            }
        }
        upcoming
    }

    /// Puts the songs that the host queued in the Spotify app into the queue of everyone.
    /// Returns whether there were any.
    pub(super) fn take_from_app_queue(&mut self, snap: &PlayerSnapshot, now_ms: i64) -> bool {
        let host_name = self.host_display_name();
        let Some(jam) = &mut self.jam else {
            return false;
        };
        let is_pending = |entry: &&PartyQueueEntry| entry.status == PartyRequestStatus::Pending;
        let mut has_changed = false;
        for track in jam.app_queue.news(snap.queued(), now_ms) {
            if self.requests.iter().filter(is_pending).count() >= MAX_WAITING {
                break;
            }
            jam.app_queue.know(&track.uri, now_ms);
            let is_there = |entry: &PartyQueueEntry| {
                is_release_of(entry, &track.uri, &track.name, track.duration_ms)
            };
            // Podcasts stay with the host, like everywhere else in the queue.
            if track.item_type != "track" || self.requests.iter().filter(is_pending).any(is_there) {
                continue;
            }
            self.requests.push_back(PartyQueueEntry {
                id: self.next_entry_id,
                track_uri: track.uri.clone(),
                track_name: track.name.clone(),
                artist_name: track.artist_name.clone(),
                album_name: track.album_name.clone(),
                cover_url: track.cover_url.clone(),
                duration_ms: track.duration_ms,
                spotify_url: spotify_track_web_url(&track.uri),
                guest_id: HOST_ID.to_string(),
                guest_name: host_name.clone(),
                queued_at_ms: now_ms,
                status: PartyRequestStatus::Pending,
            });
            self.next_entry_id = self.next_entry_id.saturating_add(1);
            has_changed = true;
        }
        while self.requests.len() > MAX_QUEUE_LOG_ENTRIES {
            self.requests.pop_front();
        }
        has_changed
    }

    fn next_step(&mut self, snap: &PlayerSnapshot, now_ms: i64) -> Step {
        let Some(jam) = &mut self.jam else {
            return Step::Wait(None);
        };
        let waiting = self
            .requests
            .iter()
            .find(|entry| jam.waits(entry))
            .map(|entry| (entry.id, entry.track_uri.clone()));
        if now_ms < jam.retry_at_ms {
            return Step::Wait(Some(jam.retry_at_ms - now_ms));
        }
        let has_device = snap.active_device_id.is_some() || !snap.devices.is_empty();
        if !has_device {
            return Step::Wait(None);
        }
        if jam.must_skip {
            jam.must_skip = false;
            return match (jam.handed.is_empty(), waiting) {
                (true, Some((id, uri))) => Step::HandOver {
                    id,
                    uri,
                    then_skip: true,
                },
                (true, None) if !jam.plays_dropped => Step::Wait(None),
                _ => Step::Skip,
            };
        }
        let Some((id, uri)) = waiting.filter(|_| jam.handed.is_empty()) else {
            // Look again whether Spotify still has it.
            let again = (!jam.handed.is_empty()).then_some(LOST_AFTER_MS);
            return Step::Wait(again);
        };
        if snap.track.is_none() || jam.is_idle {
            jam.is_idle = false;
            return Step::Start { id, uri };
        }
        if !snap.is_playing || snap.is_paused || snap.duration_ms <= 0 {
            return Step::Wait(None);
        }
        let left_ms = snap.end_ms(now_ms) - snap.estimated_position_ms(now_ms);
        match left_ms - HAND_OVER_MS {
            ..=0 => Step::HandOver {
                id,
                uri,
                then_skip: false,
            },
            early_ms => Step::Wait(Some(early_ms)),
        }
    }

    fn check_control(&self, by: By<'_>) -> Result<(), PartyError> {
        let By::Guest(guest_id) = by else {
            return Ok(());
        };
        let jam = self.jam.as_ref().ok_or_else(over)?;
        if self.is_guest_blocked(guest_id, None) {
            return Err(removed());
        }
        let listens = jam.members.contains_key(guest_id);
        match (listens, jam.everyone_controls) {
            (true, true) => Ok(()),
            (true, false) => Err(PartyError::new(
                PartyErrorCode::NotAllowed,
                "The host keeps the controls to themselves",
            )),
            (false, _) => Err(PartyError::new(
                PartyErrorCode::NotAllowed,
                "Only those who listen with bside can do that",
            )),
        }
    }

    fn move_song(&mut self, id: u64, before: Option<u64>) -> Result<(), PartyError> {
        let jam = self.jam.as_ref().ok_or_else(over)?;
        if jam.is_handed(id) {
            return Err(about_to_start());
        }
        let from = self.requests.iter().position(|entry| entry.id == id);
        let from = from.filter(|at| jam.waits(&self.requests[*at]));
        let Some(entry) = from.and_then(|at| self.requests.remove(at)) else {
            return Err(gone());
        };
        // What Spotify has already stays in front.
        let jam = self.jam.as_ref().ok_or_else(over)?;
        let first = self.requests.iter().position(|entry| jam.waits(entry));
        let to = before.and_then(|before| {
            let at = self.requests.iter().position(|entry| entry.id == before)?;
            Some(match jam.waits(&self.requests[at]) {
                true => at,
                false => first.unwrap_or(self.requests.len()),
            })
        });
        self.requests
            .insert(to.unwrap_or(self.requests.len()), entry);
        Ok(())
    }

    fn remove_song(&mut self, id: u64, by: By<'_>) -> Result<(), PartyError> {
        let jam = self.jam.as_ref().ok_or_else(over)?;
        let entry = self.requests.iter().find(|entry| entry.id == id);
        let entry = entry.filter(|entry| entry.status == PartyRequestStatus::Pending);
        let entry = entry.ok_or_else(gone)?;
        if entry.guest_id != by.id() {
            self.check_control(by)?;
        }
        if jam.is_handed(id) {
            return Err(about_to_start());
        }
        let uri = entry.track_uri.clone();
        for entry in &mut self.requests {
            if entry.id == id {
                entry.status = PartyRequestStatus::Dismissed;
            }
        }
        if let Some(jam) = &mut self.jam
            && jam.queued.contains(&uri)
        {
            jam.dropped.insert(uri);
        }
        Ok(())
    }

    fn check_song_fits(&self, by: By<'_>, uri: &str, play_now: bool) -> Result<(), PartyError> {
        if play_now {
            self.check_control(by)?;
        }
        if let By::Guest(guest_id) = by
            && self.is_guest_blocked(guest_id, None)
        {
            return Err(removed());
        }
        let mut waiting = self
            .requests
            .iter()
            .filter(|entry| entry.status == PartyRequestStatus::Pending);
        if waiting.clone().count() >= MAX_WAITING {
            return Err(PartyError::new(
                PartyErrorCode::GuestQueueLimit,
                "The queue is full. Wait for a song to play.",
            ));
        }
        if !play_now && waiting.any(|entry| entry.track_uri == uri) {
            return Err(PartyError::new(
                PartyErrorCode::DuplicateTrack,
                "That song is already in the queue",
            ));
        }
        Ok(())
    }
}

fn over() -> PartyError {
    PartyError::new(PartyErrorCode::RoomNotFound, "This Jam is over")
}

fn gone() -> PartyError {
    PartyError::new(
        PartyErrorCode::InvalidInput,
        "This song is not in the queue anymore",
    )
}

fn about_to_start() -> PartyError {
    PartyError::new(
        PartyErrorCode::Busy,
        "This song is about to start. Skip it instead.",
    )
}

fn removed() -> PartyError {
    PartyError::new(PartyErrorCode::GuestBlocked, "The host removed you")
}

impl PartyManager {
    /// Starts a Jam. A party that is on has to end first, because its guests came for something
    /// else.
    pub async fn start_jam(
        &self,
        host_name: Option<String>,
        host_image_url: Option<String>,
    ) -> Result<(), PartyError> {
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if inner.jam.is_some() {
            return Ok(());
        }
        if inner.is_active() {
            return Err(PartyError::new(
                PartyErrorCode::Busy,
                "A party is on. End it before you start a Jam.",
            ));
        }
        if let Some(name) = host_name.map(|name| name.trim().to_string())
            && !name.is_empty()
        {
            inner.host_name = Some(name);
        }
        inner.host_image_url = host_image_url;
        inner.jam = Some(Jam::new(true));
        inner.status = PartyStatus::Open;
        inner.code = Some(generate_room_code());
        inner.started_at_ms = Some(now_ms);
        inner.updated_at_ms = now_ms;
        inner.guests.clear();
        inner.blocked_ips.clear();
        inner.requests.clear();
        inner.refresh_relay();
        self.publish_locked(&inner);
        Ok(())
    }

    /// Ends the Jam, but not a party.
    pub async fn stop_jam(&self) {
        if self.is_jam() {
            self.stop().await;
        }
    }

    /// The code [`Self::jam_act`] wants, while a Jam is on.
    pub async fn jam_code(&self) -> Option<String> {
        let inner = self.inner.lock().await;
        inner.code.clone().filter(|_| inner.jam.is_some())
    }

    /// What our own Spotify does.
    pub async fn player_snapshot(&self) -> PlayerSnapshot {
        self.adapter.player_snapshot().await
    }

    /// Looks for songs for somebody who sits at this bside.
    pub async fn search_tracks(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<SearchTrackItem>, PartyError> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        self.adapter
            .search_tracks(query.to_string(), limit)
            .await
            .map_err(PartyError::from_player_error)
    }

    /// Whether a Jam is on here.
    pub fn is_jam(&self) -> bool {
        self.guard_cache.read().is_ok_and(|guard| guard.is_jam)
    }

    pub async fn set_everyone_controls(&self, everyone_controls: bool) -> Result<(), PartyError> {
        let mut inner = self.inner.lock().await;
        inner.jam.as_mut().ok_or_else(over)?.everyone_controls = everyone_controls;
        inner.updated_at_ms = Utc::now().timestamp_millis();
        self.publish_locked(&inner);
        Ok(())
    }

    /// The Jam as its host sees it.
    pub async fn jam_hosting(&self) -> Option<JamHosting> {
        if !self.is_jam() {
            return None;
        }
        let snap = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if inner.sync_requests_with_player(&snap, now_ms) {
            self.publish_locked(&inner);
        }
        let jam = inner.jam.as_ref()?;
        let mut guests: Vec<JamGuest> = inner
            .guests
            .values()
            .filter(|guest| !guest.blocked)
            .map(|guest| JamGuest {
                guest_id: guest.id.clone(),
                name: guest.name.clone(),
                person: jam.person_of(&guest.id),
            })
            .collect();
        guests.sort_by(|a, b| {
            a.name
                .cmp(&b.name)
                .then_with(|| a.guest_id.cmp(&b.guest_id))
        });
        Some(JamHosting {
            relay: inner.relay.clone(),
            room: inner.guest_room_snapshot(&snap, Some(HOST_ID), None, now_ms)?,
            guests,
        })
    }

    /// Somebody who joined hears the music with a bside of their own, and has this picture from now
    /// on.
    pub async fn jam_listen(
        &self,
        code: &str,
        guest_id: &str,
        image_url: Option<String>,
    ) -> Result<(), PartyError> {
        {
            let mut inner = self.inner.lock().await;
            if !inner.matches_code(code) || inner.jam.is_none() {
                return Err(over());
            }
            if let Some(guest) = inner.guests.get_mut(guest_id)
                && guest.image_url != image_url
            {
                guest.image_url = image_url;
                inner.updated_at_ms = Utc::now().timestamp_millis();
                self.publish_locked(&inner);
            }
        }
        self.jam_act(code, By::Guest(guest_id), JamAct::Listening(Sync::Waiting))
            .await
    }

    /// Does what somebody in the Jam `code` asks for, if they may.
    pub async fn jam_act(&self, code: &str, by: By<'_>, act: JamAct) -> Result<(), PartyError> {
        {
            let now_ms = Utc::now().timestamp_millis();
            let mut inner = self.inner.lock().await;
            if !inner.matches_code(code) || inner.jam.is_none() {
                return Err(over());
            }
            match act {
                JamAct::Pause
                | JamAct::Resume
                | JamAct::Next
                | JamAct::Previous
                | JamAct::Seek(_) => inner.check_control(by)?,
                JamAct::Move { id, before } => {
                    inner.check_control(by)?;
                    inner.move_song(id, before)?;
                }
                JamAct::Remove(id) => inner.remove_song(id, by)?,
                JamAct::Listening(sync) => {
                    if inner.is_guest_blocked(by.id(), None) {
                        return Err(removed());
                    }
                    if !inner.guests.contains_key(by.id()) {
                        return Err(PartyError::new(
                            PartyErrorCode::NotAllowed,
                            "Join the Jam first",
                        ));
                    }
                    let jam = inner.jam.as_mut().ok_or_else(over)?;
                    let person = jam.next_person;
                    let member = jam.members.entry(by.id().to_string()).or_insert(Member {
                        person,
                        sync: Sync::Unknown,
                        heard_at_ms: 0,
                    });
                    member.heard_at_ms = now_ms;
                    let is_news = member.sync != sync;
                    member.sync = sync;
                    if member.person == person {
                        jam.next_person += 1;
                    }
                    if !is_news {
                        return Ok(());
                    }
                }
                JamAct::Leave => {
                    let jam = inner.jam.as_mut().ok_or_else(over)?;
                    jam.forget_member(by.id());
                    let has_songs = inner.requests.iter().any(|e| e.guest_id == by.id());
                    if !has_songs && !inner.is_guest_blocked(by.id(), None) {
                        inner.guests.remove(by.id());
                    }
                }
            }
            if matches!(
                act,
                JamAct::Move { .. } | JamAct::Remove(_) | JamAct::Listening(_) | JamAct::Leave
            ) {
                inner.updated_at_ms = now_ms;
                self.publish_locked(&inner);
                return Ok(());
            }
        }
        let _turn = self.jam_turn.lock().await;
        let command = match act {
            JamAct::Pause => PlayerCommand::Pause,
            JamAct::Resume => PlayerCommand::Resume,
            JamAct::Previous => PlayerCommand::Previous,
            JamAct::Seek(position_ms) => PlayerCommand::Seek(position_ms),
            _ => return self.skip_in_turn().await,
        };
        self.adapter
            .command(command)
            .await
            .map_err(PartyError::from_player_error)
    }

    /// Goes on to the next song: the first one that waits here, or what Spotify has planned.
    async fn skip_in_turn(&self) -> Result<(), PartyError> {
        let snap = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let waiting = {
            let mut inner = self.inner.lock().await;
            inner.sync_requests_with_player(&snap, now_ms);
            let jam = inner.jam.as_ref().ok_or_else(over)?;
            let waiting = inner.requests.iter().find(|entry| jam.waits(entry));
            waiting
                .filter(|_| jam.handed.is_empty())
                .map(|entry| (entry.id, entry.track_uri.clone()))
        };
        let step = match waiting {
            Some((id, uri)) if snap.track.is_none() => Step::Start { id, uri },
            Some((id, uri)) => Step::HandOver {
                id,
                uri,
                then_skip: true,
            },
            None => Step::Skip,
        };
        self.carry_out(step, &snap).await
    }

    /// Plays a song that was just put in front of the others.
    async fn play_now_in_turn(&self, id: u64, uri: String) -> Result<(), PartyError> {
        let is_next = {
            let inner = self.inner.lock().await;
            inner.jam.as_ref().is_some_and(|jam| jam.handed.is_empty())
        };
        if is_next {
            return self.skip_in_turn().await;
        }
        // Spotify already has another one, which would come first.
        let snap = self.adapter.player_snapshot().await;
        self.carry_out(Step::Start { id, uri }, &snap).await
    }

    /// Does what the queue needs now. Returns when to look again, unless something changes.
    pub async fn run_jam(&self) -> Option<Duration> {
        if !self.is_jam() {
            return None;
        }
        let _turn = self.jam_turn.lock().await;
        let snap = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let step = {
            let mut inner = self.inner.lock().await;
            if inner.sync_requests_with_player(&snap, now_ms) {
                self.publish_locked(&inner);
            }
            inner.next_step(&snap, now_ms)
        };
        if let Step::Wait(ms) = step {
            return ms.map(|ms| Duration::from_millis(ms.max(1) as u64));
        }
        if let Err(err) = self.carry_out(step, &snap).await {
            // Most likely Spotify is closed. The song stays where it is.
            let mut inner = self.inner.lock().await;
            if let Some(jam) = &mut inner.jam {
                jam.retry_at_ms = now_ms + RETRY_MS;
            }
            eprintln!("[jam] Spotify did not take the next song: {}", err.message);
        }
        Some(Duration::from_millis(RETRY_MS as u64))
    }

    async fn carry_out(&self, step: Step, snap: &PlayerSnapshot) -> Result<(), PartyError> {
        let command = async |command| {
            let done = self.adapter.command(command).await;
            done.map_err(PartyError::from_player_error)
        };
        match step {
            Step::Wait(_) => Ok(()),
            Step::Skip => command(PlayerCommand::Next).await,
            Step::HandOver { id, uri, then_skip } => {
                self.mark_handed(id, true).await;
                let added = async {
                    if snap.repeat_mode == RepeatMode::Track {
                        command(PlayerCommand::StopRepeatingTrack).await?;
                    }
                    if snap.queued().any(|track| track.uri == uri) {
                        return Ok(());
                    }
                    self.adapter
                        .add_to_queue(uri, None)
                        .await
                        .map(|_| ())
                        .map_err(PartyError::from_player_error)
                };
                if let Err(err) = added.await {
                    self.mark_handed(id, false).await;
                    return Err(err);
                }
                match then_skip {
                    true => command(PlayerCommand::Next).await,
                    false => Ok(()),
                }
            }
            Step::Start { id, uri } => {
                self.mark_handed(id, true).await;
                let started = command(PlayerCommand::Play(uri)).await;
                if started.is_err() {
                    self.mark_handed(id, false).await;
                }
                started
            }
        }
    }

    async fn mark_handed(&self, id: u64, is_handed: bool) {
        let mut guard = self.inner.lock().await;
        let inner = &mut *guard;
        if let Some(jam) = &mut inner.jam {
            jam.handed.retain(|handed| handed.id != id);
            if is_handed {
                let at_ms = Utc::now().timestamp_millis();
                jam.handed.push(Handed { id, at_ms });
                if let Some(entry) = inner.requests.iter().find(|entry| entry.id == id) {
                    jam.app_queue.know(&entry.track_uri, at_ms);
                    jam.dropped.remove(&entry.track_uri);
                }
            }
        }
    }

    /// Adds a song to the queue of the Jam `code`.
    pub async fn jam_queue_track(
        &self,
        code: &str,
        by: By<'_>,
        raw_track: &str,
        hint: GuestTrackMetadataHint,
        play_now: bool,
    ) -> Result<(PublicPartyRequestItem, GuestSelfStatus), PartyError> {
        let uri = parse_spotify_track_uri(raw_track).ok_or_else(|| {
            PartyError::new(
                PartyErrorCode::InvalidInput,
                "Enter a valid Spotify track link or spotify:track: URI",
            )
        })?;
        let guest_name = {
            let inner = self.inner.lock().await;
            if !inner.matches_code(code) || inner.jam.is_none() {
                return Err(over());
            }
            inner.check_song_fits(by, &uri, play_now)?;
            match by {
                By::Host => inner.host_display_name(),
                By::Guest(id) => {
                    let guest = inner.guests.get(id);
                    guest.map_or_else(|| "Guest".to_string(), |guest| guest.name.clone())
                }
            }
        };
        let mut entry = self.describe_track(uri, hint).await;
        entry.guest_id = by.id().to_string();
        entry.guest_name = guest_name;

        let (item, you) = {
            let now_ms = Utc::now().timestamp_millis();
            let mut inner = self.inner.lock().await;
            if !inner.matches_code(code) || inner.jam.is_none() {
                return Err(over());
            }
            // Somebody else may have been faster.
            inner.check_song_fits(by, &entry.track_uri, play_now)?;
            entry.id = inner.next_entry_id;
            entry.queued_at_ms = now_ms;
            inner.next_entry_id = inner.next_entry_id.saturating_add(1);
            let mut item = PublicPartyRequestItem::from(&entry);
            item.is_mine = true;
            let id = entry.id;
            inner.requests.push_back(entry);
            if play_now {
                let jam = inner.jam.as_ref().ok_or_else(over)?;
                let first = inner.requests.iter().find(|entry| jam.waits(entry));
                let first = first.map(|entry| entry.id).filter(|first| *first != id);
                if first.is_some() {
                    inner.move_song(id, first)?;
                }
            }
            while inner.requests.len() > MAX_QUEUE_LOG_ENTRIES {
                inner.requests.pop_front();
            }
            if let Some(guest) = inner.guests.get_mut(by.id()) {
                guest.queued_total = guest.queued_total.saturating_add(1);
                guest.last_queued_at_ms = Some(now_ms);
            }
            inner.updated_at_ms = now_ms;
            self.publish_locked(&inner);
            (item, inner.guest_self_status(by.id(), None, now_ms))
        };
        if play_now {
            let _turn = self.jam_turn.lock().await;
            let uri = item.track_uri.clone();
            if let Err(err) = self.play_now_in_turn(item.id, uri).await {
                // Nobody asked for the song to be played later.
                let mut inner = self.inner.lock().await;
                let _ = inner.remove_song(item.id, By::Host);
                self.publish_locked(&inner);
                return Err(err);
            }
        }
        Ok((item, you))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::party::PartyNetworkInfo;
    use crate::spotify::PlayerTrack;

    const SONG_MS: i64 = 200_000;

    fn uri(name: &str) -> String {
        format!("spotify:track:{name}")
    }

    /// Our Spotify plays `track` and would go on with `next`.
    fn playing(track: &str, position_ms: i64, next: &str, now_ms: i64) -> PlayerSnapshot {
        PlayerSnapshot {
            connected: true,
            active_device_id: Some("phone".to_string()),
            is_playing: true,
            position_ms,
            position_timestamp_ms: now_ms,
            updated_at_ms: now_ms,
            duration_ms: SONG_MS,
            track: Some(PlayerTrack {
                uri: uri(track),
                name: track.to_string(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms: SONG_MS,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            queue_next: vec![PlayerQueueItem {
                uri: uri(next),
                name: next.to_string(),
                artist_name: String::new(),
                album_name: None,
                cover_url: None,
                duration_ms: Some(SONG_MS),
                item_type: "track".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    /// The same with songs the host put into the queue of the Spotify app.
    fn with_queue(track: &str, position_ms: i64, queued: &[&str], now_ms: i64) -> PlayerSnapshot {
        let mut snap = playing(track, position_ms, "Planned", now_ms);
        let planned = snap.queue_next[0].clone();
        let queued_songs = queued.iter().map(|name| PlayerQueueItem {
            is_queued: true,
            uri: uri(name),
            name: name.to_string(),
            ..planned.clone()
        });
        snap.queue_next = queued_songs.chain([planned.clone()]).collect();
        snap.queued = queued.len();
        snap
    }

    fn jam_with(songs: &[&str]) -> PartyInner {
        let mut inner = PartyInner::new(PartyNetworkInfo::default());
        inner.jam = Some(Jam::new(true));
        inner.next_entry_id = songs.len() as u64 + 1;
        inner.requests = (1..)
            .zip(songs)
            .map(|(id, song)| PartyQueueEntry {
                id,
                track_uri: uri(song),
                track_name: song.to_string(),
                artist_name: String::new(),
                album_name: None,
                cover_url: None,
                duration_ms: Some(SONG_MS),
                spotify_url: String::new(),
                guest_id: "r_sam".to_string(),
                guest_name: "Sam".to_string(),
                queued_at_ms: 0,
                status: PartyRequestStatus::Pending,
            })
            .collect();
        inner
    }

    impl PartyInner {
        /// What happens at `now_ms`, when our Spotify says this.
        fn sees(&mut self, snap: &PlayerSnapshot, now_ms: i64) -> Step {
            self.sync_requests_with_player(snap, now_ms);
            self.next_step(snap, now_ms)
        }

        fn hand_over(&mut self, id: u64, at_ms: i64) {
            let jam = self.jam.as_mut().unwrap();
            jam.handed.push(Handed { id, at_ms });
        }

        fn waiting(&self) -> Vec<&str> {
            let waiting = self.requests.iter();
            let waiting = waiting.filter(|e| e.status == PartyRequestStatus::Pending);
            waiting.map(|entry| entry.track_name.as_str()).collect()
        }
    }

    fn app_id(jam: &PartyInner, song: &str) -> u64 {
        let entry = jam.requests.iter().find(|entry| entry.track_name == song);
        entry.unwrap().id
    }

    fn hand_over(id: u64, song: &str, then_skip: bool) -> Step {
        Step::HandOver {
            id,
            uri: uri(song),
            then_skip,
        }
    }

    #[test]
    fn songs_go_to_spotify_before_a_planned_mix_leaves_the_song() {
        let mixed = |position_ms: i64, now_ms: i64| PlayerSnapshot {
            plays_until_ms: Some(150_000),
            ..playing("Own", position_ms, "Planned", now_ms)
        };
        let mut jam = jam_with(&["One"]);
        let early = jam.sees(&mixed(100_000, 0), 0);
        assert_eq!(early, Step::Wait(Some(50_000 - HAND_OVER_MS)));
        assert_eq!(
            jam.sees(&mixed(140_000, 40_000), 40_000),
            hand_over(1, "One", false)
        );
    }

    #[test]
    fn songs_go_to_spotify_shortly_before_they_are_due() {
        let mut jam = jam_with(&["One", "Two"]);
        let early = jam.sees(&playing("Own", 100_000, "Planned", 0), 0);
        assert_eq!(early, Step::Wait(Some(SONG_MS - 100_000 - HAND_OVER_MS)));
        let snap = playing("Own", 195_000, "Planned", 95_000);
        assert_eq!(jam.sees(&snap, 95_000), hand_over(1, "One", false));
        // Only one at a time, so that the others can still be moved.
        jam.hand_over(1, 95_000);
        let snap = playing("Own", 196_000, "One", 96_000);
        assert_eq!(jam.sees(&snap, 96_000), Step::Wait(Some(LOST_AFTER_MS)));
        assert_eq!(
            jam.move_song(1, None).unwrap_err().code,
            PartyErrorCode::Busy
        );

        jam.sees(&playing("One", 0, "Planned", 100_000), 100_000);
        assert_eq!(jam.requests[0].status, PartyRequestStatus::Playing);
        assert_eq!(jam.waiting(), ["Two"]);
        jam.sees(&playing("Planned", 0, "Later", 300_000), 300_000);
        assert_eq!(jam.requests[0].status, PartyRequestStatus::Played);
    }

    #[test]
    fn a_skip_in_the_spotify_app_leads_to_the_queue_too() {
        let mut jam = jam_with(&["One"]);
        jam.sees(&playing("Own", 50_000, "Planned", 0), 0);
        let skipped = playing("Planned", 100, "Later", 1_000);
        assert_eq!(jam.sees(&skipped, 1_000), hand_over(1, "One", true));
        assert!(
            jam.jam.as_ref().unwrap().holds(1_000),
            "nobody else hears it"
        );

        // A mix can leave out the first seconds of the song it goes to.
        let mut jam = jam_with(&["One"]);
        jam.sees(&playing("Own", 50_000, "Planned", 0), 0);
        let mixed = PlayerSnapshot {
            skipped_intro_ms: 9_800,
            ..playing("Planned", 9_900, "Later", 1_000)
        };
        assert_eq!(jam.sees(&mixed, 1_000), hand_over(1, "One", true));

        // What the host picks themselves is what they want to hear.
        let mut jam = jam_with(&["One"]);
        jam.sees(&playing("Own", 50_000, "Planned", 0), 0);
        let picked = playing("Picked", 100, "Later", 1_000);
        assert!(matches!(jam.sees(&picked, 1_000), Step::Wait(Some(_))));
    }

    #[test]
    fn what_the_host_queues_in_spotify_is_in_everyones_queue() {
        let mut jam = jam_with(&["One"]);
        jam.sees(&with_queue("Own", 50_000, &["App", "One"], 0), 0);
        assert_eq!(jam.waiting(), ["One", "App"], "each song once");
        let app = jam.requests.iter().find(|e| e.track_name == "App").unwrap();
        assert_eq!(app.guest_id, HOST_ID);
        // Another device takes over and has lost the queue for a moment.
        jam.sees(&PlayerSnapshot::default(), 1_000);
        jam.sees(&with_queue("Own", 52_000, &["App", "One"], 2_000), 2_000);
        assert_eq!(jam.waiting(), ["One", "App"]);

        let id = app_id(&jam, "App");
        jam.remove_song(id, By::Host).unwrap();
        jam.sees(&with_queue("Own", 53_000, &["App", "One"], 3_000), 3_000);
        assert_eq!(jam.waiting(), ["One"], "it does not come back");
    }

    #[test]
    fn a_song_that_spotify_has_queued_is_not_added_again() {
        let mut jam = jam_with(&[]);
        jam.sees(&with_queue("Own", 50_000, &["One", "Two"], 0), 0);
        // Spotify gets to it by itself.
        let started = with_queue("One", 100, &["Two"], 150_000);
        assert!(matches!(jam.sees(&started, 150_000), Step::Wait(Some(_))));
        assert_eq!(jam.requests[0].status, PartyRequestStatus::Playing);
        assert_eq!(jam.waiting(), ["Two"]);
        assert!(!jam.jam.as_ref().unwrap().holds(150_000));
    }

    #[test]
    fn a_song_that_plays_while_spotify_still_has_it_queued_is_not_added_again() {
        let mut jam = jam_with(&[]);
        jam.sees(&with_queue("Own", 50_000, &["One"], 0), 0);
        jam.sees(&with_queue("One", 100, &["One"], 150_000), 150_000);
        assert_eq!(jam.requests[0].status, PartyRequestStatus::Playing);
        jam.sees(&with_queue("One", 1_100, &["One"], 151_000), 151_000);
        assert_eq!(jam.waiting(), [""; 0]);
    }

    #[test]
    fn everyones_order_counts_more_than_that_of_spotify() {
        let mut jam = jam_with(&[]);
        jam.sees(&with_queue("Own", 50_000, &["One", "Two", "Three"], 0), 0);
        let two = app_id(&jam, "Two");
        jam.move_song(two, Some(app_id(&jam, "One"))).unwrap();
        assert_eq!(jam.waiting(), ["Two", "One", "Three"]);
        let near_end = with_queue("Own", 192_000, &["One", "Two", "Three"], 142_000);
        assert_eq!(jam.sees(&near_end, 142_000), hand_over(two, "Two", false));
        jam.hand_over(two, 142_000);
        // The others are told what they will really hear.
        let next = jam.jam_room(&near_end).unwrap().next;
        assert_eq!(next.map(|song| song.name).as_deref(), Some("Two"));

        let wrong_one = with_queue("One", 100, &["Two", "Three"], 150_000);
        assert_eq!(jam.sees(&wrong_one, 150_000), Step::Skip);
        assert!(jam.jam.as_ref().unwrap().holds(150_000));
        let right_one = with_queue("Two", 100, &["Three"], 150_500);
        jam.sees(&right_one, 150_500);
        assert_eq!(jam.waiting(), ["One", "Three"]);
        assert!(!jam.jam.as_ref().unwrap().holds(150_500));
    }

    #[test]
    fn a_song_that_was_removed_is_skipped_in_spotify() {
        let mut jam = jam_with(&[]);
        jam.sees(&with_queue("Own", 50_000, &["One"], 0), 0);
        jam.remove_song(app_id(&jam, "One"), By::Host).unwrap();
        let snap = with_queue("Own", 60_000, &["One"], 10_000);
        jam.sees(&snap, 10_000);
        let next = jam.jam_room(&snap).unwrap().next;
        assert_eq!(next.map(|song| song.name).as_deref(), Some("Planned"));
        let started = with_queue("One", 100, &[], 150_000);
        assert_eq!(jam.sees(&started, 150_000), Step::Skip);
        assert!(jam.jam.as_ref().unwrap().holds(150_000));
        // From then on it is a song like any other.
        let mut later = playing("Planned", 100, "One", 151_000);
        jam.sees(&later, 151_000);
        later = playing("One", 100, "Later", 351_000);
        assert_eq!(jam.sees(&later, 351_000), Step::Wait(None));
    }

    #[test]
    fn what_the_host_takes_out_of_the_queue_of_spotify_is_gone() {
        let mut jam = jam_with(&[]);
        jam.sees(&with_queue("Own", 50_000, &["One", "Two"], 0), 0);
        jam.sees(&with_queue("Own", 52_000, &["Two"], 2_000), 2_000);
        assert_eq!(jam.waiting(), ["Two"]);
        // Not when another device plays now and knows nothing of the queue.
        let mut elsewhere = with_queue("Own", 54_000, &[], 4_000);
        elsewhere.active_device_id = Some("speaker".to_string());
        jam.sees(&elsewhere, 4_000);
        assert_eq!(jam.waiting(), ["Two"]);
    }

    #[test]
    fn a_song_that_spotify_loses_is_tried_twice() {
        let mut jam = jam_with(&["One"]);
        for (from_ms, is_last) in [(0, false), (10_000, true)] {
            let snap = playing("Own", 192_000, "Planned", from_ms);
            assert_eq!(jam.sees(&snap, from_ms), hand_over(1, "One", false));
            jam.hand_over(1, from_ms);
            let later = from_ms + LOST_AFTER_MS + 1;
            jam.sees(&playing("Own", 100_000, "Planned", later), later);
            let waiting = if is_last { vec![] } else { vec!["One"] };
            assert_eq!(jam.waiting(), waiting);
        }
    }

    #[test]
    fn songs_can_be_moved_and_removed() {
        let mut jam = jam_with(&["One", "Two", "Three"]);
        jam.move_song(3, Some(1)).unwrap();
        assert_eq!(jam.waiting(), ["Three", "One", "Two"]);
        jam.move_song(3, None).unwrap();
        assert_eq!(jam.waiting(), ["One", "Two", "Three"]);
        // Nothing gets in front of what Spotify has already.
        jam.hand_over(1, 0);
        jam.move_song(3, Some(1)).unwrap();
        assert_eq!(jam.waiting(), ["One", "Three", "Two"]);

        jam.remove_song(2, By::Guest("r_sam")).unwrap();
        assert_eq!(jam.waiting(), ["One", "Three"]);
        let not_theirs = jam.remove_song(3, By::Guest("r_kim")).unwrap_err();
        assert_eq!(not_theirs.code, PartyErrorCode::NotAllowed);
        assert!(jam.move_song(9, None).is_err());
    }
}
