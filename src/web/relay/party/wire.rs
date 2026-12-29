//! What a relay and the bside of a party's host tell each other: JSON text messages over one
//! WebSocket that the host opens.
//!
//! The relay cannot send requests, only the [`GuestAction`]s below, so the worst relay can do no
//! more than a guest. Everything a guest gets to see is one of these types too. Texts are cut and
//! addresses checked on both sides, because neither knows who is at the other end.
//!
//! People update bside when they like, so fields may only be added, with a default. Both sides
//! skip messages of a type they do not know.

use std::net::IpAddr;

use serde::{Deserialize, Serialize};

use crate::jam::follow::Sync;
use crate::party::jam::{JamAct, JamPerson, JamQueueItem, JamRoom};
use crate::party::{
    GuestTrackMetadataHint, PartyGuestRoomSnapshot, PartyGuestView, PartyRequestStatus,
    PartyStatus, PlayerCommand, PublicPartyRequestItem,
};
use crate::spotify::{
    NamedUri, PlayerContext, PlayerQueueItem, QueueMove, QueueTarget, RepeatMode, SearchTrackItem,
    TrackLyrics, parse_spotify_track_uri,
};
use crate::web::relay::covers::spotify_cover_url;
use crate::web::relay::wire::cut;

/// Room for the longest state in the widest script.
pub const MAX_HOST_MESSAGE_BYTES: usize = 128 * 1024;
pub const MAX_RELAY_MESSAGE_BYTES: usize = 8 * 1024;
/// What a guest may send with one action.
pub const MAX_GUEST_BODY_BYTES: usize = 4 * 1024;

pub const MAX_FOUND: usize = 20;
/// Guests per [`State`] message; the others follow in the next one.
pub const MAX_GUESTS_PER_STATE: usize = 80;

const MAX_TEXT_CHARS: usize = 120;
const MAX_NAME_CHARS: usize = 64;
const MAX_URI_CHARS: usize = 200;
const MAX_QUEUE: usize = 50;
const MAX_ARTISTS: usize = 10;
const MAX_REQUESTS: usize = 30;
/// Owned attribution IDs sent per guest in `You.request_ids` (matches `MAX_QUEUE`).
const MAX_REQUEST_IDS: usize = MAX_QUEUE;
/// People in a Jam that others get to see.
const MAX_PEOPLE: usize = 50;

const GUEST_TAG_PREFIX: &str = "r_";
const GUEST_TAG_CHARS: usize = 24;

/// Names a guest towards the host. The id in the guest's cookie never leaves the relay.
pub fn guest_tag(digest: &[u8]) -> String {
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{GUEST_TAG_PREFIX}{}", &hex[..GUEST_TAG_CHARS])
}

