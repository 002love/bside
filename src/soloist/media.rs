//! Platform-neutral snapshot and commands for OS media integration
//! (macOS Now Playing / MediaPlayer, Windows SMTC, Linux MPRIS).

use crate::spotify::{PlayerSnapshot, RepeatMode};

use super::SoloistStateSnapshot;

/// Playback status for OS media controls while Soloist is active.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaPlaybackStatus {
    Playing,
    Buffering,
    Paused,
}

/// Metadata and live playback state of the built-in Soloist player, enriched with
/// [`PlayerSnapshot`] details (such as album title) when available.
#[derive(Debug, Clone, PartialEq)]
pub struct SystemMediaState {
    pub track_uri: String,
    pub title: String,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub status: MediaPlaybackStatus,
    pub duration_ms: i64,
    pub position_ms: i64,
    /// Local wall-clock epoch ms corresponding to `position_ms`.
    pub position_timestamp_ms: i64,
    pub playback_speed: f64,
    pub volume_percent: Option<u8>,
    pub shuffle: bool,
    pub repeat_mode: RepeatMode,
}

impl SystemMediaState {
    /// Builds the system media state from Soloist's live state, optionally enriched by
    /// `PlayerHub`'s snapshot when running locally.
    ///
    /// Returns `None` whenever Soloist is not the active player or has no loaded track,
    /// so bside releases OS media controls when music plays on another device (such as
    /// Spotify Desktop or a phone).
    pub fn from_snapshots(
        soloist: &SoloistStateSnapshot,
        hub: Option<&PlayerSnapshot>,
    ) -> Option<Self> {
        let pb = &soloist.playback;
        if pb.is_idle() {
            return None;
        }
        let track_uri = pb
            .track_uri
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())?
            .to_string();

        let hub_track = hub
            .and_then(|snap| snap.track.as_ref())
            .filter(|t| t.uri == track_uri);

        let title = pb
            .track_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                hub_track
                    .map(|t| t.name.trim())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or("bside")
            .to_string();

