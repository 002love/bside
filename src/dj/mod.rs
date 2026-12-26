//! The talk with Spotify's DJ, and the moods to start one with.
//!
//! [`DjHub`] is what the web API asks. It passes a request on, starts the DJ first if it is not
//! playing, and watches the player for the answer: Spotify never replies to the request itself.
//! Talk and moods belong to the account and are kept in the database.

mod answer;
pub mod moods;
#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, broadcast, watch};
use tokio::time::Instant;

use crate::db::Database;
use crate::library::LibraryError;
use crate::library::model::Song;
use crate::listen_along::BoxFuture;
use crate::spotify::{DjNow, PlayRequest, PlayerError, PlayerSnapshot, dj_uri, fetch_dj_ideas};
use crate::web::PlayerHub;
use answer::{Answer, Heard, HeardNews, News};
use moods::{Mood, MoodForm, check_words, read_picture, ready_made};

/// Followed by the account.
const MOODS_KEY: &str = "dj_moods:";
const TALK_KEY: &str = "dj_talk:";
/// Letters in a request.
pub const MAX_WORDS: usize = 300;
const MAX_TURNS: usize = 30;
/// A talk is over when nobody has said anything for this long. The next one starts empty.
const TALK_LASTS_MS: i64 = 8 * 60 * 60 * 1000;

/// The DJ greets before it listens.
const START_TIMEOUT: Duration = Duration::from_secs(20);
/// While the DJ is already on (speaking a clip or acknowledging a prompt), it stops taking
/// requests for several seconds. Wait long enough before restarting it.
const LISTENS_SOON: Duration = Duration::from_secs(15);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(45);

const GONE: LibraryError = LibraryError::InvalidInput("This mood is no longer there");
const DOES_NOT_LISTEN: &str = "The DJ takes no requests on this player. Play on another one, or on bside itself.";
const NO_ANSWER: &str = "The DJ did not answer. Try again.";
const NO_SONGS: &str = "The DJ found no songs. Try again.";
const MOVED_ON: &str = "The DJ moved on to something else. Try again.";
/// Upper bound on draining queued player snapshots before sending a request.
const MAX_DRAIN: usize = 64;

/// Where the DJ plays: at Spotify, or in the demo.
pub trait DjSource: Send + Sync {
    /// The connected account. Nobody sees the talk of another one.
    fn account(&self) -> BoxFuture<'_, Option<String>>;
    fn player(&self) -> BoxFuture<'_, PlayerSnapshot>;
    fn changes(&self) -> broadcast::Receiver<PlayerSnapshot>;
    fn start(&self) -> BoxFuture<'_, Result<(), PlayerError>>;
    /// Only heard while [`DjNow::listens`]. May not be sent twice.
    fn tell(&self, words: String) -> BoxFuture<'_, Result<(), PlayerError>>;
    /// Switches to a different vibe while [`DjNow::can_jump`].
    fn jump(&self) -> BoxFuture<'_, Result<(), PlayerError>>;
    /// What one might ask for.
    fn ideas(&self) -> BoxFuture<'_, Vec<String>>;
    /// Whether moods can have pictures of their own.
    fn takes_pictures(&self) -> bool {
        true
    }

    /// The talk or the moods are different now. They are bside's own, so Spotify never hears of
    /// it.
    fn changed(&self) {}
}

pub struct SpotifyDj {
    player: Arc<PlayerHub>,
}

impl SpotifyDj {
    pub fn new(player: Arc<PlayerHub>) -> Self {
        Self { player }
    }
}

impl DjSource for SpotifyDj {
    fn account(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async {
            let session = self.player.active_session().await?;
            Some(session.username()).filter(|name| !name.is_empty())
        })
    }

    fn player(&self) -> BoxFuture<'_, PlayerSnapshot> {
        Box::pin(self.player.snapshot())
    }

    fn changes(&self) -> broadcast::Receiver<PlayerSnapshot> {
        self.player.subscribe()
    }

    fn start(&self) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async {
            let request = PlayRequest {
                context_uri: Some(dj_uri()),
                ..Default::default()
            };
            self.player.play(request).await.map(|_| ())
        })
    }

    fn tell(&self, words: String) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async move { self.player.tell_dj(&words).await })
    }

    fn jump(&self) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async { self.player.jump_dj().await })
    }

    fn ideas(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async {
            let Some(session) = self.player.active_session().await else {
                return Vec::new();
            };
            fetch_dj_ideas(&session).await.unwrap_or_else(|err| {
                log::warn!("Could not read what the DJ suggests: {err:#}");
                Vec::new()
            })
        })
    }
}

