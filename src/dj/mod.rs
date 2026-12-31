//! The talk with Spotify's DJ, and the moods to start one with.
//!
//! [`DjHub`] is what the web API asks. It passes a request on, starts the DJ first if it is not
//! playing, and watches the player for the answer: Spotify never replies to the request itself.
//! Talk and moods belong to the account and are kept in the database.

mod answer;
pub mod moods;
mod settings;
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
use crate::spotify::{
    DjBlock, DjNow, DjTalks, DjVoices, PlayRequest, PlayerError, PlayerSnapshot,
    SPOTIFY_VOICE_CLIP_PREFIX, ServiceError, dj_uri, fetch_dj_blocks, fetch_dj_ideas,
    fetch_dj_talks, fetch_dj_voices, save_dj_talks, save_dj_voice,
};
use crate::web::PlayerHub;
use answer::{Answer, Heard, HeardNews, News};
use moods::{Mood, MoodForm, check_words, read_picture, ready_made};
use settings::{SETTINGS_KEY, Settings};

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
/// When to look for the words of a turn, in seconds after the last look. Spotify may not have them
/// right away.
const LOOKS_AFTER: [u64; 5] = [0, 1, 2, 4, 8];
/// The words are found by the songs. They come a moment after the DJ began to speak, and then its
/// next words are due at once.
const SONGS_LOOK: Duration = Duration::from_millis(200);
const SONGS_LOOKS: usize = 75;
/// Upper bound on draining queued player snapshots before sending a request.
const MAX_DRAIN: usize = 64;

