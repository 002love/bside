//! A playlist that plays in an order it does not have.
//!
//! Players only know the order that is saved in the playlist. What they take from others is a queue,
//! so bside puts the next few songs into it and adds more as they are played. It is only a few: the
//! queue stays when something else is played, and then bside has to take them out again.

use std::time::{Duration, Instant};

use crate::spotify::{
    HandOver, NextSong, PlayRequest, PlayerQueueItem, PlayerSnapshot, RepeatMode, TrackSource,
};

/// So many songs wait in the queue.
const AHEAD: usize = 4;
/// With fewer than that it is time for more.
const FEWEST_AHEAD: usize = 2;
/// So many songs one can go back.
const BEFORE: usize = 10;
/// How many of the next songs are shown.
const SHOWN: usize = 20;
/// Until then a player may still say what was on before.
const STARTS_IN: Duration = Duration::from_secs(10);
/// So long after the end, songs that were just handed over can still turn up in the queue.
const LEAVES_IN: Duration = Duration::from_secs(10);
/// A player that did not take the songs so often will not take them for this song.
const TRIES: u32 = 5;
/// At the end, every try takes another part of the playlist out of the queue.
const TRIES_AT_THE_END: u32 = 60;

pub(super) struct PlayOrder {
    context_uri: String,
    songs: Vec<String>,
    /// The place of the song that is on, or was on last before one from the queue.
    at: usize,
    /// The song it was told to start with, until that is on and the songs are not shuffled.
    starts: Option<(String, Instant)>,
    /// Something else is on by now.
    over: Option<Instant>,
    /// How often the songs after the one at this place were handed over.
    tries: (usize, u32),
    last_uri: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Step {
    /// The player goes on as it should.
    Fine,
    /// Its queue has to change.
    Due,
    /// There is nothing left to look after.
    Done,
}

impl PlayOrder {
    /// `None` if the order is not told, so that the playlist plays as it is.
    pub fn of(request: &PlayRequest) -> Option<Self> {
        let context_uri = request.context_uri.clone()?;
        let first = request.skip_to_uri.as_ref().or(request.track_uri.as_ref());
        let first = first.or(request.order.first())?.clone();
        let mut order = Self::while_playing(context_uri, request.order.clone())?;
        order.at = order.songs.iter().position(|uri| *uri == first)?;
        order.starts = Some((first, Instant::now()));
        Some(order)
    }

    /// For a playlist that is on already.
    pub fn while_playing(context_uri: String, songs: Vec<String>) -> Option<Self> {
        (!songs.is_empty()).then(|| Self {
            context_uri,
            songs,
            at: 0,
            starts: None,
            over: None,
            tries: (0, 0),
            last_uri: String::new(),
        })
    }

    /// Waits for the player to stop shuffling first.
    pub fn after_shuffle(self, now: &str) -> Self {
        Self { starts: Some((now.to_string(), Instant::now())), ..self }
    }

    /// The song to begin with.
    pub fn first(&self) -> &str {
        &self.songs[self.at]
    }

    /// From now on something else is on.
    pub fn end(&mut self) {
        self.over.get_or_insert_with(Instant::now);
        self.tries = (0, 0);
    }

    pub fn is_over(&self) -> bool {
        self.over.is_some()
    }

    /// Takes in what the player says and makes it show the songs that will follow.
    pub fn observe(&mut self, snap: &mut PlayerSnapshot) -> Step {
        let has_handed = snap.next.iter().any(|song| song.source == TrackSource::Handed);
        if self.over.is_none() && !self.is_starting(snap) && !self.is_on(snap) {
            self.end();
        }
        if let Some(over) = self.over {
            take_out_handed(snap);
            return match has_handed {
                true if self.tries.1 < TRIES => Step::Due,
                false if over.elapsed() < LEAVES_IN => Step::Fine,
                _ => Step::Done,
            };
        }
        if self.starts.is_some() {
            return Step::Fine;
        }
        self.find_place(snap);
        if snap.source == TrackSource::Handed {
            snap.source = TrackSource::Context;
        }
        let is_right = self.is_right(snap);
        self.show(snap);
        match is_right || self.is_given_up(snap) {
            true => Step::Fine,
            false => Step::Due,
        }
    }

