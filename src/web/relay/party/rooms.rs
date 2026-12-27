//! The parties that are on right now. They live in memory only and nothing about them is logged.
//!
//! A room belongs to whoever holds its key: the code, signed by this relay. The relay does not
//! have to remember rooms for that, so a host gets the same code back after the connection was
//! lost and also after the relay was restarted.

use std::collections::HashMap;
use std::convert::Infallible;
use std::net::IpAddr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use bytes::Bytes;
use chrono::Utc;
use hmac::{Hmac, Mac};
use oauth2::CsrfToken;
use serde::Serialize;
use sha2::Sha256;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot, watch};

use crate::party::{generate_room_code, is_room_code, normalize_room_code};
use crate::spotify::TrackLyrics;
use crate::web::relay::limits::{Limiter, network};

use super::until_true;
use super::wire::{
    self, Answer, Ask, GuestAction, Look, State, ToHost, You, guest_tag, is_guest_tag,
};

pub const DEFAULT_MAX_ROOMS: usize = 200;
const MAX_ROOMS_PER_NETWORK: usize = 5;
const MAX_GUESTS: usize = 300;
const MAX_STREAMS: usize = 1_500;
const MAX_STREAMS_PER_ROOM: usize = 200;
/// Tabs one guest can have open.
const MAX_STREAMS_PER_GUEST: usize = 4;
/// Actions the host has not answered yet.
const MAX_WAITING: usize = 16;

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(60 * 60);
/// How long a room waits for its host to come back.
const KEEP_AWAY: Duration = Duration::from_secs(15 * 60);
/// The same for a room whose host never sent anything.
const KEEP_UNUSED: Duration = MINUTE;
/// After a start, hosts need a moment to come back. Until then, nobody is told their party is over.
const STARTUP: Duration = Duration::from_secs(2 * 60);

/// The limits on time of a request leave room for a little more than this.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(8);
const KEEP_ALIVE: Duration = Duration::from_secs(20);
/// At most this often a guest gets the whole room again.
const ROOM_GAP: Duration = Duration::from_millis(400);

/// Longer than any message takes. A host that claims more has not measured anything.
const MAX_UNDERWAY_MS: i64 = 10_000;

const KEY_PREFIX: &str = "bsp_";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// No such room.
    Unknown,
    HostAway,
    HostSlow,
    /// The guest has to join first.
    NotJoined,
    /// The host removed the guest from a Jam.
    Removed,
    TooMany(Duration),
    /// This room has no space for more guests.
    RoomFull,
    /// This relay has no space for more.
    RelayFull,
}

impl From<Duration> for Refused {
    fn from(wait: Duration) -> Self {
        Self::TooMany(wait)
    }
}

pub struct Parties {
    key: [u8; 32],
    max_rooms: usize,
    #[cfg(test)]
    pub clock_error_ms: i64,
    started: Instant,
    rooms: Mutex<HashMap<String, Arc<Room>>>,
    streams: Arc<Semaphore>,
    stopping: watch::Sender<bool>,
    connections: Limiter<IpAddr>,
    new_rooms: Limiter<IpAddr>,
    new_guests: Limiter<IpAddr>,
    looks: Limiter<IpAddr>,
    wrong_codes: Limiter<IpAddr>,
    early_codes: Limiter<IpAddr>,
}

impl Parties {
    /// `key` signs the room keys. Rooms come back after a restart only if it is still the same.
    pub fn new(key: [u8; 32], max_rooms: usize) -> Self {
        Self {
            key,
            max_rooms,
            #[cfg(test)]
            clock_error_ms: 0,
            started: Instant::now(),
            rooms: Mutex::default(),
            streams: Arc::new(Semaphore::new(MAX_STREAMS)),
            stopping: watch::Sender::new(false),
            connections: Limiter::new(60, MINUTE),
            new_rooms: Limiter::new(20, HOUR),
            // A whole house comes from one address.
            new_guests: Limiter::new(150, HOUR),
            looks: Limiter::new(120, MINUTE),
            wrong_codes: Limiter::new(30, MINUTE),
            // The guests of a whole house try again and again until their host is back.
            early_codes: Limiter::new(300, MINUTE),
        }
    }

