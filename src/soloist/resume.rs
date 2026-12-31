//! What was playing here before the player had to start again, so that it can go on,
//! plus pure rules for reclaiming the built-in player after a restart.

use super::protocol::SoloistPlaybackSnapshot;
use crate::spotify::{PlayRequest, PlayerSnapshot, RepeatMode, ShuffleMode};

/// Later than this nobody waits for the music any more.
const WANTED_FOR_MS: i64 = 2 * 60_000;
/// How many songs come along if there is no playlist or album to go on in.
const SONGS_ALONG: usize = 20;

/// Whether another Spotify Connect device (not `device_id`) is currently active.
pub(super) fn another_device_is_active(snap: &PlayerSnapshot, device_id: &str) -> bool {
    snap.active_device_id
        .as_deref()
        .is_some_and(|active| active != device_id)
}

/// Whether Soloist should reclaim active playback right after logging in.
///
/// Only reclaims after a restart if Soloist was already active before it (`reclaim == true`),
/// and never steals playback when another device became active in the meantime.
pub(super) fn should_reclaim_on_login(
    snap: &PlayerSnapshot,
    device_id: &str,
    reclaim: bool,
) -> bool {
    reclaim && !another_device_is_active(snap, device_id)
}

/// What is left to do, given what the player holds after its restart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Step {
    Nothing,
    /// It is still loading.
    Wait,
    /// It holds the song, paused.
    PressPlay,
    /// It holds nothing, or another song, and has to be told what to play.
    Load,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Interrupted {
    /// The song that was on. `play` has none for the DJ.
    song: String,
    pub play: PlayRequest,
    pub shuffle: ShuffleMode,
    pub repeat_mode: RepeatMode,
    /// Goes into the queue again, in this order.
    pub queued: Vec<String>,
    at_ms: i64,
}

impl Interrupted {
    /// `None` if nothing is loaded on `device_id`.
    pub fn of(snap: &PlayerSnapshot, device_id: &str, now_ms: i64) -> Option<Self> {
        if snap.active_device_id.as_deref() != Some(device_id) {
            return None;
        }
        let play = PlayRequest {
            initially_paused: Some(!snap.is_playing || snap.is_paused),
            ..snap.going_on(device_id, now_ms)?
        };
        // The DJ always starts with something new.
        let is_dj = play.track_uri.is_none();
        let play_has_context = play.context_uri.is_some();
        let queued = snap.queue_next.iter()
            .filter(|item| !play_has_context || item.is_queued)
            .take(if play_has_context { usize::MAX } else { SONGS_ALONG })
            .map(|item| item.uri.clone())
            .collect();
        Some(Self {
            song: snap.track.as_ref()?.uri.clone(),
            play,
            shuffle: ShuffleMode::new(
                snap.shuffle && !is_dj,
                // Nothing goes with a song from the queue.
                snap.smart_shuffle && play_has_context,
            ),
            repeat_mode: if is_dj {
                RepeatMode::Off
            } else {
                snap.repeat_mode
            },
            queued,
            at_ms: now_ms,
        })
    }

    /// Fallback from Soloist's own local snapshot when `PlayerHub` has not caught up yet.
    pub fn of_soloist(
        playback: &SoloistPlaybackSnapshot,
        device_id: &str,
        now_ms: i64,
    ) -> Option<Self> {
        let uri = playback.track_uri.as_deref()?.trim();
        if uri.is_empty() || !playback.is_active {
            return None;
        }
        Some(Self {
            song: uri.to_string(),
            play: PlayRequest {
                track_uri: Some(uri.to_string()),
                position_ms: Some(playback.estimated_position_ms(now_ms)),
                context_uri: None,
                initially_paused: Some(!playback.is_playing || playback.is_paused),
                device_id: Some(device_id.to_string()),
                ..PlayRequest::default()
            },
            shuffle: ShuffleMode::new(playback.shuffle, false),
            repeat_mode: playback.repeat_mode,
            queued: Vec::new(),
            at_ms: now_ms,
        })
    }

    /// A player that starts again may load its last song by itself, and then it waits, paused.
    pub fn step(&self, playback: &SoloistPlaybackSnapshot) -> Step {
        let Some(song) = playback.track_uri.as_deref() else {
            return Step::Load;
        };
        let was_paused = self.play.initially_paused == Some(true);
        if was_paused || (playback.is_playing && !playback.is_buffering) {
            Step::Nothing
        } else if !playback.is_paused {
            Step::Wait
        } else if song == self.song {
            Step::PressPlay
        } else {
            Step::Load
        }
    }