    /// What to put into the queue for the state that was observed last.
    pub fn hand_over(&self, snap: &PlayerSnapshot) -> HandOver {
        if self.is_over() {
            return HandOver::default();
        }
        // A song from the queue comes after the one at our place.
        let end = self.at + usize::from(snap.source == TrackSource::Queue);
        HandOver {
            ahead: self.upcoming(snap).take(AHEAD).map(str::to_string).collect(),
            before: Some(self.songs[end.saturating_sub(BEFORE)..end].to_vec()),
            is_the_end: self.is_near_the_end(snap),
        }
    }

    /// Counts one more try.
    pub fn tried(&mut self) {
        if self.tries.0 != self.at {
            self.tries = (self.at, 0);
        }
        self.tries.1 += 1;
    }

    fn is_given_up(&self, snap: &PlayerSnapshot) -> bool {
        let most = if self.is_near_the_end(snap) { TRIES_AT_THE_END } else { TRIES };
        self.tries.0 == self.at && self.tries.1 >= most
    }

    fn is_starting(&mut self, snap: &PlayerSnapshot) -> bool {
        let is_there = |uri: &str| {
            self.is_in_context(snap)
                && !snap.shuffle
                && snap.track.as_ref().is_some_and(|track| track.uri == uri)
        };
        let is_starting = self
            .starts
            .as_ref()
            .is_some_and(|(uri, at)| !is_there(uri) && at.elapsed() < STARTS_IN);
        if !is_starting {
            self.starts = None;
        }
        is_starting
    }

    fn is_in_context(&self, snap: &PlayerSnapshot) -> bool {
        snap.context.as_ref().is_some_and(|context| context.uri == self.context_uri)
    }

    fn is_on(&self, snap: &PlayerSnapshot) -> bool {
        self.is_in_context(snap) && !snap.shuffle && snap.source != TrackSource::Autoplay
    }

    fn find_place(&mut self, snap: &PlayerSnapshot) {
        let Some(track) = snap.track.as_ref().filter(|_| snap.source != TrackSource::Queue) else {
            return;
        };
        let count = self.songs.len();
        // The same song can be in a playlist twice.
        let place = (0..count)
            .map(|step| (self.at + step) % count)
            .find(|place| self.songs[*place] == track.uri);
        match place {
            Some(place) => self.at = place,
            // Spotify can play another edition of a song. It is the one that was next.
            None if snap.source == TrackSource::Handed && self.last_uri != track.uri => {
                self.at = (self.at + 1) % count;
            }
            None => {}
        }
        self.last_uri.clone_from(&track.uri);
    }

    fn upcoming(&self, snap: &PlayerSnapshot) -> impl Iterator<Item = &str> {
        let again = if snap.repeat_mode == RepeatMode::Context { self.at } else { 0 };
        let songs = self.songs[self.at + 1..].iter().chain(&self.songs[..again]);
        songs.map(String::as_str)
    }

    fn is_near_the_end(&self, snap: &PlayerSnapshot) -> bool {
        snap.repeat_mode != RepeatMode::Context && self.upcoming(snap).count() <= AHEAD
    }

