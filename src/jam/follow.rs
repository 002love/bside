//! Keeps one Spotify at the same place of the same song as the room.
//!
//! Spotify carries out a command after an unknown while, and tells what it did after another one.
//! So the [`Follower`] aims ahead: it starts a song where the room will be once the command has
//! arrived, looks where that really ended up, and learns from the difference.
//!
//! It never touches a clock, a network or a player. Its owner tells it what the room and the own
//! Spotify do, and carries out what [`Follower::next`] asks for. All times are ours.

use serde::{Deserialize, Serialize};

/// Nobody hears less than this between two rooms, and a seek is audible.
const TOLERANCE_MS: i64 = 250;
/// Once the quick fixes are used up, only this much is worth another one.
const CLEARLY_OFF_MS: i64 = 1_000;
const QUICK_FIXES: u8 = 3;
const SLOW_FIX_EVERY_MS: i64 = 20_000;
/// Spotify corrects what it says about a new position shortly after the first message.
const SETTLE_MS: i64 = 1_200;
/// How long a command may take before we take it for lost.
const CONFIRM_MS: i64 = 6_000;
const CONFIRM_SEEK_MS: i64 = 3_000;
/// A song that stops this close to its end has ended. Nobody stopped it.
const NEAR_END_MS: i64 = 3_000;
/// How long a song we started before the room did may play without the room confirming it.
const GUESS_HOLDS_MS: i64 = 8_000;
const MAX_LEAD_MS: i64 = 3_000;
const LOOK_AGAIN_MS: i64 = 1_000;
const RETRY_NO_DEVICE_MS: i64 = 10_000;
const MAX_BACKOFF_MS: i64 = 30_000;
const MAX_TRIES: u8 = 2;
/// Somebody moved the song if it jumps this far. Corrections, stutters and clocks do less.
const BY_HAND_MS: i64 = 4_000;
/// Spotify can fade into the next song up to 12 seconds before the end of this one.
const MAX_CROSSFADE_MS: i64 = 13_000;
/// How long the room has to do what somebody asked for in their own Spotify.
const WISH_HOLDS_MS: i64 = 6_000;
/// A command that Spotify did not answer may still arrive this much later.
const MAY_ARRIVE_MS: i64 = 15_000;
/// We look at least every second. After a longer break than this, the computer slept.
const SLEPT_MS: i64 = 5_000;
/// How long our Spotify needs to find its place after that.
const WAKING_UP_MS: i64 = 15_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Song {
    pub uri: String,
    pub name: String,
    /// 0 if unknown.
    pub duration_ms: i64,
}

/// What the room hears.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub song: Option<Song>,
    /// Not for ads, files on the host's disk or podcasts at another speed.
    pub can_follow: bool,
    pub is_playing: bool,
    pub position_ms: i64,
    /// When the song was at `position_ms`.
    pub at_ms: i64,
    /// What comes after the song, if that is certain.
    pub next: Option<Song>,
    /// Whether we may change what the room hears.
    pub may_control: bool,
}

/// What our own Spotify does, as it said last.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Own {
    /// Whether there is anything to play on.
    pub has_device: bool,
    /// The one that plays.
    pub device: Option<String>,
    pub song: Option<Song>,
    pub is_playing: bool,
    pub is_buffering: bool,
    /// Whether nobody picked the song: Spotify got there by itself or with its Next button.
    pub came_by_itself: bool,
    /// What it plans to play after the song.
    pub next: Option<String>,
    pub position_ms: i64,
    pub at_ms: i64,
}

impl Own {
    /// When the song would have started if it had played without a break.
    fn origin_ms(&self) -> i64 {
        self.at_ms - self.position_ms
    }

    fn has_ended(&self, now: i64) -> bool {
        self.is_within(NEAR_END_MS, now)
    }

    /// Whether the song plays and has no more than this left.
    fn is_within(&self, of_the_end_ms: i64, now: i64) -> bool {
        self.is_playing
            && self.song.as_ref().is_some_and(|song| {
                song.duration_ms > 0 && now - self.origin_ms() >= song.duration_ms - of_the_end_ms
            })
    }

    fn position_ms(&self, now: i64) -> i64 {
        match self.is_playing {
            true => now - self.origin_ms(),
            false => self.position_ms,
        }
    }

    /// Whether Spotify went on from `before` with its Next button or by itself, instead of
    /// playing something that somebody picked.
    fn went_on_from(&self, before: &Own, now: i64) -> bool {
        if self.device != before.device {
            return false;
        }
        let uri = |own: &Own| own.song.as_ref().map(|song| song.uri.clone());
        if uri(self) != uri(before) {
            return self.came_by_itself || uri(self) == before.next;
        }
        // Without anything to go on with, it stops at the start.
        before.is_playing
            && !self.is_playing
            && self.position_ms < LOOK_AGAIN_MS
            && before.position_ms(now) > BY_HAND_MS
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Play { uri: String, position_ms: i64 },
    Resume,
    Pause,
    Seek { position_ms: i64 },
}

/// Why a command did not work.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failed {
    NoDevice,
    /// Spotify does not have this song here.
    NoSuchSong,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Next {
    /// Carry this out now and report with [`Follower::done`].
    Do(Command),
    /// Nothing to do before this time, unless something changes.
    At(i64),
}

/// How well we follow the room.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Sync {
    /// The room does not play anything.
    #[default]
    Waiting,
    CatchingUp,
    InSync,
    /// The room is paused, and so are we.
    Paused,
    /// We paused or played something else in our own Spotify.
    SteppedOut,
    /// Spotify is not open anywhere.
    NoDevice,
    /// Spotify does not have this song here.
    Unavailable,
    /// Only the host can hear this.
    CannotFollow,
    /// Spotify does not do what we ask for.
    Failed,
    /// From a newer bside.
    #[serde(other)]
    Unknown,
}

/// What somebody did in their own Spotify that is meant for the whole room.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Wish {
    Resume,
    Next,
    Seek(i64),
    Play(Song),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Left {
    Paused,
    /// Pressed play while the room was paused.
    Played,
    OtherSong,
}

/// What we make of it when our Spotify does something without us.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Deed {
    Left(Left),
    Wish(Wish),
    /// It is done with the room's song before the room is.
    Early,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Wished {
    wish: Wish,
    at_ms: i64,
    is_told: bool,
}

