//! A playlist that plays in an order it does not have.
//!
//! Players only know the order that is saved in the playlist. What they take from others is a queue,
//! so bside puts the next few songs into it and adds more as they are played. It is only a few: the
//! queue stays when something else is played, and then bside has to take them out again.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use crate::spotify::{
    HandOver, NextSong, PlayRequest, PlayerQueueItem, PlayerSnapshot, RepeatMode, TrackSource,
};

/// So many songs wait in the queue.
const AHEAD: usize = 6;
/// With fewer than that it is time for more.
const FEWEST_AHEAD: usize = 4;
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
    /// The place of the song that comes after the one that is on, or that was on last before one
    /// from the queue.
    next: usize,
    /// It is the order of the playlist itself by now. The player only does not know its place there.
    is_own: bool,
    /// The song it was told to start with, until that is on.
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
        let place = request.order.iter().position(|uri| *uri == first)?;
        Some(Self {
            context_uri,
            songs: request.order.clone(),
            next: place + 1,
            is_own: false,
            starts: Some((first, Instant::now())),
            over: None,
            tries: (0, 0),
            last_uri: String::new(),
        })
    }

    /// For a playlist that is on already. `before` is the order it had until now, if that was not
    /// its own.
    pub fn going_on(
        context_uri: String,
        songs: Vec<String>,
        is_own: bool,
        now: &PlayerSnapshot,
        before: Option<&Self>,
    ) -> Option<Self> {
        if songs.is_empty() {
            return None;
        }
        let before = before.filter(|it| !it.is_over() && it.context_uri == context_uri);
        let current = now.track.as_ref().map(|track| track.uri.as_str());
        // If the song that is on is not from there, it goes on after the last one that is.
        let is_from_there = now.source != TrackSource::Queue;
        let played = before.iter().flat_map(|it| it.songs[..it.next].iter().rev());
        let mut played = current
            .filter(|_| is_from_there)
            .into_iter()
            .chain(played.map(String::as_str))
            .chain(now.came_from.as_deref());
        // The same song can be there twice.
        let guess = before.map_or(0, |it| it.next);
        let place_of = |uri: &str| {
            let places = (0..songs.len()).filter(|place| songs[*place] == uri);
            places.min_by_key(|place| (place + 1).abs_diff(guess))
        };
        let next = played.find_map(place_of).map_or(0, |place| place + 1);
        Some(Self {
            context_uri,
            songs,
            next,
            is_own,
            starts: None,
            over: None,
            tries: (0, 0),
            last_uri: current.unwrap_or_default().to_string(),
        })
    }

    /// The song to begin with.
    pub fn first(&self) -> &str {
        &self.songs[self.next - 1]
    }

    pub fn is_own(&self) -> bool {
        self.is_own
    }

    /// Whether this playlist plays in it.
    pub fn is_of(&self, playlist_uri: &str) -> bool {
        !self.is_over() && self.context_uri == playlist_uri
    }

    /// The same after the playlist was changed. By now it has the songs `there`, and `added` are the
    /// new ones.
    pub fn with_changes(&self, there: Vec<String>, added: &[String]) -> Vec<String> {
        if self.is_own {
            return there;
        }
        let left: HashSet<&String> = there.iter().collect();
        let stay = self.songs.iter().filter(|uri| left.contains(uri));
        let new = added.iter().filter(|uri| left.contains(uri) && !self.songs.contains(uri));
        stay.chain(new).cloned().collect()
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
        if self.over.is_none() && !self.is_starting(snap) {
            // On a song from the playlist itself, a player finds the way through it alone.
            let is_found = snap.source == TrackSource::Context || snap.shuffle;
            if !self.is_on(snap) || self.is_own && is_found {
                self.end();
            }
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
        if snap.shuffle {
            // Until that is off again, there is no order.
            take_out_handed(snap);
            return if has_handed && !self.is_given_up(snap) { Step::Due } else { Step::Fine };
        }
        if snap.source == TrackSource::Handed {
            snap.source = TrackSource::Context;
        }
        let is_right = self.is_right(snap);
        if !is_right && self.is_given_up(snap) {
            // The queue shows what is really going to happen.
            return Step::Fine;
        }
        self.show(snap);
        if is_right { Step::Fine } else { Step::Due }
    }

    /// What to put into the queue for the state that was observed last.
    pub fn hand_over(&self, snap: &PlayerSnapshot) -> HandOver {
        if self.is_over() || snap.shuffle {
            return HandOver::default();
        }
        // A song from the queue comes after the one at our place.
        let before = self.next.saturating_sub(usize::from(snap.source != TrackSource::Queue));
        HandOver {
            ahead: self.upcoming(snap).take(AHEAD).map(str::to_string).collect(),
            before: Some(self.songs[before.saturating_sub(BEFORE)..before].to_vec()),
            is_the_end: self.is_near_the_end(snap),
        }
    }

    /// Counts one more try.
    pub fn tried(&mut self) {
        if self.tries.0 != self.next {
            self.tries = (self.next, 0);
        }
        self.tries.1 += 1;
    }

    fn is_given_up(&self, snap: &PlayerSnapshot) -> bool {
        let most = if self.is_near_the_end(snap) { TRIES_AT_THE_END } else { TRIES };
        self.tries.0 == self.next && self.tries.1 >= most
    }

    fn is_starting(&mut self, snap: &PlayerSnapshot) -> bool {
        let is_there = |uri: &str| {
            self.is_in_context(snap) && snap.track.as_ref().is_some_and(|track| track.uri == uri)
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
        self.is_in_context(snap) && snap.source != TrackSource::Autoplay
    }

    fn find_place(&mut self, snap: &PlayerSnapshot) {
        let Some(track) = snap.track.as_ref().filter(|_| snap.source != TrackSource::Queue) else {
            return;
        };
        let count = self.songs.len();
        // The same song can be in a playlist twice, so it looks from its place on.
        let place = (0..count)
            .map(|step| (self.next + count - 1 + step) % count)
            .find(|place| self.songs[*place] == track.uri);
        match place {
            Some(place) => self.next = place + 1,
            // Spotify can play another edition of a song. It is the one that was next.
            None if snap.source == TrackSource::Handed && self.last_uri != track.uri => {
                self.next = self.next % count + 1;
            }
            None => {}
        }
        self.last_uri.clone_from(&track.uri);
    }

    fn upcoming(&self, snap: &PlayerSnapshot) -> impl Iterator<Item = &str> {
        let is_endless = snap.repeat_mode == RepeatMode::Context;
        let again = if is_endless { self.next.saturating_sub(1) } else { 0 };
        let songs = self.songs[self.next..].iter().chain(&self.songs[..again]);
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

    fn uris(names: &str) -> Vec<String> {
        names.split_whitespace().map(uri).collect()
    }

    fn order(songs: &str) -> PlayOrder {
        going_on(songs, &PlayerSnapshot::default(), None)
    }

    fn going_on(songs: &str, now: &PlayerSnapshot, before: Option<&PlayOrder>) -> PlayOrder {
        PlayOrder::going_on(LIST.to_string(), uris(songs), false, now, before).expect("an order")
    }

    /// What the player would be given next.
    fn ahead(order: &mut PlayOrder, mut snap: PlayerSnapshot) -> String {
        order.observe(&mut snap);
        names(&order.hand_over(&snap).ahead)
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
        let mut order = order("a d b e c f g h i");
        let mut snap = plays("d", "e f g");
        assert_eq!(order.observe(&mut snap), Step::Due);
        assert_eq!(shown(&snap), "b e c f g h i", "it shows before the player has it");
        assert_eq!(snap.queued, 0);
        let over = order.hand_over(&snap);
        assert_eq!(names(&over.ahead), "b e c f g h");
        assert_eq!(names(&over.before.expect("songs before")), "a");
        assert!(!over.is_the_end);

        assert_eq!(order.observe(&mut plays("d", "b+ e+ c+ f+ g+ h+ e f g")), Step::Fine);
        // Four are enough for now.
        let mut snap = plays("e+", "c+ f+ g+ h+ e f g");
        assert_eq!(order.observe(&mut snap), Step::Fine);
        assert_eq!(snap.source, TrackSource::Context, "it is no song from the queue");
        assert_eq!(snap.queue_next[0].queue_id, None);
        assert_eq!(order.observe(&mut plays("c+", "f+ g+ h+ e f g")), Step::Due);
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
        let mut snap = plays("e!", "b+ c+ d+ e+");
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
        assert_eq!(names(&order.hand_over(&last).ahead), "a b c d e");
        assert_eq!(order.observe(&mut on_repeat("f+", "a+ b+ c+ d+ e+ b c")), Step::Fine);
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

        let mut order = order("a b c d e");
        let mut autoplay = PlayerSnapshot { source: TrackSource::Autoplay, ..plays("other", "b+") };
        assert_eq!(order.observe(&mut autoplay), Step::Due);
        assert!(order.is_over());
    }

    #[test]
    fn it_waits_while_the_songs_are_shuffled() {
        let shuffled = |now, next| PlayerSnapshot { shuffle: true, ..plays(now, next) };
        let mut order = order("a d b e c f g");
        let mut snap = shuffled("d", "b+ e+ g a");
        assert_eq!(order.observe(&mut snap), Step::Due);
        assert_eq!(shown(&snap), "g a");
        assert_eq!(order.hand_over(&snap), HandOver::default());
        assert_eq!(order.observe(&mut shuffled("b", "g a")), Step::Fine);
        assert_eq!(ahead(&mut order, plays("b", "c d")), "e c f g");
    }

    #[test]
    fn another_order_goes_on_from_the_song_that_is_on() {
        let mut order = order("a b c d e f g h i");
        order.observe(&mut plays("e+", "f+ g+"));
        // Somebody took the song that is on out of the playlist.
        let now = plays("e+", "f+ g+");
        let mut next = going_on("a b c d f g h i", &now, Some(&order));
        assert_eq!(ahead(&mut next, now), "f g h i");
        // Or put the songs into another order while one from the queue is on.
        let now = plays("x!", "f+ g+");
        let mut next = going_on("i e h a b c d f g", &now, Some(&order));
        assert_eq!(ahead(&mut next, now.clone()), "h a b c d f");
        // Before that, the playlist played as it is.
        let now = PlayerSnapshot { came_from: Some(uri("h")), ..now };
        let mut next = going_on("i e h a b c d f g", &now, None);
        assert_eq!(ahead(&mut next, now), "a b c d f g");
        // Of two copies it is the one that is closer.
        let mut twice = going_on("a b c d a e f", &plays("d", ""), None);
        twice.observe(&mut plays("a+", ""));
        let now = plays("a+", "e+ f+");
        let mut next = going_on("a b c d a e f new", &now, Some(&twice));
        assert_eq!(ahead(&mut next, now), "e f new");
        // The first song is gone, so all the others are still to come.
        let first = going_on("a b c", &plays("a", ""), None);
        let mut next = going_on("b c", &plays("a", "b+ c+"), Some(&first));
        assert_eq!(ahead(&mut next, plays("a", "b+ c+")), "b c");
    }

    #[test]
    fn it_takes_in_what_was_changed_in_the_playlist() {
        let mut order = order("c a b");
        let there = || uris("a b new unplayable");
        let after = order.with_changes(there(), &uris("new b gone"));
        assert_eq!(names(&after), "a b new");
        order.is_own = true;
        assert_eq!(names(&order.with_changes(there(), &[])), "a b new unplayable");
    }

    #[test]
    fn the_player_goes_through_the_playlist_alone_once_it_knows_its_place() {
        let own = |now: &PlayerSnapshot| {
            PlayOrder::going_on(LIST.to_string(), uris("a b c d e"), true, now, None).expect("order")
        };
        // It would go on from where the last song from there was.
        let mut order = own(&plays("c+", "x+ y+ b c"));
        assert_eq!(order.observe(&mut plays("c+", "x+ y+ b c")), Step::Due);
        assert_eq!(ahead(&mut order, plays("c+", "x+ y+ b c")), "d e");
        assert!(!order.is_over());

        let mut snap = plays("c", "x+ y+ d e");
        let mut order = own(&snap);
        assert_eq!(order.observe(&mut snap), Step::Due);
        assert_eq!(shown(&snap), "d e");
        assert_eq!(order.hand_over(&snap), HandOver::default());
    }

    #[test]
    fn a_player_that_does_not_take_the_songs_is_left_alone_until_the_next_one() {
        let mut order = order("a d b e c f g h i");
        for _ in 0..TRIES {
            assert_eq!(order.observe(&mut plays("a", "b c")), Step::Due);
            order.tried();
        }
        let mut snap = plays("a", "b c");
        assert_eq!(order.observe(&mut snap), Step::Fine);
        assert_eq!(shown(&snap), "b c", "what is really going to play");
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
        assert_eq!(names(&order.hand_over(&plays("a", "")).ahead), "b d e f g");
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
