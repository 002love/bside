//! Whether songs are in Liked Songs or in any own playlist, for the plus sign next to them.
//!
//! Spotify answers this for many songs at once, but takes a moment to notice changes. So songs that
//! were just put somewhere count at once, and songs that were just taken out are looked up one by
//! one in a way that knows about the change.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::edits::SETTLES_IN;
use super::{LibraryError, LibraryHub, MINUTE, check_uri};

/// Longer than `SETTLES_IN`, so that a song that was just added is not asked about too early.
const GOOD_FOR: Duration = MINUTE.saturating_mul(5);
/// Songs are remembered until there are this many of them.
const MAX_KNOWN: usize = 10_000;
/// Each of these costs several questions.
const MAX_LOOKED_UP: usize = 10;

#[derive(Default)]
pub(super) struct HeldSongs {
    known: Mutex<HashMap<String, (bool, Instant)>>,
    /// Songs that were just taken out of something, with the moment.
    taken_out: Mutex<HashMap<String, Instant>>,
    /// One question at a time: the next one often asks for the same songs.
    asking: tokio::sync::Mutex<()>,
}

impl HeldSongs {
    pub fn put_in(&self, songs: &[String]) {
        let mut taken_out = self.taken_out.lock().expect("songs taken out");
        for song in songs {
            taken_out.remove(song);
        }
        drop(taken_out);
        self.learn(songs.iter().map(|song| (song.clone(), true)));
    }

    /// Also for a change nobody knows the end of.
    pub fn take_out(&self, songs: &[String]) {
        let now = Instant::now();
        let mut taken_out = self.taken_out.lock().expect("songs taken out");
        taken_out.retain(|_, at| at.elapsed() < SETTLES_IN);
        taken_out.extend(songs.iter().map(|song| (song.clone(), now)));
        drop(taken_out);
        let mut known = self.known.lock().expect("held songs");
        for song in songs {
            known.remove(song);
        }
    }

    /// Something changed that did not say which songs it was about.
    pub fn forget_known(&self) {
        self.known.lock().expect("held songs").clear();
    }

    pub fn clear(&self) {
        self.forget_known();
        self.taken_out.lock().expect("songs taken out").clear();
    }

    fn learn(&self, songs: impl Iterator<Item = (String, bool)>) {
        let until = Instant::now() + GOOD_FOR;
        let mut known = self.known.lock().expect("held songs");
        if known.len() >= MAX_KNOWN {
            known.clear();
        }
        known.extend(songs.map(|(song, is_held)| (song, (is_held, until))));
    }

    fn known(&self, song: &str) -> Option<bool> {
        let known = self.known.lock().expect("held songs");
        let (is_held, until) = known.get(song)?;
        (Instant::now() < *until).then_some(*is_held)
    }

    fn was_just_taken_out(&self, song: &str) -> bool {
        let taken_out = self.taken_out.lock().expect("songs taken out");
        taken_out.get(song).is_some_and(|at| at.elapsed() < SETTLES_IN)
    }
}

impl LibraryHub {
    /// The songs among `uris` that are in Liked Songs or in a playlist one can change.
    pub async fn held_songs(&self, uris: Vec<String>) -> Result<Vec<String>, LibraryError> {
        let account = self.connected().await?;
        let _asking = self.held.asking.lock().await;
        // Files from somebody's computer and podcasts have no plus sign.
        let mut seen = HashSet::new();
        let songs: Vec<String> = uris
            .into_iter()
            .filter(|uri| check_uri(uri, "track").is_ok() && seen.insert(uri.clone()))
            .collect();
        let mut held: HashSet<String> = HashSet::new();
        let (mut unknown, mut unsettled) = (Vec::new(), Vec::new());
        for song in &songs {
            match self.held.known(song) {
                Some(true) => _ = held.insert(song.clone()),
                Some(false) => {}
                None if self.held.was_just_taken_out(song) && unsettled.len() < MAX_LOOKED_UP => {
                    unsettled.push(song.clone());
                }
                None => unknown.push(song.clone()),
            }
        }
        if !unknown.is_empty() {
            let found: HashSet<String> = self
                .ask(self.source.curated(unknown.clone()))
                .await?
                .into_iter()
                .collect();
            // Somebody else may have signed in while Spotify was thinking.
            if self.is_for(&account) {
                let news = unknown.into_iter().map(|song| {
                    let is_held = found.contains(&song);
                    (song, is_held)
                });
                self.held.learn(news);
            }
            held.extend(found);
        }
        for song in unsettled {
            if !self.holding(&song).await?.is_empty() {
                held.insert(song);
            }
        }
        Ok(songs.into_iter().filter(|song| held.contains(song)).collect())
    }
}