        let artists: Vec<String> = if !pb.artists_list.is_empty() {
            pb.artists_list.clone()
        } else if let Some(track) = hub_track {
            let names: Vec<String> = track
                .artists
                .iter()
                .map(|a| a.name.trim())
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            if !names.is_empty() {
                names
            } else if !track.all_artists.trim().is_empty() {
                vec![track.all_artists.trim().to_string()]
            } else {
                Vec::new()
            }
        } else if let Some(artists) = pb
            .artists
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            vec![artists.to_string()]
        } else {
            Vec::new()
        };

        let album = pb
            .album_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                hub_track
                    .and_then(|t| t.album.as_ref())
                    .map(|a| a.name.trim())
                    .filter(|s| !s.is_empty())
            })
            .map(str::to_string);

        let cover_url = pb
            .cover_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                hub_track
                    .and_then(|t| t.cover_url.as_deref())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .map(str::to_string);

        let duration_ms = if pb.duration_ms > 0 {
            pb.duration_ms
        } else {
            hub_track.map_or(0, |t| t.duration_ms.max(0))
        };

        let status = if pb.is_paused {
            MediaPlaybackStatus::Paused
        } else if pb.is_buffering {
            MediaPlaybackStatus::Buffering
        } else {
            MediaPlaybackStatus::Playing
        };

        let forgets_the_intro = hub.filter(|_| hub_track.is_some()).is_some_and(|snap| {
            let at_ms = pb.position_timestamp_ms.max(snap.position_timestamp_ms);
            snap.forgets_the_intro(pb.estimated_position_ms(at_ms), at_ms)
        });
        let (position_ms, position_timestamp_ms, playback_speed) = if pb.position_timestamp_ms > 0
            && !forgets_the_intro
        {
            (
                pb.position_ms.max(0),
                pb.position_timestamp_ms,
                if pb.playback_speed > 0.0 {
                    pb.playback_speed
                } else {
                    1.0
                },
            )
        } else if let Some(snap) = hub.filter(|_| hub_track.is_some()) {
            (
                snap.position_ms.max(0),
                snap.position_timestamp_ms,
                if snap.playback_speed > 0.0 {
                    snap.playback_speed
                } else {
                    1.0
                },
            )
        } else {
            (pb.position_ms.max(0), 0, 1.0)
        };

        Some(Self {
            track_uri,
            title,
            artists,
            album,
            cover_url,
            status,
            duration_ms,
            position_ms,
            position_timestamp_ms,
            playback_speed,
            volume_percent: pb.volume_percent,
            shuffle: pb.shuffle,
            repeat_mode: pb.repeat_mode,
        })
    }

    /// Estimated playback position at `now_ms`, advancing only while playing.
    pub fn estimated_position_ms(&self, now_ms: i64) -> i64 {
        let base = if self.status == MediaPlaybackStatus::Playing && self.position_timestamp_ms > 0
        {
            let elapsed = (now_ms - self.position_timestamp_ms).max(0) as f64;
            let speed = if self.playback_speed > 0.0 {
                self.playback_speed
            } else {
                1.0
            };
            self.position_ms
                .saturating_add((elapsed * speed) as i64)
                .max(0)
        } else {
            self.position_ms.max(0)
        };
        if self.duration_ms > 0 {
            base.min(self.duration_ms)
        } else {
            base
        }
    }

    pub fn artist_display(&self) -> String {
        self.artists.join(", ")
    }

    /// Returns whether two media states differ in any non-position field (or jumped
    /// in playback position beyond normal elapsed drift).
    pub fn materially_differs(&self, previous: &Self, now_ms: i64, position_tolerance_ms: i64) -> bool {
        if self.track_uri != previous.track_uri
            || self.title != previous.title
            || self.artists != previous.artists
            || self.album != previous.album
            || self.cover_url != previous.cover_url
            || self.status != previous.status
            || self.duration_ms != previous.duration_ms
            || (self.playback_speed - previous.playback_speed).abs() > 0.01
            || self.volume_percent != previous.volume_percent
            || self.shuffle != previous.shuffle
            || self.repeat_mode != previous.repeat_mode
        {
            return true;
        }
        let expected = previous.estimated_position_ms(now_ms);
        let actual = self.estimated_position_ms(now_ms);
        (actual - expected).abs() > position_tolerance_ms
    }
}