/// A request (or an unprompted set) and what the DJ made of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Turn {
    pub id: u64,
    /// `None` when the DJ picked songs on its own without a request.
    #[serde(default)]
    pub asked: Option<String>,
    pub asked_at_ms: i64,
    /// The mood it came from.
    pub mood_id: Option<String>,
    pub says: Option<String>,
    pub songs: Vec<Song>,
    /// The DJ is not done with its answer.
    pub is_waiting: bool,
    /// Why there is no answer.
    pub problem: Option<String>,
}

impl Turn {
    fn has_songs(&self) -> bool {
        !self.songs.is_empty()
    }

    fn is_kept_on_new_turn(&self) -> bool {
        self.has_songs() || (self.asked.is_none() && self.says.is_some())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct DjView {
    /// The latest one is last.
    pub turns: Vec<Turn>,
    pub moods: Vec<Mood>,
    pub takes_pictures: bool,
}

struct Kept {
    account: String,
    turns: Vec<Turn>,
    moods: Vec<Mood>,
}

struct HeardState {
    heard: Heard,
    /// The monologue turn currently being updated as its songs arrive.
    turn_id: Option<u64>,
    /// Turn id of an active `ask()` while `follow()` is running.
    in_flight: Option<u64>,
}

impl Default for HeardState {
    fn default() -> Self {
        Self {
            heard: Heard::default(),
            turn_id: None,
            in_flight: None,
        }
    }
}

pub struct DjHub {
    source: Arc<dyn DjSource>,
    db_path: PathBuf,
    /// Held while something is written to the database, so that nothing overtakes it.
    kept: Mutex<Option<Kept>>,
    changes: broadcast::Sender<DjView>,
    /// The turn the DJ is asked about. Another one makes it forget the last.
    asking: watch::Sender<u64>,
    /// Tracks unprompted DJ sets from the player stream.
    heard: Mutex<HeardState>,
}

impl DjHub {
    pub fn new(source: Arc<dyn DjSource>, db_path: PathBuf) -> Self {
        Self {
            source,
            db_path,
            kept: Mutex::new(None),
            changes: broadcast::channel(32).0,
            asking: watch::Sender::new(0),
            heard: Mutex::new(HeardState::default()),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<DjView> {
        self.changes.subscribe()
    }

    pub async fn view(&self) -> Result<DjView, LibraryError> {
        self.with_kept(|kept| Ok(self.show(kept))).await
    }

    pub async fn ideas(&self) -> Vec<String> {
        self.source.ideas().await
    }

    /// Passes a request on, or the one of a mood. The answer comes as changes of the talk.
    pub async fn ask(
        self: &Arc<Self>,
        words: Option<&str>,
        mood_id: Option<String>,
    ) -> Result<DjView, LibraryError> {
        let now_ms = now_ms();
        let (turn, words) = self
            .change(|kept| {
                let words = match (words, &mood_id) {
                    (Some(words), _) => words.trim().to_string(),
                    (None, Some(id)) => {
                        let mood = kept.moods.iter().find(|mood| mood.id == *id);
                        mood.ok_or(GONE)?.words.clone()
                    }
                    (None, None) => String::new(),
                };
                check_words(&words)?;
                if is_over(&kept.turns, now_ms) {
                    kept.turns.clear();
                }
                // Whoever asks again does not want to know any more why it did not work, or keep an
                // interrupted request that never got any songs.
                kept.turns.retain(Turn::is_kept_on_new_turn);
                for turn in &mut kept.turns {
                    turn.is_waiting = false;
                }
                let last = kept.turns.last().map_or(0, |turn| turn.id);
                let id = last.max(*self.asking.borrow()) + 1;
                // Publish generation under the `kept` lock so concurrent `ask`/`jump`/`clear`
                // cannot allocate the same id or miss cancelling each other.
                self.asking.send_replace(id);
                kept.turns.push(Turn {
                    id,
                    asked: Some(words.clone()),
                    asked_at_ms: now_ms,
                    mood_id,
                    says: None,
                    songs: Vec::new(),
                    is_waiting: true,
                    problem: None,
                });
                let too_many = kept.turns.len().saturating_sub(MAX_TURNS);
                kept.turns.drain(..too_many);
                Ok((id, words))
            })
            .await?;
        {
            let mut state = self.heard.lock().await;
            if *self.asking.borrow() == turn {
                state.in_flight = Some(turn);
                state.turn_id = None;
            }
        }
        let hub = Arc::clone(self);
        tokio::spawn(async move { hub.follow(turn, words).await });
        self.view().await
    }

    /// Clears the talk history and forgets any in-flight request.
    pub async fn clear(&self) -> Result<DjView, LibraryError> {
        let player = self.source.player().await;
        self.change(|kept| {
            let next = self.asking.borrow().saturating_add(1);
            self.asking.send_replace(next);
            kept.turns.clear();
            Ok(())
        })
        .await?;
        {
            let mut state = self.heard.lock().await;
            state.in_flight = None;
            state.turn_id = None;
            state.heard.adopt_snapshot(&player);
        }
        self.view().await
    }

    /// Switches the DJ to a different vibe, or starts it if it is not playing.
    pub async fn jump(&self) -> Result<(), PlayerError> {
        let player = self.source.player().await;
        let _ = self
            .change(|kept| {
                let next = self.asking.borrow().saturating_add(1);
                self.asking.send_replace(next);
                kept.turns.retain(|turn| !turn.is_waiting || turn.has_songs());
                for turn in &mut kept.turns {
                    turn.is_waiting = false;
                }
                Ok(())
            })
            .await;
        {
            let mut state = self.heard.lock().await;
            state.in_flight = None;
            state.turn_id = None;
            state.heard.adopt_snapshot(&player);
        }
        if player.dj.as_ref().is_some_and(|dj| dj.can_jump) {
            self.source.jump().await
        } else {
            self.source.start().await
        }
    }

    /// Watches the player so DJ sets played without a request are kept in the talk as well.
    pub async fn listen(self: Arc<Self>, mut shutdown: watch::Receiver<bool>) {
        let mut changes = self.source.changes();
        self.observe(&self.source.player().await).await;
        loop {
            let received = tokio::select! {
                _ = shutdown.wait_for(|done| *done) => None,
                next = changes.recv() => Some(next),
            };
            let player = match received {
                None | Some(Err(broadcast::error::RecvError::Closed)) => return,
                Some(Ok(player)) => player,
                Some(Err(broadcast::error::RecvError::Lagged(_))) => self.source.player().await,
            };
            self.observe(&player).await;
        }
    }

    /// Reads one player snapshot and records or updates an unprompted DJ set if appropriate.
    pub(super) async fn observe(&self, player: &PlayerSnapshot) {
        enum Action {
            None,
            Start { says: Option<String>, songs: Vec<Song> },
            Update { id: u64, says: Option<String>, songs: Vec<Song> },
        }

        let action = {
            let mut state = self.heard.lock().await;
            if state.in_flight.is_some() {
                return;
            }
            match state.heard.read(player) {
                HeardNews::Nothing => Action::None,
                HeardNews::Left => {
                    state.turn_id = None;
                    Action::None
                }
                HeardNews::Started => {
                    state.turn_id = None;
                    Action::Start {
                        says: state.heard.says.clone(),
                        songs: state.heard.songs.clone(),
                    }
                }
                HeardNews::Updated => match state.turn_id {
                    Some(id) => Action::Update {
                        id,
                        says: state.heard.says.clone(),
                        songs: state.heard.songs.clone(),
                    },
                    None => Action::None,
                },
            }
        };

        match action {
            Action::None => {}
            Action::Start { says, songs } => {
                let now_ms = now_ms();
                let created = self
                    .change(|kept| {
                        if is_over(&kept.turns, now_ms) {
                            kept.turns.clear();
                        }
                        if kept.turns.last().is_some_and(|last| last.is_waiting) {
                            return Ok(None);
                        }
                        let existing = kept.turns.last().filter(|last| {
                            (!songs.is_empty()
                                && songs
                                    .iter()
                                    .any(|song| last.songs.iter().any(|k| k.uri == song.uri)))
                                || (songs.is_empty() && says.is_some() && last.says == says)
                        });
                        if let Some(last) = existing {
                            return Ok((last.asked.is_none()).then_some(last.id));
                        }
                        kept.turns.retain(Turn::is_kept_on_new_turn);
                        let last = kept.turns.last().map_or(0, |turn| turn.id);
                        let id = last.max(*self.asking.borrow()) + 1;
                        kept.turns.push(Turn {
                            id,
                            asked: None,
                            asked_at_ms: now_ms,
                            mood_id: None,
                            says: says.clone(),
                            songs: songs.clone(),
                            is_waiting: false,
                            problem: None,
                        });
                        let too_many = kept.turns.len().saturating_sub(MAX_TURNS);
                        kept.turns.drain(..too_many);
                        Ok(Some(id))
                    })
                    .await;
                match created {
                    Ok(turn_id) => {
                        let mut state = self.heard.lock().await;
                        if state.in_flight.is_none() {
                            state.turn_id = turn_id;
                        }
                    }
                    Err(LibraryError::NotConnected) => {}
                    Err(err) => log::warn!("Could not keep what the DJ played: {err}"),
                }
            }
            Action::Update { id, says, songs } => {
                self.change_turn(id, |turn| {
                    turn.says = says;
                    turn.songs = songs;
                })
                .await;
            }
        }
    }

    pub async fn save_mood(&self, form: MoodForm) -> Result<(Mood, DjView), LibraryError> {
        let is_new_picture = form.picture.as_deref().is_some_and(|it| it.starts_with("data:"));
        let new_picture = match form.picture.clone().filter(|_| is_new_picture) {
            Some(_) if !self.source.takes_pictures() => {
                return Err(LibraryError::InvalidInput("The demo does not keep pictures"));
            }
            Some(address) => {
                let read = tokio::task::spawn_blocking(move || read_picture(&address));
                Some(read.await.map_err(|_| LibraryError::NotKept)??)
            }
            None => None,
        };
        let picture = match &new_picture {
            Some(new) => Some(new.id.clone()),
            None => form.picture.clone(),
        };
        let mut guard = self.kept.lock().await;
        let kept = self.load(&mut guard).await?;
        let mut moods = kept.moods.clone();
        if new_picture.is_none() && picture.is_some() {
            let before = moods.iter().find(|mood| Some(&mood.id) == form.id.as_ref());
            if before.is_none_or(|mood| mood.picture != picture) {
                return Err(LibraryError::InvalidInput("This picture is no longer there"));
            }
        }
        let has_picture = picture.is_some();
        let mood = moods::save(&mut moods, form, picture)?;
        let (account, id) = (kept.account.clone(), mood.id.clone());
        let (key, moods_now) = (format!("{MOODS_KEY}{account}"), moods.clone());
        self.write(move |db| {
            match new_picture {
                Some(new) => db.keep_mood_picture(&account, &id, &new.id, &new.jpeg)?,
                None if !has_picture => db.forget_mood_picture(&account, &id)?,
                None => {}
            }
            db.set_setting_json(&key, &moods_now)
        })
        .await?;
        kept.moods = moods;
        Ok((mood, self.tell_pages(kept)))
    }

    pub async fn delete_mood(&self, id: &str) -> Result<DjView, LibraryError> {
        let mut guard = self.kept.lock().await;
        let kept = self.load(&mut guard).await?;
        let mut moods = kept.moods.clone();
        moods.retain(|mood| mood.id != id);
        if moods.len() == kept.moods.len() {
            return Err(GONE);
        }
        let (account, id) = (kept.account.clone(), id.to_string());
        let (key, moods_now) = (format!("{MOODS_KEY}{account}"), moods.clone());
        self.write(move |db| {
            db.forget_mood_picture(&account, &id)?;
            db.set_setting_json(&key, &moods_now)
        })
        .await?;
        kept.moods = moods;
        Ok(self.tell_pages(kept))
    }

    pub async fn picture(&self, id: &str) -> Option<Vec<u8>> {
        let (db_path, id) = (self.db_path.clone(), id.to_string());
        let read = move || Database::open(&db_path)?.mood_picture(&id);
        tokio::task::spawn_blocking(read).await.ok()?.ok()?
    }

    /// Talks to the DJ until it has answered, or somebody asks for something else.
    async fn follow(&self, turn: u64, words: String) {
        let mut asking = self.asking.subscribe();
        let outcome = tokio::select! {
            result = self.converse(turn, words) => Some(result),
            _ = asking.wait_for(|now| *now != turn) => None,
        };
        let Some(outcome) = outcome else {
            let mut state = self.heard.lock().await;
            if state.in_flight == Some(turn) {
                state.in_flight = None;
            }
            return;
        };
        let (problem, answered) = match outcome {
            Ok(answer) => (None, Some(answer)),
            Err(err) => (Some(err), None),
        };
        let fallback_player = match answered.is_none() {
            true => Some(self.source.player().await),
            false => None,
        };
        {
            let mut state = self.heard.lock().await;
            if state.in_flight == Some(turn) {
                state.in_flight = None;
                state.turn_id = None;
                if let Some((mix, says, songs)) = answered {
                    state.heard.adopt_answer(mix, says, songs);
                } else if let Some(player) = fallback_player {
                    state.heard.adopt_snapshot(&player);
                }
            }
        }
        self.change_turn(turn, |turn| {
            turn.is_waiting = false;
            turn.problem = problem.filter(|_| !turn.has_songs()).map(|text| {
                if turn.says.is_some() && text == NO_ANSWER {
                    NO_SONGS.to_string()
                } else {
                    text
                }
            });
        })
        .await;
    }

    async fn converse(
        &self,
        turn: u64,
        words: String,
    ) -> Result<(String, Option<String>, Vec<Song>), String> {
        let mut changes = self.source.changes();
        let before = self.ready_to_tell(&mut changes).await?;
        self.source.tell(words).await.map_err(|err| err.message)?;
        let mut answer = Answer::to(before);
        let deadline = Instant::now() + ANSWER_TIMEOUT;
        loop {
            let Some(player) = self.next(&mut changes, deadline).await else {
                return Err(NO_ANSWER.to_string());
            };
            let news = answer.read(&player);
            if matches!(news, News::Some | News::Complete) {
                self.change_turn(turn, |turn| {
                    turn.says = answer.says.clone();
                    turn.songs = answer.songs.clone();
                })
                .await;
            }
            match news {
                News::Complete => return Ok((answer.mix, answer.says, answer.songs)),
                News::Left => return Err("Something else is playing now.".to_string()),
                News::MovedOn => return Err(MOVED_ON.to_string()),
                News::Some | News::Nothing => {}
            }
        }
    }

    /// Waits for a listening DJ and drains any queued pre-request snapshots, revalidating if a
    /// newer queued snapshot stopped listening before we send the prompt.
    async fn ready_to_tell(
        &self,
        changes: &mut broadcast::Receiver<PlayerSnapshot>,
    ) -> Result<DjNow, String> {
        for _ in 0..2 {
            let mut before = self.until_it_listens(changes).await?;
            let mut still_listens = true;
            for _ in 0..MAX_DRAIN {
                match changes.try_recv() {
                    Ok(player) => match player.dj {
                        Some(dj) if dj.listens => {
                            before = dj;
                            still_listens = true;
                        }
                        _ => still_listens = false,
                    },
                    Err(broadcast::error::TryRecvError::Lagged(_)) => {
                        match self.source.player().await.dj {
                            Some(dj) if dj.listens => {
                                before = dj;
                                still_listens = true;
                            }
                            _ => still_listens = false,
                        }
                    }
                    Err(
                        broadcast::error::TryRecvError::Empty
                        | broadcast::error::TryRecvError::Closed,
                    ) => break,
                }
            }
            if still_listens {
                return Ok(before);
            }
        }
        self.until_it_listens(changes).await
    }

    /// The DJ as it is when it takes requests, started if it is not on.
    async fn until_it_listens(
        &self,
        changes: &mut broadcast::Receiver<PlayerSnapshot>,
    ) -> Result<DjNow, String> {
        let player = self.source.player().await;
        let is_on = player
            .dj
            .as_ref()
            .is_some_and(|dj| dj.is_acknowledging || (!player.is_paused && player.is_playing));
        if let Some(dj) = player.dj.filter(|dj| dj.listens) {
            return Ok(dj);
        }
        if is_on
            && let Some(dj) = self
                .listens_until(changes, Instant::now() + LISTENS_SOON, true)
                .await
        {
            return Ok(dj);
        }
        self.source.start().await.map_err(|err| err.message)?;
        self.listens_until(changes, Instant::now() + START_TIMEOUT, false)
            .await
            .ok_or_else(|| DOES_NOT_LISTEN.to_string())
    }

    async fn listens_until(
        &self,
        changes: &mut broadcast::Receiver<PlayerSnapshot>,
        deadline: Instant,
        stop_if_left: bool,
    ) -> Option<DjNow> {
        loop {
            let player = self.next(changes, deadline).await?;
            match player.dj {
                Some(dj) if dj.listens => return Some(dj),
                None if stop_if_left => return None,
                Some(dj) if stop_if_left && player.is_paused && !dj.is_acknowledging => return None,
                _ => {}
            }
        }
    }

    /// The next thing the player does, `None` if it does nothing until then.
    async fn next(
        &self,
        changes: &mut broadcast::Receiver<PlayerSnapshot>,
        deadline: Instant,
    ) -> Option<PlayerSnapshot> {
        match tokio::time::timeout_at(deadline, changes.recv()).await.ok()? {
            Ok(player) => Some(player),
            Err(broadcast::error::RecvError::Lagged(_)) => Some(self.source.player().await),
            Err(broadcast::error::RecvError::Closed) => None,
        }
    }

    async fn change_turn(&self, id: u64, change: impl FnOnce(&mut Turn)) {
        let changed = self
            .change(|kept| {
                if let Some(turn) = kept.turns.iter_mut().find(|turn| turn.id == id) {
                    change(turn);
                }
                Ok(())
            })
            .await;
        if let Err(err) = changed {
            log::warn!("Could not keep what the DJ said: {err}");
        }
    }

    fn show(&self, kept: &Kept) -> DjView {
        DjView {
            turns: match is_over(&kept.turns, now_ms()) {
                true => Vec::new(),
                false => kept.turns.clone(),
            },
            moods: kept.moods.clone(),
            takes_pictures: self.source.takes_pictures(),
        }
    }

    fn tell_pages(&self, kept: &Kept) -> DjView {
        self.source.changed();
        let view = self.show(kept);
        let _ = self.changes.send(view.clone());
        view
    }

    async fn with_kept<T>(
        &self,
        look: impl FnOnce(&Kept) -> Result<T, LibraryError>,
    ) -> Result<T, LibraryError> {
        let mut guard = self.kept.lock().await;
        look(self.load(&mut guard).await?)
    }

    /// Changes the talk, and tells every page.
    async fn change<T>(
        &self,
        change: impl FnOnce(&mut Kept) -> Result<T, LibraryError>,
    ) -> Result<T, LibraryError> {
        let mut guard = self.kept.lock().await;
        let kept = self.load(&mut guard).await?;
        let answer = change(kept)?;
        self.tell_pages(kept);
        let (key, turns) = (format!("{TALK_KEY}{}", kept.account), kept.turns.clone());
        self.write(move |db| db.set_setting_json(&key, &turns)).await?;
        Ok(answer)
    }

    /// What there is of the account that is connected.
    async fn load<'a>(&self, kept: &'a mut Option<Kept>) -> Result<&'a mut Kept, LibraryError> {
        let account = self.source.account().await.ok_or(LibraryError::NotConnected)?;
        if kept.as_ref().is_none_or(|kept| kept.account != account) {
            let (db_path, name) = (self.db_path.clone(), account.clone());
            let read = move || {
                let db = Database::open(&db_path)?;
                let turns: Option<Vec<Turn>> = db.get_setting_json(&format!("{TALK_KEY}{name}"))?;
                let moods: Option<Vec<Mood>> = db.get_setting_json(&format!("{MOODS_KEY}{name}"))?;
                anyhow::Ok((turns.unwrap_or_default(), moods.unwrap_or_else(ready_made)))
            };
            let (mut turns, moods) = tokio::task::spawn_blocking(read)
                .await
                .map_err(anyhow::Error::from)
                .flatten()
                .map_err(not_kept)?;
            // bside was closed in the middle of it.
            for turn in turns.iter_mut().filter(|turn| turn.is_waiting) {
                turn.is_waiting = false;
                turn.problem = (!turn.has_songs()).then(|| {
                    if turn.says.is_some() {
                        NO_SONGS.to_string()
                    } else {
                        NO_ANSWER.to_string()
                    }
                });
            }
            *kept = Some(Kept { account, turns, moods });
        }
        Ok(kept.as_mut().expect("just read"))
    }

    async fn write(
        &self,
        work: impl FnOnce(&Database) -> anyhow::Result<()> + Send + 'static,
    ) -> Result<(), LibraryError> {
        let db_path = self.db_path.clone();
        tokio::task::spawn_blocking(move || work(&Database::open(&db_path)?))
            .await
            .map_err(anyhow::Error::from)
            .flatten()
            .map_err(not_kept)
    }
}

fn not_kept(err: anyhow::Error) -> LibraryError {
    log::warn!("Could not keep the talk with the DJ: {err:#}");
    LibraryError::NotKept
}

fn is_over(turns: &[Turn], now_ms: i64) -> bool {
    turns
        .last()
        .is_some_and(|turn| now_ms - turn.asked_at_ms > TALK_LASTS_MS)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
