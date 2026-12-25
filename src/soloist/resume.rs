//! What was playing here before the player had to start again, so that it can go on.

use crate::spotify::{PlayRequest, PlayerSnapshot, RepeatMode, TrackSource, is_spotify_dj_context};

/// Later than this nobody waits for the music any more.
const WANTED_FOR_MS: i64 = 2 * 60_000;
/// How many songs come along if there is no playlist or album to go on in.
const SONGS_ALONG: usize = 20;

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

    /// Not if it took too long, or if the music went on somewhere else.
    pub fn is_wanted(&self, snap: &PlayerSnapshot, now_ms: i64) -> bool {
        now_ms - self.at_ms < WANTED_FOR_MS
            && (snap.active_device_id.is_none() || snap.active_device_id == self.play.device_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::{PlayerContext, PlayerQueueItem, PlayerTrack};

    const HERE: &str = "here";

    fn song(n: usize) -> String {
        format!("spotify:track:{n}")
    }

    fn next(uri: String) -> PlayerQueueItem {
        PlayerQueueItem {
            uri,
            name: String::new(),
            artist_name: String::new(),
            album_name: None,
            cover_url: None,
            duration_ms: None,
            item_type: "track".to_string(),
        }
    }

    fn playing() -> PlayerSnapshot {
        PlayerSnapshot {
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
}