    /// Whether the player goes on with the right songs, for now at least.
    fn is_right(&self, snap: &PlayerSnapshot) -> bool {
        let queued = snap.next.iter().take_while(|song| song.source == TrackSource::Queue).count();
        let others = &snap.next[queued..];
        let left = self.upcoming(snap).count();
        let handed = others.iter().rposition(|song| song.source == TrackSource::Handed);
        let enough = handed.map_or(0, |last| last + 1).max(FEWEST_AHEAD.min(left));
        let follows = |count: usize| {
            others.len() >= count
                && count <= left
                && others.iter().zip(self.upcoming(snap)).take(count).all(|(it, uri)| it.uri == uri)
        };
        let is_from_playlist = |song: &NextSong| song.source == TrackSource::Context;
        // After the last song the player would go through the playlist once more.
        let goes_on = self.is_near_the_end(snap)
            && follows(left)
            && others[left..].iter().any(is_from_playlist);
        !others.iter().any(|song| song.source == TrackSource::Queue) && follows(enough) && !goes_on
    }

    fn show(&self, snap: &mut PlayerSnapshot) {
        let known = std::mem::take(&mut snap.queue_next);
        let is_queued = |place: usize| {
            snap.next.get(place).is_some_and(|song| song.source == TrackSource::Queue)
        };
        let (queued, others): (Vec<_>, Vec<_>) =
            known.into_iter().enumerate().partition(|(place, _)| is_queued(*place));
        let mut shown: Vec<PlayerQueueItem> = queued.into_iter().map(|(_, item)| item).collect();
        snap.queued = shown.len();
        let room = SHOWN.saturating_sub(shown.len());
        shown.extend(self.upcoming(snap).take(room).map(|uri| {
            let known = others.iter().find(|(_, item)| item.uri == uri);
            known.map_or_else(|| unknown_song(uri), |(_, item)| PlayerQueueItem {
                queue_id: None,
                ..item.clone()
            })
        }));
        snap.queue_next = shown;
    }
}

/// Its name and cover are looked up before anybody sees it.
fn unknown_song(uri: &str) -> PlayerQueueItem {
    PlayerQueueItem {
        uri: uri.to_string(),
        name: uri.to_string(),
        item_type: match uri.starts_with("spotify:episode:") {
            true => "episode".to_string(),
            false => "track".to_string(),
        },
        ..Default::default()
    }
}

/// They are on their way out, so nobody has to see them.
fn take_out_handed(snap: &mut PlayerSnapshot) {
    let sources: Vec<_> = snap.next.iter().map(|song| song.source).collect();
    let mut place = 0;
    snap.queue_next.retain(|_| {
        place += 1;
        sources.get(place - 1) != Some(&TrackSource::Handed)
    });
    let left = sources.iter().filter(|source| **source != TrackSource::Handed);
    let queued = left.take_while(|source| **source == TrackSource::Queue).count();
    snap.queued = queued.min(snap.queue_next.len());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::{PlayerContext, PlayerTrack};

    const LIST: &str = "spotify:playlist:list";

    fn uri(name: &str) -> String {
        format!("spotify:track:{name}")
    }

    /// `next` is a word per song: `a` waits in the playlist, `a+` was handed over, `a!` somebody
    /// put into the queue and `a~` is Spotify's own idea.
    fn plays(now: &str, next: &str) -> PlayerSnapshot {
        let song = |word: &str| {
            let name = word.trim_end_matches(['+', '!', '~']);
            let source = match &word[name.len()..] {
                "+" => TrackSource::Handed,
                "!" => TrackSource::Queue,
                "~" => TrackSource::Autoplay,
                _ => TrackSource::Context,
            };
            NextSong { uri: uri(name), source }
        };
        let current = song(now);
        let next: Vec<NextSong> = next.split_whitespace().map(song).collect();
        let waits = |song: &&NextSong| {
            matches!(song.source, TrackSource::Queue | TrackSource::Handed)
        };
        PlayerSnapshot {
            is_playing: true,
            track: Some(PlayerTrack {
                uri: current.uri,
                ..Default::default()
            }),
            source: current.source,
            context: Some(PlayerContext {
                uri: LIST.to_string(),
                ..Default::default()
            }),
            queued: next.iter().take_while(waits).count(),
            queue_next: next.iter().take(SHOWN).map(|song| unknown_song(&song.uri)).collect(),
            next,
            ..Default::default()
        }
    }

    fn order(songs: &str) -> PlayOrder {
        let songs = songs.split_whitespace().map(uri).collect();
        PlayOrder::while_playing(LIST.to_string(), songs).expect("an order")
    }

    fn names(uris: &[String]) -> String {
        let names = uris.iter().map(|uri| uri.rsplit(':').next().expect("a name"));
        names.collect::<Vec<_>>().join(" ")
    }

    fn shown(snap: &PlayerSnapshot) -> String {
        names(&snap.queue_next.iter().map(|item| item.uri.clone()).collect::<Vec<_>>())
    }

    #[test]
    fn the_next_songs_of_the_order_are_handed_over_and_shown() {
        let mut order = order("a d b e c f g");
        let mut snap = plays("d", "e f g");
        assert_eq!(order.observe(&mut snap), Step::Due);
        assert_eq!(shown(&snap), "b e c f g", "it shows before the player has it");
        assert_eq!(snap.queued, 0);
        let over = order.hand_over(&snap);
        assert_eq!(names(&over.ahead), "b e c f");
        assert_eq!(names(&over.before.expect("songs before")), "a");
        assert!(!over.is_the_end);

        assert_eq!(order.observe(&mut plays("d", "b+ e+ c+ f+ e f g")), Step::Fine);
        // Two are enough for now.
        let mut snap = plays("e+", "c+ f+ e f g");
        assert_eq!(order.observe(&mut snap), Step::Fine);
        assert_eq!(snap.source, TrackSource::Context, "it is no song from the queue");
        assert_eq!(snap.queue_next[0].queue_id, None);
        assert_eq!(order.observe(&mut plays("c+", "f+ e f g")), Step::Due);
    }

    #[test]
    fn songs_that_somebody_queued_come_first() {
        let mut order = order("a b c d e f g h");
        let mut snap = plays("a", "b+ c+ x! d+ e");
        assert_eq!(order.observe(&mut snap), Step::Due);
        assert_eq!(shown(&snap), "x b c d e f g h");
        assert_eq!(snap.queued, 1);
        assert_eq!(order.observe(&mut plays("a", "x! b+ c+ d+ e+ b")), Step::Fine);

        // While it plays, the order waits at its place, even if the song is in it as well.
        let mut snap = plays("e!", "b+ c+ d+");
        assert_eq!(order.observe(&mut snap), Step::Fine);
        assert_eq!(snap.source, TrackSource::Queue);
        assert!(shown(&snap).starts_with("b c d"));
        assert_eq!(names(&order.hand_over(&snap).before.expect("songs before")), "a");
    }

    #[test]
    fn nothing_of_the_playlist_comes_after_the_last_song() {
        let mut order = order("a b c d e f");
        let mut snap = plays("d", "e+ f+ b c");
        assert_eq!(order.observe(&mut snap), Step::Due);
        assert_eq!(shown(&snap), "e f");
        assert!(order.hand_over(&snap).is_the_end);
        assert_eq!(order.observe(&mut plays("d", "e+ f+ other~")), Step::Fine);
        let mut last = plays("f+", "b c");
        assert_eq!(order.observe(&mut last), Step::Due);
        assert!(order.hand_over(&last).ahead.is_empty());
        assert_eq!(order.observe(&mut plays("f+", "other~")), Step::Fine);

        // On repeat it begins again.
        let on_repeat = |now, next| PlayerSnapshot {
            repeat_mode: RepeatMode::Context,
            ..plays(now, next)
        };
        let mut last = on_repeat("f+", "b c");
        assert_eq!(order.observe(&mut last), Step::Due);
        assert_eq!(shown(&last), "a b c d e");
        assert_eq!(names(&order.hand_over(&last).ahead), "a b c d");
        assert_eq!(order.observe(&mut on_repeat("f+", "a+ b+ c+ d+ b c")), Step::Fine);
    }

    #[test]
    fn what_is_left_goes_when_something_else_is_on() {
        let elsewhere = |next| PlayerSnapshot {
            context: Some(PlayerContext {
                uri: "spotify:album:other".to_string(),
                ..Default::default()
            }),
            ..plays("x", next)
        };
        let mut left = order("a b c d e");
        assert_eq!(left.observe(&mut plays("a", "b+ c+ d+ e+")), Step::Fine);
        let mut snap = elsewhere("q! b+ c+ y z");
        assert_eq!(left.observe(&mut snap), Step::Due);
        assert_eq!((shown(&snap).as_str(), snap.queued), ("q y z", 1));
        assert_eq!(left.hand_over(&snap), HandOver::default());
        // They may still be on their way.
        assert_eq!(left.observe(&mut elsewhere("y z")), Step::Fine);
        left.over = Instant::now().checked_sub(LEAVES_IN);
        assert_eq!(left.observe(&mut elsewhere("y z")), Step::Done);

        for ends in [
            PlayerSnapshot { shuffle: true, ..plays("b", "c+ a") },
            PlayerSnapshot { source: TrackSource::Autoplay, ..plays("other", "b+") },
        ] {
            let mut order = order("a b c d e");
            assert_eq!(order.observe(&mut ends.clone()), Step::Due);
            assert!(order.is_over());
        }

        // The player was only just told to stop shuffling.
        let shuffled = PlayerSnapshot { shuffle: true, ..plays("b", "d a") };
        let mut order = order("a b d c e").after_shuffle(&uri("b"));
        assert_eq!(order.observe(&mut shuffled.clone()), Step::Fine);
        assert_eq!(order.observe(&mut plays("b", "c d e")), Step::Due);
        assert!(!order.is_over());
    }

    #[test]
    fn a_player_that_does_not_take_the_songs_is_left_alone_until_the_next_one() {
        let mut order = order("a d b e c f g");
        for _ in 0..TRIES {
            assert_eq!(order.observe(&mut plays("a", "b c")), Step::Due);
            order.tried();
        }
        assert_eq!(order.observe(&mut plays("a", "b c")), Step::Fine);
        assert_eq!(order.observe(&mut plays("d", "e f")), Step::Due);
    }

    #[test]
    fn it_starts_with_the_song_that_was_picked() {
        let request = |song: Option<&str>, songs: &str| PlayRequest {
            context_uri: Some(LIST.to_string()),
            skip_to_uri: song.map(uri),
            order: songs.split_whitespace().map(uri).collect(),
            ..Default::default()
        };
        assert_eq!(PlayOrder::of(&request(None, "c a b")).expect("an order").first(), uri("c"));
        assert!(PlayOrder::of(&request(Some("a"), "")).is_none(), "as the playlist is");
        assert!(PlayOrder::of(&request(Some("x"), "a b")).is_none(), "it is not in there");

        let mut order = PlayOrder::of(&request(Some("a"), "c a b d e f g")).expect("an order");
        // The player still says what was on before.
        assert_eq!(order.observe(&mut plays("c", "x y")), Step::Fine);
        assert!(!order.is_over());
        assert_eq!(order.observe(&mut plays("a", "x y")), Step::Due);
        assert_eq!(names(&order.hand_over(&plays("a", "")).ahead), "b d e f");
    }

    #[test]
    fn the_same_song_twice_and_another_edition_do_not_confuse_it() {
        let mut order = order("a b a c d e f");
        order.observe(&mut plays("b", ""));
        order.observe(&mut plays("a+", ""));
        assert_eq!(names(&order.hand_over(&plays("a+", "")).ahead), "c d e f");
        order.observe(&mut plays("c-live+", ""));
        assert_eq!(names(&order.hand_over(&plays("c-live+", "")).ahead), "d e f");
        order.observe(&mut plays("c-live+", ""));
        assert_eq!(names(&order.hand_over(&plays("c-live+", "")).ahead), "d e f");
    }
}