    /// What this relay takes for the time.
    pub fn now_ms(&self) -> i64 {
        let now_ms = Utc::now().timestamp_millis();
        #[cfg(test)]
        let now_ms = now_ms + self.clock_error_ms;
        now_ms
    }

    pub fn has_rooms(&self) -> bool {
        self.max_rooms > 0
    }

    fn sign(&self, purpose: &str, text: &str) -> Hmac<Sha256> {
        Hmac::new_from_slice(&self.key)
            .expect("any length will do")
            .chain_update(purpose)
            .chain_update(text)
    }

    pub fn key_of(&self, room: &Room) -> String {
        let signature = self.sign("room\n", &room.code).finalize().into_bytes();
        let hex: String = signature.iter().map(|byte| format!("{byte:02x}")).collect();
        format!("{KEY_PREFIX}{}_{hex}", room.code)
    }

    /// The code a room key is for, if this relay made the key.
    fn code_of(&self, key: &str) -> Option<String> {
        let (code, hex) = key.strip_prefix(KEY_PREFIX)?.split_once('_')?;
        if !is_room_code(code) || hex.len() != 64 || !hex.is_ascii() {
            return None;
        }
        let signature: Vec<u8> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
            .collect::<Option<_>>()?;
        self.sign("room\n", code).verify_slice(&signature).ok()?;
        Some(code.to_string())
    }

    /// What the host knows the guest by. It stays the same when the host makes a new link, so
    /// whoever is blocked stays blocked, and nobody can get from it to the guest's cookie.
    pub fn tag_of(&self, guest_id: &str) -> String {
        guest_tag(&self.sign("guest\n", guest_id).finalize().into_bytes())
    }

    /// A room for the host at `host`: the one `key` belongs to, or a new one.
    pub fn open(
        &self,
        key: Option<&str>,
        host: IpAddr,
        now: Instant,
    ) -> Result<Arc<Room>, Refused> {
        let host = network(host);
        self.connections.take(host, now)?;
        let known = match key {
            Some(key) => Some(self.code_of(key).ok_or(Refused::Unknown)?),
            None => None,
        };
        self.sweep(now);
        let mut rooms = self.rooms.lock().unwrap();
        if let Some(room) = known.as_ref().and_then(|code| rooms.get(code)) {
            return Ok(Arc::clone(room));
        }
        if rooms.len() >= self.max_rooms {
            return Err(Refused::RelayFull);
        }
        if rooms.values().filter(|room| room.host == host).count() >= MAX_ROOMS_PER_NETWORK {
            return Err(Refused::TooMany(KEEP_AWAY));
        }
        let code = match known {
            Some(code) => code,
            None => {
                self.new_rooms.take(host, now)?;
                let mut code = generate_room_code();
                while rooms.contains_key(&code) {
                    code = generate_room_code();
                }
                code
            }
        };
        let room = Arc::new(Room::new(code.clone(), host, now));
        rooms.insert(code, Arc::clone(&room));
        Ok(room)
    }

    /// Ends the party and tells its guests.
    pub fn close(&self, room: &Room) {
        self.rooms.lock().unwrap().remove(&room.code);
        room.end();
    }

    /// Ends the parties whose hosts did not come back.
    pub fn sweep(&self, now: Instant) {
        self.rooms.lock().unwrap().retain(|_, room| {
            let keep = !room.is_abandoned(now);
            if !keep {
                room.end();
            }
            keep
        });
    }

