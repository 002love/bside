//! The DJ of the demo. It listens for a word it knows and picks songs of that kind.

use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use tokio::sync::broadcast;

use super::dataset::{
    ALT_ROCK, BEDROOM, Catalog, ELECTRONIC, HIP_HOP, INDIE_ROCK, OWNER, POP, RNB, THROWBACKS,
};
use super::lists::OwnLists;
use super::player::DemoPlayer;
use super::rng::{Rng, fnv1a};
use crate::dj::DjSource;
use crate::listen_along::BoxFuture;
use crate::library::LibraryError;
use crate::spotify::{
    DjBlock, DjTalks, DjVoice, DjVoices, PlayRequest, PlayerError, PlayerSnapshot, dj_uri,
};

/// As long as it takes to find something and to say so.
const THINKS_FOR: Duration = Duration::from_millis(1_800);
/// All of them fit into the queue on the page.
const SONGS: usize = 12;

struct Taste {
    genre: usize,
    /// Beginnings of words.
    words: &'static [&'static str],
    says: &'static str,
}

const TASTES: [Taste; 8] = [
    Taste { genre: HIP_HOP, words: &["rap", "hip", "trap", "lift", "workout", "gym"], says: "Rap with weight to it, and no breaks." },
    Taste { genre: ELECTRONIC, words: &["synth", "night", "drive", "electro", "house", "danc", "techno", "instrumental", "focus"], says: "Synths for the road, picking up as we go." },
    Taste { genre: RNB, words: &["soul", "r&b", "dinner", "love", "jazz", "smooth"], says: "Easy soul for good company." },
    Taste { genre: POP, words: &["pop", "party", "loud", "sing", "happy", "upbeat"], says: "Big choruses, all the way up." },
    Taste { genre: BEDROOM, words: &["soft", "coffee", "sunny", "morning", "sleep", "chill", "calm", "lo-fi", "dream"], says: "Soft ones, with the window open." },
    Taste { genre: ALT_ROCK, words: &["guitar", "shoegaze", "rain", "storm", "grunge", "metal", "sad"], says: "Slow guitars, turned up until they blur." },
    Taste { genre: INDIE_ROCK, words: &["indie", "rock", "band", "garage"], says: "Bands in a room, playing it once and right." },
    Taste { genre: THROWBACKS, words: &["old", "classic", "throwback", "summer", "seventies", "eighties", "nineties"], says: "The ones everybody knows by the second line." },
];

/// What it says while it looks for songs.
const REACTIONS: [&str; 3] = [
    "Good call. Let me find something.",
    "Say no more. Give me a second.",
    "I like that. Let me dig through the crates.",
];

const IDEAS: [&str; 3] = [
    "Late-night lo-fi beats for unwinding",
    "Upbeat indie for a sunny walk",
    "Songs I loved last summer",
];

