//! A playlist that plays in an order it does not have.
//!
//! Players only know the order that is saved in the playlist. What they take from others is a queue,
//! so bside puts the next few songs into it and adds more as they are played. It is only a few: the
//! queue stays when something else is played, and then bside has to take them out again.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use chrono::Utc;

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
/// Only so early in a song it is changed for the right one. Later, somebody may listen to it.
const JUST_BEGAN_MS: i64 = 15_000;
/// So long after the end, songs that were just handed over can still turn up in the queue.
const LEAVES_IN: Duration = Duration::from_secs(10);
/// A player that did not take the songs so often will not take them for this song.
const TRIES: u32 = 5;
/// At the end, every try takes another part of the playlist out of the queue.
const TRIES_AT_THE_END: u32 = 60;
/// Whoever gets past so many waiting songs at once picked a song behind them.
const PICKED_PAST: usize = 3;
/// Somebody who skips quickly gets past them as well.
const SKIPS_FOR: Duration = Duration::from_secs(3);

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
    last_instance: String,
    /// Fallback for players that don't assign an id to each copy.
    copies_ahead: usize,
    /// Spotify can play another edition of a song. Here is which song of the playlist it stands for.
    editions: HashMap<String, String>,
    /// What the player said was started last.
    session: String,
    /// The last song that was on as one of the playlist, and not from the queue.
    row: Option<String>,
    /// The song by which the player knows its place in the playlist, if that was just taken out.
    gone: Option<String>,
    is_adrift: bool,
    /// What stood in the queue behind the waiting songs, for somebody to pick.
    behind: Vec<String>,
    skipped: Option<Instant>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Step {
    /// The player goes on as it should.
    Fine,
    /// Its queue has to change.
    Due,
    /// It went on with a wrong song. A player that lost its place in the playlist begins it again,
    /// as when the song it started with is taken out.
    Lost,
    /// There is nothing left to look after.
    Done,
}