    /// The room a guest asks for. Guessing codes is limited, so it matters whether the room
    /// already knows the guest.
    pub fn find(
        &self,
        raw_code: &str,
        guest: Option<&str>,
        visitor: IpAddr,
        now: Instant,
    ) -> Result<Arc<Room>, Refused> {
        let code = normalize_room_code(raw_code);
        let room = self.rooms.lock().unwrap().get(&code).cloned();
        if let Some(room) = &room
            && guest.is_some_and(|guest| room.knows(guest))
        {
            return Ok(Arc::clone(room));
        }
        let visitor = network(visitor);
        self.wrong_codes.check(&visitor, now)?;
        match room {
            Some(room) => Ok(room),
            None if is_room_code(&code) && now.duration_since(self.started) < STARTUP => {
                self.early_codes.take(visitor, now)?;
                Err(Refused::HostAway)
            }
            None => {
                self.wrong_codes.take(visitor, now)?;
                Err(Refused::Unknown)
            }
        }
    }

    /// Counts a guest who has not been to this party before.
    pub fn admit(&self, room: &Room, visitor: IpAddr, now: Instant) -> Result<(), Refused> {
        if room.lock().guests.len() >= MAX_GUESTS {
            return Err(Refused::RoomFull);
        }
        Ok(self.new_guests.take(network(visitor), now)?)
    }

    /// What there is to see for somebody who has the link and has not joined yet.
    pub fn look(&self, room: &Room, visitor: IpAddr, now: Instant) -> Result<Look, Refused> {
        self.looks.take(network(visitor), now)?;
        let inner = room.lock();
        // Nobody can join before the host is back, and what played then says nothing anymore.
        let shown = inner.shown.as_ref().filter(|_| inner.line.is_some());
        let shown = shown.ok_or(Refused::HostAway)?;
        Ok(Look::of(shown, self.now_ms()))
    }

    /// What `guest` sees, from now on.
    pub fn watch(&self, room: &Arc<Room>, guest: &str) -> Result<Watcher, Refused> {
        let mut inner = room.lock();
        let watching: usize = inner.guests.values().map(|guest| guest.streams).sum();
        let is_jam = inner.is_jam;
        let known = inner.guests.get_mut(guest).ok_or(Refused::NotJoined)?;
        if is_jam && known.you.borrow().0.blocked {
            return Err(Refused::Removed);
        }
        if known.streams >= MAX_STREAMS_PER_GUEST {
            return Err(Refused::TooMany(MINUTE));
        }
        if watching >= MAX_STREAMS_PER_ROOM {
            return Err(Refused::RoomFull);
        }
        let permit = Arc::clone(&self.streams)
            .try_acquire_owned()
            .map_err(|_| Refused::RelayFull)?;
        known.streams += 1;
        let mut you = known.you.subscribe();
        let mut view = room.view.subscribe();
        you.mark_changed();
        view.mark_changed();
        Ok(Watcher {
            room: Arc::clone(room),
            guest: guest.to_string(),
            view,
            you,
            stopping: self.stopping.subscribe(),
            quiet_until: tokio::time::Instant::now(),
            is_over: false,
            _permit: permit,
        })
    }

    #[cfg(test)]
    pub fn count(&self) -> usize {
        self.rooms.lock().unwrap().len()
    }

    /// Takes every host to have come back by now.
    #[cfg(test)]
    pub fn skip_startup(&mut self) {
        self.started -= STARTUP;
    }

    #[cfg(test)]
    pub fn cut_all_hosts(&self) {
        for room in self.rooms.lock().unwrap().values() {
            let mut inner = room.lock();
            inner.line = None;
            room.view.send_replace(View::Away);
        }
    }

    pub fn stopping(&self) -> watch::Receiver<bool> {
        self.stopping.subscribe()
    }

    /// Ends all connections without ending the parties, for a restart.
    pub fn stop(&self) {
        self.stopping.send_replace(true);
    }
}

/// 16 random bytes in base64url.
pub const GUEST_ID_CHARS: usize = 22;

/// A random id for a guest's cookie.
pub fn new_guest_id() -> String {
    CsrfToken::new_random_len(16).into_secret()
}

