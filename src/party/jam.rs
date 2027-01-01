//! A Jam from the host's side: a party whose guests may listen along with a bside of their own.
//!
//! The host's real Spotify queue is the single source of truth. Songs that people add go directly
//! into the host's Spotify queue (and edits/reorders/removals operate on it directly), while this
//! module tracks who added each manually queued song (`added_by` / `is_mine`) and reconciles host
//! edits made in the Spotify app cleanly.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use super::{
    GuestSelfStatus, GuestTrackMetadataHint, MAX_QUEUE_LOG_ENTRIES, PartyError,
    PartyErrorCode, PartyGuestRoomSnapshot, PartyInner, PartyManager, PartyQueueEntry,
    PartyRelayStatus, PartyRequestStatus, PartyStatus, PlayerCommand, PublicPartyRequestItem,
    generate_room_code,
};
use crate::jam::follow::Sync;
use crate::library::model::LIKED_SONGS_URI;
use crate::spotify::player::MAX_QUEUED_AT_ONCE;
use crate::spotify::{
    PlayerQueueItem, PlayerSnapshot, QueueMove, QueueTarget, RepeatMode, SearchTrackItem,
    parse_spotify_track_uri, spotify_track_web_url,
};

/// How many songs can wait in the queue at once.
pub const MAX_WAITING: usize = MAX_QUEUED_AT_ONCE;
/// The host among the people of a Jam.
pub const HOST_PERSON: u32 = 0;
/// Whose songs the host's own ones are.
const HOST_ID: &str = "host";

/// Duration tolerance when matching another release of the same track.
const RELEASE_TOLERANCE_MS: i64 = 3_000;
/// How long a freshly added song stays optimistically attributed before Spotify echoes it back.
const PENDING_GRACE_MS: i64 = 6_000;
/// How long attributions survive a device switch while the new device catches up.
const DEVICE_SWITCH_GRACE_MS: i64 = 60_000;
/// Members report every 20 seconds.
const SILENT_AFTER_MS: i64 = 65_000;
/// Periodic check to prune silent members even when playback is idle.
const HOUSEKEEPING_INTERVAL: Duration = Duration::from_secs(15);

/// Everything somebody in a Jam can do besides adding single songs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JamAct {
    Pause,
    Resume,
    Next,
    Previous,
    Seek(i64),
    PlayContext {
        context_uri: String,
        skip_to_uri: Option<String>,
        skip_to_index: Option<u32>,
        position_ms: Option<i64>,
    },
    PlayQueueItem(QueueTarget),
    QueueAll {
        uri: String,
    },
    Shuffle {
        enabled: bool,
        smart: bool,
    },
    Repeat(RepeatMode),
    /// Legacy move by attribution ID.
    Move {
        id: u64,
        before: Option<u64>,
    },
    /// Full-queue move (supports both manually queued and upcoming context items).
    MoveItem(QueueMove),
    /// Remove a manually queued item by attribution ID and/or `(queue_id, track_uri)`.
    Remove {
        id: Option<u64>,
        queue_id: Option<String>,
        track_uri: Option<String>,
    },
    ClearQueue,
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

/// One upcoming item in the Jam's shared queue (manually queued OR upcoming from host context).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JamQueueItem {
    #[serde(flatten)]
    pub item: PlayerQueueItem,
    /// Attribution ID for manually queued items; `None` for context tracks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    /// Who added this manually queued track; `None` for context tracks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_by: Option<String>,
    /// True if the viewer added this item.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_mine: bool,
}

/// What everyone in a Jam gets to see of it, besides what every party shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JamRoom {
    pub everyone_controls: bool,
    /// Who hears the music, the host first.
    pub people: Vec<JamPerson>,
    /// The song after this one, as soon as that is certain.
    pub next: Option<PlayerQueueItem>,
    /// Who added the currently playing track, if it came from the queue or `play_now`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playing_added_by: Option<String>,
    /// Full upcoming host queue in playback order (manually queued + upcoming context tracks).
    #[serde(default)]
    pub queue: Vec<JamQueueItem>,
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

/// Who added a manually queued song, bound to Spotify's `queue_id` once observed.
#[derive(Debug, Clone)]
struct QueueAttribution {
    id: u64,
    track_uri: String,
    track_name: String,
    artist_name: String,
    album_name: Option<String>,
    cover_url: Option<String>,
    duration_ms: Option<i64>,
    /// Bound once seen in `PlayerSnapshot.queue_next`.
    queue_id: Option<String>,
    guest_id: String,
    guest_name: String,
    added_at_ms: i64,
    seen_in_spotify: bool,
    /// True while the adapter call to add this track is still in flight; allows a concurrent
    /// `follow_jam` to bind `queue_id` to this user without showing a phantom row prematurely.
    in_flight: bool,
}

impl QueueAttribution {
    fn to_queue_item(&self) -> PlayerQueueItem {
        PlayerQueueItem {
            uri: self.track_uri.clone(),
            name: self.track_name.clone(),
            artist_name: self.artist_name.clone(),
            album_name: self.album_name.clone(),
            cover_url: self.cover_url.clone(),
            duration_ms: self.duration_ms,
            item_type: if self.track_uri.starts_with("spotify:episode:") {
                "episode".to_string()
            } else {
                "track".to_string()
            },
            is_queued: true,
            queue_id: self.queue_id.clone(),
            ..Default::default()
        }
    }

    fn to_party_entry(&self, status: PartyRequestStatus) -> PartyQueueEntry {
        PartyQueueEntry {
            id: self.id,
            track_uri: self.track_uri.clone(),
            track_name: self.track_name.clone(),
            artist_name: self.artist_name.clone(),
            album_name: self.album_name.clone(),
            cover_url: self.cover_url.clone(),
            duration_ms: self.duration_ms,
            spotify_url: spotify_track_web_url(&self.track_uri),
            guest_id: self.guest_id.clone(),
            guest_name: self.guest_name.clone(),
            queued_at_ms: self.added_at_ms,
            status,
        }
    }

    fn update_from_spotify(&mut self, item: &PlayerQueueItem) {
        if self.queue_id.is_none() {
            self.queue_id = item.queue_id.clone();
        }
        if !item.name.is_empty() {
            self.track_name = item.name.clone();
        }
        if !item.artist_name.is_empty() {
            self.artist_name = item.artist_name.clone();
        }
        if item.album_name.is_some() {
            self.album_name = item.album_name.clone();
        }
        if item.cover_url.is_some() {
            self.cover_url = item.cover_url.clone();
        }
        if item.duration_ms.is_some() {
            self.duration_ms = item.duration_ms;
        }
        self.seen_in_spotify = true;
        self.in_flight = false;
    }
}

#[derive(Debug, Clone)]
struct PlayingAttribution {
    id: u64,
    track_uri: String,
    track_name: String,
    artist_name: String,
    album_name: Option<String>,
    cover_url: Option<String>,
    duration_ms: Option<i64>,
    guest_id: String,
    guest_name: String,
    queued_at_ms: i64,
}

impl From<&QueueAttribution> for PlayingAttribution {
    fn from(attr: &QueueAttribution) -> Self {
        Self {
            id: attr.id,
            track_uri: attr.track_uri.clone(),
            track_name: attr.track_name.clone(),
            artist_name: attr.artist_name.clone(),
            album_name: attr.album_name.clone(),
            cover_url: attr.cover_url.clone(),
            duration_ms: attr.duration_ms,
            guest_id: attr.guest_id.clone(),
            guest_name: attr.guest_name.clone(),
            queued_at_ms: attr.added_at_ms,
        }
    }
}

impl PlayingAttribution {
    fn to_party_entry(&self) -> PartyQueueEntry {
        PartyQueueEntry {
            id: self.id,
            track_uri: self.track_uri.clone(),
            track_name: self.track_name.clone(),
            artist_name: self.artist_name.clone(),
            album_name: self.album_name.clone(),
            cover_url: self.cover_url.clone(),
            duration_ms: self.duration_ms,
            spotify_url: spotify_track_web_url(&self.track_uri),
            guest_id: self.guest_id.clone(),
            guest_name: self.guest_name.clone(),
            queued_at_ms: self.queued_at_ms,
            status: PartyRequestStatus::Playing,
        }
    }
}

