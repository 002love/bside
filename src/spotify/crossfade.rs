//! Where Spotify goes on to the next song before the current one is over.
//!
//! There are two reasons for that, and only one is announced. A planned mix (DJ, Automix, a mixed
//! playlist) comes with the player state: see [`planned_end_ms`]. The Crossfade setting does not.
//! The state gives the full length, and then the next song simply starts up to 12 seconds early.
//! So bside asks the account for the setting, and because not every device follows it, also
//! watches how early the songs really end on each device.

use std::collections::HashMap;

use librespot_protocol::player::ProvidedTrack;

use super::player::{PlayerSnapshot, RepeatMode};

/// The setting ends at 12 seconds, and what we hear of it is a little late.
pub const MAX_CROSSFADE_MS: i64 = 13_000;
/// Songs without a crossfade do not end to the millisecond either.
const NOISE_MS: i64 = 700;
/// If a song seems to have played on this long after its end, the computer slept.
const OVERTIME_MS: i64 = 3_000;
/// How close two songs have to be to have ended equally early.
const SAME_MS: i64 = 600;
/// A song that starts this soon after a command was asked for.
const BY_HAND_MS: i64 = 5_000;

/// The full length of a track. If a mix is planned, the player state announces less.
pub(super) fn full_duration_ms(track: &ProvidedTrack, announced_ms: i64) -> i64 {
    metadata_ms(track, "duration").unwrap_or(0).max(announced_ms)
}

/// Where the next song comes in if a mix is planned. The player state then gives the place where
/// the fade starts as the song's length.
pub(super) fn planned_end_ms(
    track: &ProvidedTrack,
    next: Option<&ProvidedTrack>,
    announced_ms: i64,
) -> Option<i64> {
    let full_ms = full_duration_ms(track, announced_ms);
    if announced_ms <= 0 || full_ms - announced_ms < NOISE_MS {
        return None;
    }
    // The DJ sometimes lets the next song in only at the end of the fade.
    let fade_ms = metadata_ms(track, "audio.fade_out_duration").unwrap_or(0);
    let overlap_ms = next
        .and_then(|next| metadata_ms(next, "audio.fade_overlap"))
        .unwrap_or(fade_ms);
    Some((announced_ms + (fade_ms - overlap_ms).max(0)).min(full_ms))
}

/// How much of its beginning a planned mix left out, if the song starts at `position_ms`. The same
/// song starts at 0 if somebody picks it.
pub(super) fn skipped_intro_ms(track: &ProvidedTrack, position_ms: i64) -> i64 {
    metadata_ms(track, "audio.fade_in_start_time")
        .filter(|intro_ms| *intro_ms <= position_ms)
        .unwrap_or(0)
}

fn metadata_ms(track: &ProvidedTrack, key: &str) -> Option<i64> {
    let ms = track.metadata.get(key)?.trim().parse().ok()?;
    (ms > 0).then_some(ms)
}

/// What we know about the crossfade of the account and its devices.
#[derive(Debug, Default)]
pub struct Crossfade {
    setting_ms: Option<i64>,
    devices: HashMap<String, Device>,
    /// What Spotify said last, if it was playing.
    before: Option<Playing>,
    by_hand_at_ms: Option<i64>,
}

#[derive(Debug, Default)]
struct Device {
    /// How early the last song ended.
    last_ms: Option<i64>,
    /// How early songs end, once two in a row agree.
    known_ms: Option<i64>,
}

#[derive(Debug)]
struct Playing {
    device_id: String,
    uri: String,
    next_uri: Option<String>,
    duration_ms: i64,
    position_ms: i64,
    at_ms: i64,
    speed: f64,
    /// Whether a planned mix ends the song, not the setting.
    is_planned: bool,
}

impl Playing {
    fn read(snapshot: &PlayerSnapshot) -> Option<Self> {
        let is_running = snapshot.is_playing && !snapshot.is_paused && !snapshot.is_buffering;
        let track = snapshot.track.as_ref().filter(|_| is_running)?;
        Some(Self {
            device_id: snapshot.active_device_id.clone()?,
            uri: track.uri.clone(),
            next_uri: snapshot.queue_next.first().map(|next| next.uri.clone()),
            duration_ms: snapshot.duration_ms,
            position_ms: snapshot.position_ms,
            at_ms: snapshot.position_timestamp_ms,
            speed: snapshot.playback_speed,
            is_planned: snapshot.plays_until_ms.is_some(),
        })
    }

    fn started_at_ms(&self) -> i64 {
        self.at_ms - (self.position_ms as f64 / self.speed) as i64
    }