/// What all guests of a room get to see.
#[derive(Clone)]
enum View {
    /// The host is not connected.
    Away,
    /// An event with the whole room, ready to send.
    Room(Bytes),
    Over,
}

pub struct Room {
    code: String,
    /// The network the host opened it from.
    host: IpAddr,
    view: watch::Sender<View>,
    inner: Mutex<Inner>,
    actions: Limiter<String>,
    all_actions: Limiter<()>,
    /// Whoever asks for words that the relay does not have asks the host alone. The others wait.
    words_turn: tokio::sync::Mutex<()>,
}

struct Inner {
    line: Option<Line>,
    /// For connections and questions.
    next_id: u64,
    away_since: Instant,
    was_used: bool,
    is_jam: bool,
    /// The room as the host told it last, with times by our clock.
    shown: Option<wire::Room>,
    waiting: HashMap<u64, oneshot::Sender<Answer>>,
    guests: HashMap<String, Guest>,
    /// The words of the song that plays, once somebody has asked for them.
    words: Option<TrackLyrics>,
    /// How often the host was asked for words and had none to give.
    words_failed: u64,
}

/// The host's connection.
struct Line {
    id: u64,
    to_host: mpsc::Sender<ToHost>,
}

struct Guest {
    /// With the time it was true.
    you: watch::Sender<(You, Instant)>,
    streams: usize,
}

impl Room {
    fn new(code: String, host: IpAddr, now: Instant) -> Self {
        Self {
            code,
            host,
            view: watch::Sender::new(View::Away),
            inner: Mutex::new(Inner {
                line: None,
                next_id: 0,
                away_since: now,
                was_used: false,
                is_jam: false,
                shown: None,
                waiting: HashMap::new(),
                guests: HashMap::new(),
                words: None,
                words_failed: 0,
            }),
            actions: Limiter::new(60, MINUTE),
            all_actions: Limiter::new(600, MINUTE),
            words_turn: tokio::sync::Mutex::default(),
        }
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap()
    }

    fn is_abandoned(&self, now: Instant) -> bool {
        let inner = self.lock();
        let keep = if inner.was_used {
            KEEP_AWAY
        } else {
            KEEP_UNUSED
        };
        inner.line.is_none() && now.duration_since(inner.away_since) >= keep
    }

    fn end(&self) {
        let mut inner = self.lock();
        inner.line = None;
        inner.waiting.clear();
        self.view.send_replace(View::Over);
    }

    // --- The host's side ---

    /// Makes this the host's connection. A former one that is still open gets no more questions,
    /// which is how it learns that it is over.
    pub fn connect(&self, to_host: mpsc::Sender<ToHost>) -> u64 {
        let mut inner = self.lock();
        inner.next_id += 1;
        let id = inner.next_id;
        inner.line = Some(Line { id, to_host });
        inner.waiting.clear();
        id
    }

    /// The connection `line` is lost. What the guests did is still known to the host.
    pub fn disconnect(&self, line: u64, now: Instant) {
        let mut inner = self.lock();
        if inner.is_current(line) {
            inner.line = None;
            inner.away_since = now;
            inner.waiting.clear();
            self.view.send_replace(View::Away);
        }
    }

    /// Takes over what the host sent on the connection `line`.
    pub fn update(&self, line: u64, state: State, now: Instant, now_ms: i64) {
        let mut inner = self.lock();
        if !inner.is_current(line) {
            return;
        }
        inner.was_used = true;
        for guest in state.guests {
            if is_guest_tag(&guest.guest) {
                inner.remember(&guest.guest, guest.you.checked(), now);
            }
        }
        if let Some(room) = state.room {
            let mut room = room.checked();
            inner.is_jam = room.jam.is_some();
            // The host's clock may be wrong, and guests can only compare theirs with ours.
            let behind_ms = now_ms.saturating_sub(state.sent_at_ms);
            // That includes the time the message took, unless the host knows better.
            let behind_ms = state
                .clock_offset_ms
                .filter(|offset_ms| (0..=MAX_UNDERWAY_MS).contains(&(behind_ms - offset_ms)))
                .unwrap_or(behind_ms);
            room.player.position_timestamp_ms = room
                .player
                .position_timestamp_ms
                .saturating_add(behind_ms)
                .max(0);
            self.view
                .send_replace(View::Room(event("party_room", &room)));
            inner.shown = Some(room);
            if inner.words_now().is_none() {
                inner.words = None;
            }
        }
    }