/// The part of a party that only Jams have.
pub(super) struct Jam {
    pub(super) everyone_controls: bool,
    members: HashMap<String, Member>,
    next_person: u32,
    /// Attributions for manually queued tracks (in Spotify queue order, plus any newly added
    /// tracks waiting for Spotify Connect to echo them).
    attributions: Vec<QueueAttribution>,
    /// Attribution for the currently playing track, if it came from the queue or `play_now`.
    now_playing: Option<PlayingAttribution>,
    /// Pending `play_now` / `play_queue_item` attribution waiting for Spotify's track change.
    pending_play: Option<(PlayingAttribution, i64)>,
    /// What the host's Spotify played when we looked last.
    track: Option<String>,
    /// The host's active device when we looked last.
    device: Option<String>,
}

impl Jam {
    fn new(everyone_controls: bool) -> Self {
        Self {
            everyone_controls,
            members: HashMap::new(),
            next_person: HOST_PERSON + 1,
            attributions: Vec::new(),
            now_playing: None,
            pending_play: None,
            track: None,
            device: None,
        }
    }

    fn songs_of_guests(&self) -> Vec<String> {
        let theirs = self.attributions.iter().filter(|song| song.guest_id != HOST_ID);
        theirs.map(|song| song.track_uri.clone()).collect()
    }

    pub(super) fn person_of(&self, guest_id: &str) -> Option<u32> {
        self.members.get(guest_id).map(|member| member.person)
    }

    pub(super) fn forget_member(&mut self, guest_id: &str) {
        self.members.remove(guest_id);
    }

    /// Match each `is_queued` item in `snap.queue_next` to an index in `self.attributions`.
    /// Pass 1 matches by exact `(queue_id, uri)`. Pass 2 matches unbound (`queue_id == None`)
    /// attributions in FIFO order by exact URI first, then by release name+duration.
    fn match_queued_items(&self, queued: &[&PlayerQueueItem]) -> Vec<Option<usize>> {
        let mut slots: Vec<Option<usize>> = vec![None; queued.len()];
        let mut used: HashSet<usize> = HashSet::new();

        // Pass 1: exact queue_id + uri match.
        for (qi, item) in queued.iter().enumerate() {
            if let Some(qid) = item.queue_id.as_deref()
                && let Some(ai) = self.attributions.iter().enumerate().position(|(idx, attr)| {
                    !used.contains(&idx)
                        && attr.queue_id.as_deref() == Some(qid)
                        && attr.track_uri == item.uri
                })
            {
                used.insert(ai);
                slots[qi] = Some(ai);
            }
        }

        // Pass 2a: unbound (or queue_id-less) exact URI match, FIFO.
        for (qi, item) in queued.iter().enumerate() {
            if slots[qi].is_some() {
                continue;
            }
            if let Some(ai) = self.attributions.iter().enumerate().position(|(idx, attr)| {
                !used.contains(&idx)
                    && (attr.queue_id.is_none() || item.queue_id.is_none())
                    && attr.track_uri == item.uri
            }) {
                used.insert(ai);
                slots[qi] = Some(ai);
            }
        }

        // Pass 2b: unbound release match (different country edition of same track), FIFO.
        for (qi, item) in queued.iter().enumerate() {
            if slots[qi].is_some() {
                continue;
            }
            if let Some(ai) = self.attributions.iter().enumerate().position(|(idx, attr)| {
                !used.contains(&idx)
                    && (attr.queue_id.is_none() || item.queue_id.is_none())
                    && is_release_match(
                        &attr.track_uri,
                        &attr.track_name,
                        attr.duration_ms,
                        &item.uri,
                        &item.name,
                        item.duration_ms,
                    )
            }) {
                used.insert(ai);
                slots[qi] = Some(ai);
            }
        }

        slots
    }

    fn room(
        &self,
        host: &str,
        host_image_url: Option<&str>,
        snap: &PlayerSnapshot,
        viewer_id: Option<&str>,
    ) -> JamRoom {
        let host_sync = match (&snap.track, snap.is_playing && !snap.is_paused) {
            (None, _) => Sync::Waiting,
            (_, true) => Sync::InSync,
            (_, false) => Sync::Paused,
        };
        let queue = self.build_queue(host, snap, viewer_id);
        let next = queue
            .first()
            .map(|entry| entry.item.clone())
            .filter(|_| snap.repeat_mode != RepeatMode::Track);
        JamRoom {
            everyone_controls: self.everyone_controls,
            people: vec![JamPerson {
                id: HOST_PERSON,
                name: host.to_string(),
                image_url: host_image_url.map(str::to_string),
                sync: host_sync,
            }],
            next,
            playing_added_by: self
                .now_playing
                .as_ref()
                .map(|playing| playing.guest_name.clone()),
            queue,
        }
    }

    /// Builds the full upcoming queue in playback order: Spotify's `queue_next` (manually queued
    /// tracks with `added_by` / `is_mine` attribution + upcoming context tracks), plus any newly
    /// added tracks not yet echoed by Spotify Connect inserted at the end of the queued section.
    fn build_queue(
        &self,
        host_name: &str,
        snap: &PlayerSnapshot,
        viewer_id: Option<&str>,
    ) -> Vec<JamQueueItem> {
        let queued_items: Vec<&PlayerQueueItem> = snap.queued().collect();
        let slots = self.match_queued_items(&queued_items);
        let matched_attrs: HashSet<usize> = slots.iter().flatten().copied().collect();

        let mut queued_cursor = 0usize;
        let mut out = Vec::with_capacity(snap.queue_next.len() + self.attributions.len());
        let mut last_queued_out_idx: Option<usize> = None;

        for item in &snap.queue_next {
            if item.is_queued {
                let attr = slots
                    .get(queued_cursor)
                    .copied()
                    .flatten()
                    .and_then(|idx| self.attributions.get(idx));
                queued_cursor += 1;
                let (id, added_by, is_mine) = match attr {
                    Some(attr) => (
                        Some(attr.id),
                        Some(attr.guest_name.clone()),
                        viewer_id.is_some_and(|vid| vid == attr.guest_id),
                    ),
                    None => (
                        None,
                        Some(host_name.to_string()),
                        viewer_id.is_some_and(|vid| vid == HOST_ID),
                    ),
                };
                last_queued_out_idx = Some(out.len());
                out.push(JamQueueItem {
                    item: item.clone(),
                    id,
                    added_by,
                    is_mine,
                });
            } else {
                out.push(JamQueueItem {
                    item: item.clone(),
                    id: None,
                    added_by: None,
                    is_mine: false,
                });
            }
        }

        // Optimistically include freshly added tracks not yet echoed by Spotify Connect
        // (excluding in-flight adds whose adapter call has not succeeded yet).
        let pending_insert_at = last_queued_out_idx.map_or(0, |i| i + 1);
        let mut optimistic = Vec::new();
        for (idx, attr) in self.attributions.iter().enumerate() {
            if !matched_attrs.contains(&idx) && !attr.seen_in_spotify && !attr.in_flight {
                optimistic.push(JamQueueItem {
                    item: attr.to_queue_item(),
                    id: Some(attr.id),
                    added_by: Some(attr.guest_name.clone()),
                    is_mine: viewer_id.is_some_and(|vid| vid == attr.guest_id),
                });
            }
        }
        if !optimistic.is_empty() {
            out.splice(pending_insert_at..pending_insert_at, optimistic);
        }

        out
    }
}

fn is_release_match(
    uri_a: &str,
    name_a: &str,
    dur_a: Option<i64>,
    uri_b: &str,
    name_b: &str,
    dur_b: Option<i64>,
) -> bool {
    if uri_a == uri_b {
        return true;
    }
    if name_a.is_empty() || name_b.is_empty() {
        return false;
    }
    let is_as_long = dur_a
        .zip(dur_b)
        .is_none_or(|(a, b)| (a - b).abs() <= RELEASE_TOLERANCE_MS);
    is_as_long && name_a.to_lowercase() == name_b.to_lowercase()
}

pub(crate) fn is_liked_songs_uri(uri: &str) -> bool {
    let uri = uri.trim();
    uri == LIKED_SONGS_URI || (uri.starts_with("spotify:user:") && uri.ends_with(":collection"))
}

impl PartyInner {
    pub(super) fn host_display_name(&self) -> String {
        let name = self.host_name.as_deref().filter(|name| !name.is_empty());
        name.unwrap_or("Host").to_string()
    }