pub fn is_guest_tag(text: &str) -> bool {
    text.strip_prefix(GUEST_TAG_PREFIX).is_some_and(|hex| {
        hex.len() == GUEST_TAG_CHARS && hex.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

// --- From the relay to the host ------------------------------------------------------------------

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToHost {
    /// The first message: the room is open under `code`. `key` opens it again after the
    /// connection was lost.
    Welcome {
        code: String,
        key: String,
        /// Whether this relay knows Jams. Older ones say nothing.
        #[serde(default)]
        jams: bool,
    },
    Ask(Ask),
    #[serde(other)]
    Unknown,
}

/// A guest wants something. The host answers with the same `id`.
#[derive(Debug, Serialize, Deserialize)]
pub struct Ask {
    pub id: u64,
    pub guest: String,
    /// Where the guest is, as seen by the relay. The host blocks by it.
    pub address: IpAddr,
    pub action: GuestAction,
}

/// Everything a guest can do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum GuestAction {
    Join {
        #[serde(default)]
        name: Option<String>,
        /// Whether they hear the music too, with a bside of their own.
        #[serde(default, skip_serializing_if = "is_false")]
        listens: bool,
        /// Their picture on Spotify. Only those who listen have one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        image_url: Option<String>,
    },
    Search {
        query: String,
    },
    Lyrics,
    Queue(Wish),
    /// Pause, play, skip or seek: for everyone in a Jam, or at a party whose host lets guests.
    Control {
        what: Control,
        #[serde(default)]
        position_ms: i64,
        /// At a party, the song this is about. It may be over by the time the host hears of it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        track_uri: Option<String>,
    },
    /// Play a playlist, album, or other context on the host's Spotify.
    PlayContext {
        context_uri: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        skip_to_uri: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        skip_to_index: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        position_ms: Option<i64>,
    },
    /// Jump to a specific item in the host's upcoming queue.
    PlayQueueItem {
        index: usize,
        uri: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        uid: Option<String>,
    },
    /// Queue an entire album or playlist onto the host's Spotify.
    QueueAll {
        uri: String,
    },
    /// Toggle shuffle (and optionally Smart Shuffle) on the host's Spotify.
    Shuffle {
        enabled: bool,
        #[serde(default, skip_serializing_if = "is_false")]
        smart: bool,
    },
    /// Change repeat mode on the host's Spotify.
    Repeat {
        mode: RepeatMode,
    },
    /// Puts a song of a Jam's queue before another one, or at the end (legacy ID-based).
    Move {
        id: u64,
        #[serde(default)]
        before: Option<u64>,
    },
    /// Moves any upcoming item (queued or context) in the host's Spotify queue.
    MoveItem {
        track_uri: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queue_id: Option<String>,
        from_index: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before_queue_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before_track_uri: Option<String>,
        to_index: usize,
    },
    /// Takes a manually queued song out of a Jam's queue.
    Remove {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queue_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        track_uri: Option<String>,
    },
    /// Clears all manually queued tracks on the host's Spotify.
    ClearQueue,
    /// Somebody who hears the music tells now and then that they still do.
    Listening {
        sync: Sync,
    },
    Leave,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Control {
    Pause,
    Resume,
    Next,
    Previous,
    Seek,
    #[serde(other)]
    Unknown,
}

fn is_false(flag: &bool) -> bool {
    !flag
}

fn is_repeat_off(mode: &RepeatMode) -> bool {
    *mode == RepeatMode::Off
}

/// A track a guest wants to hear. The host looks it up; the rest is for when that fails.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Wish {
    pub track_uri: String,
    #[serde(default)]
    pub guest_name: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub artist_name: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    /// In a Jam: right away instead of after the others.
    #[serde(default, skip_serializing_if = "is_false")]
    pub play_now: bool,
}

impl GuestAction {
    /// The action with everything too long cut off, or what is wrong with it. Both sides call it.
    pub fn checked(self) -> Result<Self, &'static str> {
        let name = |name: Option<String>| name.map(|n| cut(&n, MAX_NAME_CHARS));
        Ok(match self {
            Self::Join {
                name: given,
                listens,
                image_url,
            } => Self::Join {
                name: name(given),
                listens,
                image_url: spotify_image(image_url),
            },
            Self::Search { query } if query.chars().count() > MAX_TEXT_CHARS => {
                return Err("Search query is too long");
            }
            Self::Search { query } => Self::Search { query },
            Self::Queue(wish) => Self::Queue(Wish {
                track_uri: parse_spotify_track_uri(&wish.track_uri)
                    .ok_or("Enter a valid Spotify track link or spotify:track: URI")?,
                guest_name: name(wish.guest_name),
                name: wish.name.map(|n| cut(&n, MAX_TEXT_CHARS)),
                artist_name: wish.artist_name.map(|n| cut(&n, MAX_TEXT_CHARS)),
                cover_url: spotify_image(wish.cover_url),
                duration_ms: wish.duration_ms.map(track_ms),
                play_now: wish.play_now,
            }),
            Self::Control {
                what,
                position_ms,
                track_uri,
            } => Self::Control {
                what,
                position_ms: track_ms(position_ms),
                track_uri: track_uri.map(|uri| cut(&uri, MAX_URI_CHARS)),
            },
            Self::PlayContext {
                context_uri,
                skip_to_uri,
                skip_to_index,
                position_ms,
            } => {
                let context_uri = cut(context_uri.trim(), MAX_URI_CHARS);
                if !context_uri.starts_with("spotify:") {
                    return Err("Enter a valid Spotify playlist or album URI");
                }
                Self::PlayContext {
                    context_uri,
                    skip_to_uri: skip_to_uri
                        .map(|u| cut(u.trim(), MAX_URI_CHARS))
                        .filter(|u| !u.is_empty()),
                    skip_to_index,
                    position_ms: position_ms.map(track_ms),
                }
            }
            Self::PlayQueueItem { index, uri, uid } => {
                let uri = cut(uri.trim(), MAX_URI_CHARS);
                if uri.is_empty() {
                    return Err("track_uri must not be empty");
                }
                Self::PlayQueueItem {
                    index,
                    uri,
                    uid: uid
                        .map(|u| cut(u.trim(), MAX_URI_CHARS))
                        .filter(|u| !u.is_empty()),
                }
            }
            Self::QueueAll { uri } => {
                let uri = cut(uri.trim(), MAX_URI_CHARS);
                if !uri.starts_with("spotify:") {
                    return Err("Enter a valid Spotify playlist or album URI");
                }
                Self::QueueAll { uri }
            }
            Self::MoveItem {
                track_uri,
                queue_id,
                from_index,
                before_queue_id,
                before_track_uri,
                to_index,
            } => {
                let track_uri = cut(track_uri.trim(), MAX_URI_CHARS);
                if track_uri.is_empty() {
                    return Err("track_uri must not be empty");
                }
                Self::MoveItem {
                    track_uri,
                    queue_id: queue_id
                        .map(|s| cut(s.trim(), MAX_URI_CHARS))
                        .filter(|s| !s.is_empty()),
                    from_index,
                    before_queue_id: before_queue_id
                        .map(|s| cut(s.trim(), MAX_URI_CHARS))
                        .filter(|s| !s.is_empty()),
                    before_track_uri: before_track_uri
                        .map(|s| cut(s.trim(), MAX_URI_CHARS))
                        .filter(|s| !s.is_empty()),
                    to_index,
                }
            }
            Self::Remove {
                id,
                queue_id,
                track_uri,
            } => Self::Remove {
                id,
                queue_id: queue_id
                    .map(|s| cut(s.trim(), MAX_URI_CHARS))
                    .filter(|s| !s.is_empty()),
                track_uri: track_uri
                    .map(|s| cut(s.trim(), MAX_URI_CHARS))
                    .filter(|s| !s.is_empty()),
            },
            Self::Lyrics
            | Self::Shuffle { .. }
            | Self::Repeat { .. }
            | Self::Move { .. }
            | Self::ClearQueue
            | Self::Listening { .. }
            | Self::Leave => self,
            Self::Unknown => return Err("This bside is too old for that"),
        })
    }

    /// What this does to a Jam, if it is about one.
    pub fn jam_act(&self) -> Option<JamAct> {
        Some(match self {
            Self::Control {
                what, position_ms, ..
            } => match what {
                Control::Pause => JamAct::Pause,
                Control::Resume => JamAct::Resume,
                Control::Next => JamAct::Next,
                Control::Previous => JamAct::Previous,
                Control::Seek => JamAct::Seek(*position_ms),
                Control::Unknown => return None,
            },
            Self::PlayContext {
                context_uri,
                skip_to_uri,
                skip_to_index,
                position_ms,
            } => JamAct::PlayContext {
                context_uri: context_uri.clone(),
                skip_to_uri: skip_to_uri.clone(),
                skip_to_index: *skip_to_index,
                position_ms: *position_ms,
            },
            Self::PlayQueueItem { index, uri, uid } => JamAct::PlayQueueItem(QueueTarget {
                index: *index,
                uri: uri.clone(),
                uid: uid.clone(),
            }),
            Self::QueueAll { uri } => JamAct::QueueAll { uri: uri.clone() },
            Self::Shuffle { enabled, smart } => JamAct::Shuffle {
                enabled: *enabled,
                smart: *smart,
            },
            Self::Repeat { mode } => JamAct::Repeat(*mode),
            Self::Move { id, before } => JamAct::Move {
                id: *id,
                before: *before,
            },
            Self::MoveItem {
                track_uri,
                queue_id,
                from_index,
                before_queue_id,
                before_track_uri,
                to_index,
            } => JamAct::MoveItem(QueueMove {
                queue_id: queue_id.clone(),
                track_uri: track_uri.clone(),
                from_index: *from_index,
                before_queue_id: before_queue_id.clone(),
                before_track_uri: before_track_uri.clone(),
                to_index: *to_index,
            }),
            Self::Remove {
                id,
                queue_id,
                track_uri,
            } => JamAct::Remove {
                id: *id,
                queue_id: queue_id.clone(),
                track_uri: track_uri.clone(),
            },
            Self::ClearQueue => JamAct::ClearQueue,
            Self::Listening { sync } => JamAct::Listening(*sync),
            Self::Leave => JamAct::Leave,
            Self::Join { .. }
            | Self::Search { .. }
            | Self::Lyrics
            | Self::Queue(_)
            | Self::Unknown => {
                return None;
            }
        })
    }
}

impl Control {
    /// What this does to the music at a party.
    pub fn command(self, position_ms: i64) -> Option<PlayerCommand> {
        Some(match self {
            Self::Pause => PlayerCommand::Pause,
            Self::Resume => PlayerCommand::Resume,
            Self::Next => PlayerCommand::Next,
            Self::Previous => PlayerCommand::Previous,
            Self::Seek => PlayerCommand::Seek(position_ms),
            Self::Unknown => return None,
        })
    }
}

impl From<JamAct> for GuestAction {
    fn from(act: JamAct) -> Self {
        let control = |what| Self::Control {
            what,
            position_ms: 0,
            track_uri: None,
        };
        match act {
            JamAct::Pause => control(Control::Pause),
            JamAct::Resume => control(Control::Resume),
            JamAct::Next => control(Control::Next),
            JamAct::Previous => control(Control::Previous),
            JamAct::Seek(position_ms) => Self::Control {
                what: Control::Seek,
                position_ms,
                track_uri: None,
            },
            JamAct::PlayContext {
                context_uri,
                skip_to_uri,
                skip_to_index,
                position_ms,
            } => Self::PlayContext {
                context_uri,
                skip_to_uri,
                skip_to_index,
                position_ms,
            },
            JamAct::PlayQueueItem(target) => Self::PlayQueueItem {
                index: target.index,
                uri: target.uri,
                uid: target.uid,
            },
            JamAct::QueueAll { uri } => Self::QueueAll { uri },
            JamAct::Shuffle { enabled, smart } => Self::Shuffle { enabled, smart },
            JamAct::Repeat(mode) => Self::Repeat { mode },
            JamAct::Move { id, before } => Self::Move { id, before },
            JamAct::MoveItem(mv) => Self::MoveItem {
                track_uri: mv.track_uri,
                queue_id: mv.queue_id,
                from_index: mv.from_index,
                before_queue_id: mv.before_queue_id,
                before_track_uri: mv.before_track_uri,
                to_index: mv.to_index,
            },
            JamAct::Remove {
                id,
                queue_id,
                track_uri,
            } => Self::Remove {
                id,
                queue_id,
                track_uri,
            },
            JamAct::ClearQueue => Self::ClearQueue,
            JamAct::Listening(sync) => Self::Listening { sync },
            JamAct::Leave => Self::Leave,
        }
    }
}

impl Wish {
    pub fn hint(&self) -> GuestTrackMetadataHint {
        GuestTrackMetadataHint {
            name: self.name.clone(),
            artist_name: self.artist_name.clone(),
            album_name: None,
            cover_url: self.cover_url.clone(),
            duration_ms: self.duration_ms,
        }
    }
}

// --- From the host to the relay ------------------------------------------------------------------

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToRelay {
    State(Box<State>),
    Answer {
        id: u64,
        answer: Box<Answer>,
    },
    /// The party is over.
    End,
    #[serde(other)]
    Unknown,
}

/// What changed: the room for everyone, and for each guest what only they see.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct State {
    /// The host's clock, which the times in here are from.
    pub sent_at_ms: i64,
    /// How far the relay's clock is ahead of it, if the host has measured that. Otherwise the
    /// relay can only guess, and is wrong by the time this message was under way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clock_offset_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room: Option<Room>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub guests: Vec<Guest>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Guest {
    pub guest: String,
    pub you: You,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Answer {
    Joined {
        you: You,
    },
    Found {
        items: Vec<FoundTrack>,
    },
    Lyrics {
        lyrics: TrackLyrics,
    },
    Queued {
        entry: Request,
        you: You,
    },
    /// Only for what did not exist before Jams.
    Done {
        /// Missing for those who just left.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        you: Option<You>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        added: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        total: Option<usize>,
    },
    Refused(Refusal),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Refusal {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_secs: Option<u64>,
}

/// The room as every guest sees it. The field names are the ones of the dashboard's own guest API,
/// so one page can show both.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Room {
    pub status: PartyStatus,
    pub room_name: String,
    pub max_tracks_per_guest: u32,
    pub require_name: bool,
    /// An older host cannot answer a request for the current song's words.
    #[serde(default, skip_serializing_if = "is_false")]
    pub supports_lyrics: bool,
    /// Whether guests may pause, skip and seek. An older host never lets them.
    #[serde(default, skip_serializing_if = "is_false")]
    pub guests_control: bool,
    pub guest_count: u32,
    pub player: Player,
    /// Newest first. In a Jam it is the queue instead: what plays now, then what comes next.
    pub requests: Vec<Request>,
    /// Whether this is a Jam, and what only Jams have.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jam: Option<Jam>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Jam {
    /// Whether everyone who listens may pause, skip and change the queue, or only the host.
    pub everyone_controls: bool,
    /// Who hears the music, the host first.
    pub people: Vec<Person>,
    /// The song after this one, as soon as that is certain.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<QueuedTrack>,
    /// Who added the currently playing track, if it came from the queue or `play_now`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playing_added_by: Option<String>,
    /// True when `player.queue_next` carries the full attributed Jam queue (queued + context).
    #[serde(default, skip_serializing_if = "is_false")]
    pub has_full_queue: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Person {
    /// Only good for telling people apart in this room.
    pub id: u32,
    pub name: String,
    /// Missing without a picture on Spotify, or if any bside or relay in between is older.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_url: Option<String>,
    #[serde(default)]
    pub sync: Sync,
}

/// What the relay shows of a room to somebody who has the link and has not joined yet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Look {
    /// The relay's clock, which `position_timestamp_ms` is from.
    pub now_ms: i64,
    pub name: String,
    /// Of a party there is only the name.
    pub is_jam: bool,
    #[serde(default)]
    pub people: Vec<Person>,
    #[serde(default)]
    pub track: Option<Track>,
    #[serde(default)]
    pub is_playing: bool,
    #[serde(default)]
    pub position_ms: i64,
    #[serde(default)]
    pub position_timestamp_ms: i64,
}

impl Look {
    pub fn of(room: &Room, now_ms: i64) -> Self {
        let player = &room.player;
        let look = Self {
            now_ms,
            name: room.room_name.clone(),
            is_jam: false,
            people: Vec::new(),
            track: None,
            is_playing: false,
            position_ms: 0,
            position_timestamp_ms: 0,
        };
        let Some(jam) = &room.jam else { return look };
        Self {
            is_jam: true,
            people: jam.people.clone(),
            track: player.track.clone(),
            is_playing: player.is_playing && !player.is_paused,
            position_ms: player.position_ms,
            position_timestamp_ms: player.position_timestamp_ms,
            ..look
        }
    }

    pub fn checked(self) -> Self {
        let people = self.people.into_iter().take(MAX_PEOPLE);
        Self {
            name: cut(&self.name, MAX_NAME_CHARS),
            people: people.map(Person::checked).collect(),
            track: self.track.map(Track::checked),
            position_ms: track_ms(self.position_ms),
            ..self
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Context {
    pub uri: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub context_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Player {
    pub is_playing: bool,
    pub is_paused: bool,
    pub is_buffering: bool,
    pub playback_speed: f64,
    pub position_ms: i64,
    pub position_timestamp_ms: i64,
    pub duration_ms: i64,
    pub track: Option<Track>,
    pub queue_next: Vec<QueuedTrack>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub shuffle: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub smart_shuffle: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub can_smart_shuffle: bool,
    #[serde(default, skip_serializing_if = "is_repeat_off")]
    pub repeat_mode: RepeatMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Context>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Track {
    pub uri: String,
    pub name: String,
    pub all_artists: String,
    pub cover_url: Option<String>,
    pub duration_ms: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artists: Vec<NamedUri>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_uri: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QueuedTrack {
    pub uri: String,
    pub name: String,
    pub artist_name: String,
    pub cover_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artists: Vec<NamedUri>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_uri: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_queued: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_uid: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_pick: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FoundTrack {
    pub uri: String,
    pub name: String,
    pub all_artists: String,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Request {
    pub id: u64,
    pub track_uri: String,
    pub track_name: String,
    pub artist_name: String,
    pub cover_url: Option<String>,
    pub guest_name: String,
    pub queued_at_ms: i64,
    pub status: PartyRequestStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
}

/// What only one guest sees.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct You {
    pub name: String,
    pub active_queued: u32,
    pub cooldown_remaining_secs: u64,
    pub blocked: bool,
    /// Which requests in the room are theirs.
    pub request_ids: Vec<u64>,
    /// Who they are among the people of a Jam. `None` for guests who do not hear the music.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person: Option<u32>,
}

/// A cover or somebody's picture, if it is from Spotify. Browsers load it, so a foreign address
/// would tell its owner who looks.
pub fn spotify_image(url: Option<String>) -> Option<String> {
    url.filter(|url| spotify_cover_url(url).is_some())
}

fn track_ms(ms: i64) -> i64 {
    ms.clamp(0, 24 * 60 * 60 * 1_000)
}

fn text(text: &str) -> String {
    cut(text, MAX_TEXT_CHARS)
}

fn queued_from_player_item(track: PlayerQueueItem) -> QueuedTrack {
    QueuedTrack {
        uri: track.uri,
        name: track.name,
        artist_name: track.artist_name,
        cover_url: track.cover_url,
        duration_ms: track.duration_ms,
        artists: track.artists,
        album_name: track.album_name,
        album_uri: track.album_uri,
        is_queued: track.is_queued,
        queue_id: track.queue_id,
        context_uid: track.context_uid,
        is_pick: track.is_pick,
        id: None,
        added_by: None,
    }
}

fn queued_from_jam_item(entry: JamQueueItem) -> QueuedTrack {
    QueuedTrack {
        id: entry.id,
        added_by: entry.added_by,
        ..queued_from_player_item(entry.item)
    }
}

impl From<PlayerContext> for Context {
    fn from(ctx: PlayerContext) -> Self {
        Self {
            uri: ctx.uri,
            name: ctx.name,
            context_type: ctx.context_type,
            image_url: ctx.image_url,
        }
    }
}

impl From<PartyGuestRoomSnapshot> for Room {
    fn from(room: PartyGuestRoomSnapshot) -> Self {
        let player = room.player;
        let (jam, queue_next) = match room.jam {
            Some(mut jam_room) => {
                let queue_next = std::mem::take(&mut jam_room.queue)
                    .into_iter()
                    .map(queued_from_jam_item)
                    .collect();
                (Some(Jam::from(jam_room)), queue_next)
            }
            None => (
                None,
                player
                    .queue_next
                    .into_iter()
                    .map(queued_from_player_item)
                    .collect(),
            ),
        };
        Self {
            status: room.status,
            room_name: room.room_name,
            max_tracks_per_guest: room.max_tracks_per_guest,
            require_name: room.require_name,
            supports_lyrics: true,
            guests_control: room.guests_control,
            guest_count: room.guest_count,
            player: Player {
                is_playing: player.is_playing,
                is_paused: player.is_paused,
                is_buffering: player.is_buffering,
                playback_speed: player.playback_speed,
                position_ms: player.position_ms,
                position_timestamp_ms: player.position_timestamp_ms,
                duration_ms: player.duration_ms,
                track: player.track.map(|track| Track {
                    uri: track.uri,
                    name: track.name,
                    all_artists: track.all_artists,
                    cover_url: track.cover_url,
                    duration_ms: track.duration_ms,
                    artists: track.artists,
                    album_name: track.album.as_ref().map(|a| a.name.clone()),
                    album_uri: track
                        .album
                        .map(|a| a.uri)
                        .filter(|u| !u.is_empty()),
                }),
                queue_next,
                shuffle: player.shuffle,
                smart_shuffle: player.smart_shuffle,
                can_smart_shuffle: player.can_smart_shuffle,
                repeat_mode: player.repeat_mode,
                context: player.context.map(Context::from),
            },
            requests: room.requests.into_iter().map(Request::from).collect(),
            jam,
        }
        .checked()
    }
}

impl From<JamRoom> for Jam {
    fn from(jam: JamRoom) -> Self {
        let person = |person: JamPerson| Person {
            id: person.id,
            name: person.name,
            image_url: person.image_url,
            sync: person.sync,
        };
        Self {
            everyone_controls: jam.everyone_controls,
            people: jam.people.into_iter().map(person).collect(),
            next: jam.next.map(queued_from_player_item),
            playing_added_by: jam.playing_added_by,
            has_full_queue: true,
        }
    }
}

impl Jam {
    fn checked(self) -> Self {
        let people = self.people.into_iter().take(MAX_PEOPLE);
        Self {
            people: people.map(Person::checked).collect(),
            next: self.next.map(QueuedTrack::checked),
            playing_added_by: self
                .playing_added_by
                .map(|name| cut(&name, MAX_NAME_CHARS)),
            ..self
        }
    }
}

impl Person {
    fn checked(self) -> Self {
        Self {
            name: cut(&self.name, MAX_NAME_CHARS),
            image_url: spotify_image(self.image_url),
            ..self
        }
    }
}

fn check_artists(artists: Vec<NamedUri>) -> Vec<NamedUri> {
    artists
        .into_iter()
        .take(MAX_ARTISTS)
        .map(|a| NamedUri {
            uri: cut(&a.uri, MAX_URI_CHARS),
            name: text(&a.name),
        })
        .collect()
}

impl Context {
    fn checked(self) -> Self {
        Self {
            uri: cut(&self.uri, MAX_URI_CHARS),
            name: self.name.map(|n| text(&n)),
            context_type: cut(&self.context_type, 32),
            image_url: spotify_image(self.image_url),
        }
    }
}

impl Track {
    fn checked(self) -> Self {
        Self {
            uri: cut(&self.uri, MAX_URI_CHARS),
            name: text(&self.name),
            all_artists: text(&self.all_artists),
            cover_url: spotify_image(self.cover_url),
            duration_ms: track_ms(self.duration_ms),
            artists: check_artists(self.artists),
            album_name: self.album_name.map(|n| text(&n)),
            album_uri: self.album_uri.map(|u| cut(&u, MAX_URI_CHARS)),
        }
    }
}

impl QueuedTrack {
    fn checked(self) -> Self {
        Self {
            uri: cut(&self.uri, MAX_URI_CHARS),
            name: text(&self.name),
            artist_name: text(&self.artist_name),
            cover_url: spotify_image(self.cover_url),
            duration_ms: self.duration_ms.map(track_ms),
            artists: check_artists(self.artists),
            album_name: self.album_name.map(|n| text(&n)),
            album_uri: self.album_uri.map(|u| cut(&u, MAX_URI_CHARS)),
            is_queued: self.is_queued,
            queue_id: self.queue_id.map(|id| cut(&id, MAX_URI_CHARS)),
            context_uid: self.context_uid.map(|id| cut(&id, MAX_URI_CHARS)),
            is_pick: self.is_pick,
            id: self.id,
            added_by: self.added_by.map(|name| cut(&name, MAX_NAME_CHARS)),
        }
    }
}

impl Room {
    /// The room with everything too long cut off and foreign image addresses left out.
    pub fn checked(self) -> Self {
        let player = self.player;
        Self {
            room_name: cut(&self.room_name, MAX_NAME_CHARS),
            player: Player {
                playback_speed: match player.playback_speed {
                    speed if speed.is_finite() => speed.clamp(0.0, 10.0),
                    _ => 1.0,
                },
                position_ms: track_ms(player.position_ms),
                duration_ms: track_ms(player.duration_ms),
                track: player.track.map(Track::checked),
                queue_next: player
                    .queue_next
                    .into_iter()
                    .take(MAX_QUEUE)
                    .map(QueuedTrack::checked)
                    .collect(),
                context: player.context.map(Context::checked),
                ..player
            },
            requests: self
                .requests
                .into_iter()
                .take(MAX_REQUESTS)
                .map(Request::checked)
                .collect(),
            jam: self.jam.map(Jam::checked),
            ..self
        }
    }

    /// Whether a guest who was sent `self` still sees the right thing now that it is `now`.
    pub fn still_shows(&self, now: &Self) -> bool {
        /// A seek or a repeat moves the track by more than this, jitter by less. Guests who read
        /// the words see a bigger difference.
        const TOLERANCE_MS: i64 = 600;
        /// In a Jam others play along, and hear a smaller difference.
        const JAM_TOLERANCE_MS: i64 = 80;
        let (was, is) = (&self.player, &now.player);
        let moves = is.is_playing && !is.is_paused && !is.is_buffering;
        let passed_ms = match moves {
            true => is.position_timestamp_ms - was.position_timestamp_ms,
            false => 0,
        };
        let expected_ms = was.position_ms + (passed_ms as f64 * was.playback_speed) as i64;
        let tolerance_ms = match now.jam {
            Some(_) => JAM_TOLERANCE_MS,
            None => TOLERANCE_MS,
        };
        if (expected_ms - is.position_ms).abs() > tolerance_ms {
            return false;
        }
        let mut same_moment = self.clone();
        same_moment.player.position_ms = is.position_ms;
        same_moment.player.position_timestamp_ms = is.position_timestamp_ms;
        same_moment == *now
    }
}

impl From<PublicPartyRequestItem> for Request {
    fn from(item: PublicPartyRequestItem) -> Self {
        Self {
            id: item.id,
            track_uri: item.track_uri,
            track_name: item.track_name,
            artist_name: item.artist_name,
            cover_url: item.cover_url,
            guest_name: item.guest_name,
            queued_at_ms: item.queued_at_ms,
            status: item.status,
            duration_ms: item.duration_ms,
        }
        .checked()
    }
}

impl Request {
    fn checked(self) -> Self {
        Self {
            track_uri: cut(&self.track_uri, MAX_URI_CHARS),
            track_name: text(&self.track_name),
            artist_name: text(&self.artist_name),
            cover_url: spotify_image(self.cover_url),
            guest_name: cut(&self.guest_name, MAX_NAME_CHARS),
            duration_ms: self.duration_ms.map(track_ms),
            ..self
        }
    }
}

impl From<PartyGuestView> for You {
    fn from(view: PartyGuestView) -> Self {
        Self {
            name: view.status.name,
            active_queued: view.status.active_queued,
            cooldown_remaining_secs: view.status.cooldown_remaining_secs,
            blocked: view.status.blocked,
            request_ids: view.request_ids,
            person: view.status.person,
        }
        .checked()
    }
}

impl You {
    pub fn checked(mut self) -> Self {
        self.name = cut(&self.name, MAX_NAME_CHARS);
        self.request_ids.truncate(MAX_REQUEST_IDS);
        self
    }

    /// Whether a guest who was sent `self` some time ago still sees the right thing. The page
    /// counts the seconds down by itself.
    pub fn still_shows(&self, now: &Self, secs_ago: u64) -> bool {
        let expected_secs = self.cooldown_remaining_secs.saturating_sub(secs_ago);
        let same_moment = Self {
            cooldown_remaining_secs: now.cooldown_remaining_secs,
            ..self.clone()
        };
        expected_secs.abs_diff(now.cooldown_remaining_secs) <= 1 && same_moment == *now
    }
}

impl From<SearchTrackItem> for FoundTrack {
    fn from(item: SearchTrackItem) -> Self {
        Self {
            uri: item.uri,
            name: item.name,
            all_artists: item.all_artists,
            cover_url: item.cover_url,
            duration_ms: item.duration_ms,
        }
    }
}

impl Answer {
    pub fn checked(self) -> Self {
        match self {
            Self::Joined { you } => Self::Joined { you: you.checked() },
            Self::Found { items } => Self::Found {
                items: items
                    .into_iter()
                    .take(MAX_FOUND)
                    .map(|item| FoundTrack {
                        uri: cut(&item.uri, MAX_URI_CHARS),
                        name: text(&item.name),
                        all_artists: text(&item.all_artists),
                        cover_url: spotify_image(item.cover_url),
                        duration_ms: item.duration_ms.map(track_ms),
                    })
                    .collect(),
            },
            Self::Lyrics { mut lyrics } => {
                lyrics.lines.truncate(1000);
                for line in &mut lyrics.lines {
                    line.syllables.clear();
                    line.start_time_ms = line.start_time_ms.map(track_ms);
                    line.end_time_ms = line.end_time_ms.map(track_ms);
                }
                Self::Lyrics { lyrics }
            }
            Self::Queued { entry, you } => Self::Queued {
                entry: entry.checked(),
                you: you.checked(),
            },
            Self::Done { you, added, total } => Self::Done {
                you: you.map(You::checked),
                added,
                total,
            },
            Self::Refused(refusal) => Self::Refused(Refusal {
                message: cut(&refusal.message, 200),
                ..refusal
            }),
        }
    }
}