/// What we want our Spotify to do right now.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Goal {
    Nothing,
    /// The room hears something we cannot play.
    Silence,
    Still {
        song: Song,
        position_ms: i64,
    },
    Playing {
        song: Song,
        origin_ms: i64,
    },
    /// The song is over, and what comes next is not known yet.
    Between {
        since_ms: i64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Sent {
    command: Command,
    at_ms: i64,
    /// Where the song was meant to be when the command arrived.
    position_ms: i64,
    /// When the room was where the command was derived from.
    room_at_ms: i64,
    before: Own,
    /// When our Spotify did it, and what it said then.
    confirmed: Option<(i64, Own)>,
}

/// How long commands take until they can be heard.
#[derive(Debug, Clone, Copy)]
struct Lead {
    ms: i64,
    is_measured: bool,
}

impl Lead {
    const fn guess(ms: i64) -> Self {
        Self {
            ms,
            is_measured: false,
        }
    }

    fn learn(&mut self, ms: i64) {
        let ms = ms.clamp(0, MAX_LEAD_MS);
        self.ms = match self.is_measured {
            true => (self.ms + ms) / 2,
            false => ms,
        };
        self.is_measured = true;
    }
}

pub struct Follower {
    target: Option<Target>,
    own: Own,
    sent: Option<Sent>,
    play: Lead,
    seek: Lead,
    resume: Lead,
    /// How long it takes until we hear that the room plays again.
    news: Lead,
    /// The room's song, and what Spotify plays for it here. Countries have different releases.
    alias: Option<(String, String)>,
    left: Option<Left>,
    /// What we wait for the room to do.
    wished: Option<Wished>,
    /// When somebody last pressed Next in our Spotify, for everyone.
    skipped_at_ms: Option<i64>,
    /// Commands of ours that our Spotify did not follow yet. Whatever they do late, nobody did
    /// by hand.
    unanswered: Vec<(Command, i64)>,
    /// The room's song, if our Spotify is done with it already.
    early: Option<String>,
    looked_at_ms: Option<i64>,
    awake_since_ms: Option<i64>,
    /// The song and whether it plays, once our Spotify did the same as the room.
    held: Option<(String, bool)>,
    /// Whether what our Spotify plays was started for the room.
    is_ours: bool,
    fixes: u8,
    fixed_at_ms: i64,
    /// Where the song was moved to while it was paused.
    aligned: Option<(String, i64)>,
    unavailable: Option<String>,
    tries: u8,
    failures: u8,
    no_device: bool,
    blocked_until_ms: i64,
    in_sync_at_ms: Option<i64>,
}

impl Default for Follower {
    fn default() -> Self {
        Self {
            target: None,
            own: Own::default(),
            sent: None,
            play: Lead::guess(600),
            seek: Lead::guess(350),
            resume: Lead::guess(300),
            news: Lead::guess(300),
            alias: None,
            left: None,
            wished: None,
            skipped_at_ms: None,
            unanswered: Vec::new(),
            early: None,
            looked_at_ms: None,
            awake_since_ms: None,
            held: None,
            is_ours: false,
            fixes: 0,
            fixed_at_ms: 0,
            aligned: None,
            unavailable: None,
            tries: 0,
            failures: 0,
            no_device: false,
            blocked_until_ms: 0,
            in_sync_at_ms: None,
        }
    }
}

impl Follower {
    /// What the room hears from now on.
    pub fn set_target(&mut self, target: Option<Target>, now: i64) {
        let was = std::mem::replace(&mut self.target, target);
        let song = |target: &Option<Target>| {
            let song = target.as_ref().and_then(|t| t.song.as_ref());
            song.map(|song| song.uri.clone())
        };
        let line = |target: &Option<Target>| {
            let target = target.as_ref()?;
            Some((target.is_playing, target.at_ms - target.position_ms))
        };
        let place = |target: &Option<Target>| target.as_ref().map(|target| target.position_ms);
        let mut has_answered = false;
        if song(&was) != song(&self.target) {
            self.unavailable = None;
            self.early = None;
            self.tries = 0;
            self.fixes = 0;
            has_answered = true;
        } else if let (Some((was_playing, was_line)), Some((is_playing, is_line))) =
            (line(&was), line(&self.target))
        {
            let moved_ms = match is_playing {
                true => (was_line - is_line).abs(),
                false => (place(&was).unwrap_or(0) - place(&self.target).unwrap_or(0)).abs(),
            };
            has_answered = was_playing != is_playing || moved_ms > CLEARLY_OFF_MS;
            if was_playing != is_playing || (is_playing && moved_ms > TOLERANCE_MS) {
                // Somebody moved the song, so we have to as well.
                self.fixes = 0;
            }
            if has_answered {
                self.early = None;
            }
        }
        if has_answered && self.wished.as_ref().is_some_and(|wished| wished.is_told) {
            // From here on we follow the room again.
            self.wished = None;
            self.held = None;
            self.notice_release(now);
        }
        self.come_back(None, now);
    }

    /// What our Spotify says about itself.
    pub fn observe(&mut self, own: Own, now: i64) {
        self.notice_sleep(now);
        if own.has_device && !self.own.has_device {
            self.no_device = false;
            self.blocked_until_ms = 0;
        }
        let before = std::mem::replace(&mut self.own, own);
        if self.held.is_some() {
            self.notice_release(now);
        }
        if self.left.is_some() {
            self.come_back(Some(&before), now);
        } else if self.sent.is_some() {
            match self.has_skipped_again(&before, now) {
                true => self.act_on(Some(Deed::Wish(Wish::Next)), now),
                false => self.confirm(now),
            }
        } else if self.wished.is_some() {
            self.wish_again(&before, now);
        } else {
            let deed = self.what_was_done(&before, now);
            self.act_on(deed, now);
        }
    }

    fn act_on(&mut self, deed: Option<Deed>, now: i64) {
        match deed {
            None => {}
            Some(Deed::Left(left)) => {
                self.left = Some(left);
                self.is_ours = false;
            }
            Some(Deed::Early) => {
                self.early = self.held.as_ref().map(|(uri, _)| uri.clone());
            }
            Some(Deed::Wish(wish)) => {
                self.sent = None;
                if wish == Wish::Next {
                    self.skipped_at_ms = Some(now);
                }
                self.wished = Some(Wished {
                    wish,
                    at_ms: now,
                    is_told: false,
                });
            }
        }
    }

    /// While the computer slept, our Spotify and the room went different ways. Nobody did that.
    fn notice_sleep(&mut self, now: i64) {
        let looked_at_ms = self.looked_at_ms.replace(now);
        if looked_at_ms.is_some_and(|at| now - at > SLEPT_MS) {
            self.awake_since_ms = Some(now);
        }
    }

    /// Follows the room again after stepping out, or after giving up.
    pub fn rejoin(&mut self) {
        self.left = None;
        self.wished = None;
        self.early = None;
        self.held = None;
        self.sent = None;
        self.unavailable = None;
        self.no_device = false;
        self.aligned = None;
        self.fixes = 0;
        self.tries = 0;
        self.failures = 0;
        self.blocked_until_ms = 0;
    }

    /// What to ask the room for now. Each wish comes only once.
    pub fn take_wish(&mut self) -> Option<Wish> {
        let wished = self.wished.as_mut().filter(|wished| !wished.is_told)?;
        wished.is_told = true;
        Some(wished.wish.clone())
    }

    /// The room did not do what [`Self::take_wish`] said.
    pub fn refused(&mut self) {
        self.left = match self.wished.take().map(|wished| wished.wish) {
            Some(Wish::Next | Wish::Play(_)) => Some(Left::OtherSong),
            Some(Wish::Resume) => Some(Left::Played),
            // The place in the song is that of the room.
            Some(Wish::Seek(_)) | None => return,
        };
        self.is_ours = false;
    }

    /// Whether our Spotify plays something that has nothing to do with the room.
    pub fn is_apart(&self, now: i64) -> bool {
        let has_nothing = matches!(self.goal(now), Goal::Nothing | Goal::Silence);
        self.left.is_some() || (has_nothing && self.own.is_playing && !self.is_ours)
    }

    /// Whether we stopped our Spotify ourselves, so that play means coming back.
    pub fn is_on_a_break(&self) -> bool {
        self.left == Some(Left::Paused) && !self.own.is_playing
    }

    /// How the command from [`Self::next`] went.
    pub fn done(&mut self, result: Result<(), Failed>, now: i64) {
        let Err(failed) = result else {
            self.failures = 0;
            self.no_device = false;
            return;
        };
        let sent = self.sent.take();
        if failed != Failed::Other {
            self.unanswered.pop();
        }
        match failed {
            Failed::NoDevice => {
                self.no_device = true;
                self.blocked_until_ms = now + RETRY_NO_DEVICE_MS;
            }
            Failed::NoSuchSong if matches!(&sent, Some(s) if matches!(s.command, Command::Play { .. })) => {
                if let Some(Command::Play { uri, .. }) = sent.map(|sent| sent.command) {
                    self.unavailable = Some(uri);
                }
            }
            Failed::NoSuchSong | Failed::Other => {
                self.failures = self.failures.saturating_add(1);
                let backoff = 1_000 << self.failures.min(5);
                self.blocked_until_ms = now + MAX_BACKOFF_MS.min(backoff);
            }
        }
    }

    /// What to do now.
    pub fn next(&mut self, now: i64) -> Next {
        self.notice_sleep(now);
        let later = Next::At(now + LOOK_AGAIN_MS);
        if self.left.is_some() {
            return later;
        }
        if now < self.blocked_until_ms {
            return Next::At(self.blocked_until_ms);
        }
        if !self.own.has_device && !self.no_device {
            // Spotify may be open without having said so, but nothing is there to be stopped.
            if !matches!(self.goal(now), Goal::Playing { .. }) {
                return later;
            }
        }
        if let Some(until) = self.wait_for_answer(now) {
            return Next::At(until);
        }
        if let Some(wished) = &self.wished {
            let until = wished.at_ms + WISH_HOLDS_MS;
            if now < until {
                return Next::At(until.min(now + LOOK_AGAIN_MS));
            }
            self.refused();
        }
        if self.left.is_some() {
            return later;
        }
        match self.goal(now) {
            Goal::Nothing => later,
            // Whoever joins a room without music keeps their own.
            Goal::Silence if !self.is_ours => {
                if !self.own.is_playing {
                    self.held = Some((String::new(), false));
                }
                later
            }
            Goal::Silence => self.be_still(String::new(), now).unwrap_or(later),
            Goal::Still { song, position_ms } => {
                if let Some(pause) = self.be_still(song.uri.clone(), now) {
                    return pause;
                }
                let ahead_ms = position_ms + self.resume.ms + self.news.ms;
                let place = (song.uri.clone(), position_ms);
                let is_off = (self.own.position_ms - ahead_ms).abs() > TOLERANCE_MS / 2;
                if self.plays_same(&song) && is_off && self.aligned.as_ref() != Some(&place) {
                    // The room will already be there when we hear that it goes on.
                    self.aligned = Some(place);
                    return self.send(
                        Command::Seek {
                            position_ms: ahead_ms,
                        },
                        ahead_ms,
                        now,
                    );
                }
                later
            }
            Goal::Playing { song, origin_ms } => self.keep_up(&song, origin_ms, now),
            Goal::Between { since_ms } => {
                // Spotify went on with something of its own.
                if now - since_ms > GUESS_HOLDS_MS && self.own.is_playing {
                    return self.send(Command::Pause, 0, now);
                }
                later
            }
        }
    }

    /// How well it goes, and how far we are ahead of the room.
    pub fn status(&mut self, now: i64) -> (Sync, Option<i64>) {
        if self.left.is_some() {
            return (Sync::SteppedOut, None);
        }
        let goal = self.goal(now);
        if goal != Goal::Nothing && (self.no_device || !self.own.has_device) {
            return (Sync::NoDevice, None);
        }
        if self.failures >= 2 {
            return (Sync::Failed, None);
        }
        match goal {
            Goal::Nothing => (Sync::Waiting, None),
            Goal::Silence => match self.target.as_ref().and_then(|t| t.song.as_ref()) {
                Some(_) => (Sync::CannotFollow, None),
                None => (Sync::Waiting, None),
            },
            Goal::Still { .. } => (Sync::Paused, None),
            Goal::Between { since_ms } if now - since_ms < NEAR_END_MS => (Sync::InSync, None),
            Goal::Between { .. } => (Sync::Waiting, None),
            Goal::Playing { song, origin_ms } => {
                if self.unavailable.as_ref() == Some(&song.uri) {
                    return (Sync::Unavailable, None);
                }
                let is_there = self.plays_same(&song) && self.own.is_playing;
                let drift_ms = origin_ms - self.own.origin_ms();
                let is_right = is_there && drift_ms.abs() <= 2 * TOLERANCE_MS;
                if is_right {
                    self.in_sync_at_ms = Some(now);
                }
                // The step from one song to the next is no reason to alarm anybody.
                let was_right = self.in_sync_at_ms.is_some_and(|at| now - at < NEAR_END_MS);
                let sync = match is_right || was_right {
                    true => Sync::InSync,
                    false => Sync::CatchingUp,
                };
                let is_settled = is_there && self.sent.is_none();
                (sync, is_settled.then_some(drift_ms))
            }
        }
    }

    fn goal(&self, now: i64) -> Goal {
        let Some(target) = &self.target else {
            return Goal::Nothing;
        };
        let Some(song) = target.song.as_ref().filter(|_| target.can_follow) else {
            return Goal::Silence;
        };
        if !target.is_playing {
            return Goal::Still {
                song: song.clone(),
                position_ms: target.position_ms,
            };
        }
        let origin_ms = target.at_ms - target.position_ms;
        if song.duration_ms > 0 {
            let end_ms = origin_ms + song.duration_ms;
            if let Some(next) = &target.next
                && now >= end_ms - self.play.ms
                && now < end_ms + GUESS_HOLDS_MS
            {
                return Goal::Playing {
                    song: next.clone(),
                    origin_ms: end_ms,
                };
            }
            if now >= end_ms {
                return Goal::Between { since_ms: end_ms };
            }
        }
        Goal::Playing {
            song: song.clone(),
            origin_ms,
        }
    }

    fn plays_same(&self, song: &Song) -> bool {
        self.own.song.as_ref().is_some_and(|own| {
            own.uri == song.uri
                || self
                    .alias
                    .as_ref()
                    .is_some_and(|(room, here)| *room == song.uri && *here == own.uri)
        })
    }

    /// Pauses unless that is done, or `None`.
    fn be_still(&mut self, uri: String, now: i64) -> Option<Next> {
        if self.own.is_playing {
            return Some(self.send(Command::Pause, 0, now));
        }
        self.held = Some((uri, false));
        None
    }

    fn keep_up(&mut self, song: &Song, origin_ms: i64, now: i64) -> Next {
        let mut look_again = now + LOOK_AGAIN_MS;
        if self.unavailable.as_ref() == Some(&song.uri) {
            // The rest of the room has moved on from what we still hear.
            return match self.own.is_playing {
                true => self.send(Command::Pause, 0, now),
                false => Next::At(look_again),
            };
        }
        if self.early.as_ref() == Some(&song.uri) {
            // Playing the end once more would only make Spotify go on early once more.
            return match self.own.is_playing {
                true => self.send(Command::Pause, 0, now),
                false => Next::At(look_again.min(self.end_of(song, origin_ms, now))),
            };
        }
        let place = |lead: Lead| (now + lead.ms - origin_ms).max(0);
        let play = Command::Play {
            uri: song.uri.clone(),
            position_ms: place(self.play),
        };
        if !self.plays_same(song) {
            return self.send(play, place(self.play), now);
        }
        if !self.own.is_playing {
            let off_ms = self.own.position_ms - place(self.resume);
            return match off_ms.abs() <= TOLERANCE_MS {
                true => self.send(Command::Resume, self.own.position_ms, now),
                false => self.send(play, place(self.play), now),
            };
        }
        self.held = Some((song.uri.clone(), true));
        self.tries = 0;
        if self.own.is_buffering {
            return Next::At(look_again);
        }

        let drift_ms = origin_ms - self.own.origin_ms();
        let is_worth_it = match self.fixes < QUICK_FIXES {
            true => drift_ms.abs() > TOLERANCE_MS,
            false => drift_ms.abs() > CLEARLY_OFF_MS && now - self.fixed_at_ms >= SLOW_FIX_EVERY_MS,
        };
        let end_ms = origin_ms + song.duration_ms;
        let is_almost_over = song.duration_ms > 0 && end_ms - now < NEAR_END_MS;
        if is_worth_it && !is_almost_over {
            self.fixes = self.fixes.saturating_add(1);
            self.fixed_at_ms = now;
            let position_ms = place(self.seek);
            return self.send(Command::Seek { position_ms }, position_ms, now);
        }
        // The next song has to be started right on time.
        look_again = look_again.min(self.end_of(song, origin_ms, now));
        Next::At(look_again)
    }

    /// When to start the next song, if that is still to come.
    fn end_of(&self, song: &Song, origin_ms: i64, now: i64) -> i64 {
        let start_next = origin_ms + song.duration_ms - self.play.ms;
        match song.duration_ms > 0 && start_next > now {
            true => start_next,
            false => i64::MAX,
        }
    }

    fn send(&mut self, command: Command, position_ms: i64, now: i64) -> Next {
        if !matches!(command, Command::Seek { .. }) {
            self.held = None;
        }
        self.is_ours |= command != Command::Pause;
        self.unanswered.push((command.clone(), now));
        self.sent = Some(Sent {
            command: command.clone(),
            at_ms: now,
            position_ms,
            room_at_ms: self.target.as_ref().map_or(now, |target| target.at_ms),
            before: self.own.clone(),
            confirmed: None,
        });
        Next::Do(command)
    }

    /// Whether what our Spotify says is the result of the command we sent.
    fn confirm(&mut self, now: i64) {
        let Some(sent) = &mut self.sent else { return };
        let (own, before) = (&self.own, &sent.before);
        let uri = |own: &Own| own.song.as_ref().map(|song| song.uri.clone());
        let is_new = uri(own) != uri(before)
            || own.is_playing != before.is_playing
            || (own.origin_ms() - before.origin_ms()).abs() > 30;
        let is_done = match &sent.command {
            Command::Pause => !own.is_playing,
            Command::Resume => own.is_playing,
            // One that we sent before may still be on its way.
            Command::Seek { position_ms } => {
                is_new && (own.position_ms - position_ms).abs() < BY_HAND_MS / 2
            }
            Command::Play { uri: wanted, .. } => {
                let is_it = uri(own).as_ref() == Some(wanted);
                if !is_it
                    && is_new
                    && let Some(song) = &own.song
                    && let Some(target) = &self.target
                    && [&target.song, &target.next]
                        .into_iter()
                        .flatten()
                        .any(|wants| wants.uri == *wanted && is_same_recording(wants, song))
                {
                    self.alias = Some((wanted.clone(), song.uri.clone()));
                }
                let is_alias = self
                    .alias
                    .as_ref()
                    .is_some_and(|(room, here)| room == wanted && uri(own).as_ref() == Some(here));
                (is_it || is_alias) && own.is_playing && !own.is_buffering && is_new
            }
        };
        if is_done && is_new && sent.confirmed.is_none() {
            sent.confirmed = Some((now, own.clone()));
            let answered = (sent.command.clone(), sent.at_ms);
            self.unanswered.retain(|command| *command != answered);
            let is_start = matches!(sent.command, Command::Play { .. } | Command::Resume);
            // By now the room may hear another song than the one we asked for.
            if is_start
                && let Goal::Playing { song, .. } = self.goal(now)
                && self.plays_same(&song)
            {
                self.held = Some((song.uri, true));
            }
        }
    }

    /// Until when to leave our Spotify alone because of the last command.
    fn wait_for_answer(&mut self, now: i64) -> Option<i64> {
        let sent = self.sent.as_ref()?;
        let until = match (&sent.confirmed, &sent.command) {
            (Some((at, _)), Command::Pause) => *at,
            (Some((at, _)), _) => (at + SETTLE_MS).min(sent.at_ms + CONFIRM_MS + SETTLE_MS),
            (None, Command::Seek { .. }) => sent.at_ms + CONFIRM_SEEK_MS,
            (None, _) => sent.at_ms + CONFIRM_MS,
        };
        if now < until {
            return Some(until);
        }
        let sent = self.sent.take()?;
        if let Some((_, confirmed)) = &sent.confirmed {
            // Somebody may have used our Spotify right after it did what we asked for.
            let deed = self.what_was_done(confirmed, now);
            if deed.is_none() {
                self.learn(&sent);
            }
            self.act_on(deed, now);
            return None;
        }
        match sent.command {
            Command::Play { uri, .. } => {
                self.tries += 1;
                if self.tries >= MAX_TRIES {
                    self.unavailable = Some(uri);
                }
            }
            Command::Seek { .. } => {}
            Command::Pause | Command::Resume => {
                self.failures = self.failures.saturating_add(1);
                self.blocked_until_ms = now + (1_000 << self.failures.min(5));
                return Some(self.blocked_until_ms);
            }
        }
        None
    }

    fn learn(&mut self, sent: &Sent) {
        if !self.own.is_playing || self.own.is_buffering {
            return;
        }
        let arrived_ms = self.own.origin_ms() + sent.position_ms;
        let took_ms = arrived_ms - sent.at_ms;
        // A stutter or a seek by hand says nothing about the way there.
        if !(-500..=2 * MAX_LEAD_MS).contains(&took_ms) {
            return;
        }
        match sent.command {
            Command::Play { .. } => self.play.learn(took_ms),
            Command::Seek { .. } => self.seek.learn(took_ms),
            Command::Resume => {
                self.resume.learn(took_ms);
                let news_ms = sent.at_ms - sent.room_at_ms;
                if (0..=MAX_LEAD_MS).contains(&news_ms) {
                    self.news.learn(news_ms);
                }
            }
            Command::Pause => {}
        }
    }

    /// Our Spotify did the same as the room, and now it does not. What somebody did with it.
    fn what_was_done(&mut self, before: &Own, now: i64) -> Option<Deed> {
        let deed = self.what_happened(before, now)?;
        let is_by_hand = deed == Deed::Early || !self.is_late_command(before, now);
        is_by_hand.then_some(deed)
    }

    /// Whether our Spotify only now does what we asked for long ago.
    fn is_late_command(&mut self, before: &Own, now: i64) -> bool {
        self.unanswered
            .retain(|(_, at_ms)| now - at_ms < MAY_ARRIVE_MS);
        let own = &self.own;
        let is_same_song = own.song == before.song;
        let late = self
            .unanswered
            .iter()
            .position(|(command, _)| match command {
                Command::Play { uri, .. } => {
                    own.is_playing && own.song.as_ref().is_some_and(|song| song.uri == *uri)
                }
                Command::Resume => is_same_song && own.is_playing && !before.is_playing,
                Command::Pause => is_same_song && !own.is_playing && before.is_playing,
                Command::Seek { position_ms } => {
                    let off_ms = own.position_ms - position_ms;
                    is_same_song && off_ms.abs() < BY_HAND_MS / 2
                }
            });
        late.map(|at| self.unanswered.remove(at)).is_some()
    }

    /// Somebody plays the song that is on now, instead of what the room hears.
    fn picked(&self, before: &Own, now: i64, otherwise: Left) -> Deed {
        // Cars and speakers like to go on with something as soon as they are connected.
        let is_same_device = before.device.is_none() || self.own.device == before.device;
        let song = self.own.song.as_ref();
        // Nobody else can hear the others.
        let song = song.filter(|song| song.uri.starts_with("spotify:track:"));
        match song {
            Some(song) if self.may_control() && is_same_device && !self.is_waking_up(now) => {
                Deed::Wish(Wish::Play(song.clone()))
            }
            _ => Deed::Left(otherwise),
        }
    }

    /// Countries have different releases of the same song, and Spotify may say so late.
    fn notice_release(&mut self, now: i64) {
        let Goal::Playing { song, .. } = self.goal(now) else {
            return;
        };
        if let Some(own) = &self.own.song
            && own.uri != song.uri
            && is_same_recording(&song, own)
        {
            self.alias = Some((song.uri, own.uri.clone()));
        }
    }

    fn is_waking_up(&self, now: i64) -> bool {
        self.awake_since_ms
            .is_some_and(|since| now - since < WAKING_UP_MS)
    }

    fn what_happened(&self, before: &Own, now: i64) -> Option<Deed> {
        let (uri, was_playing) = self.held.as_ref()?;
        if !self.own.has_device || self.own.song.is_none() {
            return None;
        }
        // Without the controls, everything is only for oneself.
        let wish = |wish: Wish, otherwise: Left| match self.may_control() {
            true => Deed::Wish(wish),
            false => Deed::Left(otherwise),
        };
        let went_on = self.own.went_on_from(before, now);
        match self.goal(now) {
            Goal::Playing { song, origin_ms } if *was_playing && song.uri == *uri => {
                let plays_same = self.plays_same(&song);
                if before.has_ended(now) {
                    None
                } else if went_on && before.is_within(MAX_CROSSFADE_MS, now) {
                    Some(Deed::Early)
                } else if went_on {
                    let otherwise = match plays_same {
                        true => Left::Paused,
                        false => Left::OtherSong,
                    };
                    Some(wish(Wish::Next, otherwise))
                } else if !plays_same {
                    Some(self.picked(before, now, Left::OtherSong))
                } else if !self.own.is_playing {
                    Some(Deed::Left(Left::Paused))
                } else {
                    let off_ms = self.own.origin_ms() - origin_ms;
                    self.moved_by_hand(before, off_ms, now)
                }
            }
            Goal::Still { song, position_ms } if !was_playing && song.uri == *uri => {
                match self.own.is_playing {
                    true if self.plays_same(&song) => Some(wish(Wish::Resume, Left::Played)),
                    true if went_on => Some(wish(Wish::Next, Left::OtherSong)),
                    true => Some(self.picked(before, now, Left::Played)),
                    false => self.moved_by_hand(before, self.own.position_ms - position_ms, now),
                }
            }
            Goal::Silence if !was_playing && uri.is_empty() && self.own.is_playing => {
                // The host may hear something that nobody else can. That is no silence to fill.
                let is_quiet = self.target.as_ref().is_some_and(|t| t.song.is_none());
                Some(match is_quiet {
                    true => self.picked(before, now, Left::Played),
                    false => Deed::Left(Left::Played),
                })
            }
            _ => None,
        }
    }

    fn may_control(&self) -> bool {
        self.target
            .as_ref()
            .is_some_and(|target| target.may_control)
    }

    /// Whether somebody moved our song somewhere else, `off_ms` away from the room.
    fn moved_by_hand(&self, before: &Own, off_ms: i64, now: i64) -> Option<Deed> {
        let own = &self.own;
        // Another speaker needs a moment to find the place in the song.
        let is_same_song = own.song == before.song
            && own.device == before.device
            && own.is_playing == before.is_playing;
        if !is_same_song || !self.may_control() || self.is_waking_up(now) {
            return None;
        }
        if own.is_buffering || before.is_buffering {
            return None;
        }
        let jumped_ms = own.position_ms(now) - before.position_ms(now);
        if jumped_ms.abs() < BY_HAND_MS || off_ms.abs() < BY_HAND_MS {
            return None;
        }
        // The song goes on here until the room has heard of it.
        let ahead_ms = match own.is_playing {
            true => self.news.ms + self.seek.ms,
            false => 0,
        };
        Some(Deed::Wish(Wish::Seek(own.position_ms(now) + ahead_ms)))
    }

    /// Whether somebody pressed Next once more while the song that the first time brought is
    /// still on its way to our Spotify.
    fn has_skipped_again(&self, before: &Own, now: i64) -> bool {
        let is_on_its_way = self.sent.as_ref().is_some_and(|sent| {
            matches!(sent.command, Command::Play { .. }) && sent.confirmed.is_none()
        });
        let has_just_skipped = self
            .skipped_at_ms
            .is_some_and(|at| now - at < WISH_HOLDS_MS);
        is_on_its_way
            && has_just_skipped
            && self.may_control()
            && self.own.song != before.song
            && self.own.came_by_itself
    }

    /// Somebody goes on using our Spotify before the room did what they wanted first.
    fn wish_again(&mut self, before: &Own, now: i64) {
        let is_the_rooms = match self.goal(now) {
            Goal::Playing { song, .. } | Goal::Still { song, .. } => self.plays_same(&song),
            _ => false,
        };
        // The room's song may have been on its way still. Nobody picked that one here.
        let has_changed =
            self.own.song != before.song && (self.own.came_by_itself || !is_the_rooms);
        let deed = if has_changed && self.own.went_on_from(before, now) {
            Some(Deed::Wish(Wish::Next))
        } else if has_changed {
            Some(self.picked(before, now, Left::OtherSong))
        } else {
            self.moved_by_hand(before, i64::MAX, now)
        };
        if deed.is_some() && self.is_late_command(before, now) {
            return;
        }
        if let Some(Deed::Left(_)) = deed {
            self.wished = None;
        }
        self.act_on(deed, now);
    }

    /// Whoever plays the room's song again wants to be back.
    fn come_back(&mut self, before: Option<&Own>, now: i64) {
        let Some(left) = self.left else { return };
        let is_with_room = matches!(self.goal(now),
            Goal::Playing { song, .. } if self.own.is_playing && self.plays_same(&song));
        if is_with_room {
            self.rejoin();
            return;
        }
        let Some(before) = before.filter(|_| left == Left::Paused && self.own.is_playing) else {
            return;
        };
        // A break is over with whatever they play next.
        let deed = if self.own.song != before.song {
            match self.own.went_on_from(before, now) && self.may_control() {
                true => Deed::Wish(Wish::Next),
                false => self.picked(before, now, Left::OtherSong),
            }
        } else if before.is_playing {
            return;
        } else if self.may_control() && matches!(self.goal(now), Goal::Still { .. }) {
            Deed::Wish(Wish::Resume)
        } else {
            self.rejoin();
            return;
        };
        if matches!(deed, Deed::Wish(_)) {
            self.rejoin();
        }
        self.act_on(Some(deed), now);
    }
}

fn is_same_recording(a: &Song, b: &Song) -> bool {
    let is_as_long = a.duration_ms == 0
        || b.duration_ms == 0
        || (a.duration_ms - b.duration_ms).abs() <= NEAR_END_MS;
    is_as_long && !a.name.is_empty() && a.name.to_lowercase() == b.name.to_lowercase()
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;
    use crate::jam::sim::{Delays, Dice, SimSpotify};

    fn song(n: u8) -> Song {
        Song {
            uri: format!("spotify:track:{n}"),
            name: format!("Song {n}"),
            duration_ms: 30_000 + i64::from(n) * 1_000,
        }
    }

    /// A host, a member and the way between them.
    struct Stage {
        now: i64,
        host: SimSpotify,
        member: SimSpotify,
        follower: Follower,
        relay: (i64, i64),
        is_online: bool,
        news: VecDeque<(i64, Target)>,
        everyone_controls: bool,
        /// The room does not answer, although we may control it.
        is_refusing: bool,
        asked: VecDeque<(i64, Wish)>,
        wishes: Vec<Wish>,
        dice: Dice,
        /// How far the member really was ahead of the host, every 10 ms.
        drifts: Vec<i64>,
        /// For how long they heard different things.
        apart_ms: i64,
    }

    const STEP_MS: i64 = 10;

    impl Stage {
        fn new(delays: Delays, seed: u64) -> Self {
            let songs: Vec<Song> = (1..=20).map(song).collect();
            Self {
                now: 1_000_000,
                host: SimSpotify::new(&songs, delays, seed),
                member: SimSpotify::new(&songs, delays, seed + 1_000),
                follower: Follower::default(),
                relay: (30, 150),
                is_online: true,
                news: VecDeque::new(),
                everyone_controls: true,
                is_refusing: false,
                asked: VecDeque::new(),
                wishes: Vec::new(),
                dice: Dice::new(seed + 2_000),
                drifts: Vec::new(),
                apart_ms: 0,
            }
        }

        /// The host plays, and the member joined a while ago.
        fn playing(delays: Delays, seed: u64) -> Self {
            Self::new(delays, seed).started()
        }

        fn started(mut self) -> Self {
            self.host.by_hand(play(1), self.now);
            self.run(8_000);
            self.forget();
            self
        }

        /// Somebody who has not got the controls, or loses them just as they use them.
        fn without_controls(is_refusing: bool) -> Self {
            let mut stage = Self::new(Delays::USUAL, 13);
            stage.everyone_controls = is_refusing;
            stage.is_refusing = is_refusing;
            stage.started()
        }

        fn forget(&mut self) {
            self.drifts.clear();
            self.apart_ms = 0;
            self.member.commands.clear();
        }

        fn run(&mut self, ms: i64) {
            let until = self.now + ms;
            while self.now < until {
                self.now += STEP_MS;
                for own in self.host.step(self.now) {
                    let target = Target {
                        can_follow: true,
                        next: self.host.upcoming.front().map(|uri| {
                            let n = uri.rsplit(':').next().unwrap().parse().unwrap();
                            song(n)
                        }),
                        song: own.song,
                        is_playing: own.is_playing,
                        position_ms: own.position_ms,
                        at_ms: own.at_ms,
                        may_control: self.everyone_controls,
                    };
                    if self.is_online {
                        let due = self.now + self.dice.between(self.relay);
                        self.news.push_back((due, target));
                    }
                }
                while self.news.front().is_some_and(|(due, _)| *due <= self.now) {
                    let target = self.news.pop_front().map(|(_, target)| target);
                    self.follower.set_target(target, self.now);
                }
                for own in self.member.step(self.now) {
                    self.follower.observe(own, self.now);
                }
                if let Next::Do(command) = self.follower.next(self.now) {
                    let result = match self.member.is_open {
                        true => Ok(()),
                        false => Err(Failed::NoDevice),
                    };
                    if result.is_ok() {
                        self.member.send(command, self.now);
                    }
                    self.follower.done(result, self.now);
                }
                if let Some(wish) = self.follower.take_wish() {
                    self.wishes.push(wish.clone());
                    let due = self.now + self.dice.between(self.relay);
                    self.asked.push_back((due, wish));
                }
                while self.asked.front().is_some_and(|(due, _)| *due <= self.now) {
                    match self.asked.pop_front().map(|(_, wish)| wish) {
                        _ if self.is_refusing => self.follower.refused(),
                        Some(Wish::Next) => self.host.skip(self.now),
                        Some(Wish::Resume) => self.host.send(Command::Resume, self.now),
                        Some(Wish::Play(song)) => {
                            let (uri, position_ms) = (song.uri, 0);
                            self.host.send(Command::Play { uri, position_ms }, self.now);
                        }
                        Some(Wish::Seek(position_ms)) => {
                            self.host.send(Command::Seek { position_ms }, self.now);
                        }
                        None => {}
                    }
                }
                match (self.host.hears(self.now), self.member.hears(self.now)) {
                    (Some((a, host)), Some((b, member))) if a == b => {
                        self.drifts.push(member - host);
                    }
                    (None, None) => {}
                    _ => self.apart_ms += STEP_MS,
                }
            }
        }

        fn sync(&mut self) -> Sync {
            self.follower.status(self.now).0
        }

        /// The largest distance right now and for the next second.
        fn drift(&mut self) -> i64 {
            self.drifts.clear();
            self.run(1_000);
            let worst = self.drifts.iter().map(|drift| drift.abs()).max();
            worst.expect("they hear different things")
        }
    }

    fn play(n: u8) -> Command {
        Command::Play {
            uri: song(n).uri,
            position_ms: 0,
        }
    }

    #[test]
    fn everyone_hears_the_same_place_of_the_same_song() {
        for seed in 1..=30 {
            let mut stage = Stage::new(Delays::USUAL, seed);
            stage.host.by_hand(play(5), stage.now);
            stage.run(20_000);
            assert_eq!(stage.sync(), Sync::InSync);
            assert!(stage.drift() <= 300, "seed {seed}: {}", stage.drift());

            stage
                .host
                .by_hand(Command::Seek { position_ms: 3_000 }, stage.now);
            stage.run(8_000);
            assert!(stage.drift() <= 300, "seed {seed}: {}", stage.drift());

            stage.host.by_hand(play(9), stage.now);
            stage.run(8_000);
            assert_eq!(stage.member.song(), Some(&song(9)));
            assert!(stage.drift() <= 300, "seed {seed}: {}", stage.drift());
        }
    }

    #[test]
    fn a_pause_is_followed_and_nobody_is_late_after_it() {
        for seed in 1..=30 {
            let mut stage = Stage::playing(Delays::USUAL, seed);
            for _ in 0..3 {
                stage.host.by_hand(Command::Pause, stage.now);
                stage.run(4_000);
                assert!(!stage.member.is_playing());
                assert_eq!(stage.sync(), Sync::Paused);
                stage.host.by_hand(Command::Resume, stage.now);
                stage.run(4_000);
                assert_eq!(stage.sync(), Sync::InSync, "seed {seed}");
                assert!(stage.drift() <= 300, "seed {seed}: {}", stage.drift());
            }
        }
    }

    #[test]
    fn songs_change_together_when_the_next_one_is_known() {
        let mut apart = Vec::new();
        for seed in 1..=30 {
            let mut stage = Stage::playing(Delays::USUAL, seed);
            stage.host.upcoming = (2..=6).map(|n| song(n).uri).collect();
            // So that the room hears of what comes next.
            stage
                .host
                .by_hand(Command::Seek { position_ms: 9_000 }, stage.now);
            stage.run(5_000);
            stage.forget();
            stage.run(120_000);
            assert_eq!(stage.sync(), Sync::InSync, "seed {seed}");
            apart.push(stage.apart_ms / 3);
        }
        let mean = apart.iter().sum::<i64>() / apart.len() as i64;
        assert!(mean < 600, "apart for {mean} ms with every change");
    }

    #[test]
    fn whoever_uses_their_own_spotify_steps_out_and_can_come_back() {
        for by_hand in [Command::Pause, play(7)] {
            let mut stage = Stage::without_controls(false);
            stage.member.by_hand(by_hand.clone(), stage.now);
            stage.run(6_000);
            assert_eq!(stage.sync(), Sync::SteppedOut, "{by_hand:?}");
            assert_eq!(stage.member.commands, [], "nobody argues with them");
            stage.host.by_hand(play(2), stage.now);
            stage.run(3_000);
            assert_eq!(stage.member.commands, []);

            stage.follower.rejoin();
            stage.run(8_000);
            assert_eq!(stage.sync(), Sync::InSync);
            assert!(stage.drift() <= 300);
        }
    }

    #[test]
    fn nobody_is_overruled_right_after_a_command() {
        for wait_ms in [300, 900, 1_500, 2_500, 3_500] {
            for seed in 1..=10 {
                // The room moves the song, and at the same time we pick another one.
                let mut stage = Stage::playing(Delays::USUAL, seed);
                stage
                    .host
                    .by_hand(Command::Seek { position_ms: 2_000 }, stage.now);
                stage.run(wait_ms);
                stage.member.by_hand(play(12), stage.now);
                stage.run(8_000);
                let case = format!("{wait_ms} ms, seed {seed}");
                assert_eq!(stage.member.song(), Some(&song(12)), "{case}");
                assert_eq!(stage.host.song(), Some(&song(12)), "{case}");
                assert_eq!(stage.sync(), Sync::InSync, "{case}");
            }
        }
        for seed in 1..=10 {
            let mut stage = Stage::playing(Delays::USUAL, seed);
            stage.host.by_hand(play(4), stage.now);
            stage.run(2_200);
            stage.member.by_hand(Command::Pause, stage.now);
            stage.run(8_000);
            assert!(!stage.member.is_playing(), "{seed}");
            assert_eq!(stage.sync(), Sync::SteppedOut);
        }
    }

    #[test]
    fn play_after_a_pause_of_ones_own_brings_back() {
        let mut stage = Stage::playing(Delays::USUAL, 4);
        stage.member.by_hand(Command::Pause, stage.now);
        stage.run(3_000);
        assert_eq!(stage.sync(), Sync::SteppedOut);
        stage.host.by_hand(play(2), stage.now);
        stage.run(3_000);
        stage.member.by_hand(Command::Resume, stage.now);
        stage.run(8_000);
        assert_eq!(stage.sync(), Sync::InSync);
        assert_eq!(stage.member.song(), Some(&song(2)));
    }

    #[test]
    fn without_the_controls_play_in_a_paused_room_is_only_for_oneself() {
        let mut stage = Stage::playing(Delays::USUAL, 5);
        stage.everyone_controls = false;
        stage.host.by_hand(Command::Pause, stage.now);
        stage.run(4_000);
        stage.forget();
        stage.member.by_hand(Command::Resume, stage.now);
        stage.run(3_000);
        assert_eq!(stage.sync(), Sync::SteppedOut);
        assert_eq!(stage.member.commands, []);
        assert_eq!(stage.wishes, []);
        stage.host.by_hand(Command::Resume, stage.now);
        stage.run(8_000);
        assert_eq!(stage.sync(), Sync::InSync);
        assert!(stage.drift() <= 300);
    }

    #[test]
    fn a_stutter_is_made_up_for_but_not_over_and_over() {
        let mut stage = Stage::playing(Delays::USUAL, 6);
        stage.member.stutter(1_800, stage.now);
        stage.run(6_000);
        assert!(stage.drift() <= 300);

        let mut stage = Stage::playing(Delays::USUAL, 6);
        for _ in 0..20 {
            stage.member.stutter(700, stage.now);
            stage.run(1_000);
        }
        let seeks = stage.member.commands.len();
        assert!(seeks <= 6, "{seeks} seeks in 20 seconds");
    }

    #[test]
    fn a_song_that_is_missing_here_is_skipped_until_the_next_one() {
        let mut stage = Stage::playing(Delays::USUAL, 7);
        stage.member.releases.insert(song(2).uri, None);
        stage.host.by_hand(play(2), stage.now);
        stage.run(14_000);
        assert_eq!(stage.sync(), Sync::Unavailable);
        assert!(!stage.member.is_playing(), "the old song is over for all");
        let tries = stage.member.commands.len();
        stage.run(5_000);
        assert_eq!(stage.member.commands.len(), tries, "it gave up");
        stage.host.by_hand(play(3), stage.now);
        stage.run(8_000);
        assert_eq!(stage.sync(), Sync::InSync);
    }

    #[test]
    fn another_release_of_the_same_song_counts_as_the_song() {
        let mut stage = Stage::new(Delays::USUAL, 8);
        let release = Song {
            uri: "spotify:track:99".to_string(),
            ..song(1)
        };
        let songs = [song(1), release.clone()];
        stage.member = SimSpotify::new(&songs, Delays::USUAL, 9);
        let releases = &mut stage.member.releases;
        releases.insert(song(1).uri, Some(release.uri.clone()));
        stage.host.by_hand(play(1), stage.now);
        stage.run(12_000);
        assert_eq!(stage.sync(), Sync::InSync);
        assert_eq!(stage.member.song(), Some(&release));
        let own = stage.member.position(stage.now);
        assert!((own - stage.host.position(stage.now)).abs() <= 300);
    }

    #[test]
    fn what_only_the_host_can_hear_pauses_the_others() {
        let mut stage = Stage::playing(Delays::USUAL, 10);
        let file = Target {
            song: Some(Song {
                uri: "spotify:local:x".to_string(),
                ..song(2)
            }),
            can_follow: false,
            is_playing: true,
            position_ms: 0,
            at_ms: stage.now,
            next: None,
            may_control: true,
        };
        stage.is_online = false;
        stage.follower.set_target(Some(file), stage.now);
        stage.run(3_000);
        assert_eq!(stage.sync(), Sync::CannotFollow);
        assert!(!stage.member.is_playing());
        stage.is_online = true;
        stage.host.by_hand(play(3), stage.now);
        stage.run(8_000);
        assert_eq!(stage.sync(), Sync::InSync);
    }

    #[test]
    fn a_lost_connection_does_not_stop_the_music() {
        let mut stage = Stage::playing(Delays::USUAL, 11);
        stage.is_online = false;
        stage.run(15_000);
        assert_eq!(stage.member.commands, []);
        assert!(stage.drift() <= 300, "the song just goes on");
        // Spotify would go on with something nobody in the room hears.
        stage.member.upcoming.push_back(song(12).uri);
        stage.run(30_000);
        assert_eq!(stage.sync(), Sync::Waiting);
        assert!(!stage.member.is_playing());
    }

    #[test]
    fn it_waits_for_spotify_to_be_opened() {
        let mut stage = Stage::new(Delays::USUAL, 12);
        stage.member.is_open = false;
        stage.host.by_hand(play(5), stage.now);
        stage.run(5_000);
        assert_eq!(stage.sync(), Sync::NoDevice);
        stage.member.is_open = true;
        let own = stage.member.own(stage.now);
        stage.follower.observe(own, stage.now);
        stage.run(8_000);
        assert_eq!(stage.sync(), Sync::InSync);
        assert!(stage.drift() <= 300);
    }

    #[test]
    fn quick_changes_push_nobody_out() {
        type Act = fn(&mut SimSpotify, i64);
        let next: Act = |host, now| host.by_hand(play(2), now);
        let after_next: Act = |host, now| host.by_hand(play(3), now);
        let back: Act = |host, now| host.by_hand(play(1), now);
        let resume: Act = |host, now| host.by_hand(Command::Resume, now);
        for (what, is_paused, first, second) in [
            ("two songs", false, next, after_next),
            ("there and back", false, next, back),
            ("play and next", true, resume, after_next),
        ] {
            for gap_ms in [200, 500, 800, 1_200, 1_800] {
                for seed in 1..=20 {
                    let mut stage = Stage::playing(Delays::USUAL, seed);
                    if is_paused {
                        stage.host.by_hand(Command::Pause, stage.now);
                        stage.run(4_000);
                    }
                    first(&mut stage.host, stage.now);
                    stage.run(gap_ms);
                    second(&mut stage.host, stage.now);
                    stage.run(9_000);
                    let case = format!("{what}, {gap_ms} ms, seed {seed}");
                    assert_eq!(stage.sync(), Sync::InSync, "{case}");
                    assert_eq!(stage.member.song(), stage.host.song(), "{case}");
                    assert_eq!(stage.wishes, [], "{case}");
                }
            }
        }
    }

    #[test]
    fn next_in_ones_own_spotify_is_for_everyone() {
        for (what, has_more) in [("goes on with something else", true), ("stops", false)] {
            for seed in 1..=20 {
                let mut stage = Stage::playing(Delays::USUAL, seed);
                stage.host.upcoming = [song(2).uri, song(3).uri].into();
                if has_more {
                    stage.member.upcoming = [song(11).uri, song(12).uri].into();
                }
                stage.member.skip(stage.now);
                stage.run(8_000);
                let case = format!("Spotify {what}, seed {seed}");
                assert_eq!(stage.wishes, [Wish::Next], "{case}");
                assert_eq!(stage.host.song(), Some(&song(2)), "{case}");
                assert_eq!(stage.member.song(), Some(&song(2)), "{case}");
                assert_eq!(stage.sync(), Sync::InSync, "{case}");
                assert!(stage.drift() <= 300, "{case}: {}", stage.drift());
            }
        }
    }

    #[test]
    fn next_twice_in_ones_own_spotify_skips_two_songs() {
        for seed in 1..=20 {
            let mut stage = Stage::playing(Delays::USUAL, seed);
            stage.host.upcoming = (2..=5).map(|n| song(n).uri).collect();
            stage.member.upcoming = (11..=15).map(|n| song(n).uri).collect();
            stage.member.skip(stage.now);
            stage.run(500);
            stage.member.skip(stage.now);
            stage.run(9_000);
            assert_eq!(stage.wishes, [Wish::Next, Wish::Next], "seed {seed}");
            assert_eq!(stage.member.song(), Some(&song(3)), "seed {seed}");
            assert_eq!(stage.sync(), Sync::InSync, "seed {seed}");
        }
    }

    #[test]
    fn a_seek_in_ones_own_spotify_is_for_everyone() {
        for (from_ms, to_ms) in [(8_000, 20_000), (20_000, 2_000)] {
            for is_paused in [false, true] {
                for seed in 1..=20 {
                    let mut stage = Stage::playing(Delays::USUAL, seed);
                    let position_ms = from_ms;
                    stage.host.by_hand(Command::Seek { position_ms }, stage.now);
                    stage.run(4_000);
                    if is_paused {
                        stage.host.by_hand(Command::Pause, stage.now);
                        stage.run(4_000);
                    }
                    stage.forget();
                    let position_ms = to_ms;
                    stage
                        .member
                        .by_hand(Command::Seek { position_ms }, stage.now);
                    stage.run(5_000);
                    let case = format!("{from_ms} to {to_ms}, paused {is_paused}, seed {seed}");
                    assert_eq!(stage.wishes.len(), 1, "{case}: {:?}", stage.wishes);
                    let expected_ms = to_ms + if is_paused { 0 } else { 5_000 };
                    let host_ms = stage.host.position(stage.now);
                    assert!((host_ms - expected_ms).abs() <= 1_000, "{case}: {host_ms}");
                    if !is_paused {
                        assert!(stage.drift() <= 300, "{case}: {}", stage.drift());
                    }
                }
            }
        }
    }

    #[test]
    fn play_in_ones_own_spotify_goes_on_for_everyone() {
        for seed in 1..=20 {
            let mut stage = Stage::playing(Delays::USUAL, seed);
            stage.host.by_hand(Command::Pause, stage.now);
            stage.run(4_000);
            stage.member.by_hand(Command::Resume, stage.now);
            stage.run(6_000);
            assert_eq!(stage.wishes, [Wish::Resume], "seed {seed}");
            assert!(stage.host.is_playing(), "seed {seed}");
            assert_eq!(stage.sync(), Sync::InSync, "seed {seed}");
            assert!(stage.drift() <= 300, "seed {seed}: {}", stage.drift());
        }
    }

    #[test]
    fn another_song_in_ones_own_spotify_is_for_everyone() {
        type Before = fn(&mut Stage);
        let while_it_plays: Before = |_| {};
        let while_it_is_paused: Before = |stage| stage.host.by_hand(Command::Pause, stage.now);
        let after_a_break: Before = |stage| stage.member.by_hand(Command::Pause, stage.now);
        for (what, before) in [
            ("music", while_it_plays),
            ("a paused room", while_it_is_paused),
            ("a break", after_a_break),
        ] {
            for seed in 1..=20 {
                let mut stage = Stage::playing(Delays::USUAL, seed);
                before(&mut stage);
                stage.run(4_000);
                stage.forget();
                stage.member.by_hand(play(7), stage.now);
                stage.run(8_000);
                let case = format!("{what}, seed {seed}");
                assert_eq!(stage.wishes, [Wish::Play(song(7))], "{case}");
                assert_eq!(stage.host.song(), Some(&song(7)), "{case}");
                assert_eq!(stage.member.song(), Some(&song(7)), "{case}");
                assert_eq!(stage.sync(), Sync::InSync, "{case}");
                assert!(stage.drift() <= 300, "{case}: {}", stage.drift());
                let mut sent = stage.member.commands.iter();
                let restarts = sent.any(|c| matches!(c, Command::Play { .. }));
                assert!(!restarts, "{case}: it starts once, not twice");
            }
        }
    }

    #[test]
    fn whoever_picks_two_songs_in_a_row_gets_the_second() {
        for gap_ms in [300, 700, 1_200, 2_000, 3_000] {
            for seed in 1..=10 {
                let mut stage = Stage::playing(Delays::USUAL, seed);
                stage.member.by_hand(play(7), stage.now);
                stage.run(gap_ms);
                stage.member.by_hand(play(8), stage.now);
                stage.run(9_000);
                let case = format!("{gap_ms} ms, seed {seed}");
                assert_eq!(stage.host.song(), Some(&song(8)), "{case}");
                assert_eq!(stage.member.song(), Some(&song(8)), "{case}");
                assert_eq!(stage.sync(), Sync::InSync, "{case}");
            }
        }
    }

    #[test]
    fn anyone_can_play_the_first_song() {
        let mut stage = Stage::new(Delays::USUAL, 18);
        stage.host.by_hand(Command::Pause, stage.now);
        stage.member.by_hand(Command::Pause, stage.now);
        stage.run(3_000);
        stage.member.by_hand(play(7), stage.now);
        stage.run(8_000);
        assert_eq!(stage.host.song(), Some(&song(7)));
        assert_eq!(stage.sync(), Sync::InSync);
    }

    #[test]
    fn play_after_a_break_goes_on_for_everyone_if_the_room_is_paused() {
        for host_moved_on in [false, true] {
            let mut stage = Stage::playing(Delays::USUAL, 21);
            stage.member.by_hand(Command::Pause, stage.now);
            stage.run(3_000);
            if host_moved_on {
                stage.host.by_hand(play(2), stage.now);
                stage.run(1_000);
            }
            stage.host.by_hand(Command::Pause, stage.now);
            stage.run(3_000);
            stage.member.by_hand(Command::Resume, stage.now);
            stage.run(8_000);
            assert_eq!(stage.wishes, [Wish::Resume], "moved on {host_moved_on}");
            assert!(stage.host.is_playing(), "moved on {host_moved_on}");
            assert_eq!(stage.member.song(), stage.host.song());
            assert_eq!(stage.sync(), Sync::InSync, "moved on {host_moved_on}");
        }
    }

    #[test]
    fn next_after_a_break_is_for_everyone_too() {
        for seed in 1..=10 {
            let mut stage = Stage::playing(Delays::USUAL, seed);
            stage.host.upcoming = [song(2).uri, song(3).uri].into();
            stage.member.upcoming = [song(11).uri].into();
            stage.member.by_hand(Command::Pause, stage.now);
            stage.run(3_000);
            stage.member.skip(stage.now);
            stage.run(8_000);
            assert_eq!(stage.wishes, [Wish::Next], "seed {seed}");
            assert_eq!(stage.member.song(), Some(&song(2)), "seed {seed}");
            assert_eq!(stage.sync(), Sync::InSync, "seed {seed}");
        }
    }

    #[test]
    fn what_the_room_cannot_play_is_only_for_oneself() {
        // On another speaker, something may have started by itself.
        for is_podcast in [true, false] {
            let mut stage = Stage::playing(Delays::USUAL, 19);
            let uri = match is_podcast {
                true => "spotify:episode:1".to_string(),
                false => song(7).uri,
            };
            stage.member.add_song(Song {
                uri: uri.clone(),
                ..song(7)
            });
            if !is_podcast {
                stage.member.device = Some("car".to_string());
            }
            let position_ms = 0;
            stage
                .member
                .by_hand(Command::Play { uri, position_ms }, stage.now);
            stage.run(6_000);
            assert_eq!(stage.wishes, [], "podcast {is_podcast}");
            assert_eq!(stage.host.song(), Some(&song(1)));
            assert_eq!(stage.sync(), Sync::SteppedOut, "podcast {is_podcast}");
        }
    }

    #[test]
    fn a_slow_spotify_asks_for_nothing() {
        let slow = Delays {
            play: (500, 7_000),
            other: (150, 5_000),
            push: (80, 2_500),
            clock_error: 0,
        };
        for seed in 1..=1_000 {
            let mut stage = Stage::playing(Delays::USUAL, seed);
            stage.member.delays = slow;
            let mut dice = Dice::new(seed + 9_000);
            for _ in 0..8 {
                let command = match dice.between((0, 4)) {
                    0 => Command::Pause,
                    1 => Command::Resume,
                    2 => Command::Seek {
                        position_ms: dice.between((0, 15_000)),
                    },
                    _ => play(dice.between((1, 6)) as u8),
                };
                stage.host.by_hand(command, stage.now);
                stage.run(dice.between((200, 6_000)));
            }
            assert_eq!(stage.wishes, [], "seed {seed}");
        }
    }

    #[test]
    fn another_release_of_the_song_is_no_wish() {
        let mut stage = Stage::playing(Delays::USUAL, 20);
        let release = Song {
            uri: "spotify:track:1b".to_string(),
            ..song(1)
        };
        stage.member.add_song(release.clone());
        // Spotify notices only now that it has another one here.
        let mut own = stage.member.own(stage.now);
        own.song = Some(release);
        stage.follower.observe(own, stage.now);
        assert_eq!(stage.follower.take_wish(), None);
        assert_eq!(stage.sync(), Sync::InSync);
    }

    #[test]
    fn whoever_may_not_control_does_not_move_the_others() {
        for is_refusing in [false, true] {
            let mut stage = Stage::without_controls(is_refusing);
            // The room stays where it is, and so do we.
            let position_ms = 22_000;
            stage
                .member
                .by_hand(Command::Seek { position_ms }, stage.now);
            stage.run(5_000);
            assert_eq!(stage.sync(), Sync::InSync, "refusing {is_refusing}");
            assert!(stage.drift() <= 300, "refusing {is_refusing}");
        }
    }

    #[test]
    fn whoever_may_not_control_skips_only_for_themselves() {
        for is_refusing in [false, true] {
            let mut stage = Stage::without_controls(is_refusing);
            stage.host.upcoming = [song(2).uri].into();
            stage.member.upcoming = [song(11).uri].into();
            stage.member.skip(stage.now);
            stage.run(5_000);
            assert_eq!(stage.sync(), Sync::SteppedOut, "refusing {is_refusing}");
            assert_eq!(stage.member.song(), Some(&song(11)));
            assert_eq!(stage.host.song(), Some(&song(1)));
            // From then on they have a Spotify of their own.
            stage.everyone_controls = true;
            stage.is_refusing = false;
            stage.host.by_hand(play(4), stage.now);
            stage.run(3_000);
            stage.forget();
            stage.wishes.clear();
            stage.member.by_hand(play(7), stage.now);
            stage.run(4_000);
            assert_eq!(stage.wishes, [], "refusing {is_refusing}");
            assert_eq!(stage.host.song(), Some(&song(4)));
        }
    }

    #[test]
    fn a_pause_of_ones_own_is_not_for_the_others() {
        let mut stage = Stage::playing(Delays::USUAL, 14);
        stage.member.by_hand(Command::Pause, stage.now);
        stage.run(4_000);
        assert_eq!(stage.wishes, []);
        assert!(stage.host.is_playing());
        assert_eq!(stage.sync(), Sync::SteppedOut);
    }

    #[test]
    fn crossfade_skips_nothing_for_the_others() {
        for has_more in [true, false] {
            for seed in 1..=10 {
                let mut stage = Stage::playing(Delays::USUAL, seed);
                stage.host.upcoming = (2..=5).map(|n| song(n).uri).collect();
                stage.member.crossfade_ms = 8_000;
                if has_more {
                    stage.member.upcoming = (11..=20).map(|n| song(n).uri).collect();
                }
                stage
                    .host
                    .by_hand(Command::Seek { position_ms: 9_000 }, stage.now);
                stage.run(70_000);
                let case = format!("more {has_more}, seed {seed}");
                assert_eq!(stage.wishes, [], "{case}");
                assert_eq!(stage.host.song(), Some(&song(3)), "{case}");
                assert_eq!(stage.member.song(), Some(&song(3)), "{case}");
                assert_eq!(stage.sync(), Sync::InSync, "{case}");
            }
        }
    }

    #[test]
    fn another_speaker_is_no_wish() {
        for (from_ms, to_ms) in [(8_000, 20_000), (20_000, 0)] {
            let mut stage = Stage::playing(Delays::USUAL, 16);
            let position_ms = from_ms;
            stage.host.by_hand(Command::Seek { position_ms }, stage.now);
            stage.run(4_000);
            // It takes a moment until Spotify knows where in the song the new one is.
            stage.member.device = Some("speaker".to_string());
            let position_ms = to_ms;
            stage
                .member
                .by_hand(Command::Seek { position_ms }, stage.now);
            stage.run(4_000);
            assert_eq!(stage.wishes, [], "{from_ms} to {to_ms}");
            assert_eq!(stage.sync(), Sync::InSync, "{from_ms} to {to_ms}");
            assert!(stage.drift() <= 300, "{from_ms} to {to_ms}");
        }
    }

    #[test]
    fn waking_up_is_no_wish() {
        for seed in 1..=10 {
            let mut stage = Stage::playing(Delays::USUAL, seed);
            // The laptop sleeps for 12 seconds. The room goes on, and nobody follows it.
            for _ in 0..1_200 {
                stage.now += STEP_MS;
                stage.host.step(stage.now);
            }
            stage.member.stutter(12_000, stage.now);
            stage.run(6_000);
            assert_eq!(stage.wishes, [], "seed {seed}");
            assert_eq!(stage.sync(), Sync::InSync, "seed {seed}");
            assert!(stage.drift() <= 300, "seed {seed}: {}", stage.drift());
        }
    }

    /// Not a guess but a measurement: `cargo test --lib how_far_apart -- --nocapture`.
    #[test]
    fn how_far_apart_two_people_are() {
        let mut drifts = Vec::new();
        let (mut apart_ms, mut played_ms) = (0, 0);
        for seed in 1..=60 {
            let error = Dice::new(seed + 77).between((-60, 60));
            let delays = Delays {
                clock_error: error,
                ..Delays::USUAL
            };
            let mut stage = Stage::new(delays, seed);
            stage.host.delays.clock_error = -error / 2;
            stage.host.by_hand(play(1), stage.now);
            stage.host.upcoming = (2..=9).map(|n| song(n).uri).collect();
            stage.run(4_000);
            stage.forget();
            stage
                .host
                .by_hand(Command::Seek { position_ms: 1_000 }, stage.now);
            stage.run(70_000);
            stage.host.by_hand(Command::Pause, stage.now);
            stage.run(5_000);
            stage.host.by_hand(Command::Resume, stage.now);
            stage.run(20_000);
            stage.host.skip(stage.now);
            stage.run(60_000);
            played_ms += 155_000;
            apart_ms += stage.apart_ms;
            drifts.extend(stage.drifts.iter().map(|drift| drift.abs()));
        }
        drifts.sort_unstable();
        let at = |percent: usize| drifts[(drifts.len() - 1) * percent / 100];
        println!(
            "half of the time within {} ms, 90% within {} ms, 99% within {} ms; \
             different songs {:.1}% of the time",
            at(50),
            at(90),
            at(99),
            100.0 * apart_ms as f64 / played_ms as f64,
        );
        assert!(at(50) <= 150, "{}", at(50));
        assert!(at(90) <= 300, "{}", at(90));
        assert!(apart_ms * 100 < played_ms * 3, "{apart_ms} of {played_ms}");
    }
}
