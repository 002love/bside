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
    song: Option<Song>,
    is_playing: bool,
    position_ms: i64,
    at_ms: i64,
    /// Plays after the song, if anything does.
    pub upcoming: VecDeque<String>,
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
            song: None,
            is_playing: false,
            position_ms: 0,
            at_ms: 0,
            upcoming: VecDeque::new(),
            arriving: Vec::new(),
            pushes: VecDeque::new(),
            dice: Dice::new(seed),
            commands: Vec::new(),
        }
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
        let due = now + self.dice.between(delay);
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
        match self.upcoming.pop_front() {
            Some(uri) => self.carry_out(
                Command::Play {
                    uri,
                    position_ms: 0,
                },
                now,
            ),
            None => {
                self.is_playing = false;
                self.position_ms = 0;
                self.at_ms = now;
                self.tell(now);
            }
        }
    }

    /// Plays `uri` after this song.
    pub fn add_to_queue(&mut self, uri: String, now: i64) {
        self.upcoming.push_front(uri);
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
            && self.position(now) >= song.duration_ms
        {
            self.skip(self.at_ms + song.duration_ms - self.position_ms);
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
                let release = match self.releases.get(&uri) {
                    Some(Some(release)) => release.clone(),
                    Some(None) => return,
                    None => uri,
                };
                let Some(song) = self.songs.get(&release) else {
                    return;
                };
                self.song = Some(song.clone());
                self.position_ms = position_ms.min(song.duration_ms);
                self.is_playing = true;
            }
            Command::Resume => self.is_playing = self.song.is_some(),
            Command::Pause => self.is_playing = false,
            Command::Seek { position_ms } => self.position_ms = position_ms,
        }
        self.tell(now);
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
            song: self.song.clone(),
            is_playing: self.is_playing,
            is_buffering: false,
            position_ms: self.position(now),
            at_ms: now + self.delays.clock_error,
        }
    }
}