    /// Reconciles the Jam's member list, now-playing attribution, and manual-queue attributions
    /// with the host's real `PlayerSnapshot`. Returns `true` if Jam state changed.
    pub(super) fn follow_jam(&mut self, snap: &PlayerSnapshot, now_ms: i64) -> bool {
        let host_name = self.host_display_name();
        let Some(jam) = &mut self.jam else {
            return false;
        };

        let mut has_changed = false;

        // 1. Prune silent members.
        let before_members = jam.members.len();
        jam.members
            .retain(|_, member| now_ms - member.heard_at_ms < SILENT_AFTER_MS);
        has_changed |= before_members != jam.members.len();

        // 2. Expire stale pending_play.
        if let Some((_, at_ms)) = &jam.pending_play
            && now_ms - *at_ms >= PENDING_GRACE_MS
        {
            jam.pending_play = None;
        }

        let current_uri = snap.track.as_ref().map(|t| t.uri.clone());
        let track_changed = current_uri != jam.track;

        // 3. Reconcile attributions with `snap.queued()`.
        let has_active_device = snap.connected && snap.active_device_id.is_some();
        let is_same_device =
            has_active_device && (jam.device.is_none() || jam.device == snap.active_device_id);

        let before_attr_ids: Vec<(u64, Option<String>)> = jam
            .attributions
            .iter()
            .map(|a| (a.id, a.queue_id.clone()))
            .collect();
        let before_playing_id = jam.now_playing.as_ref().map(|p| p.id);

        if has_active_device {
            let queued_items: Vec<&PlayerQueueItem> = snap.queued().collect();
            let slots = jam.match_queued_items(&queued_items);
            let matched_set: HashSet<usize> = slots.iter().flatten().copied().collect();

            // Promote now-playing attribution if the host's track changed.
            let mut promoted_idx: Option<usize> = None;
            if track_changed {
                has_changed = true;
                if let Some(track) = &snap.track {
                    if jam.pending_play.as_ref().is_some_and(|(p, _)| {
                        is_release_match(
                            &p.track_uri,
                            &p.track_name,
                            p.duration_ms,
                            &track.uri,
                            &track.name,
                            Some(track.duration_ms),
                        )
                    }) {
                        jam.now_playing = jam.pending_play.take().map(|(p, _)| p);
                    } else if let Some(idx) = jam.attributions.iter().enumerate().position(
                        |(idx, attr)| {
                            !matched_set.contains(&idx)
                                && is_release_match(
                                    &attr.track_uri,
                                    &attr.track_name,
                                    attr.duration_ms,
                                    &track.uri,
                                    &track.name,
                                    Some(track.duration_ms),
                                )
                        },
                    ) {
                        promoted_idx = Some(idx);
                        jam.now_playing = Some(PlayingAttribution::from(&jam.attributions[idx]));
                    } else {
                        jam.now_playing = None;
                    }
                } else {
                    jam.now_playing = None;
                }
            }

            // Rebuild attributions in exact Spotify queue order + newly discovered host-app songs
            // + grace-window unconfirmed songs.
            let old_attrs = std::mem::take(&mut jam.attributions);
            let mut old_opts: Vec<Option<QueueAttribution>> =
                old_attrs.into_iter().map(Some).collect();
            if let Some(idx) = promoted_idx {
                old_opts[idx] = None;
            }

            let mut new_attrs = Vec::with_capacity(queued_items.len() + 4);
            for (qi, item) in queued_items.iter().enumerate() {
                if let Some(ai) = slots[qi]
                    && let Some(mut attr) = old_opts[ai].take()
                {
                    attr.update_from_spotify(item);
                    new_attrs.push(attr);
                } else {
                    let id = self.next_entry_id;
                    self.next_entry_id = self.next_entry_id.saturating_add(1);
                    new_attrs.push(QueueAttribution {
                        id,
                        track_uri: item.uri.clone(),
                        track_name: item.name.clone(),
                        artist_name: item.artist_name.clone(),
                        album_name: item.album_name.clone(),
                        cover_url: item.cover_url.clone(),
                        duration_ms: item.duration_ms,
                        queue_id: item.queue_id.clone(),
                        guest_id: HOST_ID.to_string(),
                        guest_name: host_name.clone(),
                        added_at_ms: now_ms,
                        seen_in_spotify: true,
                        in_flight: false,
                    });
                }
            }

            // Retain unmatched attributions only if still in grace window (just queued via API, or
            // transient device switch).
            for attr in old_opts.into_iter().flatten() {
                let in_add_grace = !attr.seen_in_spotify && now_ms - attr.added_at_ms < PENDING_GRACE_MS;
                let in_device_grace =
                    !is_same_device && now_ms - attr.added_at_ms < DEVICE_SWITCH_GRACE_MS;
                if in_add_grace || in_device_grace {
                    new_attrs.push(attr);
                }
            }

            jam.attributions = new_attrs;
            jam.device = snap.active_device_id.clone();
        } else if track_changed {
            has_changed = true;
            if snap.track.is_none() {
                jam.now_playing = None;
            }
        }

        jam.track = current_uri;

        let after_attr_ids: Vec<(u64, Option<String>)> = jam
            .attributions
            .iter()
            .map(|a| (a.id, a.queue_id.clone()))
            .collect();
        let after_playing_id = jam.now_playing.as_ref().map(|p| p.id);
        has_changed |= before_attr_ids != after_attr_ids || before_playing_id != after_playing_id;

        // 4. Keep `self.requests` synchronized for `guest_view().request_ids` & browser guest pages.
        self.sync_jam_requests();

        has_changed
    }

    fn sync_jam_requests(&mut self) {
        let Some(jam) = &self.jam else { return };
        self.requests.clear();
        if let Some(playing) = &jam.now_playing {
            self.requests.push_back(playing.to_party_entry());
        }
        for attr in jam.attributions.iter().take(MAX_QUEUE_LOG_ENTRIES) {
            self.requests
                .push_back(attr.to_party_entry(PartyRequestStatus::Pending));
        }
    }