/// The name, where it is from and what it is like.
type Voice = (&'static str, &'static str, &'static str);

/// Spotify's, without their samples: the demo asks nobody.
const VOICES: [(&str, &[Voice]); 6] = [
    ("English", &[
        ("DJ X", "US", "Hype, welcoming, all charisma."),
        ("Nisha", "IND", "Inviting and eager, infectious energy."),
        ("Nell", "UK", "Mellow, slower, deeply knowledgeable."),
        ("Lane", "US", "Big-hearted energy, bright and spirited."),
        ("Tess", "US", "Direct but inviting, in-the-know."),
        (FIRST_VOICE, "US", "Laidback presence, warm and earnest."),
        ("Sam", "AUS", "Fun, keeps things not-so-serious."),
        ("Declan", "IRE", "Straightforward, passionate, bit of a music nerd."),
    ]),
    ("Spanish", &[
        ("Fabi", "MX", "Witty, friendly, always a step ahead."),
        ("Nico", "MX", "Down to earth, present, right there with you."),
    ]),
    ("German", &[("Ben", "", "Effortlessly cool, tells it like it is.")]),
    ("French", &[("Maia", "", "Understated and savvy, picks up on everything.")]),
    ("Portuguese", &[("Dani", "BR", "Attuned, relatable, never misses a beat.")]),
    ("Italian", &[("Alex", "", "Eclectic, experienced, easy to trust.")]),
];
const FIRST_VOICE: &str = "Casey";

pub struct DemoDj {
    cat: Arc<Catalog>,
    lists: Arc<OwnLists>,
    player: Arc<DemoPlayer>,
    jumps: AtomicUsize,
    /// What it plays, with the words for it.
    block: Mutex<Option<DjBlock>>,
    /// In which round of the demo it was picked.
    talks: Mutex<Option<(usize, DjTalks)>>,
}

impl DemoDj {
    pub fn new(cat: Arc<Catalog>, lists: Arc<OwnLists>, player: Arc<DemoPlayer>) -> Self {
        Self {
            cat,
            lists,
            player,
            jumps: AtomicUsize::new(0),
            block: Mutex::new(None),
            talks: Mutex::new(None),
        }
    }

    fn remember(&self, songs: &[usize], intro: Option<String>, jump: Option<String>) {
        let songs = songs.iter().map(|&song| self.cat.tracks[song].uri.clone()).collect();
        let block = DjBlock { songs, intro, jump, outro: None };
        *self.block.lock().expect("nobody panics with it") = Some(block);
    }
}

/// The songs for a request, and how the DJ announces them.
fn pick(cat: &Catalog, words: &str) -> (Vec<usize>, String) {
    let request = words.to_lowercase();
    let taste = request
        .split_whitespace()
        .map(|word| word.trim_matches(|letter: char| !letter.is_alphanumeric()))
        .find_map(|word| {
            TASTES
                .iter()
                .find(|taste| taste.words.iter().any(|start| word.starts_with(start)))
        });
    let loved = &cat.people[OWNER].affinity;
    let fits: Vec<usize> = (0..cat.tracks.len())
        .filter(|&track| taste.is_none_or(|taste| cat.genre_of_track(track) == taste.genre))
        .collect();
    let mut rng = Rng::derive(fnv1a(&request), "dj");
    let mut left: Vec<(f64, usize)> = fits
        .into_iter()
        .map(|track| (rng.f64() * (0.3 + loved[track]), track))
        .collect();
    left.sort_by(|a, b| b.0.total_cmp(&a.0));
    // Nobody wants to hear one band all evening.
    let mut songs: Vec<usize> = Vec::new();
    for (_, track) in &left {
        let artist = cat.tracks[*track].artist;
        let known = songs.iter().filter(|song| cat.tracks[**song].artist == artist);
        if known.count() < 3 {
            songs.push(*track);
        }
        if songs.len() == SONGS {
            break;
        }
    }
    let first = songs.first().map(|&song| &cat.artists[cat.tracks[song].artist].name);
    let says = taste.map_or("Here is what goes with that.", |taste| taste.says);
    let says = match first {
        Some(artist) => format!("{says} {artist} goes first."),
        None => says.to_string(),
    };
    (songs, says)
}

impl DjSource for DemoDj {
    fn account(&self) -> BoxFuture<'_, Option<String>> {
        // Everybody starts with the same moods, like with the same playlists.
        let round = self.lists.read().round;
        Box::pin(std::future::ready(Some(format!("demo-{round}"))))
    }

    fn player(&self) -> BoxFuture<'_, PlayerSnapshot> {
        Box::pin(self.player.hub().snapshot())
    }

    fn changes(&self) -> broadcast::Receiver<PlayerSnapshot> {
        self.player.hub().subscribe()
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
        Box::pin(async move {
            let (songs, intro) = pick(&self.cat, &words);
            let reaction = REACTIONS[words.chars().count() % REACTIONS.len()];
            tokio::time::sleep(THINKS_FOR).await;
            self.remember(&songs, Some(intro.clone()), None);
            self.player.play_answer(songs, reaction.to_string(), &intro).await;
            Ok(())
        })
    }

    fn jump(&self) -> BoxFuture<'_, Result<(), PlayerError>> {
        Box::pin(async move {
            let current_uri = self
                .player
                .hub()
                .snapshot()
                .await
                .track
                .map(|track| track.uri);
            let (mut chosen, mut announced) = (Vec::new(), String::new());
            for _ in 0..TASTES.len() {
                let step = self.jumps.fetch_add(1, Ordering::Relaxed);
                let taste = &TASTES[step % TASTES.len()];
                let (songs, words) = pick(&self.cat, taste.words[0]);
                let same_first = songs
                    .first()
                    .and_then(|&id| self.cat.tracks.get(id))
                    .is_some_and(|track| current_uri.as_deref() == Some(track.uri.as_str()));
                (chosen, announced) = (songs, words);
                if !same_first {
                    break;
                }
            }
            let announced = format!("OK, changing it. {announced}");
            self.remember(&chosen, None, Some(announced.clone()));
            self.player.jump_dj(chosen, &announced).await;
            Ok(())
        })
    }

    fn blocks(&self) -> BoxFuture<'_, Vec<DjBlock>> {
        let block = self.block.lock().expect("nobody panics with it").clone();
        Box::pin(std::future::ready(block.into_iter().collect()))
    }

    fn ideas(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(std::future::ready(IDEAS.map(str::to_string).to_vec()))
    }

    fn voices(&self) -> BoxFuture<'_, Result<Vec<DjVoices>, LibraryError>> {
        let some = |text: &str| Some(text.to_string()).filter(|text| !text.is_empty());
        let voices = VOICES.map(|(language, voices)| DjVoices {
            language: language.to_string(),
            voices: voices
                .iter()
                .map(|&(name, accent, about)| DjVoice {
                    id: name.to_lowercase(),
                    name: name.to_string(),
                    accent: some(accent),
                    about: some(about),
                    sample: None,
                })
                .collect(),
        });
        Box::pin(std::future::ready(Ok(voices.to_vec())))
    }

    fn first_voice(&self) -> Option<String> {
        Some(FIRST_VOICE.to_string())
    }

    fn save_voice<'a>(&'a self, _id: &'a str) -> BoxFuture<'a, Result<(), LibraryError>> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn talks(&self) -> BoxFuture<'_, Option<DjTalks>> {
        let round = self.lists.read().round;
        let picked = self.talks.lock().expect("nobody panics with it").filter(|(of, _)| *of == round);
        let talks = picked.map_or(DjTalks::EverySet, |(_, talks)| talks);
        Box::pin(std::future::ready(Some(talks)))
    }

    fn save_talks(&self, talks: DjTalks) -> BoxFuture<'_, Result<(), LibraryError>> {
        let round = self.lists.read().round;
        *self.talks.lock().expect("nobody panics with it") = Some((round, talks));
        Box::pin(std::future::ready(Ok(())))
    }

    /// Everybody who visits the demo would see them.
    fn takes_pictures(&self) -> bool {
        false
    }

    fn changed(&self) {
        self.lists.note_change();
    }
}

#[cfg(test)]
mod tests {
    use chrono::NaiveDate;

    use super::*;
    use crate::dj::moods::ready_made;

    #[test]
    fn every_ready_made_mood_gets_songs_of_its_kind() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 26).expect("a day");
        let cat = Catalog::generate(7, day);
        for mood in ready_made() {
            let (songs, says) = pick(&cat, &mood.words);
            assert_eq!(songs.len(), SONGS, "{}", mood.name);
            let genre = cat.genre_of_track(songs[0]);
            assert!(songs.iter().all(|song| cat.genre_of_track(*song) == genre), "{}", mood.name);
            assert!(!says.starts_with("Here is what"), "{}: {says}", mood.name);
        }
        let (songs, says) = pick(&cat, "Что-нибудь тёплое");
        assert_eq!(songs.len(), SONGS);
        assert!(says.starts_with("Here is what"));
    }
}