/// Playback commands received from the operating system (media keys, Control Center,
/// Windows SMTC, Linux MPRIS).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaCommand {
    Play,
    Pause,
    TogglePlayPause,
    Stop,
    Next,
    Previous,
    SeekTo(i64),
    SeekBy(i64),
    SetVolume(u8),
    SetShuffle(bool),
    SetRepeat(RepeatMode),
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::soloist::protocol::SoloistPlaybackSnapshot;
    use crate::spotify::{NamedUri, PlayerTrack};

    fn base_soloist() -> SoloistStateSnapshot {
        let mut snap = SoloistStateSnapshot::unavailable();
        snap.playback = SoloistPlaybackSnapshot {
            logged_in: true,
            is_active: true,
            status: "playing".to_string(),
            is_playing: true,
            is_paused: false,
            is_buffering: false,
            track_uri: Some("spotify:track:abc".to_string()),
            track_name: Some("Midnight City".to_string()),
            artists: Some("M83".to_string()),
            artists_list: vec!["M83".to_string()],
            album_name: None,
            cover_url: Some("https://i.scdn.co/image/cover1".to_string()),
            duration_ms: 243_000,
            position_ms: 10_000,
            position_timestamp_ms: 1_000_000,
            playback_speed: 1.0,
            volume_percent: Some(80),
            shuffle: false,
            smart_shuffle: None,
            repeat_mode: RepeatMode::Off,
            stream: None,
        };
        snap
    }

    #[test]
    fn inactive_or_idle_soloist_produces_no_media_state() {
        let mut snap = base_soloist();
        snap.playback.is_active = false;
        assert!(SystemMediaState::from_snapshots(&snap, None).is_none());

        let mut idle = base_soloist();
        idle.playback.status = "idle".to_string();
        assert!(SystemMediaState::from_snapshots(&idle, None).is_none());

        let mut no_track = base_soloist();
        no_track.playback.track_uri = None;
        assert!(SystemMediaState::from_snapshots(&no_track, None).is_none());
    }

    #[test]
    fn a_mix_that_left_out_the_intro_shows_the_place_spotify_knows() {
        let snap = base_soloist();
        let hub = |skipped_intro_ms: i64| PlayerSnapshot {
            is_playing: true,
            track: Some(PlayerTrack {
                uri: "spotify:track:abc".to_string(),
                name: "Midnight City".to_string(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms: 243_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            position_ms: 22_000,
            position_timestamp_ms: 1_000_000,
            skipped_intro_ms,
            ..PlayerSnapshot::default()
        };
        let place = |hub: &PlayerSnapshot| {
            SystemMediaState::from_snapshots(&snap, Some(hub)).unwrap().position_ms
        };
        assert_eq!(place(&hub(12_000)), 22_000);
        assert_eq!(place(&hub(0)), 10_000);
    }

    #[test]
    fn enriches_album_from_matching_player_hub_track_only() {
        let snap = base_soloist();
        let matching_hub = PlayerSnapshot {
            track: Some(PlayerTrack {
                uri: "spotify:track:abc".to_string(),
                name: "Midnight City".to_string(),
                artists: vec![NamedUri {
                    name: "M83".to_string(),
                    uri: "spotify:artist:1".to_string(),
                }],
                all_artists: "M83".to_string(),
                album: Some(NamedUri {
                    name: "Hurry Up, We're Dreaming".to_string(),
                    uri: "spotify:album:1".to_string(),
                }),
                cover_url: Some("https://i.scdn.co/image/hub".to_string()),
                duration_ms: 243_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            ..PlayerSnapshot::default()
        };
        let state = SystemMediaState::from_snapshots(&snap, Some(&matching_hub)).unwrap();
        assert_eq!(state.album.as_deref(), Some("Hurry Up, We're Dreaming"));
        assert_eq!(state.cover_url.as_deref(), Some("https://i.scdn.co/image/cover1"));

        let different_hub = PlayerSnapshot {
            track: Some(PlayerTrack {
                uri: "spotify:track:other".to_string(),
                name: "Other".to_string(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: Some(NamedUri {
                    name: "Wrong Album".to_string(),
                    uri: "spotify:album:2".to_string(),
                }),
                cover_url: None,
                duration_ms: 100_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            ..PlayerSnapshot::default()
        };
        let state = SystemMediaState::from_snapshots(&snap, Some(&different_hub)).unwrap();
        assert_eq!(state.album, None);
    }

    #[test]
    fn estimated_position_advances_only_while_playing() {
        let mut state = SystemMediaState::from_snapshots(&base_soloist(), None).unwrap();
        assert_eq!(state.estimated_position_ms(1_005_000), 15_000);
        assert_eq!(state.estimated_position_ms(2_000_000), 243_000);

        state.status = MediaPlaybackStatus::Paused;
        assert_eq!(state.estimated_position_ms(1_005_000), 10_000);

        state.status = MediaPlaybackStatus::Buffering;
        assert_eq!(state.estimated_position_ms(1_005_000), 10_000);
    }

    #[test]
    fn materially_differs_ignores_normal_playback_progression_but_catches_seeks() {
        let a = SystemMediaState::from_snapshots(&base_soloist(), None).unwrap();
        let mut b = a.clone();
        // 5 seconds later, Soloist reports position 15_100 ms (only 100 ms drift).
        b.position_ms = 15_100;
        b.position_timestamp_ms = 1_005_000;
        assert!(!b.materially_differs(&a, 1_005_000, 1_500));

        // User sought to 60_000 ms.
        b.position_ms = 60_000;
        assert!(b.materially_differs(&a, 1_005_000, 1_500));
    }
}