impl PlayOrder {
    /// `None` if the order is not told, so that the playlist plays as it is. `before` is what was on
    /// until now.
    pub fn of(request: &PlayRequest, before: &PlayerSnapshot) -> Option<Self> {
        let context_uri = request.context_uri.clone()?;
        let first = request.skip_to_uri.as_ref().or(request.track_uri.as_ref());
        let first = first.or(request.order.first())?.clone();
        // The index belongs to the preview. Spotify gets the URI because the saved playlist
        // may have an entirely different song at this position.
        let place = request.skip_to_index.map(|index| index as usize)
            .filter(|&index| request.order.get(index) == Some(&first))
            .or_else(|| request.order.iter().position(|uri| *uri == first))?;
        Some(Self {
            context_uri,
            songs: request.order.clone(),
            next: place + 1,
            is_own: false,
            starts: Some((first, Instant::now())),
            over: None,
            tries: (0, 0),
            last_uri: String::new(),
            last_instance: String::new(),
            copies_ahead: 0,
            editions: HashMap::new(),
            session: before.session.clone(),
            row: None,
            gone: None,
            is_adrift: false,
            behind: Vec::new(),
            skipped: None,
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
        let editions = before.map(|it| it.editions.clone()).unwrap_or_default();
        let current = now.track.as_ref().map(|track| track.uri.as_str());
        // If the song that is on is not from there, it goes on after the last one that is.
        let is_from_there = now.source != TrackSource::Queue;
        let played = before.iter().flat_map(|it| it.songs[..it.next].iter().rev());
        let mut played = current
            .filter(|_| is_from_there)
            .map(|uri| editions.get(uri).map_or(uri, String::as_str))
            .into_iter()
            .chain(played.map(String::as_str))
            .chain(now.came_from.as_deref());
        // The hub shows a handed song as part of the playlist. It still has no row of its
        // own, so use the same anchor that we saw in the player's original snapshot.
        let row = match now.source {
            TrackSource::Context if now.row_uid.is_none()
                && before.is_some_and(|it| Some(it.last_uri.as_str()) == current
                    && it.row.is_some() && it.row == now.came_from) => now.came_from.as_deref(),
            TrackSource::Context => current,
            _ => now.came_from.as_deref(),
        };
        let gone = row.filter(|row| {
            let uri = editions.get(*row).map_or(*row, String::as_str);
            let copies = |songs: &[String]| songs.iter().filter(|it| *it == uri).count();
            before.is_some_and(|it| {
                copies(&songs) < copies(&it.songs) || it.gone.as_deref() == Some(*row)
            })
        });
        let gone = gone.map(str::to_string);
        // The same song can be there twice.
        let guess = before.map_or(0, |it| it.next);
        let place_of = |uri: &str| {
            let places = (0..songs.len()).filter(|place| songs[*place] == uri);
            places.min_by_key(|place| (place + 1).abs_diff(guess))
        };
        // The player may still say what was on before that one.
        if let Some(before) = before
            && let Some(starts) = &before.starts
            && let Some(place) = place_of(&starts.0)
        {
            return Some(Self {
                context_uri,
                next: place + 1,
                is_own,
                starts: Some(starts.clone()),
                over: None,
                tries: (0, 0),
                last_uri: before.last_uri.clone(),
                last_instance: before.last_instance.clone(),
                copies_ahead: before.copies_ahead,
                editions,
                session: before.session.clone(),
                row: None,
                gone: None,
                is_adrift: false,
                behind: Vec::new(),
                skipped: before.skipped,
                songs,
            });
        }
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
            last_instance: now.track_instance.clone(),
            copies_ahead: 0,
            editions,
            session: now.session.clone(),
            row: before.and_then(|it| it.row.clone()),
            is_adrift: gone.is_some(),
            gone,
            behind: before.map(|it| it.behind.clone()).unwrap_or_default(),
            skipped: before.and_then(|it| it.skipped),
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

    /// Whether the player lost its place in the playlist. The song that is on still plays to the end,
    /// but any other queue would make it begin the playlist again.
    pub fn is_adrift(&self) -> bool {
        self.is_adrift
    }

    /// The same after the playlist was changed. By now it has the songs `there`, and `added` are the
    /// new ones.
    pub fn with_changes(&self, there: Vec<String>, added: &[String]) -> Vec<String> {
        if self.is_own {
            return there;
        }
        // The same song can be there twice.
        let mut left: HashMap<&str, usize> = HashMap::new();
        for uri in &there {
            *left.entry(uri).or_default() += 1;
        }
        let is_there = |uri: &&String| match left.get_mut(uri.as_str()) {
            Some(copies) if *copies > 0 => {
                *copies -= 1;
                true
            }
            _ => false,
        };
        self.songs.iter().chain(added).filter(is_there).cloned().collect()
    }

    /// Somebody skips to the next song in bside.
    pub fn skips(&mut self) {
        self.skipped = Some(Instant::now());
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
            if self.is_lost(snap) {
                self.show(snap);
                return Step::Lost;
            }
            self.session.clone_from(&snap.session);
            self.behind = songs_behind(snap);
            self.is_adrift = self.has_no_place(snap);
            // On a song from the playlist itself, a player finds the way through it alone.
            let is_found = !self.is_adrift && (snap.source == TrackSource::Context || snap.shuffle);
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
        let most_tries = self.most_tries(snap);
        if snap.shuffle {
            // Until that is off again, there is no order. What waits for a player that is adrift has
            // to stay, so it is no secret either.
            if self.is_adrift {
                return Step::Fine;
            }
            take_out_handed(snap);
            let is_due = has_handed && !self.is_given_up(most_tries);
            return if is_due { Step::Due } else { Step::Fine };
        }
        if snap.source == TrackSource::Handed {
            snap.source = TrackSource::Context;
        }
        let is_right = self.is_right(snap) || self.is_adrift;
        let is_given_up = !is_right && self.is_given_up(most_tries);
        // Songs that would not go after the last one are really going to play.
        if !is_given_up || self.upcoming(snap).next().is_some() {
            self.show(snap);
        }
        if is_right || is_given_up { Step::Fine } else { Step::Due }
    }

    /// Goes on with the song that should have come, for a player that lost its place.
    pub fn find_back(&mut self, snap: &PlayerSnapshot) -> Option<PlayRequest> {
        let song = self.upcoming(snap).next()?.to_string();
        self.next = self.next % self.songs.len() + 1;
        self.starts = Some((song.clone(), Instant::now()));
        // If the player does not want to, it is left where it is.
        self.last_uri = snap.track.as_ref().map(|track| track.uri.clone()).unwrap_or_default();
        self.last_instance.clear();
        self.copies_ahead = 0;
        self.gone = None;
        self.is_adrift = false;
        self.behind.clear();
        Some(PlayRequest {
            context_uri: Some(self.context_uri.clone()),
            skip_to_uri: Some(song),
            initially_paused: Some(snap.is_paused),
            ..Default::default()
        })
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
            leaves: None,
        }
    }

    /// Counts one more try.
    pub fn tried(&mut self) {
        if self.tries.0 != self.next {
            self.tries = (self.next, 0);
        }
        self.tries.1 += 1;
    }

    fn most_tries(&self, snap: &PlayerSnapshot) -> u32 {
        // Without a place in the playlist, no try gets any further.
        let has_place = snap.source == TrackSource::Context || snap.came_from.is_some();
        if has_place && self.is_near_the_end(snap) { TRIES_AT_THE_END } else { TRIES }
    }

    fn is_given_up(&self, most_tries: u32) -> bool {
        self.tries.0 == self.next && self.tries.1 >= most_tries
    }

    fn is_starting(&mut self, snap: &PlayerSnapshot) -> bool {
        let Some((first, at)) = &self.starts else {
            return false;
        };
        let now = snap.track.as_ref().map_or("", |track| track.uri.as_str());
        let is_there = self.is_in_context(snap) && (now == first || snap.session != self.session);
        if !is_there && at.elapsed() < STARTS_IN {
            return true;
        }
        if is_there && !self.songs.iter().any(|uri| uri == now) {
            self.editions.insert(now.to_string(), first.clone());
        }
        self.starts = None;
        self.session.clone_from(&snap.session);
        false
    }

    /// Whether the player went on by itself, but not with a song that can come now.
    fn is_lost(&self, snap: &PlayerSnapshot) -> bool {
        let Some(track) = &snap.track else {
            return false;
        };
        let is_another = !self.last_uri.is_empty() && self.last_uri != track.uri;
        let now_ms = Utc::now().timestamp_millis();
        let played_ms = snap.estimated_position_ms(now_ms) - snap.skipped_intro_ms;
        let song = self.listed(&track.uri);
        // Somebody can go back a few songs. That leaves in the queue what came after the last one,
        // and a player that is adrift can begin with one of these songs all by itself.
        let after = snap.next.iter().find(|song| song.source != TrackSource::Queue);
        let goes_back = after.is_some_and(|after| {
            self.songs.get(self.next).is_some_and(|next| next == self.listed(&after.uri))
        });
        let near = match self.gone.is_none() || goes_back {
            true => &self.songs[self.next.saturating_sub(BEFORE + 2)..self.next],
            false => &[],
        };
        let is_waiting = snap.next.iter().any(|song| song.source == TrackSource::Handed);
        let is_skipping = self.skipped.is_some_and(|at| at.elapsed() < SKIPS_FOR);
        let is_picked = !is_waiting && !is_skipping && self.behind.contains(&track.uri);
        let is_by_itself = matches!(snap.source, TrackSource::Context | TrackSource::Autoplay);
        is_another
            && is_by_itself
            && self.is_in_context(snap)
            && snap.session == self.session
            && !snap.shuffle
            && played_ms < JUST_BEGAN_MS
            && self.upcoming(snap).next().is_some_and(|next| next != song)
            && !near.iter().any(|uri| uri == song)
            && !is_picked
    }

    /// The address that a song has in the playlist.
    pub fn listed<'a>(&'a self, uri: &'a str) -> &'a str {
        self.editions.get(uri).map_or(uri, String::as_str)
    }

    fn is_in_context(&self, snap: &PlayerSnapshot) -> bool {
        snap.context.as_ref().is_some_and(|context| context.uri == self.context_uri)
    }

    fn is_on(&self, snap: &PlayerSnapshot) -> bool {
        self.is_in_context(snap) && snap.source != TrackSource::Autoplay
    }

    fn has_no_place(&mut self, snap: &PlayerSnapshot) -> bool {
        let current = snap.track.as_ref().map(|track| &track.uri);
        let is_row = snap.source == TrackSource::Context;
        if let Some(row) = if is_row { current } else { snap.came_from.as_ref() } {
            self.row = Some(row.clone());
            self.gone.take_if(|gone| gone != row);
            return self.gone.is_some();
        }
        // Whoever goes back further than to that song has it among the next ones.
        let mut rows = snap.next.iter().filter(|song| song.source == TrackSource::Context);
        !rows.any(|song| Some(&song.uri) == self.row.as_ref())
    }

    fn find_place(&mut self, snap: &PlayerSnapshot) {
        let Some(track) = snap.track.as_ref().filter(|_| snap.source != TrackSource::Queue) else {
            return;
        };
        let count = self.songs.len();
        let copies_ahead = snap.next.iter()
            .skip_while(|song| song.source == TrackSource::Queue)
            .take_while(|song| matches!(song.source, TrackSource::Context | TrackSource::Handed)
                && song.uri == self.listed(&track.uri))
            .count();
        // A URI alone cannot tell a second copy from another update for the first.
        let changed = if self.last_instance.is_empty() || snap.track_instance.is_empty() {
            copies_ahead < self.copies_ahead
        } else {
            self.last_instance != snap.track_instance
        };
        // Spotify can advance through its original rows when their order already matches.
        let advanced = changed
            && matches!(snap.source, TrackSource::Handed | TrackSource::Context)
            && self.last_uri == track.uri
            && self.upcoming(snap).next() == Some(self.listed(&track.uri));
        self.last_instance.clone_from(&snap.track_instance);
        self.copies_ahead = copies_ahead;
        // The same song can be in a playlist twice, so it looks from its place on.
        let place = (0..count)
            .map(|step| (self.next + count - 1 + usize::from(advanced) + step) % count)
            .find(|place| self.songs[*place] == self.listed(&track.uri));
        match place {
            Some(place) => self.next = place + 1,
            // It can only be another edition of the one that was next, or of the one before.
            None if snap.source == TrackSource::Handed && self.last_uri != track.uri => {
                let after = snap.next.iter().find(|song| song.source != TrackSource::Queue);
                // Going back leaves in the queue what came after the last one.
                let is_before = after.is_some_and(|after| {
                    self.songs.get(self.next).is_some_and(|next| *next == after.uri)
                });
                let place = match self.next.checked_sub(2) {
                    Some(before) if is_before => before,
                    _ => self.next % count,
                };
                self.editions.insert(track.uri.clone(), self.songs[place].clone());
                self.next = place + 1;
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
        shown.extend(self.upcoming(snap).take(room).enumerate().map(|(offset, uri)| {
            let known = others.iter().find(|(_, item)| item.uri == uri);
            let mut item = known.map_or_else(|| unknown_song(uri), |(_, item)| item.clone());
            item.queue_id = None;
            item.order_index = Some((self.next + offset) % self.songs.len());
            item
        }));
        snap.queue_next = shown;
    }
}

fn songs_behind(snap: &PlayerSnapshot) -> Vec<String> {
    let waiting = snap.next.iter().filter(|song| song.source == TrackSource::Handed).count();
    let is_behind = |source| !matches!(source, TrackSource::Queue | TrackSource::Handed);
    let others = snap.next.iter().filter(|song| is_behind(song.source));
    match waiting >= PICKED_PAST {
        true => others.map(|song| song.uri.clone()).collect(),
        false => Vec::new(),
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
            came_from: Some(uri("before")),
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
    fn the_queue_is_left_alone_after_the_place_in_the_playlist_is_gone() {
        let mut before = order("a b c d e");
        before.observe(&mut plays("a", "b+ c+ d+ e+"));
        // The song that is on was taken out, so the player goes on from somewhere.
        let mut now = plays("a", "x y");
        let mut order = going_on("b c d e", &now, Some(&before));
        assert_eq!(order.observe(&mut now), Step::Fine);
        assert!(order.is_adrift());
        assert_eq!(shown(&now), "b c d e");
        assert_eq!(order.observe(&mut plays("x", "y")), Step::Lost);
        assert_eq!(order.find_back(&now).expect("a request").skip_to_uri, Some(uri("b")));
        assert_eq!(order.observe(&mut plays("b", "y")), Step::Due);
        assert!(!order.is_adrift());

        // Or the last one that is no song from the queue.
        let mut now = PlayerSnapshot { came_from: None, ..plays("b+", "y") };
        assert_eq!(order.observe(&mut now), Step::Fine);
        assert!(order.is_adrift());
        assert_eq!(shown(&now), "c d e");

        // It is still there after going back further than to where it began.
        let mut order = going_on("a b c d e f", &plays("c", ""), None);
        order.observe(&mut plays("c", "d+ e+ f+"));
        let mut now = PlayerSnapshot { came_from: None, ..plays("b+", "d+ e+ f+ c y") };
        assert_eq!(order.observe(&mut now), Step::Due);
        assert!(!order.is_adrift());
        let mut now = PlayerSnapshot { came_from: None, ..plays("b+", "d+ e+ f+ y") };
        assert_eq!(order.observe(&mut now), Step::Fine);
    }

    #[test]
    fn a_removed_row_cannot_anchor_the_songs_that_follow_it() {
        let mut before = order("a b c d e f g h i j");
        before.observe(&mut plays("e", "f+ g+ h+ i+ j+"));
        let mut order = going_on("a b c d f g h i j", &plays("e", "f+ g+"), Some(&before));
        let mut now = PlayerSnapshot { came_from: Some(uri("e")), ..plays("f+", "g+ h+") };
        assert_eq!(order.observe(&mut now), Step::Fine);
        assert!(order.is_adrift());
        assert_eq!(shown(&now), "g h i j");
        // Updating the list again uses what the hub shows, where f looks like a real row.
        let mut order = going_on("a b c d f g h i j k", &now, Some(&order));
        assert!(order.is_adrift());
        let mut shuffled = PlayerSnapshot {
            shuffle: true,
            came_from: Some(uri("e")),
            ..plays("f+", "g+ h+")
        };
        assert_eq!(order.observe(&mut shuffled), Step::Fine);
        // It started over on a song that was in recent history, while paused.
        let mut jump = PlayerSnapshot { is_paused: true, ..plays("a", "b c d") };
        assert_eq!(order.observe(&mut jump), Step::Lost);
        let request = order.find_back(&jump).unwrap();
        assert_eq!(request.initially_paused, Some(true));
        assert_eq!(request.skip_to_uri, Some(uri("g")));
        assert!(!order.is_adrift());
        assert_eq!(ahead(&mut order, plays("g", "a b")), "h i j k");
    }

    #[test]
    fn restoring_the_playlist_while_its_row_is_gone_does_not_restart_it() {
        let before = going_on("a b c d e", &plays("c", ""), None);
        let mut now = plays("c", "d+ e+");
        let mut own = PlayOrder::going_on(LIST.into(), uris("a b e d"), true, &now, Some(&before))
            .unwrap();
        assert_eq!(own.observe(&mut now), Step::Fine);
        assert!(own.is_adrift() && !own.is_over());
        assert_eq!(shown(&now), "e d");
    }

    #[test]
    fn picking_a_later_song_in_spotify_is_different_from_skipping_too_fast() {
        let waiting = || {
            let mut order = order("a b c d e f g h i j k l");
            order.observe(&mut plays("a", "b+ c+ d+ e+ f+ g+ k h l"));
            order
        };
        let mut picked = waiting();
        assert_eq!(ahead(&mut picked, plays("h", "l")), "i j k l");
        let mut skipped = waiting();
        skipped.skips();
        assert_eq!(skipped.observe(&mut plays("h", "l")), Step::Lost);
        assert_eq!(waiting().observe(&mut plays("i", "j k")), Step::Lost);
        assert_eq!(waiting().observe(&mut plays("h", "b+ c+")), Step::Lost);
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
    fn removing_one_copy_keeps_only_the_other() {
        let mut before = order("a b a c");
        before.observe(&mut plays("a", "b+ a+ c+"));
        assert_eq!(names(&before.with_changes(uris("a b c"), &[])), "a b c");
        let mut now = plays("a", "b+ a+ c+");
        let mut next = going_on("a b c", &now, Some(&before));
        assert_eq!(next.observe(&mut now), Step::Fine);
        assert!(next.is_adrift());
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
        assert_eq!(shown(&snap), "d b e c f g h i", "it will be put right then");
        assert_eq!(order.observe(&mut plays("d", "e f")), Step::Due);

        let mut last = going_on("a b", &plays("b", ""), None);
        for _ in 0..TRIES_AT_THE_END {
            assert_eq!(last.observe(&mut plays("b", "a b")), Step::Due);
            last.tried();
        }
        let mut snap = plays("b", "a b");
        assert_eq!(last.observe(&mut snap), Step::Fine);
        assert_eq!(shown(&snap), "a b", "what is really going to play");
    }

    #[test]
    fn it_starts_with_the_song_that_was_picked() {
        let request = |song: Option<&str>, songs: &str| PlayRequest {
            context_uri: Some(LIST.to_string()),
            skip_to_uri: song.map(uri),
            order: songs.split_whitespace().map(uri).collect(),
            ..Default::default()
        };
        let of = |request: &PlayRequest| PlayOrder::of(request, &PlayerSnapshot::default());
        assert_eq!(of(&request(None, "c a b")).expect("an order").first(), uri("c"));
        assert!(of(&request(Some("a"), "")).is_none(), "as the playlist is");
        assert!(of(&request(Some("x"), "a b")).is_none(), "it is not in there");

        let mut order = of(&request(Some("a"), "c a b d e f g")).expect("an order");
        // The player still says what was on before.
        assert_eq!(order.observe(&mut plays("c", "x y")), Step::Fine);
        let album = PlayerSnapshot { context: None, ..plays("x", "y") };
        let mut edited = going_on("c a b d e f g h", &album, Some(&order));
        assert_eq!(edited.observe(&mut album.clone()), Step::Fine);
        assert!(!edited.is_over());
        assert_eq!(ahead(&mut edited, plays("a", "")), "b d e f g h");
        assert!(!order.is_over());
        assert_eq!(order.observe(&mut plays("a", "x y")), Step::Due);
        assert_eq!(names(&order.hand_over(&plays("a", "")).ahead), "b d e f g");

        // Spotify can play another edition of it.
        let started = |now, next| PlayerSnapshot { session: "2".to_string(), ..plays(now, next) };
        let mut order = of(&request(Some("a"), "c a b d e f g")).expect("an order");
        assert_eq!(order.observe(&mut plays("a-live", "x y")), Step::Fine, "from before");
        assert_eq!(ahead(&mut order, started("a-live", "x y")), "b d e f g");
        assert_eq!(ahead(&mut order, started("b+", "d+ e+")), "d e f g");
        assert_eq!(order.observe(&mut started("a-live", "b+ d+ e+ f+")), Step::Fine, "going back");
    }

    #[test]
    fn a_player_that_lost_its_place_gets_the_song_that_should_have_come() {
        let mut order = order("a d b e c f g h i j k l m n o p q");
        order.observe(&mut plays("d", "b+ e+ c+ f+"));
        // By itself it goes back to where it came from, or on to what was handed over.
        for near in ["a", "d", "b+"] {
            assert_ne!(order.observe(&mut plays(near, "x")), Step::Lost, "{near}");
        }
        let lost = || plays("p", "q a b");
        let mut snap = lost();
        assert_eq!(order.observe(&mut snap), Step::Lost);
        assert!(shown(&snap).starts_with("e c f g"));
        assert_eq!(order.observe(&mut PlayerSnapshot { is_paused: true, ..lost() }), Step::Lost);
        // Neither when somebody started that song, nor when it has been on for a while.
        let another = |name| PlayerSnapshot { session: "2".to_string(), ..plays(name, "") };
        let mut started = going_on("a d b e c f", &plays("d", ""), None);
        assert_eq!(ahead(&mut started, another("c")), "f");
        let mut late = going_on("a d b e c f", &plays("d", ""), None);
        let long_on = PlayerSnapshot { position_ms: 60_000, ..plays("c", "") };
        assert_eq!(ahead(&mut late, long_on), "f");

        let mut skipped = going_on("a d b e c f", &plays("d", ""), None);
        assert_eq!(skipped.observe(&mut plays("other~", "")), Step::Lost, "past what it was given");

        let request = order.find_back(&lost()).expect("a request");
        assert_eq!((request.context_uri, request.skip_to_uri), (Some(LIST.into()), Some(uri("e"))));
        assert_eq!(order.observe(&mut lost()), Step::Fine, "it is on its way");
        assert_eq!(ahead(&mut order, another("e")), "c f g h i j");

        // If it does not come, the order goes on from what is there.
        order.find_back(&lost());
        order.starts = order.starts.take().map(|(song, at)| (song, at - STARTS_IN));
        order.session = String::new();
        assert_eq!(ahead(&mut order, lost()), "q");
    }

    #[test]
    fn adjacent_playlist_rows_advance_even_when_the_player_needs_no_help() {
        for (first, second) in [("row1", "row2"), ("", "")] {
            let mut order = order("a a c e f b d");
            let mut start = plays("a", "a c e f d b");
            start.track_instance = first.into();
            assert_eq!(order.observe(&mut start), Step::Fine);
            let mut next = plays("a", "c e f d b");
            next.track_instance = second.into();
            assert_eq!(ahead(&mut order, next.clone()), "c e f b d");
            assert_eq!(ahead(&mut order, next), "c e f b d");
        }
    }

    #[test]
    fn picking_the_second_copy_continues_after_that_copy() {
        let mut order = order("x a a c b");
        let mut now = plays("x", "extra! a+ a+ c+ b+");
        order.observe(&mut now);
        assert_eq!(now.queue_next[0].order_index, None);
        assert_eq!(now.queue_next[1].order_index, Some(1));
        let picked = &now.queue_next[2];
        assert_eq!(picked.order_index, Some(2));
        let mut request = PlayRequest {
            context_uri: Some(LIST.to_string()),
            skip_to_uri: Some(picked.uri.clone()),
            skip_to_index: picked.order_index.map(|index| index as u32),
            order: order.songs.clone(),
            ..Default::default()
        };
        let mut selected = PlayOrder::of(&request, &now).unwrap();
        assert_eq!(ahead(&mut selected, plays("a", "")), "c b");
        // A stale index must never select a different track.
        request.skip_to_index = Some(3);
        let mut selected = PlayOrder::of(&request, &now).unwrap();
        assert_eq!(ahead(&mut selected, plays("a", "")), "a c b");
    }

    #[test]
    fn adjacent_copies_advance_once_per_queue_entry() {
        for (first, second) in [("row1", "q1"), ("", "")] {
            let mut order = order("a a c b");
            let mut start = plays("a", "a+ c+ b+");
            start.track_instance = first.into();
            assert_eq!(ahead(&mut order, start.clone()), "a c b");
            assert_eq!(ahead(&mut order, start), "a c b");
            let mut next = plays("a+", "c+ b+");
            next.track_instance = second.into();
            assert_eq!(ahead(&mut order, next.clone()), "c b");
            assert_eq!(ahead(&mut order, next), "c b");
        }
        let mut order = order("x a a a c");
        for (uid, expected) in [("q1", "a a c"), ("q2", "a c"), ("q2", "a c"), ("q3", "c")] {
            let now = PlayerSnapshot { track_instance: uid.into(), ..plays("a+", "") };
            assert_eq!(ahead(&mut order, now), expected);
        }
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
        assert_eq!(order.listed(&uri("c-live")), uri("c"));
        // It is known from now on. Or somebody went back to one that was not on yet.
        order.observe(&mut plays("d+", "e+ f+"));
        assert_eq!(ahead(&mut order, plays("c-live+", "e+ f+")), "d e f");
        assert_eq!(ahead(&mut order, plays("a-live+", "d+ e+ f+")), "c d e f");
    }
}