    /// Not if it took too long, or if the music went on somewhere else.
    pub fn is_wanted(&self, snap: &PlayerSnapshot, now_ms: i64) -> bool {
        now_ms - self.at_ms < WANTED_FOR_MS
            && (snap.active_device_id.is_none() || snap.active_device_id == self.play.device_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::{PlayerContext, PlayerDevice, PlayerQueueItem, PlayerTrack, TrackSource};

    const HERE: &str = "here";

    fn song(n: usize) -> String {
        format!("spotify:track:{n}")
    }

    fn next(uri: String) -> PlayerQueueItem {
        PlayerQueueItem {
            uri,
            item_type: "track".to_string(),
            ..Default::default()
        }
    }

    fn device(id: &str, is_active: bool, is_offline: bool, is_restricted: bool) -> PlayerDevice {
        PlayerDevice {
            id: id.to_string(),
            name: id.to_string(),
            device_type: "computer".to_string(),
            is_active,
            is_private_session: false,
            is_social_connect: false,
            is_restricted,
            is_offline,
            supports_volume: true,
            volume_percent: 50,
            volume_raw: 32767,
            volume_steps: 64,
            is_soloist: false,
        }
    }

    fn playing() -> PlayerSnapshot {
        PlayerSnapshot {
            connected: true,
            active_device_id: Some(HERE.to_string()),
            is_playing: true,
            position_ms: 60_000,
            position_timestamp_ms: 1_000,
            duration_ms: 200_000,
            shuffle: true,
            repeat_mode: RepeatMode::Context,
            track: Some(PlayerTrack {
                uri: song(0),
                name: String::new(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms: 200_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            context: Some(PlayerContext {
                uri: "spotify:playlist:p".to_string(),
                name: None,
                context_type: "playlist".to_string(),
                image_url: None,
            }),
            queue_next: (1..40).map(|n| PlayerQueueItem { is_queued: n <= 2, ..next(song(n)) }).collect(),
            queued: 2,
            ..PlayerSnapshot::default()
        }
    }

    #[test]
    fn goes_on_in_the_playlist_at_the_same_place() {
        let it = Interrupted::of(&playing(), HERE, 6_000).unwrap();
        assert_eq!(it.play.context_uri.as_deref(), Some("spotify:playlist:p"));
        assert_eq!(it.play.track_uri, Some(song(0)));
        assert_eq!(it.play.position_ms, Some(65_000));
        assert_eq!(it.play.initially_paused, Some(false));
        assert_eq!(it.queued, [song(1), song(2)]);
        assert_eq!(it.shuffle, ShuffleMode::On);
        assert_eq!(it.repeat_mode, RepeatMode::Context);
    }

    #[test]
    fn a_paused_song_stays_paused() {
        let snap = PlayerSnapshot {
            is_playing: false,
            is_paused: true,
            ..playing()
        };
        let it = Interrupted::of(&snap, HERE, 6_000).unwrap();
        assert_eq!(it.play.initially_paused, Some(true));
        assert_eq!(it.play.position_ms, Some(60_000));
    }

    #[test]
    fn a_song_of_smart_shuffle_goes_on_in_its_playlist() {
        let snap = PlayerSnapshot {
            source: TrackSource::SmartShuffle,
            smart_shuffle: true,
            ..playing()
        };
        let it = Interrupted::of(&snap, HERE, 6_000).unwrap();
        assert_eq!(it.play.context_uri.as_deref(), Some("spotify:playlist:p"));
        assert_eq!(it.play.track_uri, Some(song(0)));
        assert_eq!(it.shuffle, ShuffleMode::Smart);
        assert_eq!(it.queued, [song(1), song(2)]);

        // Once it is off, Spotify would play another song there.
        let off = PlayerSnapshot { smart_shuffle: false, ..snap };
        let it = Interrupted::of(&off, HERE, 6_000).unwrap();
        assert_eq!(it.play.context_uri, None);
        assert_eq!(it.play.track_uri, Some(song(0)));
    }

    #[test]
    fn a_song_from_the_queue_takes_the_next_ones_along() {
        let snap = PlayerSnapshot {
            source: TrackSource::Queue,
            ..playing()
        };
        let it = Interrupted::of(&snap, HERE, 6_000).unwrap();
        assert_eq!(it.play.context_uri, None);
        assert_eq!(it.queued.len(), SONGS_ALONG);
        assert_eq!(it.queued[0], song(1));
    }

    #[test]
    fn a_player_that_holds_the_song_only_has_to_go_on() {
        let it = Interrupted::of(&playing(), HERE, 6_000).unwrap();
        let holds = |uri: Option<String>, status: &str| SoloistPlaybackSnapshot {
            status: status.to_string(),
            is_playing: matches!(status, "playing" | "buffering"),
            is_paused: status == "paused",
            is_buffering: status == "buffering",
            track_uri: uri,
            ..SoloistPlaybackSnapshot::default()
        };
        assert_eq!(it.step(&holds(Some(song(0)), "paused")), Step::PressPlay);
        assert_eq!(it.step(&holds(Some(song(0)), "playing")), Step::Nothing);
        assert_eq!(it.step(&holds(Some(song(0)), "buffering")), Step::Wait);
        assert_eq!(it.step(&holds(Some(song(0)), "")), Step::Wait);
        assert_eq!(it.step(&holds(None, "")), Step::Load);
        assert_eq!(it.step(&holds(Some(song(9)), "paused")), Step::Load);

        let paused = PlayerSnapshot { is_playing: false, is_paused: true, ..playing() };
        let it = Interrupted::of(&paused, HERE, 6_000).unwrap();
        assert_eq!(it.step(&holds(Some(song(0)), "paused")), Step::Nothing);
        assert_eq!(it.step(&holds(None, "")), Step::Load);
    }

    #[test]
    fn only_what_played_here_and_only_for_a_while() {
        assert_eq!(Interrupted::of(&playing(), "phone", 6_000), None);
        let it = Interrupted::of(&playing(), HERE, 6_000).unwrap();
        let nowhere = PlayerSnapshot::default();
        assert!(it.is_wanted(&nowhere, 7_000));
        assert!(it.is_wanted(&playing(), 7_000));
        assert!(!it.is_wanted(&nowhere, 6_000 + WANTED_FOR_MS));
        let on_the_phone = PlayerSnapshot {
            active_device_id: Some("phone".to_string()),
            ..playing()
        };
        assert!(!it.is_wanted(&on_the_phone, 7_000));
    }

    #[test]
    fn falls_back_to_local_soloist_playback_when_hub_is_behind() {
        let paused = SoloistPlaybackSnapshot {
            logged_in: true,
            is_active: true,
            status: "paused".to_string(),
            is_playing: false,
            is_paused: true,
            track_uri: Some(song(3)),
            duration_ms: 200_000,
            position_ms: 42_000,
            position_timestamp_ms: 1_000,
            shuffle: true,
            repeat_mode: RepeatMode::Track,
            ..SoloistPlaybackSnapshot::default()
        };
        let it = Interrupted::of_soloist(&paused, HERE, 6_000).unwrap();
        assert_eq!(it.play.track_uri, Some(song(3)));
        assert_eq!(it.play.position_ms, Some(42_000));
        assert_eq!(it.play.initially_paused, Some(true));
        assert_eq!(it.shuffle, ShuffleMode::On);
        assert_eq!(it.repeat_mode, RepeatMode::Track);

        let inactive = SoloistPlaybackSnapshot {
            is_active: false,
            ..paused
        };
        assert_eq!(Interrupted::of_soloist(&inactive, HERE, 6_000), None);
    }

    #[test]
    fn reclaims_on_login_only_after_restart_and_never_steals() {
        let disconnected = PlayerSnapshot::default();
        assert!(!should_reclaim_on_login(&disconnected, HERE, false));
        assert!(should_reclaim_on_login(&disconnected, HERE, true));

        let idle_connected = PlayerSnapshot {
            connected: true,
            devices: vec![device(HERE, false, false, false)],
            ..PlayerSnapshot::default()
        };
        // Cold start stays passive even when connected and idle.
        assert!(!should_reclaim_on_login(&idle_connected, HERE, false));
        // Restart from an active state reclaims cleanly.
        assert!(should_reclaim_on_login(&idle_connected, HERE, true));

        // Never steal from an active other device, even after a restart.
        let other_active = PlayerSnapshot {
            connected: true,
            active_device_id: Some("phone".to_string()),
            devices: vec![
                device("phone", true, false, false),
                device(HERE, false, false, false),
            ],
            ..PlayerSnapshot::default()
        };
        assert!(!should_reclaim_on_login(&other_active, HERE, false));
        assert!(!should_reclaim_on_login(&other_active, HERE, true));
    }
}