    /// Returns whether somebody was waiting for this answer.
    pub fn answer(&self, line: u64, id: u64, answer: Answer) -> bool {
        let mut inner = self.lock();
        if !inner.is_current(line) {
            return false;
        }
        let waiting = inner.waiting.remove(&id);
        waiting.is_some_and(|waiting| waiting.send(answer.checked()).is_ok())
    }

    // --- The guests' side ---

    pub fn knows(&self, guest: &str) -> bool {
        self.lock().guests.contains_key(guest)
    }

    pub fn remember(&self, guest: &str, you: You, now: Instant) {
        self.lock().remember(guest, you, now);
    }

    /// Lets the host carry out a guest's action.
    pub async fn ask(
        &self,
        guest: &str,
        visitor: IpAddr,
        action: GuestAction,
        now: Instant,
    ) -> Result<Answer, Refused> {
        self.actions.take(guest.to_string(), now)?;
        self.pass_on(guest, visitor, action, now).await
    }

    /// The words of the song that plays. The host is asked once a song, and everybody else is
    /// answered from memory: a whole party opens them at the same moment.
    pub async fn words(
        &self,
        guest: &str,
        visitor: IpAddr,
        now: Instant,
    ) -> Result<Answer, Refused> {
        self.actions.take(guest.to_string(), now)?;
        self.lock().may_read(guest)?;
        let failed = self.lock().words_failed;
        let _turn = self.words_turn.lock().await;
        {
            let inner = self.lock();
            if let Some(lyrics) = inner.words_now() {
                return Ok(Answer::Lyrics { lyrics });
            }
            // The one ahead in line got nothing. Ask again a little later, not all at once.
            if inner.words_failed != failed {
                return Err(Refused::TooMany(Duration::from_secs(2)));
            }
        }
        let answer = self.pass_on(guest, visitor, GuestAction::Lyrics, now).await;
        let mut inner = self.lock();
        match &answer {
            Ok(Answer::Lyrics { lyrics }) => inner.words = Some(lyrics.clone()),
            _ => inner.words_failed += 1,
        }
        answer
    }

    async fn pass_on(
        &self,
        guest: &str,
        visitor: IpAddr,
        action: GuestAction,
        now: Instant,
    ) -> Result<Answer, Refused> {
        self.all_actions.take((), now)?;
        // The player may try two lyrics providers in succession.
        let timeout = match action {
            GuestAction::Lyrics => Duration::from_secs(20),
            _ => ANSWER_TIMEOUT,
        };
        let (sender, answer) = oneshot::channel();
        let question = {
            let mut inner = self.lock();
            inner.next_id += 1;
            let id = inner.next_id;
            let line = inner.line.as_ref().ok_or(Refused::HostAway)?;
            let busy = Refused::TooMany(Duration::from_secs(2));
            if inner.waiting.len() >= MAX_WAITING {
                return Err(busy);
            }
            let ask = ToHost::Ask(Ask {
                id,
                guest: guest.to_string(),
                address: network(visitor),
                action,
            });
            line.to_host.try_send(ask).map_err(|_| busy)?;
            inner.waiting.insert(id, sender);
            Question { room: self, id }
        };
        let answer = tokio::time::timeout(timeout, answer).await;
        drop(question);
        match answer {
            Ok(Ok(answer)) => Ok(answer),
            Ok(Err(_)) => Err(Refused::HostAway),
            Err(_) => Err(Refused::HostSlow),
        }
    }
}

