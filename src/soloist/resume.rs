//! What was playing here before the player had to start again, so that it can go on,
//! plus pure rules for automatically selecting the built-in player as the active device.

use super::protocol::SoloistPlaybackSnapshot;
use crate::spotify::{PlayRequest, PlayerSnapshot, RepeatMode, TrackSource, is_spotify_dj_context};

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

/// Whether another online, controllable Spotify Connect device (not `device_id`) is available.
pub(super) fn another_device_is_available(snap: &PlayerSnapshot, device_id: &str) -> bool {
    snap.devices
        .iter()
        .any(|d| d.id != device_id && !d.is_offline && !d.is_restricted)
}

/// Whether Soloist should automatically become the active playback device right after logging in.
///
/// - Never steals playback when another device is already active.
/// - Reclaims after a restart if Soloist was active before (even before `PlayerHub` reconnects).
/// - Once `PlayerHub` is connected, activates automatically whenever no other device is active.
pub(super) fn should_activate_on_login(
    snap: &PlayerSnapshot,
    device_id: &str,
    reclaim: bool,
) -> bool {
    if another_device_is_active(snap, device_id) {
        return false;
    }
    reclaim || snap.connected
}

/// Whether an already-running, inactive Soloist should automatically become active because no
/// device is active anywhere and Soloist is the only available device.
pub(super) fn should_activate_as_sole_device(snap: &PlayerSnapshot, device_id: &str) -> bool {
    snap.connected
        && snap.active_device_id.is_none()
        && !another_device_is_available(snap, device_id)
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Interrupted {
    pub play: PlayRequest,
    pub shuffle: bool,
    pub repeat_mode: RepeatMode,
    /// Goes into the queue again, in this order.
    pub queued: Vec<String>,
    at_ms: i64,
}

impl Interrupted {
    /// `None` if nothing is loaded on `device_id`.
    pub fn of(snap: &PlayerSnapshot, device_id: &str, now_ms: i64) -> Option<Self> {
        let track = snap.track.as_ref()?;
        if snap.active_device_id.as_deref() != Some(device_id) {
            return None;
        }
        let context = snap.context.as_ref();
        let is_dj =
            context.is_some_and(|it| is_spotify_dj_context(Some(&it.uri), Some(&it.context_type)));
        // A song from the queue is in no playlist, so there is no place to go on from.
        let context = context.filter(|_| is_dj || snap.source == TrackSource::Context);
        let play = PlayRequest {
            // The DJ always starts with something new.
            track_uri: (!is_dj).then(|| track.uri.clone()),
            position_ms: (!is_dj).then(|| snap.estimated_position_ms(now_ms)),
            context_uri: context.map(|it| it.uri.clone()),
            initially_paused: Some(!snap.is_playing || snap.is_paused),
            device_id: Some(device_id.to_string()),
            ..PlayRequest::default()
        };
        let queued = match context {
            Some(_) => snap.queued(),
            None => &snap.queue_next[..snap.queue_next.len().min(SONGS_ALONG)],
        };
        Some(Self {
            play,
            shuffle: snap.shuffle && !is_dj,
            repeat_mode: if is_dj {
                RepeatMode::Off
            } else {
                snap.repeat_mode
            },
            queued: queued.iter().map(|item| item.uri.clone()).collect(),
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
            play: PlayRequest {
                track_uri: Some(uri.to_string()),
                position_ms: Some(playback.estimated_position_ms(now_ms)),
                context_uri: None,
                initially_paused: Some(!playback.is_playing || playback.is_paused),
                device_id: Some(device_id.to_string()),
                ..PlayRequest::default()
            },
            shuffle: playback.shuffle,
            repeat_mode: playback.repeat_mode,
            queued: Vec::new(),
            at_ms: now_ms,
        })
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
    use crate::spotify::{PlayerContext, PlayerDevice, PlayerQueueItem, PlayerTrack};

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
            is_restricted,
            is_offline,
            supports_volume: true,
            volume_percent: 50,
            volume_raw: 32767,
            volume_steps: 64,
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
            queue_next: (1..40).map(|n| next(song(n))).collect(),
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
        assert!(it.shuffle);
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
        assert!(it.shuffle);
        assert_eq!(it.repeat_mode, RepeatMode::Track);

        let inactive = SoloistPlaybackSnapshot {
            is_active: false,
            ..paused
        };
        assert_eq!(Interrupted::of_soloist(&inactive, HERE, 6_000), None);
    }

    #[test]
    fn auto_activates_on_login_unless_another_device_is_active() {
        let disconnected = PlayerSnapshot::default();
        assert!(!should_activate_on_login(&disconnected, HERE, false));
        assert!(should_activate_on_login(&disconnected, HERE, true));

        let idle_connected = PlayerSnapshot {
            connected: true,
            devices: vec![device(HERE, false, false, false)],
            ..PlayerSnapshot::default()
        };
        assert!(should_activate_on_login(&idle_connected, HERE, false));

        // Even with another idle device present, nothing is active so claiming is safe.
        let other_idle = PlayerSnapshot {
            connected: true,
            devices: vec![
                device(HERE, false, false, false),
                device("phone", false, false, false),
            ],
            ..PlayerSnapshot::default()
        };
        assert!(should_activate_on_login(&other_idle, HERE, false));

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
        assert!(!should_activate_on_login(&other_active, HERE, false));
        assert!(!should_activate_on_login(&other_active, HERE, true));
    }

    #[test]
    fn auto_activates_when_soloist_becomes_the_only_available_device() {
        let only_here = PlayerSnapshot {
            connected: true,
            active_device_id: None,
            devices: vec![
                device(HERE, false, false, false),
                device("offline-phone", false, true, false),
                device("restricted-tv", false, false, true),
            ],
            ..PlayerSnapshot::default()
        };
        assert!(should_activate_as_sole_device(&only_here, HERE));

        let with_online_phone = PlayerSnapshot {
            connected: true,
            active_device_id: None,
            devices: vec![
                device(HERE, false, false, false),
                device("phone", false, false, false),
            ],
            ..PlayerSnapshot::default()
        };
        assert!(!should_activate_as_sole_device(&with_online_phone, HERE));

        let disconnected = PlayerSnapshot {
            connected: false,
            ..only_here
        };
        assert!(!should_activate_as_sole_device(&disconnected, HERE));
    }
}
