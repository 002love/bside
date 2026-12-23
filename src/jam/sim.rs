//! A Spotify that is as slow and as vague as the real one, for tests.

use std::collections::{HashMap, VecDeque};

use super::follow::{Command, Own, Song};

/// Repeatable randomness.
pub struct Dice(u64);

impl Dice {
    pub fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1)
    }

    pub fn between(&mut self, (from, to): (i64, i64)) -> i64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        from + (self.0 % (to - from + 1) as u64) as i64
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Delays {
    /// Until a song starts after it was asked for.
    pub play: (i64, i64),
    /// Until any other command does what it should.
    pub other: (i64, i64),
    /// Until we are told.
    pub push: (i64, i64),
    /// How wrong the times in what we are told are. It stays the same.
    pub clock_error: i64,
}

impl Delays {
    /// Taken generously from what Spotify Connect usually takes at home.
    pub const USUAL: Self = Self {
        play: (450, 900),
        other: (150, 450),
        push: (80, 350),
        clock_error: 0,
    };
}

pub struct SimSpotify {
    pub delays: Delays,
    songs: HashMap<String, Song>,
    /// What is really played instead of a song, or `None` if it does not exist here.
    pub releases: HashMap<String, Option<String>>,
    pub is_open: bool,
    pub device: Option<String>,
    song: Option<Song>,
    is_playing: bool,
    position_ms: i64,
    at_ms: i64,
    /// Whether nobody picked the song: Spotify got there by itself or with its Next button.
    came_by_itself: bool,
    /// Plays after the song, if anything does.
    pub upcoming: VecDeque<String>,
    /// How many of those somebody put into the queue. They come first.
    pub queued: usize,
    /// How long before the end of a song the next one starts.
    pub crossfade_ms: i64,
    arriving: Vec<(i64, Command)>,
    pushes: VecDeque<(i64, Own)>,
    dice: Dice,
    pub commands: Vec<Command>,
}

impl SimSpotify {
    pub fn new(songs: &[Song], delays: Delays, seed: u64) -> Self {
        Self {
            delays,
            songs: songs.iter().map(|s| (s.uri.clone(), s.clone())).collect(),
            releases: HashMap::new(),
            is_open: true,
            device: Some("laptop".to_string()),
            song: None,
            is_playing: false,
            position_ms: 0,
            at_ms: 0,
            came_by_itself: false,
            upcoming: VecDeque::new(),
            queued: 0,
            crossfade_ms: 0,
            arriving: Vec::new(),
            pushes: VecDeque::new(),
            dice: Dice::new(seed),
            commands: Vec::new(),
        }
    }

    pub fn add_song(&mut self, song: Song) {
        self.songs.insert(song.uri.clone(), song);
    }

    /// What can really be heard right now: the song and where it is.
    pub fn hears(&self, now: i64) -> Option<(&str, i64)> {
        let song = self.song.as_ref().filter(|_| self.is_playing)?;
        Some((&song.uri, self.position(now)))
    }

    pub fn position(&self, now: i64) -> i64 {
        match self.is_playing {
            true => self.position_ms + now - self.at_ms,
            false => self.position_ms,
        }
    }

    pub fn song(&self) -> Option<&Song> {
        self.song.as_ref()
    }

    pub fn is_playing(&self) -> bool {
        self.is_playing
    }

    /// Asks for something. It happens later.
    pub fn send(&mut self, command: Command, now: i64) {
        let delay = match command {
            Command::Play { .. } => self.delays.play,
            _ => self.delays.other,
        };
        // They all take the same way, so none overtakes another.
        let last = self.arriving.last().map_or(0, |(due, _)| *due);
        let due = last.max(now + self.dice.between(delay));
        self.commands.push(command.clone());
        self.arriving.push((due, command));
    }

    /// Somebody uses the Spotify app itself.
    pub fn by_hand(&mut self, command: Command, now: i64) {
        self.carry_out(command, now);
    }

    /// The network was gone for a moment, so the song waited.
    pub fn stutter(&mut self, ms: i64, now: i64) {
        self.position_ms = self.position(now) - ms;
        self.at_ms = now;
        self.tell(now);
    }

    pub fn skip(&mut self, now: i64) {
        self.queued = self.queued.saturating_sub(1);
        match self.upcoming.pop_front() {
            Some(uri) => {
                self.start(uri, 0, true, now);
                self.tell(now);
            }
            None => {
                self.is_playing = false;
                self.position_ms = 0;
                self.at_ms = now;
                self.tell(now);
            }
        }
    }

    /// Plays `uri` after what is in the queue already, but before the rest of the playlist.
    pub fn add_to_queue(&mut self, uri: String, now: i64) {
        self.upcoming.insert(self.queued, uri);
        self.queued += 1;
        self.tell(now);
    }

    /// Takes `uri` out of the queue again.
    pub fn take_from_queue(&mut self, uri: &str, now: i64) {
        self.upcoming.retain(|queued| queued != uri);
        self.queued -= 1;
        self.tell(now);
    }

    /// Lets the time pass until `now` and returns what we are told until then.
    pub fn step(&mut self, now: i64) -> Vec<Own> {
        self.arriving.sort_by_key(|(due, _)| *due);
        while self.arriving.first().is_some_and(|(due, _)| *due <= now) {
            let (due, command) = self.arriving.remove(0);
            self.carry_out(command, due);
        }
        if let Some(song) = &self.song
            && self.is_playing
            && self.position(now) >= song.duration_ms - self.crossfade_ms
        {
            let end_ms = self.at_ms + song.duration_ms - self.crossfade_ms - self.position_ms;
            self.skip(end_ms.max(self.at_ms));
        }
        let mut told = Vec::new();
        while self.pushes.front().is_some_and(|(due, _)| *due <= now) {
            told.extend(self.pushes.pop_front().map(|(_, own)| own));
        }
        told
    }

    fn carry_out(&mut self, command: Command, now: i64) {
        if !self.is_open {
            return;
        }
        self.position_ms = self.position(now);
        self.at_ms = now;
        match command {
            Command::Play { uri, position_ms } => {
                if !self.start(uri, position_ms, false, now) {
                    return;
                }
            }
            Command::Resume => self.is_playing = self.song.is_some(),
            Command::Pause => self.is_playing = false,
            Command::Seek { position_ms } => self.position_ms = position_ms,
        }
        self.tell(now);
    }

    /// Returns whether there is such a song here.
    fn start(&mut self, uri: String, position_ms: i64, by_itself: bool, now: i64) -> bool {
        let release = match self.releases.get(&uri) {
            Some(Some(release)) => release.clone(),
            Some(None) => return false,
            None => uri,
        };
        let Some(song) = self.songs.get(&release) else {
            return false;
        };
        self.position_ms = position_ms.min(song.duration_ms);
        self.at_ms = now;
        self.song = Some(song.clone());
        self.came_by_itself = by_itself;
        self.is_playing = true;
        true
    }

    fn tell(&mut self, now: i64) {
        let own = self.own(now);
        let last = self.pushes.back().map_or(0, |(due, _)| *due);
        let due = now + self.dice.between(self.delays.push);
        self.pushes.push_back((due.max(last), own));
    }

    /// What Spotify says when asked.
    pub fn own(&self, now: i64) -> Own {
        Own {
            has_device: self.is_open,
            device: self.device.clone(),
            song: self.song.clone(),
            is_playing: self.is_playing,
            is_buffering: false,
            came_by_itself: self.came_by_itself,
            next: self.upcoming.front().cloned(),
            position_ms: self.position(now),
            at_ms: now + self.delays.clock_error,
        }
    }
}