    /// How much of the song was left when `next` started, if Spotify went on by itself.
    fn left_ms(&self, next: &Playing) -> Option<i64> {
        let went_on = self.device_id == next.device_id
            && self.uri != next.uri
            && self.next_uri.as_ref() == Some(&next.uri)
            && self.duration_ms > 0
            && !self.is_planned;
        let played_ms = ((next.started_at_ms() - self.at_ms) as f64 * self.speed) as i64;
        let left_ms = self.duration_ms - self.position_ms - played_ms;
        (went_on && (-OVERTIME_MS..=MAX_CROSSFADE_MS).contains(&left_ms))
            .then_some(if left_ms < NOISE_MS { 0 } else { left_ms })
    }
}

impl Crossfade {
    /// What the account's setting says, 0 if it is off. A new answer is worth more than what the
    /// devices did under the old one.
    pub fn set_setting(&mut self, crossfade_ms: Option<i64>) {
        if self.setting_ms != crossfade_ms {
            self.setting_ms = crossfade_ms;
            self.devices.clear();
        }
    }

    /// Somebody asked for another song, so the current one will not end by itself.
    pub fn changed_by_hand(&mut self, now_ms: i64) {
        self.by_hand_at_ms = Some(now_ms);
    }

    /// Learns from what Spotify says and adds where the song will end. Returns whether the last
    /// song ended at another place than expected.
    pub fn observe(&mut self, snapshot: &mut PlayerSnapshot) -> bool {
        let now = Playing::read(snapshot);
        let left_ms = self.before.as_ref().zip(now.as_ref()).and_then(|(before, now)| {
            let since_command_ms = now.started_at_ms() - self.by_hand_at_ms.unwrap_or(i64::MIN / 2);
            before.left_ms(now).filter(|_| since_command_ms > BY_HAND_MS)
        });
        let mut is_surprise = false;
        if let (Some(now), Some(left_ms)) = (&now, left_ms) {
            is_surprise = (self.crossfade_ms(&now.device_id) - left_ms).abs() > SAME_MS;
            let device = self.devices.entry(now.device_id.clone()).or_default();
            if let Some(last_ms) = device.last_ms.replace(left_ms)
                && (last_ms - left_ms).abs() <= SAME_MS
            {
                device.known_ms = Some((last_ms + left_ms) / 2);
            }
        }
        // A song that still loads has not started, so the one before it is what we go on from.
        if !(snapshot.is_playing && snapshot.is_buffering) {
            self.before = now;
        }
        self.predict(snapshot);
        is_surprise
    }

    /// Adds where the song will end, unless a planned mix says so already.
    pub fn predict(&self, snapshot: &mut PlayerSnapshot) {
        let is_song = |item_type: &str| item_type == "track";
        let fades = snapshot.repeat_mode != RepeatMode::Track
            && snapshot.track.as_ref().is_some_and(|track| is_song(&track.item_type))
            && snapshot.queue_next.first().is_some_and(|next| is_song(&next.item_type));
        if snapshot.plays_until_ms.is_some() || !fades {
            return;
        }
        let crossfade_ms = snapshot
            .active_device_id
            .as_deref()
            .map_or(0, |device_id| self.crossfade_ms(device_id));
        if crossfade_ms > 0 && snapshot.duration_ms > 2 * crossfade_ms {
            snapshot.plays_until_ms = Some(snapshot.duration_ms - crossfade_ms);
        }
    }