impl Inner {
    fn is_current(&self, line: u64) -> bool {
        self.line.as_ref().is_some_and(|current| current.id == line)
    }

    fn words_now(&self) -> Option<TrackLyrics> {
        let playing = self.shown.as_ref()?.player.track.as_ref()?;
        let words = self.words.as_ref()?;
        (words.track_uri == playing.uri).then(|| words.clone())
    }

    /// Only who has joined, and not whom the host removed, reads what the relay keeps.
    fn may_read(&self, guest: &str) -> Result<(), Refused> {
        let known = self.guests.get(guest).ok_or(Refused::NotJoined)?;
        if known.you.borrow().0.blocked {
            return Err(Refused::Removed);
        }
        Ok(())
    }

    fn remember(&mut self, guest: &str, you: You, now: Instant) {
        if let Some(known) = self.guests.get(guest) {
            known.you.send_replace((you, now));
        } else if self.guests.len() < MAX_GUESTS {
            let guest_state = Guest {
                you: watch::Sender::new((you, now)),
                streams: 0,
            };
            self.guests.insert(guest.to_string(), guest_state);
        }
    }
}

/// Takes a question back when the guest does not wait for the answer.
struct Question<'a> {
    room: &'a Room,
    id: u64,
}

impl Drop for Question<'_> {
    fn drop(&mut self) {
        self.room.lock().waiting.remove(&self.id);
    }
}

/// A guest's open page.
pub struct Watcher {
    room: Arc<Room>,
    guest: String,
    view: watch::Receiver<View>,
    you: watch::Receiver<(You, Instant)>,
    stopping: watch::Receiver<bool>,
    quiet_until: tokio::time::Instant,
    is_over: bool,
    _permit: OwnedSemaphorePermit,
}

impl Drop for Watcher {
    fn drop(&mut self) {
        if let Some(guest) = self.room.lock().guests.get_mut(&self.guest) {
            guest.streams -= 1;
        }
    }
}

impl Watcher {
    /// The next piece of the event stream. A page that reads slowly skips states instead of
    /// collecting them.
    pub async fn next(mut self) -> Option<(Result<Bytes, Infallible>, Self)> {
        if self.is_over {
            return None;
        }
        let quiet_until = self.quiet_until;
        let view = &mut self.view;
        let piece = tokio::select! {
            () = until_true(&mut self.stopping) => return None,
            Ok(()) = self.you.changed() => {
                let (mut you, at) = self.you.borrow_and_update().clone();
                you.cooldown_remaining_secs = you
                    .cooldown_remaining_secs
                    .saturating_sub(at.elapsed().as_secs());
                // In a Jam, whoever is removed does not get to see it anymore.
                self.is_over = you.blocked && self.room.lock().is_jam;
                event("party_you", &you)
            }
            Ok(()) = async {
                tokio::time::sleep_until(quiet_until).await;
                view.changed().await
            } => {
                self.quiet_until = tokio::time::Instant::now() + ROOM_GAP;
                let view = self.view.borrow_and_update().clone();
                match view {
                    View::Room(event) => event,
                    View::Away => Bytes::from_static(b"event: party_away\ndata: {}\n\n"),
                    View::Over => {
                        self.is_over = true;
                        Bytes::from_static(b"event: party_closed\ndata: {}\n\n")
                    }
                }
            }
            () = tokio::time::sleep(KEEP_ALIVE) => Bytes::from_static(b": still here\n\n"),
        };
        Some((Ok(piece), self))
    }
}

fn event(name: &str, data: &impl Serialize) -> Bytes {
    // JSON has no line breaks outside of its strings, and escapes them there.
    let data = serde_json::to_string(data).unwrap_or_else(|_| "{}".to_string());
    Bytes::from(format!("event: {name}\ndata: {data}\n\n"))
}
