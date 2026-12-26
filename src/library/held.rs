//! Whether songs are in Liked Songs or in any own playlist, for the plus sign next to them.
//!
//! Spotify answers this for many songs at once, but takes a moment to notice changes. So songs that
//! were just put somewhere count at once, and songs that were just taken out are looked up one by
//! one in a way that knows about the change. After a change on another device, or after a playlist
//! was deleted, answers only count for a short while.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::edits::SETTLES_IN;
use super::{LibraryError, LibraryHub, MINUTE, check_uri};

/// Longer than `SETTLES_IN`, so that a song that was just added is not asked about too early.
const GOOD_FOR: Duration = MINUTE.saturating_mul(5);
/// While Spotify may still give an old answer.
const GOOD_FOR_NOW: Duration = Duration::from_secs(20);
/// Songs are remembered until there are this many of them.
const MAX_KNOWN: usize = 10_000;
/// Each of these costs several questions.
const MAX_LOOKED_UP: usize = 10;

#[derive(Default)]
pub(super) struct HeldSongs {
    state: Mutex<State>,
    /// One question at a time: the next one often asks for the same songs.
    asking: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct State {
    /// The answers, and until when they count.
    known: HashMap<String, (bool, Instant)>,
    /// Songs that were just put somewhere or taken out of something. Spotify may not know yet.
    changed: HashMap<String, Instant>,
    /// The last change that did not say which songs it was about.
    unsettled_since: Option<Instant>,
}

impl State {
    fn known(&self, song: &str) -> Option<bool> {
        let (is_held, until) = self.known.get(song)?;
        (Instant::now() < *until).then_some(*is_held)
    }

    fn has_just_changed(&self, song: &str) -> bool {
        self.changed.get(song).is_some_and(|at| at.elapsed() < SETTLES_IN)
    }

    fn learn(&mut self, song: String, is_held: bool, good_for: Duration) {
        if self.known.len() >= MAX_KNOWN {
            self.known.clear();
        }
        self.known.insert(song, (is_held, Instant::now() + good_for));
    }

    fn note_change(&mut self, songs: &[String]) {
        let now = Instant::now();
        self.changed.retain(|_, at| at.elapsed() < SETTLES_IN);
        self.changed.extend(songs.iter().map(|song| (song.clone(), now)));
    }
}

impl HeldSongs {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().expect("held songs")
    }

    pub fn put_in(&self, songs: &[String]) {
        let mut state = self.state();
        state.note_change(songs);
        for song in songs {
            state.learn(song.clone(), true, GOOD_FOR);
        }
    }

    /// Also for a change nobody knows the end of.
    pub fn take_out(&self, songs: &[String]) {
        let mut state = self.state();
        state.note_change(songs);
        for song in songs {
            state.known.remove(song);
        }
    }

    /// Something changed that did not say which songs it was about.
    pub fn forget_known(&self) {
        let mut state = self.state();
        state.known.clear();
        state.unsettled_since = Some(Instant::now());
    }

    pub fn clear(&self) {
        *self.state() = State::default();
    }

    /// Takes over what Spotify says about these songs. Gives back the ones that changed a moment
    /// ago or while it was thinking: its answer may be older than the change.
    fn hear(&self, songs: Vec<String>, held: &HashSet<String>) -> Vec<String> {
        let mut state = self.state();
        let is_settled = state.unsettled_since.is_none_or(|at| at.elapsed() >= SETTLES_IN);
        let good_for = if is_settled { GOOD_FOR } else { GOOD_FOR_NOW };
        let (changed, settled): (Vec<String>, Vec<String>) =
            songs.into_iter().partition(|song| state.has_just_changed(song));
        for song in settled {
            let is_held = held.contains(&song);
            state.learn(song, is_held, good_for);
        }
        changed
    }

    /// The answer of somebody who knows about the changes until `asked_at`.
    fn hear_one(&self, song: &str, is_held: bool, asked_at: Instant) {
        let mut state = self.state();
        if state.changed.get(song).is_none_or(|at| *at < asked_at) {
            state.learn(song.to_string(), is_held, GOOD_FOR_NOW);
        }
    }
}

impl LibraryHub {
    /// The songs among `uris` that are in a playlist one can change or in Liked Songs. A song that
    /// was just taken out of something is only looked for in playlists: bside knows itself what is
    /// in Liked Songs.
    pub async fn held_songs(&self, uris: Vec<String>) -> Result<Vec<String>, LibraryError> {
        let account = self.connected().await?;
        let _asking = self.held.asking.lock().await;
        // Files from somebody's computer and podcasts have no plus sign.
        let mut seen = HashSet::new();
        let songs: Vec<String> = uris
            .into_iter()
            .filter(|uri| check_uri(uri, "track").is_ok() && seen.insert(uri.clone()))
            .collect();
        let unknown: Vec<String> = {
            let state = self.held.state();
            songs.iter().filter(|song| state.known(song).is_none()).cloned().collect()
        };
        let mut held = HashSet::new();
        if !unknown.is_empty() {
            held.extend(self.ask(self.source.curated(unknown.clone())).await?);
            // Somebody else may have signed in while Spotify was thinking.
            if self.is_for(&account) {
                for song in self.held.hear(unknown, &held).into_iter().take(MAX_LOOKED_UP) {
                    let asked_at = Instant::now();
                    // Its first answer is better than none for all the others.
                    let Ok(playlists) = self.holding(&song).await else { break };
                    self.held.hear_one(&song, !playlists.is_empty(), asked_at);
                }
            }
        }
        let state = self.held.state();
        let is_held = |song: &String| state.known(song).unwrap_or_else(|| held.contains(song));
        Ok(songs.into_iter().filter(is_held).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SONG: &str = "spotify:track:a";

    fn song() -> Vec<String> {
        vec![SONG.to_string()]
    }

    #[test]
    fn an_answer_does_not_undo_what_changed_while_spotify_was_thinking() {
        let songs = HeldSongs::default();
        let (yes, no) = (HashSet::from([SONG.to_string()]), HashSet::new());

        assert!(songs.hear(song(), &yes).is_empty());
        assert_eq!(songs.state().known(SONG), Some(true));

        songs.take_out(&song());
        assert_eq!(songs.hear(song(), &yes), song());
        assert_eq!(songs.state().known(SONG), None);

        songs.put_in(&song());
        assert_eq!(songs.hear(song(), &no), song());
        assert_eq!(songs.state().known(SONG), Some(true));

        // Nor does the one that is asked about a single song.
        let second = Duration::from_secs(1);
        songs.take_out(&song());
        songs.hear_one(SONG, true, Instant::now() - second);
        assert_eq!(songs.state().known(SONG), None);
        songs.hear_one(SONG, false, Instant::now() + second);
        assert_eq!(songs.state().known(SONG), Some(false));
    }

    #[test]
    fn answers_after_an_unknown_change_only_count_for_a_moment() {
        let songs = HeldSongs::default();
        let lasts = |songs: &HeldSongs| {
            songs.hear(song(), &HashSet::new());
            songs.state().known[SONG].1 - Instant::now()
        };
        assert!(lasts(&songs) > GOOD_FOR_NOW);
        songs.forget_known();
        assert_eq!(songs.state().known(SONG), None);
        assert!(lasts(&songs) <= GOOD_FOR_NOW);
    }
}