    /// The crossfade we expect on a device, 0 for none.
    fn crossfade_ms(&self, device_id: &str) -> i64 {
        let known_ms = self.devices.get(device_id).and_then(|device| device.known_ms);
        known_ms.or(self.setting_ms).unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::player::{PlayerQueueItem, PlayerTrack};

    const LENGTH_MS: i64 = 200_000;

    /// `track` starts at `at_ms`, with `next` to follow.
    fn starts(track: &str, next: &str, at_ms: i64) -> PlayerSnapshot {
        PlayerSnapshot {
            connected: true,
            active_device_id: Some("laptop".to_string()),
            is_playing: true,
            position_timestamp_ms: at_ms,
            duration_ms: LENGTH_MS,
            track: Some(PlayerTrack {
                uri: track.to_string(),
                name: track.to_string(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms: LENGTH_MS,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            queue_next: vec![PlayerQueueItem {
                uri: next.to_string(),
                name: next.to_string(),
                artist_name: String::new(),
                album_name: None,
                cover_url: None,
                duration_ms: Some(LENGTH_MS),
                item_type: "track".to_string(),
            }],
            ..PlayerSnapshot::default()
        }
    }

    /// Plays songs in a row, each `early_ms` before the last one is over, and gives where the
    /// last of them is expected to end.
    fn after(crossfade: &mut Crossfade, early_ms: &[i64]) -> Option<i64> {
        let mut at_ms = 1_000_000;
        let mut snapshot = starts("0", "1", at_ms);
        crossfade.observe(&mut snapshot);
        for (index, early_ms) in early_ms.iter().enumerate() {
            at_ms += LENGTH_MS - early_ms;
            snapshot = starts(&(index + 1).to_string(), &(index + 2).to_string(), at_ms);
            crossfade.observe(&mut snapshot);
        }
        snapshot.plays_until_ms
    }

    #[test]
    fn two_songs_in_a_row_tell_the_crossfade() {
        assert_eq!(after(&mut Crossfade::default(), &[]), None);
        assert_eq!(after(&mut Crossfade::default(), &[5_100]), None);
        assert_eq!(after(&mut Crossfade::default(), &[5_100, 4_900]), Some(195_000));
        // The last ones are too far apart to say anything new.
        assert_eq!(after(&mut Crossfade::default(), &[5_000, 5_000, 9_000]), Some(195_000));
        assert_eq!(after(&mut Crossfade::default(), &[5_000, 5_000, 9_000, 9_000]), Some(191_000));
        // Songs that play to the end, or are left long before it, are no crossfade.
        assert_eq!(after(&mut Crossfade::default(), &[-300, 200]), None);
        assert_eq!(after(&mut Crossfade::default(), &[60_000, 60_000]), None);
        assert_eq!(after(&mut Crossfade::default(), &[5_000, 5_000, 100, -500]), None);
    }

    #[test]
    fn a_song_somebody_picked_or_skipped_tells_nothing() {
        // Next, twice at the same place near the end.
        let mut skipping = Crossfade::default();
        let mut at_ms = 1_000_000;
        for song in 0..4 {
            let mut snapshot = starts(&song.to_string(), &(song + 1).to_string(), at_ms);
            skipping.observe(&mut snapshot);
            assert_eq!(snapshot.plays_until_ms, None);
            at_ms += LENGTH_MS - 5_000;
            skipping.changed_by_hand(at_ms - 300);
        }

        // Not the song that was up next.
        let mut picking = Crossfade::default();
        for song in 0..4 {
            let at_ms = 1_000_000 + song * (LENGTH_MS - 5_000);
            let mut snapshot = starts(&song.to_string(), "another", at_ms);
            picking.observe(&mut snapshot);
            assert_eq!(snapshot.plays_until_ms, None);
        }
    }

    #[test]
    fn pauses_and_jumps_do_not_count_as_playing() {
        let mut crossfade = Crossfade::default();
        let mut at_ms = 1_000_000;
        let mut end = None;
        for song in 0..3 {
            let mut snapshot = starts(&song.to_string(), &(song + 1).to_string(), at_ms);
            crossfade.observe(&mut snapshot);
            end = snapshot.plays_until_ms;
            // Paused at 1:00 for a minute, then moved to 2:00.
            let mut paused = snapshot.clone();
            paused.is_playing = false;
            paused.is_paused = true;
            paused.position_ms = 60_000;
            paused.position_timestamp_ms = at_ms + 60_000;
            crossfade.observe(&mut paused);
            let mut resumed = snapshot.clone();
            resumed.position_ms = 120_000;
            resumed.position_timestamp_ms = at_ms + 120_000 + song * 1_000;
            crossfade.observe(&mut resumed);
            at_ms = resumed.position_timestamp_ms + LENGTH_MS - 120_000 - 8_000;
        }
        assert_eq!(end, Some(192_000));
    }

    #[test]
    fn a_song_that_loads_first_is_not_missed() {
        let mut crossfade = Crossfade::default();
        let mut end = None;
        for song in 0..3 {
            let at_ms = 1_000_000 + song * (LENGTH_MS - 5_000);
            let mut loading = starts(&song.to_string(), &(song + 1).to_string(), at_ms);
            loading.is_buffering = true;
            crossfade.observe(&mut loading);
            let mut playing = starts(&song.to_string(), &(song + 1).to_string(), at_ms + 100);
            crossfade.observe(&mut playing);
            end = playing.plays_until_ms;
        }
        assert_eq!(end, Some(195_000));
    }

    #[test]
    fn a_computer_that_slept_teaches_nothing() {
        let mut crossfade = Crossfade::default();
        crossfade.set_setting(Some(5_000));
        assert_eq!(after(&mut crossfade, &[-3_600_000, -3_600_000]), Some(195_000));
    }

    #[test]
    fn every_device_has_its_own() {
        let mut crossfade = Crossfade::default();
        assert_eq!(after(&mut crossfade, &[6_000, 6_000]), Some(194_000));
        let mut speaker = starts("a", "b", 5_000_000);
        speaker.active_device_id = Some("speaker".to_string());
        crossfade.observe(&mut speaker);
        assert_eq!(speaker.plays_until_ms, None);
        let mut laptop = starts("a", "b", 5_000_000);
        crossfade.observe(&mut laptop);
        assert_eq!(laptop.plays_until_ms, Some(194_000));
    }

    #[test]
    fn the_setting_counts_until_a_device_shows_otherwise() {
        let mut crossfade = Crossfade::default();
        crossfade.set_setting(Some(8_000));
        assert_eq!(after(&mut crossfade, &[]), Some(192_000));
        assert_eq!(after(&mut crossfade, &[0]), Some(192_000));
        assert_eq!(after(&mut crossfade, &[0, 0]), None);
        // The same answer again changes nothing, a new one is worth more than what we saw before.
        crossfade.set_setting(Some(8_000));
        assert_eq!(after(&mut crossfade, &[]), None);
        crossfade.set_setting(Some(3_000));
        assert_eq!(after(&mut crossfade, &[]), Some(197_000));
        crossfade.set_setting(Some(0));
        assert_eq!(after(&mut crossfade, &[]), None);
    }

    #[test]
    fn a_surprise_is_told() {
        let mut crossfade = Crossfade::default();
        crossfade.set_setting(Some(0));
        let mut play = |song: i64, at_ms: i64| {
            crossfade.observe(&mut starts(&song.to_string(), &(song + 1).to_string(), at_ms))
        };
        assert!(!play(0, 1_000_000));
        assert!(!play(1, 1_200_100), "played to the end");
        assert!(play(2, 1_390_100), "10 seconds early");
        assert!(play(3, 1_580_100), "still not expected");
        assert!(!play(4, 1_770_100), "as the last two");
    }

    #[test]
    fn some_songs_are_played_to_the_end() {
        let mut crossfade = Crossfade::default();
        crossfade.set_setting(Some(5_000));
        let end_of = |change: fn(&mut PlayerSnapshot)| {
            let mut snapshot = starts("a", "b", 1_000_000);
            change(&mut snapshot);
            crossfade.predict(&mut snapshot);
            snapshot.plays_until_ms
        };
        assert_eq!(end_of(|_| {}), Some(195_000));
        assert_eq!(end_of(|s| s.queue_next.clear()), None, "nothing comes after it");
        assert_eq!(end_of(|s| s.repeat_mode = RepeatMode::Track), None);
        assert_eq!(end_of(|s| s.duration_ms = 9_000), None, "too short");
        assert_eq!(
            end_of(|s| s.track.as_mut().unwrap().item_type = "episode".to_string()),
            None,
            "a podcast"
        );
        assert_eq!(
            end_of(|s| s.plays_until_ms = Some(170_000)),
            Some(170_000),
            "a planned mix goes first"
        );
    }

    #[test]
    fn a_planned_mix_teaches_nothing_about_the_setting() {
        let mut crossfade = Crossfade::default();
        for song in 0..4 {
            let at_ms = 1_000_000 + song * (LENGTH_MS - 5_000);
            let mut snapshot = starts(&song.to_string(), &(song + 1).to_string(), at_ms);
            if song < 3 {
                snapshot.plays_until_ms = Some(195_000);
            }
            crossfade.observe(&mut snapshot);
            if song == 3 {
                assert_eq!(snapshot.plays_until_ms, None);
            }
        }
    }

    fn mixed(metadata: &[(&str, &str)]) -> ProvidedTrack {
        ProvidedTrack {
            metadata: metadata
                .iter()
                .map(|(key, value)| (key.to_string(), value.to_string()))
                .collect(),
            ..ProvidedTrack::default()
        }
    }

    #[test]
    fn a_planned_mix_is_read_from_the_player_state() {
        let song = mixed(&[
            ("duration", "166609"),
            ("audio.fade_out_start_time", "163719"),
            ("audio.fade_out_duration", "2890"),
        ]);
        let next = mixed(&[("audio.fade_overlap", "2890")]);
        assert_eq!(full_duration_ms(&song, 163_719), 166_609);
        assert_eq!(planned_end_ms(&song, Some(&next), 163_719), Some(163_719));
        assert_eq!(planned_end_ms(&song, None, 163_719), Some(163_719));

        // The DJ may let the next song in only when this one has nearly faded out.
        let late = mixed(&[("audio.fade_overlap", "350")]);
        assert_eq!(planned_end_ms(&song, Some(&late), 163_719), Some(166_259));

        // Nothing is planned: the state gives the full length.
        assert_eq!(planned_end_ms(&song, Some(&next), 166_609), None);
        assert_eq!(planned_end_ms(&mixed(&[("duration", "166609")]), None, 166_600), None);
        // Neither is it if one of the lengths is missing.
        assert_eq!(planned_end_ms(&mixed(&[]), None, 166_609), None);
        assert_eq!(full_duration_ms(&mixed(&[]), 166_609), 166_609);
        assert_eq!(planned_end_ms(&song, None, 0), None);
        assert_eq!(full_duration_ms(&song, 0), 166_609);
    }
}