    pub(super) fn jam_room(
        &self,
        snap: &PlayerSnapshot,
        viewer_id: Option<&str>,
    ) -> Option<JamRoom> {
        let jam = self.jam.as_ref()?;
        let host_image_url = self.host_image_url.as_deref();
        let mut room = jam.room(
            &self.host_display_name(),
            host_image_url,
            snap,
            viewer_id,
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

    /// The attributed queue entries (for `PartyGuestRoomSnapshot.requests` / `you.request_ids`).
    pub(super) fn jam_queue(&self) -> impl Iterator<Item = &PartyQueueEntry> {
        let with = |status| self.requests.iter().filter(move |e| e.status == status);
        with(PartyRequestStatus::Playing)
            .chain(with(PartyRequestStatus::Pending))
            .take(MAX_WAITING)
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

    fn check_song_fits(&self, by: By<'_>, uri: &str, play_now: bool) -> Result<(), PartyError> {
        if play_now {
            self.check_control(by)?;
        }
        if let By::Guest(guest_id) = by
            && self.is_guest_blocked(guest_id, None)
        {
            return Err(removed());
        }
        let jam = self.jam.as_ref().ok_or_else(over)?;
        if jam.attributions.len() >= MAX_WAITING {
            return Err(PartyError::new(
                PartyErrorCode::GuestQueueLimit,
                "The queue is full. Wait for a song to play.",
            ));
        }
        if !play_now && jam.attributions.iter().any(|attr| attr.track_uri == uri) {
            return Err(PartyError::new(
                PartyErrorCode::DuplicateTrack,
                "That song is already in the queue",
            ));
        }
        Ok(())
    }

    fn guest_display_name(&self, by: By<'_>) -> String {
        match by {
            By::Host => self.host_display_name(),
            By::Guest(id) => self
                .guests
                .get(id)
                .map_or_else(|| "Guest".to_string(), |guest| guest.name.clone()),
        }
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
        let snap = self.adapter.player_snapshot().await;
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
        inner.follow_jam(&snap, now_ms);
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

    /// What the guests of a Jam put into our queue that has not played yet.
    pub async fn songs_of_guests(&self) -> Vec<String> {
        let inner = self.inner.lock().await;
        inner.jam.as_ref().map(Jam::songs_of_guests).unwrap_or_default()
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
        // Fast-path member bookkeeping actions without taking `jam_turn`.
        match &act {
            JamAct::Listening(sync) => {
                let now_ms = Utc::now().timestamp_millis();
                let mut inner = self.inner.lock().await;
                if !inner.matches_code(code) || inner.jam.is_none() {
                    return Err(over());
                }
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
                let is_news = member.sync != *sync;
                member.sync = *sync;
                if member.person == person {
                    jam.next_person += 1;
                }
                if is_news {
                    inner.updated_at_ms = now_ms;
                    self.publish_locked(&inner);
                }
                return Ok(());
            }
            JamAct::Leave => {
                let now_ms = Utc::now().timestamp_millis();
                let mut inner = self.inner.lock().await;
                if !inner.matches_code(code) || inner.jam.is_none() {
                    return Err(over());
                }
                let jam = inner.jam.as_mut().ok_or_else(over)?;
                jam.forget_member(by.id());
                let has_songs = inner.requests.iter().any(|e| e.guest_id == by.id());
                if !has_songs && !inner.is_guest_blocked(by.id(), None) {
                    inner.guests.remove(by.id());
                }
                inner.updated_at_ms = now_ms;
                self.publish_locked(&inner);
                return Ok(());
            }
            JamAct::QueueAll { uri } => {
                self.jam_queue_all(code, by, uri).await?;
                return Ok(());
            }
            _ => {}
        }

        let _turn = self.jam_turn.lock().await;
        let snap = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();

        // Validate permissions & compute the exact `PlayerCommand` against the latest snapshot.
        enum Resolved {
            Command(PlayerCommand),
            Remove {
                command: PlayerCommand,
                attr_id: Option<u64>,
            },
            ClearQueue,
        }

        let resolved = {
            let mut inner = self.inner.lock().await;
            if !inner.matches_code(code) || inner.jam.is_none() {
                return Err(over());
            }
            inner.sync_requests_with_player(&snap, now_ms);

            match act {
                JamAct::Pause => {
                    inner.check_control(by)?;
                    Resolved::Command(PlayerCommand::Pause)
                }
                JamAct::Resume => {
                    inner.check_control(by)?;
                    Resolved::Command(PlayerCommand::Resume)
                }
                JamAct::Next => {
                    inner.check_control(by)?;
                    Resolved::Command(PlayerCommand::Next)
                }
                JamAct::Previous => {
                    inner.check_control(by)?;
                    Resolved::Command(PlayerCommand::Previous)
                }
                JamAct::Seek(position_ms) => {
                    inner.check_control(by)?;
                    Resolved::Command(PlayerCommand::Seek(position_ms))
                }
                JamAct::Shuffle { enabled, smart } => {
                    inner.check_control(by)?;
                    Resolved::Command(PlayerCommand::Shuffle { enabled, smart })
                }
                JamAct::Repeat(mode) => {
                    inner.check_control(by)?;
                    Resolved::Command(PlayerCommand::Repeat(mode))
                }
                JamAct::PlayContext {
                    context_uri,
                    skip_to_uri,
                    skip_to_index,
                    position_ms,
                } => {
                    inner.check_control(by)?;
                    let context_uri = context_uri.trim().to_string();
                    if context_uri.is_empty() || !context_uri.starts_with("spotify:") {
                        return Err(PartyError::new(
                            PartyErrorCode::InvalidInput,
                            "Enter a valid Spotify playlist or album URI",
                        ));
                    }
                    if matches!(by, By::Guest(_)) && is_liked_songs_uri(&context_uri) {
                        return Err(PartyError::new(
                            PartyErrorCode::InvalidInput,
                            "You can’t play or queue Liked Songs in someone else’s Jam",
                        ));
                    }
                    if let Some(jam) = &mut inner.jam {
                        jam.pending_play = None;
                    }
                    Resolved::Command(PlayerCommand::PlayContext {
                        context_uri,
                        skip_to_uri,
                        skip_to_index,
                        position_ms,
                    })
                }
                JamAct::PlayQueueItem(target) => {
                    inner.check_control(by)?;
                    if target.uri.trim().is_empty() {
                        return Err(PartyError::new(
                            PartyErrorCode::InvalidInput,
                            "track_uri must not be empty",
                        ));
                    }
                    if let Some(jam) = &mut inner.jam {
                        let attr = target
                            .uid
                            .as_deref()
                            .and_then(|uid| {
                                jam.attributions.iter().find(|a| {
                                    a.queue_id.as_deref() == Some(uid) && a.track_uri == target.uri
                                })
                            })
                            .or_else(|| {
                                let item = snap.queue_next.get(target.index)?;
                                if !item.is_queued || item.uri != target.uri {
                                    return None;
                                }
                                let queued_items: Vec<&PlayerQueueItem> = snap.queued().collect();
                                let queued_pos = snap
                                    .queue_next
                                    .iter()
                                    .take(target.index)
                                    .filter(|t| t.is_queued)
                                    .count();
                                let slots = jam.match_queued_items(&queued_items);
                                slots
                                    .get(queued_pos)
                                    .copied()
                                    .flatten()
                                    .and_then(|ai| jam.attributions.get(ai))
                            });
                        jam.pending_play = attr.map(|a| (PlayingAttribution::from(a), now_ms));
                    }
                    Resolved::Command(PlayerCommand::PlayQueueItem(target))
                }
                JamAct::MoveItem(mv) => {
                    inner.check_control(by)?;
                    Resolved::Command(PlayerCommand::MoveQueueItem(mv))
                }
                JamAct::Move { id, before } => {
                    inner.check_control(by)?;
                    let host_name = inner.host_display_name();
                    let jam = inner.jam.as_ref().ok_or_else(over)?;
                    // Build against the full Jam queue (including freshly added tracks not yet
                    // echoed by Spotify Connect) so a move right after an add succeeds cleanly.
                    let full_queue = jam.build_queue(&host_name, &snap, None);
                    let find_by_id = |target_id: u64| {
                        full_queue
                            .iter()
                            .enumerate()
                            .find(|(_, entry)| entry.id == Some(target_id))
                    };
                    let Some((from_index, from_entry)) = find_by_id(id) else {
                        return Err(gone());
                    };
                    let (to_index, before_queue_id, before_track_uri) = match before {
                        Some(before_id) => {
                            let Some((to_idx, to_entry)) = find_by_id(before_id) else {
                                return Err(gone());
                            };
                            (
                                to_idx,
                                to_entry.item.queue_id.clone(),
                                Some(to_entry.item.uri.clone()),
                            )
                        }
                        None => {
                            let end_of_queued = full_queue
                                .iter()
                                .rposition(|entry| entry.item.is_queued)
                                .map_or(full_queue.len(), |i| i + 1);
                            (end_of_queued, None, None)
                        }
                    };
                    Resolved::Command(PlayerCommand::MoveQueueItem(QueueMove {
                        queue_id: from_entry.item.queue_id.clone(),
                        track_uri: from_entry.item.uri.clone(),
                        from_index,
                        before_queue_id,
                        before_track_uri,
                        to_index,
                    }))
                }
                JamAct::Remove {
                    id,
                    queue_id,
                    track_uri,
                } => {
                    let queue_id = queue_id
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    let track_uri = track_uri
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    if id.is_none() && queue_id.is_none() && track_uri.is_none() {
                        return Err(PartyError::new(
                            PartyErrorCode::InvalidInput,
                            "Provide id or queue_id/track_uri to remove a song",
                        ));
                    }

                    let jam = inner.jam.as_ref().ok_or_else(over)?;
                    let attr = if let Some(target_id) = id {
                        let attr = jam
                            .attributions
                            .iter()
                            .find(|a| a.id == target_id)
                            .ok_or_else(gone)?;
                        Some(attr)
                    } else if let Some(qid) = queue_id.as_deref() {
                        // Strict queue_id lookup so a guest cannot remove someone else's copy of
                        // the same track URI when `everyone_controls == false`.
                        jam.attributions.iter().find(|a| {
                            a.queue_id.as_deref() == Some(qid)
                                && track_uri
                                    .as_deref()
                                    .is_none_or(|uri| a.track_uri == uri)
                        })
                    } else if let Some(uri) = track_uri.as_deref() {
                        // Prefer an attribution belonging to `by` without a distinct queue_id.
                        jam.attributions
                            .iter()
                            .find(|a| a.track_uri == uri && a.guest_id == by.id())
                            .or_else(|| jam.attributions.iter().find(|a| a.track_uri == uri))
                    } else {
                        None
                    };

                    let owns_it = attr.is_some_and(|a| a.guest_id == by.id());
                    if !owns_it {
                        inner.check_control(by)?;
                    } else if let By::Guest(guest_id) = by
                        && inner.is_guest_blocked(guest_id, None)
                    {
                        return Err(removed());
                    }

                    let attr_id = attr.map(|a| a.id);
                    let mut resolved_qid = queue_id
                        .or_else(|| attr.and_then(|a| a.queue_id.clone()));
                    let resolved_uri = track_uri
                        .or_else(|| attr.map(|a| a.track_uri.clone()))
                        .or_else(|| {
                            resolved_qid.as_deref().and_then(|qid| {
                                snap.queued()
                                    .find(|t| t.queue_id.as_deref() == Some(qid))
                                    .map(|t| t.uri.clone())
                            })
                        })
                        .ok_or_else(gone)?;

                    // If we still have no `queue_id`, try to resolve it from `snap.queued()`
                    // without stealing another user's bound `queue_id`.
                    if resolved_qid.is_none() {
                        let claimed_by_other = |qid: &str| {
                            jam.attributions.iter().any(|a| {
                                a.queue_id.as_deref() == Some(qid) && Some(a.id) != attr_id
                            })
                        };
                        resolved_qid = snap
                            .queued()
                            .find(|t| {
                                t.uri == resolved_uri
                                    && t.queue_id
                                        .as_deref()
                                        .is_some_and(|qid| !claimed_by_other(qid))
                            })
                            .and_then(|t| t.queue_id.clone());
                    }

                    // Verify the item is actually a manually queued item (or pending grace).
                    let matching_in_spotify = snap.queued().find(|t| match resolved_qid.as_deref() {
                        Some(qid) => t.queue_id.as_deref() == Some(qid) && t.uri == resolved_uri,
                        None => t.uri == resolved_uri && t.queue_id.is_none(),
                    });
                    if resolved_qid.is_none() && matching_in_spotify.is_none() {
                        if attr.is_some() {
                            return Err(PartyError::new(
                                PartyErrorCode::Busy,
                                "This song is still being added to Spotify. Try again in a moment.",
                            ));
                        }
                        return Err(gone());
                    }

                    Resolved::Remove {
                        command: PlayerCommand::RemoveFromQueue {
                            queue_id: resolved_qid.unwrap_or_default(),
                            track_uri: resolved_uri,
                        },
                        attr_id,
                    }
                }
                JamAct::ClearQueue => {
                    inner.check_control(by)?;
                    Resolved::ClearQueue
                }
                JamAct::Listening(_) | JamAct::Leave | JamAct::QueueAll { .. } => unreachable!(),
            }
        };

        match resolved {
            Resolved::Command(command) => {
                self.adapter
                    .command(command)
                    .await
                    .map_err(PartyError::from_player_error)?;
            }
            Resolved::Remove { command, attr_id } => {
                self.adapter
                    .command(command)
                    .await
                    .map_err(PartyError::from_player_error)?;
                let snap = self.adapter.player_snapshot().await;
                let now_ms = Utc::now().timestamp_millis();
                let mut inner = self.inner.lock().await;
                if let Some(jam) = &mut inner.jam
                    && let Some(id) = attr_id
                {
                    jam.attributions.retain(|a| a.id != id);
                }
                inner.follow_jam(&snap, now_ms);
                inner.updated_at_ms = now_ms;
                self.publish_locked(&inner);
                return Ok(());
            }
            Resolved::ClearQueue => {
                self.adapter
                    .command(PlayerCommand::ClearQueue)
                    .await
                    .map_err(PartyError::from_player_error)?;
                let snap = self.adapter.player_snapshot().await;
                let now_ms = Utc::now().timestamp_millis();
                let mut inner = self.inner.lock().await;
                if let Some(jam) = &mut inner.jam {
                    jam.attributions.clear();
                }
                inner.follow_jam(&snap, now_ms);
                inner.updated_at_ms = now_ms;
                self.publish_locked(&inner);
                return Ok(());
            }
        }

        let snap = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if inner.sync_requests_with_player(&snap, now_ms) {
            self.publish_locked(&inner);
        }
        Ok(())
    }

    /// Reconciles the Jam with the host's Spotify snapshot and prunes silent members.
    pub async fn run_jam(&self) -> Option<Duration> {
        if !self.is_jam() {
            return None;
        }
        let snap = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if inner.sync_requests_with_player(&snap, now_ms) {
            self.publish_locked(&inner);
        }
        Some(HOUSEKEEPING_INTERVAL)
    }

    /// Adds a song directly to the host's Spotify queue (or plays it immediately for `play_now` or
    /// when the host's Spotify is idle).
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
            inner.guest_display_name(by)
        };
        let mut entry = self.describe_track(uri.clone(), hint).await;
        entry.guest_id = by.id().to_string();
        entry.guest_name = guest_name;

        let _turn = self.jam_turn.lock().await;
        let snap = self.adapter.player_snapshot().await;
        let now_ms = Utc::now().timestamp_millis();
        let start_immediately = play_now || snap.track.is_none();

        // Register attribution BEFORE invoking the adapter so any concurrent `follow_jam`
        // triggered by a synchronous snapshot broadcast binds to this user (never `HOST_ID`).
        let id = {
            let mut inner = self.inner.lock().await;
            if !inner.matches_code(code) || inner.jam.is_none() {
                return Err(over());
            }
            inner.sync_requests_with_player(&snap, now_ms);
            inner.check_song_fits(by, &entry.track_uri, play_now)?;
            let id = inner.next_entry_id;
            inner.next_entry_id = inner.next_entry_id.saturating_add(1);
            entry.id = id;
            entry.queued_at_ms = now_ms;
            if let Some(jam) = &mut inner.jam {
                if start_immediately {
                    let playing = PlayingAttribution {
                        id: entry.id,
                        track_uri: entry.track_uri.clone(),
                        track_name: entry.track_name.clone(),
                        artist_name: entry.artist_name.clone(),
                        album_name: entry.album_name.clone(),
                        cover_url: entry.cover_url.clone(),
                        duration_ms: entry.duration_ms,
                        guest_id: entry.guest_id.clone(),
                        guest_name: entry.guest_name.clone(),
                        queued_at_ms: now_ms,
                    };
                    jam.pending_play = Some((playing, now_ms));
                } else {
                    jam.attributions.push(QueueAttribution {
                        id: entry.id,
                        track_uri: entry.track_uri.clone(),
                        track_name: entry.track_name.clone(),
                        artist_name: entry.artist_name.clone(),
                        album_name: entry.album_name.clone(),
                        cover_url: entry.cover_url.clone(),
                        duration_ms: entry.duration_ms,
                        queue_id: None,
                        guest_id: entry.guest_id.clone(),
                        guest_name: entry.guest_name.clone(),
                        added_at_ms: now_ms,
                        seen_in_spotify: false,
                        in_flight: true,
                    });
                }
            }
            inner.sync_jam_requests();
            id
        };

        let send_result = if play_now {
            self.adapter
                .command(PlayerCommand::PlayNow(entry.track_uri.clone()))
                .await
        } else if snap.track.is_none() {
            self.adapter
                .command(PlayerCommand::Play(entry.track_uri.clone()))
                .await
        } else {
            self.adapter
                .add_to_queue(entry.track_uri.clone(), None)
                .await
                .map(|_| ())
        };
        if let Err(err) = send_result {
            // Roll back pre-registered attribution on adapter failure.
            let mut inner = self.inner.lock().await;
            if let Some(jam) = &mut inner.jam {
                if start_immediately {
                    if jam.pending_play.as_ref().is_some_and(|(p, _)| p.id == id) {
                        jam.pending_play = None;
                    }
                    if jam.now_playing.as_ref().is_some_and(|p| p.id == id) {
                        jam.now_playing = None;
                    }
                } else {
                    jam.attributions.retain(|a| a.id != id);
                }
            }
            inner.sync_jam_requests();
            return Err(PartyError::from_player_error(err));
        }

        let after_snap = self.adapter.player_snapshot().await;
        let after_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.matches_code(code) || inner.jam.is_none() {
            return Err(over());
        }

        let mut item = PublicPartyRequestItem::from(&entry);
        item.is_mine = true;

        if let Some(jam) = &mut inner.jam
            && let Some(attr) = jam.attributions.iter_mut().find(|a| a.id == id)
        {
            attr.in_flight = false;
            attr.added_at_ms = after_ms;
        }
        if let Some(guest) = inner.guests.get_mut(by.id()) {
            guest.queued_total = guest.queued_total.saturating_add(1);
            guest.last_queued_at_ms = Some(after_ms);
        }
        inner.follow_jam(&after_snap, after_ms);
        // If `after_snap.track` already matched while `jam.track` was updated concurrently,
        // promote `pending_play` so `added_by` is never lost.
        if start_immediately
            && let Some(jam) = &mut inner.jam
            && let Some(track) = &after_snap.track
            && jam.pending_play.as_ref().is_some_and(|(p, _)| {
                p.id == id
                    && is_release_match(
                        &p.track_uri,
                        &p.track_name,
                        p.duration_ms,
                        &track.uri,
                        &track.name,
                        Some(track.duration_ms),
                    )
            })
            && let Some((pending, _)) = jam.pending_play.take()
        {
            jam.now_playing = Some(pending);
            inner.sync_jam_requests();
        }
        inner.updated_at_ms = after_ms;
        self.publish_locked(&inner);
        let you = inner.guest_self_status(by.id(), None, after_ms);
        Ok((item, you))
    }

    /// Queues an entire album or playlist onto the host's Spotify queue.
    /// Returns `(added, total)`.
    pub async fn jam_queue_all(
        &self,
        code: &str,
        by: By<'_>,
        raw_uri: &str,
    ) -> Result<(usize, usize), PartyError> {
        let uri = raw_uri.trim().to_string();
        if uri.is_empty() || !uri.starts_with("spotify:") {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "Enter a valid Spotify playlist or album URI",
            ));
        }
        if matches!(by, By::Guest(_)) && is_liked_songs_uri(&uri) {
            return Err(PartyError::new(
                PartyErrorCode::InvalidInput,
                "You can’t play or queue Liked Songs in someone else’s Jam",
            ));
        }

        let _turn = self.jam_turn.lock().await;
        let (guest_name, existing_ids) = {
            let inner = self.inner.lock().await;
            if !inner.matches_code(code) || inner.jam.is_none() {
                return Err(over());
            }
            inner.check_control(by)?;
            let existing_ids: HashSet<u64> = inner
                .jam
                .as_ref()
                .map(|jam| jam.attributions.iter().map(|a| a.id).collect())
                .unwrap_or_default();
            (inner.guest_display_name(by), existing_ids)
        };

        let (songs, total) = self
            .adapter
            .queue_all(uri)
            .await
            .map_err(PartyError::from_player_error)?;

        let added = songs.len();
        let after_snap = self.adapter.player_snapshot().await;
        let after_ms = Utc::now().timestamp_millis();
        let mut inner = self.inner.lock().await;
        if !inner.matches_code(code) || inner.jam.is_none() {
            return Err(over());
        }
        let mut claimed: HashSet<u64> = HashSet::new();
        for track_uri in songs {
            // If a concurrent `follow_jam` already created a HOST_ID attribution for this newly
            // queued track while `adapter.queue_all` ran, re-attribute it in place to `by`.
            let reclaimed = inner.jam.as_mut().and_then(|jam| {
                jam.attributions.iter_mut().find(|attr| {
                    !existing_ids.contains(&attr.id)
                        && !claimed.contains(&attr.id)
                        && attr.guest_id == HOST_ID
                        && attr.track_uri == track_uri
                })
            });
            if let Some(attr) = reclaimed {
                attr.guest_id = by.id().to_string();
                attr.guest_name = guest_name.clone();
                claimed.insert(attr.id);
            } else {
                let id = inner.next_entry_id;
                inner.next_entry_id = inner.next_entry_id.saturating_add(1);
                if let Some(jam) = &mut inner.jam {
                    jam.attributions.push(QueueAttribution {
                        id,
                        track_uri,
                        track_name: String::new(),
                        artist_name: String::new(),
                        album_name: None,
                        cover_url: None,
                        duration_ms: None,
                        queue_id: None,
                        guest_id: by.id().to_string(),
                        guest_name: guest_name.clone(),
                        added_at_ms: after_ms,
                        seen_in_spotify: false,
                        in_flight: false,
                    });
                }
            }
        }
        if let Some(guest) = inner.guests.get_mut(by.id()) {
            guest.queued_total = guest.queued_total.saturating_add(added as u32);
            guest.last_queued_at_ms = Some(after_ms);
        }
        inner.follow_jam(&after_snap, after_ms);
        inner.updated_at_ms = after_ms;
        self.publish_locked(&inner);
        Ok((added, total))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::party::PartyNetworkInfo;
    use crate::spotify::{PlayerContext, PlayerTrack};

    const SONG_MS: i64 = 200_000;

    fn uri(name: &str) -> String {
        format!("spotify:track:{name}")
    }

    fn item(name: &str, is_queued: bool, queue_id: Option<&str>) -> PlayerQueueItem {
        PlayerQueueItem {
            uri: uri(name),
            name: name.to_string(),
            artist_name: "Artist".to_string(),
            album_name: Some("Album".to_string()),
            cover_url: None,
            duration_ms: Some(SONG_MS),
            item_type: "track".to_string(),
            is_queued,
            queue_id: queue_id.map(str::to_string),
            context_uid: (!is_queued).then(|| format!("ctx_{name}")),
            ..Default::default()
        }
    }

    fn snapshot(
        track: Option<&str>,
        queued: &[(&str, Option<&str>)],
        context: &[&str],
        now_ms: i64,
    ) -> PlayerSnapshot {
        let mut queue_next: Vec<PlayerQueueItem> = queued
            .iter()
            .map(|(name, qid)| item(name, true, *qid))
            .collect();
        queue_next.extend(context.iter().map(|name| item(name, false, None)));
        PlayerSnapshot {
            connected: true,
            active_device_id: Some("phone".to_string()),
            is_playing: track.is_some(),
            position_ms: 10_000,
            position_timestamp_ms: now_ms,
            updated_at_ms: now_ms,
            duration_ms: SONG_MS,
            context: Some(PlayerContext {
                uri: "spotify:playlist:test".to_string(),
                name: Some("Test Playlist".to_string()),
                context_type: "playlist".to_string(),
                image_url: None,
            }),
            track: track.map(|t| PlayerTrack {
                uri: uri(t),
                name: t.to_string(),
                artists: Vec::new(),
                all_artists: "Artist".to_string(),
                album: None,
                cover_url: None,
                duration_ms: SONG_MS,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            queued: queued.len(),
            queue_next,
            ..Default::default()
        }
    }

    fn jam_inner() -> PartyInner {
        let mut inner = PartyInner::new(PartyNetworkInfo::default());
        inner.jam = Some(Jam::new(true));
        inner
    }

    fn add_attr(inner: &mut PartyInner, song: &str, guest_id: &str, guest_name: &str, now_ms: i64) -> u64 {
        let id = inner.next_entry_id;
        inner.next_entry_id += 1;
        inner.jam.as_mut().unwrap().attributions.push(QueueAttribution {
            id,
            track_uri: uri(song),
            track_name: song.to_string(),
            artist_name: "Artist".to_string(),
            album_name: None,
            cover_url: None,
            duration_ms: Some(SONG_MS),
            queue_id: None,
            guest_id: guest_id.to_string(),
            guest_name: guest_name.to_string(),
            added_at_ms: now_ms,
            seen_in_spotify: false,
            in_flight: false,
        });
        id
    }

    #[test]
    fn exposes_full_queue_with_attribution_and_context_tracks() {
        let mut inner = jam_inner();
        let sam_id = add_attr(&mut inner, "One", "r_sam", "Sam", 0);
        let snap = snapshot(
            Some("Now"),
            &[("One", Some("q1")), ("HostSong", Some("q2"))],
            &["Ctx1", "Ctx2"],
            1_000,
        );
        inner.follow_jam(&snap, 1_000);
        let room = inner.jam_room(&snap, Some("r_sam")).unwrap();

        assert_eq!(room.queue.len(), 4);
        assert_eq!(room.queue[0].item.name, "One");
        assert!(room.queue[0].item.is_queued);
        assert_eq!(room.queue[0].id, Some(sam_id));
        assert_eq!(room.queue[0].added_by.as_deref(), Some("Sam"));
        assert!(room.queue[0].is_mine);

        assert_eq!(room.queue[1].item.name, "HostSong");
        assert!(room.queue[1].item.is_queued);
        assert_eq!(room.queue[1].added_by.as_deref(), Some("Host"));
        assert!(!room.queue[1].is_mine);

        assert_eq!(room.queue[2].item.name, "Ctx1");
        assert!(!room.queue[2].item.is_queued);
        assert_eq!(room.queue[2].id, None);
        assert_eq!(room.queue[2].added_by, None);
        assert!(!room.queue[2].is_mine);

        assert_eq!(room.queue[3].item.name, "Ctx2");
        assert!(!room.queue[3].item.is_queued);
        assert_eq!(room.next.as_ref().map(|n| n.name.as_str()), Some("One"));
        // These go with the guests. What the host queued stays.
        assert_eq!(inner.jam.as_ref().unwrap().songs_of_guests(), [uri("One")]);
    }

    #[test]
    fn binds_queue_ids_for_duplicate_uris_and_tracks_now_playing() {
        let mut inner = jam_inner();
        let sam_id = add_attr(&mut inner, "Dup", "r_sam", "Sam", 0);
        let kim_id = add_attr(&mut inner, "Dup", "r_kim", "Kim", 10);

        let snap1 = snapshot(
            Some("Now"),
            &[("Dup", Some("q1")), ("Dup", Some("q2"))],
            &["Ctx1"],
            1_000,
        );
        inner.follow_jam(&snap1, 1_000);
        let room1 = inner.jam_room(&snap1, Some("r_sam")).unwrap();
        assert_eq!(room1.queue[0].id, Some(sam_id));
        assert_eq!(room1.queue[0].added_by.as_deref(), Some("Sam"));
        assert_eq!(room1.queue[0].item.queue_id.as_deref(), Some("q1"));
        assert_eq!(room1.queue[1].id, Some(kim_id));
        assert_eq!(room1.queue[1].added_by.as_deref(), Some("Kim"));
        assert_eq!(room1.queue[1].item.queue_id.as_deref(), Some("q2"));

        // Host reorders q2 before q1 in the Spotify app: attribution travels with queue_id.
        let snap2 = snapshot(
            Some("Now"),
            &[("Dup", Some("q2")), ("Dup", Some("q1"))],
            &["Ctx1"],
            2_000,
        );
        inner.follow_jam(&snap2, 2_000);
        let room2 = inner.jam_room(&snap2, Some("r_kim")).unwrap();
        assert_eq!(room2.queue[0].id, Some(kim_id));
        assert_eq!(room2.queue[0].added_by.as_deref(), Some("Kim"));
        assert!(room2.queue[0].is_mine);
        assert_eq!(room2.queue[1].id, Some(sam_id));
        assert_eq!(room2.queue[1].added_by.as_deref(), Some("Sam"));
        assert!(!room2.queue[1].is_mine);

        // Spotify starts playing q2 (Kim's copy); q1 (Sam's copy) remains queued.
        let snap3 = snapshot(Some("Dup"), &[("Dup", Some("q1"))], &["Ctx1"], 10_000);
        inner.follow_jam(&snap3, 10_000);
        let room3 = inner.jam_room(&snap3, Some("r_sam")).unwrap();
        assert_eq!(room3.playing_added_by.as_deref(), Some("Kim"));
        assert_eq!(room3.queue[0].id, Some(sam_id));
        assert_eq!(room3.queue[0].added_by.as_deref(), Some("Sam"));
        assert!(room3.queue[0].is_mine);
    }

    #[test]
    fn host_removing_song_in_spotify_app_removes_it_from_jam() {
        let mut inner = jam_inner();
        add_attr(&mut inner, "One", "r_sam", "Sam", 0);
        add_attr(&mut inner, "Two", "r_kim", "Kim", 10);

        let snap1 = snapshot(
            Some("Now"),
            &[("One", Some("q1")), ("Two", Some("q2"))],
            &["Ctx1"],
            1_000,
        );
        inner.follow_jam(&snap1, 1_000);

        // Host removes One in Spotify app on the same device.
        let snap2 = snapshot(Some("Now"), &[("Two", Some("q2"))], &["Ctx1"], 2_000);
        inner.follow_jam(&snap2, 2_000);
        let room = inner.jam_room(&snap2, None).unwrap();
        assert_eq!(room.queue.len(), 2);
        assert_eq!(room.queue[0].item.name, "Two");
        assert_eq!(room.queue[0].added_by.as_deref(), Some("Kim"));
        assert_eq!(room.queue[1].item.name, "Ctx1");
    }

    #[test]
    fn optimistic_pending_attribution_survives_until_spotify_echoes_then_dedupes() {
        let mut inner = jam_inner();
        let snap1 = snapshot(Some("Now"), &[], &["Ctx1"], 1_000);
        inner.follow_jam(&snap1, 1_000);

        // Sam adds "One", Spotify hasn't echoed yet.
        let id = add_attr(&mut inner, "One", "r_sam", "Sam", 1_500);
        inner.follow_jam(&snap1, 2_000);
        let room = inner.jam_room(&snap1, Some("r_sam")).unwrap();
        assert_eq!(room.queue.len(), 2);
        assert_eq!(room.queue[0].item.name, "One");
        assert_eq!(room.queue[0].id, Some(id));
        assert!(room.queue[0].item.is_queued);
        assert_eq!(room.queue[1].item.name, "Ctx1");

        // Spotify echoes "One" with queue_id q1: no duplicate, ID preserved.
        let snap2 = snapshot(Some("Now"), &[("One", Some("q1"))], &["Ctx1"], 2_500);
        inner.follow_jam(&snap2, 2_500);
        let room2 = inner.jam_room(&snap2, Some("r_sam")).unwrap();
        assert_eq!(room2.queue.len(), 2);
        assert_eq!(room2.queue[0].id, Some(id));
        assert_eq!(room2.queue[0].item.queue_id.as_deref(), Some("q1"));
    }

    #[test]
    fn device_switch_preserves_attributions_briefly() {
        let mut inner = jam_inner();
        add_attr(&mut inner, "One", "r_sam", "Sam", 0);
        let snap1 = snapshot(Some("Now"), &[("One", Some("q1"))], &[], 1_000);
        inner.follow_jam(&snap1, 1_000);

        // Another device takes over with momentarily empty queue.
        let mut elsewhere = snapshot(Some("Now"), &[], &[], 2_000);
        elsewhere.active_device_id = Some("speaker".to_string());
        inner.follow_jam(&elsewhere, 2_000);
        assert_eq!(inner.jam.as_ref().unwrap().attributions.len(), 1);

        // Device catches up and shows the queue again.
        let mut caught_up = snapshot(Some("Now"), &[("One", Some("q1"))], &[], 3_000);
        caught_up.active_device_id = Some("speaker".to_string());
        inner.follow_jam(&caught_up, 3_000);
        let room = inner.jam_room(&caught_up, Some("r_sam")).unwrap();
        assert_eq!(room.queue[0].added_by.as_deref(), Some("Sam"));
    }

    #[test]
    fn liked_songs_uri_is_detected() {
        assert!(is_liked_songs_uri(LIKED_SONGS_URI));
        assert!(is_liked_songs_uri("spotify:user:alice:collection"));
        assert!(!is_liked_songs_uri("spotify:playlist:abc"));
        assert!(!is_liked_songs_uri("spotify:album:xyz"));
    }

    mod concurrency_tests {
        use std::sync::{Arc, Mutex as StdMutex};

        use super::*;
        use crate::listen_along::BoxFuture;
        use crate::party::PartyPlayerAdapter;
        use crate::spotify::PlayerError;

        /// Adapter that updates its snapshot and triggers a concurrent `run_jam()` BEFORE
        /// returning from `add_to_queue` / `queue_all` / `command(PlayNow)`, mirroring real
        /// `PlayerHub` / `DemoPlayer` snapshot broadcast timing.
        struct RacingAdapter {
            snap: StdMutex<PlayerSnapshot>,
            next_qid: StdMutex<u64>,
            party: StdMutex<Option<Arc<PartyManager>>>,
            fail_next: StdMutex<bool>,
            skip_echo_on_add: StdMutex<bool>,
        }

        impl RacingAdapter {
            fn new(initial: PlayerSnapshot) -> Arc<Self> {
                Arc::new(Self {
                    snap: StdMutex::new(initial),
                    next_qid: StdMutex::new(1),
                    party: StdMutex::new(None),
                    fail_next: StdMutex::new(false),
                    skip_echo_on_add: StdMutex::new(false),
                })
            }

            fn attach(&self, party: Arc<PartyManager>) {
                *self.party.lock().unwrap() = Some(party);
            }

            fn push_queued_item(&self, track_uri: &str) -> String {
                let mut qid_guard = self.next_qid.lock().unwrap();
                let qid = format!("q{}", *qid_guard);
                *qid_guard += 1;
                let name = track_uri.trim_start_matches("spotify:track:").to_string();
                let mut snap = self.snap.lock().unwrap();
                let insert_at = snap
                    .queue_next
                    .iter()
                    .rposition(|i| i.is_queued)
                    .map_or(0, |i| i + 1);
                snap.queue_next.insert(
                    insert_at,
                    PlayerQueueItem {
                        uri: track_uri.to_string(),
                        name,
                        artist_name: "Artist".to_string(),
                        duration_ms: Some(SONG_MS),
                        item_type: "track".to_string(),
                        is_queued: true,
                        queue_id: Some(qid.clone()),
                        ..Default::default()
                    },
                );
                snap.queued += 1;
                qid
            }
        }

        impl PartyPlayerAdapter for RacingAdapter {
            fn add_to_queue(
                &self,
                track_uri: String,
                _device_id: Option<String>,
            ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>> {
                Box::pin(async move {
                    if *self.fail_next.lock().unwrap() {
                        *self.fail_next.lock().unwrap() = false;
                        return Err(PlayerError::no_active_device("closed"));
                    }
                    if !*self.skip_echo_on_add.lock().unwrap() {
                        self.push_queued_item(&track_uri);
                    }
                    // Simulate concurrent `run_jam()` running BEFORE `add_to_queue` returns.
                    let party = self.party.lock().unwrap().clone();
                    if let Some(party) = party {
                        let _ = party.run_jam().await;
                    }
                    let snap = self.snap.lock().unwrap().clone();
                    Ok((track_uri, snap))
                })
            }

            fn queue_all(
                &self,
                _uri: String,
            ) -> BoxFuture<'_, Result<(Vec<String>, usize), PlayerError>> {
                Box::pin(async move {
                    let tracks = vec![
                        "spotify:track:1111111111111111111111".to_string(),
                        "spotify:track:2222222222222222222222".to_string(),
                    ];
                    for t in &tracks {
                        self.push_queued_item(t);
                    }
                    // Simulate concurrent `run_jam()` running BEFORE `queue_all` returns.
                    let party = self.party.lock().unwrap().clone();
                    if let Some(party) = party {
                        let _ = party.run_jam().await;
                    }
                    let total = tracks.len();
                    Ok((tracks, total))
                })
            }

            fn search_tracks(
                &self,
                _query: String,
                _limit: usize,
            ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>> {
                Box::pin(async { Ok(Vec::new()) })
            }

            fn lookup_track(
                &self,
                _track_uri: String,
            ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>> {
                Box::pin(async { Ok(None) })
            }

            fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
                Box::pin(async move { self.snap.lock().unwrap().clone() })
            }

            fn command(&self, command: PlayerCommand) -> BoxFuture<'_, Result<(), PlayerError>> {
                Box::pin(async move {
                    if let PlayerCommand::PlayNow(uri) = command {
                        let name = uri.trim_start_matches("spotify:track:").to_string();
                        {
                            let mut snap = self.snap.lock().unwrap();
                            snap.track = Some(PlayerTrack {
                                uri,
                                name,
                                artists: Vec::new(),
                                all_artists: "Artist".to_string(),
                                album: None,
                                cover_url: None,
                                duration_ms: SONG_MS,
                                item_type: "track".to_string(),
                                spotify_url: String::new(),
                            });
                        }
                        // Simulate concurrent `run_jam()` observing track change before return.
                        let party = self.party.lock().unwrap().clone();
                        if let Some(party) = party {
                            let _ = party.run_jam().await;
                        }
                    }
                    Ok(())
                })
            }
        }

        #[tokio::test]
        async fn concurrent_snapshot_during_queue_and_play_now_preserves_guest_attribution() {
            let initial = snapshot(Some("Now"), &[], &["Ctx1"], 1_000);
            let adapter = RacingAdapter::new(initial);
            let party = Arc::new(PartyManager::new(
                Arc::clone(&adapter) as Arc<dyn PartyPlayerAdapter>,
                PartyNetworkInfo::default(),
            ));
            adapter.attach(Arc::clone(&party));

            party.start_jam(Some("Host".into()), None).await.unwrap();
            let code = party.jam_code().await.unwrap();
            party
                .guest_room_snapshot(&code, "r_sam", Some("Sam"), None)
                .await
                .unwrap();
            party.jam_listen(&code, "r_sam", None).await.unwrap();

            // 1. Single track queued by Sam while concurrent `run_jam` sees the echo mid-call.
            let song_a = "spotify:track:aaaaaaaaaaaaaaaaaaaaaa";
            party
                .jam_queue_track(
                    &code,
                    By::Guest("r_sam"),
                    song_a,
                    GuestTrackMetadataHint::default(),
                    false,
                )
                .await
                .unwrap();
            let hosting = party.jam_hosting().await.unwrap();
            let q = &hosting.room.jam.as_ref().unwrap().queue;
            assert_eq!(q.len(), 2, "no duplicate: {q:?}");
            assert_eq!(q[0].item.uri, song_a);
            assert_eq!(q[0].added_by.as_deref(), Some("Sam"));
            assert_eq!(q[0].item.queue_id.as_deref(), Some("q1"));

            // 2. Album queued by Sam via `jam_queue_all` while concurrent `run_jam` sees echoes.
            let (added, total) = party
                .jam_queue_all(&code, By::Guest("r_sam"), "spotify:album:test")
                .await
                .unwrap();
            assert_eq!((added, total), (2, 2));
            let hosting = party.jam_hosting().await.unwrap();
            let q = &hosting.room.jam.as_ref().unwrap().queue;
            assert_eq!(q.len(), 4, "no duplicates: {q:?}");
            assert_eq!(q[1].added_by.as_deref(), Some("Sam"));
            assert_eq!(q[1].item.queue_id.as_deref(), Some("q2"));
            assert_eq!(q[2].added_by.as_deref(), Some("Sam"));
            assert_eq!(q[2].item.queue_id.as_deref(), Some("q3"));
            assert!(!q[3].item.is_queued);

            // 3. `play_now` by Sam while concurrent `run_jam` sees track change mid-call.
            let song_now = "spotify:track:bbbbbbbbbbbbbbbbbbbbbb";
            party
                .jam_queue_track(
                    &code,
                    By::Guest("r_sam"),
                    song_now,
                    GuestTrackMetadataHint::default(),
                    true,
                )
                .await
                .unwrap();
            let hosting = party.jam_hosting().await.unwrap();
            assert_eq!(
                hosting
                    .room
                    .jam
                    .as_ref()
                    .unwrap()
                    .playing_added_by
                    .as_deref(),
                Some("Sam")
            );

            // 4. Adapter failure rolls back pre-registered attribution cleanly.
            *adapter.fail_next.lock().unwrap() = true;
            let song_fail = "spotify:track:cccccccccccccccccccccc";
            assert!(
                party
                    .jam_queue_track(
                        &code,
                        By::Guest("r_sam"),
                        song_fail,
                        GuestTrackMetadataHint::default(),
                        false,
                    )
                    .await
                    .is_err()
            );
            let hosting = party.jam_hosting().await.unwrap();
            assert!(
                !hosting
                    .room
                    .jam
                    .as_ref()
                    .unwrap()
                    .queue
                    .iter()
                    .any(|item| item.item.uri == song_fail)
            );
        }

        #[tokio::test]
        async fn removing_unconfirmed_track_without_queue_id_returns_busy_and_keeps_attribution() {
            let initial = snapshot(Some("Now"), &[], &[], 1_000);
            let adapter = RacingAdapter::new(initial);
            *adapter.skip_echo_on_add.lock().unwrap() = true;
            let party = Arc::new(PartyManager::new(
                Arc::clone(&adapter) as Arc<dyn PartyPlayerAdapter>,
                PartyNetworkInfo::default(),
            ));
            adapter.attach(Arc::clone(&party));

            party.start_jam(Some("Host".into()), None).await.unwrap();
            let code = party.jam_code().await.unwrap();
            party
                .guest_room_snapshot(&code, "r_sam", Some("Sam"), None)
                .await
                .unwrap();
            party.jam_listen(&code, "r_sam", None).await.unwrap();

            let song_a = "spotify:track:dddddddddddddddddddddd";
            let (entry, _) = party
                .jam_queue_track(
                    &code,
                    By::Guest("r_sam"),
                    song_a,
                    GuestTrackMetadataHint::default(),
                    false,
                )
                .await
                .unwrap();

            // Spotify hasn't echoed `queue_id` yet -> Busy, attribution preserved.
            let err = party
                .jam_act(
                    &code,
                    By::Guest("r_sam"),
                    JamAct::Remove {
                        id: Some(entry.id),
                        queue_id: None,
                        track_uri: Some(song_a.to_string()),
                    },
                )
                .await
                .unwrap_err();
            assert_eq!(err.code, PartyErrorCode::Busy);
            let hosting = party.jam_hosting().await.unwrap();
            let q = &hosting.room.jam.as_ref().unwrap().queue;
            assert_eq!(q.len(), 1);
            assert_eq!(q[0].added_by.as_deref(), Some("Sam"));
        }
    }
}