/// Where the DJ plays: at Spotify, or in the demo.
pub trait DjSource: Send + Sync {
    /// The connected account. Nobody sees the talk of another one.
    fn account(&self) -> BoxFuture<'_, Option<String>>;
    fn player(&self) -> BoxFuture<'_, PlayerSnapshot>;
    fn changes(&self) -> broadcast::Receiver<PlayerSnapshot>;
    /// An event queued before switching outputs may still describe a personal device.
    fn for_output(&self, player: PlayerSnapshot) -> PlayerSnapshot {
        player
    }
    fn start(&self) -> BoxFuture<'_, Result<(), PlayerError>>;
    /// The DJ right before the request. `None` means no command was sent and the player needs a
    /// separate start.
    fn start_with_request<'a>(
        &'a self,
        _words: &'a str,
    ) -> BoxFuture<'a, Result<Option<DjNow>, PlayerError>> {
        Box::pin(std::future::ready(Ok(None)))
    }
    /// Only heard while [`DjNow::listens`]. May not be sent twice.
    fn tell(&self, words: String) -> BoxFuture<'_, Result<(), PlayerError>>;
    /// Switches to a different vibe while [`DjNow::can_jump`].
    fn jump(&self) -> BoxFuture<'_, Result<(), PlayerError>>;
    /// What it says around the songs it plays now, and maybe around others.
    fn blocks(&self) -> BoxFuture<'_, Vec<DjBlock>>;
    /// What one might ask for.
    fn ideas(&self) -> BoxFuture<'_, Vec<String>>;
    /// Everybody the DJ can be.
    fn voices(&self) -> BoxFuture<'_, Result<Vec<DjVoices>, LibraryError>>;
    /// The one it is as long as nobody has picked or heard another.
    fn first_voice(&self) -> Option<String> {
        None
    }
    fn save_voice<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<(), LibraryError>>;
    /// `None` if it does not show.
    fn talks(&self) -> BoxFuture<'_, Option<DjTalks>>;
    fn save_talks(&self, talks: DjTalks) -> BoxFuture<'_, Result<(), LibraryError>>;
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

    fn for_output(&self, player: PlayerSnapshot) -> PlayerSnapshot {
        self.player.for_output(player)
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

    fn start_with_request<'a>(
        &'a self,
        words: &'a str,
    ) -> BoxFuture<'a, Result<Option<DjNow>, PlayerError>> {
        Box::pin(self.player.start_dj_with_request(words))
    }

    fn tell(&self, words: String) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async move { self.player.tell_dj(&words).await })
    }

    fn jump(&self) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async { self.player.jump_dj().await })
    }

    fn blocks(&self) -> BoxFuture<'_, Vec<DjBlock>> {
        Box::pin(async {
            let url = self.player.snapshot().await.dj.and_then(|dj| dj.session_url);
            let Some((url, session)) = url.zip(self.player.active_session().await) else {
                return Vec::new();
            };
            fetch_dj_blocks(&session, &url).await.unwrap_or_else(|err| {
                log::warn!("Could not read what the DJ says: {err}");
                Vec::new()
            })
        })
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

    fn voices(&self) -> BoxFuture<'_, Result<Vec<DjVoices>, LibraryError>> {
        Box::pin(async {
            let session = self.player.active_session().await.ok_or(LibraryError::NotConnected)?;
            let voices = fetch_dj_voices(&session).await?;
            if voices.is_empty() {
                return Err(ServiceError::Outdated.into());
            }
            Ok(voices)
        })
    }

    fn save_voice<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<(), LibraryError>> {
        Box::pin(async move {
            let session = self.player.active_session().await.ok_or(LibraryError::NotConnected)?;
            Ok(save_dj_voice(&session, id).await?)
        })
    }

    fn talks(&self) -> BoxFuture<'_, Option<DjTalks>> {
        Box::pin(async {
            let session = self.player.active_session().await?;
            fetch_dj_talks(&session).await.unwrap_or_else(|err| {
                log::warn!("Could not read how much the DJ talks: {err}");
                None
            })
        })
    }

    fn save_talks(&self, talks: DjTalks) -> BoxFuture<'_, Result<(), LibraryError>> {
        Box::pin(async move {
            let session = self.player.active_session().await.ok_or(LibraryError::NotConnected)?;
            Ok(save_dj_talks(&session, talks).await?)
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
    /// Right away, before it has songs.
    pub says: Option<String>,
    /// Before the first song.
    #[serde(default)]
    pub announces: Option<String>,
    pub songs: Vec<Song>,
    /// After the last one.
    #[serde(default)]
    pub closes: Option<String>,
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
    /// The name of the DJ, once one was picked or heard.
    pub voice: Option<String>,
    pub talks: Option<DjTalks>,
}

struct Kept {
    account: String,
    turns: Vec<Turn>,
    moods: Vec<Mood>,
    settings: Settings,
    /// Everybody the DJ can be, and when Spotify said so.
    voices: Option<(Instant, Vec<DjVoices>)>,
}

#[derive(Default)]
struct HeardState {
    heard: Heard,
    /// The monologue turn currently being updated as its songs arrive.
    turn_id: Option<u64>,
    /// Turn id of an active `ask()` while `follow()` is running.
    in_flight: Option<u64>,
    closing: Option<Closing>,
}

/// What the DJ will say after the last song of a turn. It is not shown before.
struct Closing {
    turn: u64,
    words: String,
    last_song: String,
    is_last_song_on: bool,
}

impl Closing {
    /// Whether the DJ says it now.
    fn is_said(&mut self, player: &PlayerSnapshot) -> bool {
        let Some(uri) = player.track.as_ref().map(|track| track.uri.as_str()) else {
            return false;
        };
        if uri == self.last_song {
            self.is_last_song_on = true;
        }
        let id = |uri: &str| uri.rsplit(':').next().map(str::to_string);
        self.is_last_song_on
            && uri.starts_with(SPOTIFY_VOICE_CLIP_PREFIX)
            && id(uri) == id(&self.last_song)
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
    /// Held while a setting is on its way to Spotify.
    picking: Mutex<()>,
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
            picking: Mutex::new(()),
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
                    announces: None,
                    songs: Vec::new(),
                    closes: None,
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
                state.closing = None;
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
            state.closing = None;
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
            state.closing = None;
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
                Some(Ok(player)) => self.source.for_output(player),
                Some(Err(broadcast::error::RecvError::Lagged(_))) => self.source.player().await,
            };
            self.observe(&player).await;
        }
    }

    /// Reads one player snapshot and records or updates an unprompted DJ set if appropriate.
    pub(super) async fn observe(self: &Arc<Self>, player: &PlayerSnapshot) {
        enum Action {
            None,
            Start { says: Option<String>, songs: Vec<Song>, has_jumped: bool },
            Update { id: u64, says: Option<String>, songs: Vec<Song> },
        }

        if let Some(dj) = &player.dj {
            self.hear_voice(dj).await;
        }
        let (closed, action) = {
            let mut state = self.heard.lock().await;
            if state.in_flight.is_some() {
                return;
            }
            let is_said = state.closing.as_mut().is_some_and(|closing| closing.is_said(player));
            let news = state.heard.read(player);
            // Not every player shows the clip. If the DJ went on by itself, it has said it.
            let went_on = news == HeardNews::Started && state.heard.says.is_none();
            let closed = state
                .closing
                .take_if(|closing| is_said || (went_on && closing.is_last_song_on));
            let action = match news {
                HeardNews::Nothing => Action::None,
                HeardNews::Left => {
                    state.turn_id = None;
                    Action::None
                }
                HeardNews::Started => {
                    state.turn_id = None;
                    let has_jumped = player.dj.as_ref().is_some_and(|dj| dj.has_jumped);
                    Action::Start {
                        says: state.heard.says.clone(),
                        songs: state.heard.songs.clone(),
                        has_jumped: has_jumped && state.heard.says.is_some(),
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
            };
            (closed, action)
        };
        if let Some(closing) = closed {
            self.change_turn(closing.turn, |turn| turn.closes = Some(closing.words)).await;
        }

        match action {
            Action::None => {}
            Action::Start { says, songs, has_jumped } => {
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
                            return Ok(Some((last.id, last.asked.is_none())));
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
                            announces: None,
                            songs: songs.clone(),
                            closes: None,
                            is_waiting: false,
                            problem: None,
                        });
                        let too_many = kept.turns.len().saturating_sub(MAX_TURNS);
                        kept.turns.drain(..too_many);
                        Ok(Some((id, true)))
                    })
                    .await;
                match created {
                    Ok(Some((turn, is_unprompted))) => {
                        let mut state = self.heard.lock().await;
                        if state.in_flight.is_none() {
                            state.turn_id = is_unprompted.then_some(turn);
                            let hub = Arc::clone(self);
                            tokio::spawn(async move { hub.learn_words(turn, has_jumped).await });
                        }
                    }
                    Ok(None) => {}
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

    async fn turn(&self, id: u64) -> Option<Turn> {
        self.with_kept(|kept| Ok(kept.turns.iter().find(|turn| turn.id == id).cloned()))
            .await
            .ok()?
    }

    /// Adds what the DJ says before the songs of a turn, and remembers what it will say after them.
    async fn learn_words(&self, id: u64, has_jumped: bool) {
        for look in 0.. {
            match self.turn(id).await {
                Some(turn) if turn.has_songs() => break,
                Some(_) if look < SONGS_LOOKS => tokio::time::sleep(SONGS_LOOK).await,
                _ => return,
            }
        }
        for pause in LOOKS_AFTER {
            tokio::time::sleep(Duration::from_secs(pause)).await;
            let Some(turn) = self.turn(id).await else { return };
            let blocks = self.source.blocks().await;
            // Without a word before any set, the DJ was told to be quiet. It still has some for
            // whoever wants another vibe, but nobody hears them now.
            let is_quiet = blocks.iter().all(|block| block.intro.is_none());
            let Some(block) = block_of(blocks, &turn.songs) else {
                continue;
            };
            let words = match has_jumped {
                true => block.jump.or(block.intro),
                false => block.intro.or(block.jump.filter(|_| !is_quiet)),
            };
            if turn.announces.is_none() && words.is_some() {
                self.change_turn(id, |turn| turn.announces = words).await;
            }
            let song_on = self.source.player().await.track.map(|track| track.uri);
            let mut state = self.heard.lock().await;
            let is_over = state.closing.as_ref().is_some_and(|closing| closing.turn > id);
            if let (None, Some(words), Some(last_song)) = (turn.closes, block.outro, block.songs.last())
                && !is_over
            {
                state.closing = Some(Closing {
                    turn: id,
                    words,
                    is_last_song_on: song_on.as_ref() == Some(last_song),
                    last_song: last_song.clone(),
                });
            }
            return;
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
    async fn follow(self: &Arc<Self>, turn: u64, words: String) {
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
                if let Some(answer) = answered {
                    state.heard.adopt_answer(answer);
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
        self: &Arc<Self>,
        turn: u64,
        words: String,
    ) -> Result<Answer, String> {
        let mut changes = self.source.changes();
        let current = self.source.player().await;
        let is_on = is_dj_on(&current);
        let was_on = current.context.map(|context| context.uri);
        let last_mix = current.dj.map(|dj| dj.mix);
        let started = match is_on {
            true => None,
            false => self.source.start_with_request(&words).await.map_err(|err| err.message)?,
        };
        let mut starting = started.is_some();
        // A player can start the DJ and drop the request.
        let mut can_repeat = starting;
        let mut answer = match started {
            Some(before) => Answer::to(before),
            None => {
                let before = self.ready_to_tell(&mut changes).await?;
                self.source.tell(words.clone()).await.map_err(|err| err.message)?;
                Answer::to(before)
            }
        };
        let deadline = Instant::now() + ANSWER_TIMEOUT;
        loop {
            let Some(player) = self.next(&mut changes, deadline).await else {
                return Err(NO_ANSWER.to_string());
            };
            // What was on before can still be there while the DJ prepares the answer.
            let is_as_before = match &player.dj {
                Some(dj) => last_mix.as_ref() == Some(&dj.mix),
                None => player.context.as_ref().map(|context| &context.uri) == was_on.as_ref(),
            };
            if starting && is_as_before {
                continue;
            }
            starting = false;
            if let Some(dj) = player.dj.as_ref().filter(|dj| can_repeat && dj.listens) {
                can_repeat = false;
                if !dj.is_answer {
                    log::info!("The DJ started without the request, so it is asked again");
                    answer = Answer::to(dj.clone());
                    self.source.tell(words.clone()).await.map_err(|err| err.message)?;
                    continue;
                }
            }
            let had_songs = !answer.songs.is_empty();
            let news = answer.read(&player);
            if matches!(news, News::Some | News::Complete) {
                self.change_turn(turn, |turn| {
                    turn.says = answer.says.clone();
                    turn.songs = answer.songs.clone();
                })
                .await;
            }
            if !had_songs && !answer.songs.is_empty() {
                let hub = Arc::clone(self);
                tokio::spawn(async move { hub.learn_words(turn, false).await });
            }
            match news {
                News::Complete => return Ok(answer),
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
                    Ok(player) => match self.source.for_output(player).dj {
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
        let is_on = is_dj_on(&player);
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
            Ok(player) => Some(self.source.for_output(player)),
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
            voice: kept.settings.voice.clone().or_else(|| self.source.first_voice()),
            talks: kept.settings.talks,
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
                let settings: Option<Settings> =
                    db.get_setting_json(&format!("{SETTINGS_KEY}{name}"))?;
                anyhow::Ok((
                    turns.unwrap_or_default(),
                    moods.unwrap_or_else(ready_made),
                    settings.unwrap_or_default(),
                ))
            };
            let (mut turns, moods, settings) = tokio::task::spawn_blocking(read)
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
            *kept = Some(Kept { account, turns, moods, settings, voices: None });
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

/// The songs of a turn as Spotify has them. The latest if the DJ played them before.
fn is_dj_on(player: &PlayerSnapshot) -> bool {
    let is_heard = !player.is_paused && player.is_playing;
    player.dj.as_ref().is_some_and(|dj| dj.is_acknowledging || is_heard)
}

fn block_of(blocks: Vec<DjBlock>, songs: &[Song]) -> Option<DjBlock> {
    let shared = |block: &DjBlock| songs.iter().filter(|song| block.songs.contains(&song.uri)).count();
    let best = blocks.into_iter().max_by_key(shared)?;
    (shared(&best) * 2 > songs.len()).then_some(best)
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
