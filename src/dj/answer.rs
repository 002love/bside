//! Reads from the player what the DJ answers.
//!
//! An answer arrives in pieces: the DJ says what it understood while the songs are still being
//! picked, then the player knows most of them, and all of them once the first one starts.

use crate::library::model::Song;
use crate::spotify::{
    DjNow, NamedUri, PlayerQueueItem, PlayerSnapshot, PlayerTrack, SPOTIFY_VOICE_CLIP_PREFIX, TrackSource,
};

/// The clip in which the DJ says what it understood.
const UNDERSTOOD_CLIP: &str = "spotify:media:0000000000000000000000";

pub(super) struct Answer {
    before: DjNow,
    has_begun: bool,
    pub says: Option<String>,
    pub songs: Vec<Song>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum News {
    Nothing,
    Some,
    /// That was all of it.
    Complete,
    /// Something else is playing now.
    Left,
}

impl Answer {
    /// `before` is the DJ right before the request, so that the last answer is not taken for the
    /// new one.
    pub fn to(before: DjNow) -> Self {
        Self {
            before,
            has_begun: false,
            says: None,
            songs: Vec::new(),
        }
    }

    pub fn read(&mut self, player: &PlayerSnapshot) -> News {
        let Some(dj) = &player.dj else {
            return match player.context.is_some() && player.is_playing {
                true => News::Left,
                false => News::Nothing,
            };
        };
        let track = player.track.as_ref();
        if !self.has_begun {
            let is_another = dj.mix != self.before.mix || dj.says != self.before.says;
            let is_understood = track.is_some_and(|track| track.uri == UNDERSTOOD_CLIP);
            if !dj.is_answer || !(is_another || is_understood || !self.before.is_answer) {
                return News::Nothing;
            }
            self.has_begun = true;
        }
        let mut has_news = false;
        if dj.says.is_some() && dj.says != self.says {
            self.says = dj.says.clone();
            has_news = true;
        }
        let songs = songs_of_mix(player);
        // Once the first songs have been played, the player only has the others.
        if !songs.is_empty() && songs != self.songs && !self.is_left_of_known(&songs) {
            self.songs = songs;
            has_news = true;
        }
        let has_names = self.songs.iter().all(|song| !song.name.starts_with("spotify:"));
        if track.is_some_and(|track| is_song(&track.uri)) && !self.songs.is_empty() && has_names {
            return News::Complete;
        }
        if has_news { News::Some } else { News::Nothing }
    }

    fn is_left_of_known(&self, songs: &[Song]) -> bool {
        let played = self.songs.len().saturating_sub(songs.len());
        let left = self.songs[played..].iter().map(|song| &song.uri);
        played > 0 && left.eq(songs.iter().map(|song| &song.uri))
    }
}

fn is_song(uri: &str) -> bool {
    !uri.starts_with(SPOTIFY_VOICE_CLIP_PREFIX)
}

/// The songs from the one that plays to where the DJ speaks again, without what somebody put into
/// the queue.
fn songs_of_mix(player: &PlayerSnapshot) -> Vec<Song> {
    let current = player
        .track
        .iter()
        .filter(|track| player.source != TrackSource::Queue && is_song(&track.uri))
        .map(song_of_track);
    let next = player.queue_next.iter().skip(player.queued);
    let next = next.map(|item| (is_song(&item.uri), item));
    let has_current = current.clone().next().is_some();
    current
        .chain(
            next.skip_while(|(is_song, _)| !has_current && !is_song)
                .take_while(|(is_song, _)| *is_song)
                .map(|(_, item)| song_of_item(item)),
        )
        .collect()
}

fn song_of_track(track: &PlayerTrack) -> Song {
    song(
        &track.uri,
        &track.name,
        track.artists.clone(),
        track.album.clone(),
        track.cover_url.clone(),
        track.duration_ms,
    )
}

fn song_of_item(item: &PlayerQueueItem) -> Song {
    let artists = match item.artists.is_empty() {
        true => vec![NamedUri {
            uri: String::new(),
            name: item.artist_name.clone(),
        }],
        false => item.artists.clone(),
    };
    let album = item.album_name.clone().map(|name| NamedUri {
        uri: item.album_uri.clone().unwrap_or_default(),
        name,
    });
    let duration_ms = item.duration_ms.unwrap_or(0);
    song(&item.uri, &item.name, artists, album, item.cover_url.clone(), duration_ms)
}

fn song(
    uri: &str,
    name: &str,
    artists: Vec<NamedUri>,
    album: Option<NamedUri>,
    cover_url: Option<String>,
    duration_ms: i64,
) -> Song {
    Song {
        uri: uri.to_string(),
        name: name.to_string(),
        artists,
        album,
        cover_url,
        duration_ms,
        explicit: false,
        playable: true,
        spotify_plays: None,
        added_at_ms: None,
        added_by: None,
        row_id: None,
        is_saved: false,
        listeners: Vec::new(),
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::spotify::{PlayerContext, dj_uri};

    pub fn dj(mix: &str, says: Option<&str>, is_answer: bool) -> DjNow {
        DjNow {
            listens: true,
            is_answer,
            mix: mix.to_string(),
            says: says.map(str::to_string),
        }
    }

    /// The player with a track and the ones after it, `clip:` for the voice of the DJ.
    pub fn playing(dj: DjNow, uris: &[&str]) -> PlayerSnapshot {
        let address = |uri: &str| match uri.strip_prefix("clip:") {
            Some(id) => format!("{SPOTIFY_VOICE_CLIP_PREFIX}{id}"),
            None => format!("spotify:track:{uri}"),
        };
        PlayerSnapshot {
            connected: true,
            is_playing: true,
            context: Some(PlayerContext {
                uri: dj_uri(),
                name: Some("DJ".to_string()),
                context_type: "dj".to_string(),
                image_url: None,
            }),
            dj: Some(dj),
            track: uris.first().map(|uri| PlayerTrack {
                uri: address(uri),
                name: format!("Song {uri}"),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms: 200_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            queue_next: uris
                .iter()
                .skip(1)
                .map(|uri| PlayerQueueItem {
                    uri: address(uri),
                    name: format!("Song {uri}"),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    const SILENCE: &str = "clip:0000000000000000000000";

    fn names(answer: &Answer) -> Vec<&str> {
        answer
            .songs
            .iter()
            .map(|song| song.uri.trim_start_matches("spotify:track:"))
            .collect()
    }

    #[test]
    fn an_answer_comes_in_pieces() {
        let before = dj("one", None, false);
        let mut answer = Answer::to(before.clone());
        assert_eq!(answer.read(&playing(before, &["old", "older"])), News::Nothing);

        let now = dj("two", Some("Got it."), true);
        assert_eq!(answer.read(&playing(now.clone(), &[SILENCE])), News::Some);
        assert_eq!(answer.says.as_deref(), Some("Got it."));
        assert_eq!(answer.read(&playing(now.clone(), &[SILENCE])), News::Nothing);

        // The queue on the page is not long enough for all of it.
        assert_eq!(answer.read(&playing(now.clone(), &[SILENCE, "clip:a", "a", "b"])), News::Some);
        assert_eq!(names(&answer), ["a", "b"]);
        assert_eq!(answer.read(&playing(now.clone(), &["clip:a", "a", "b", "c", "clip:c"])), News::Some);
        assert_eq!(names(&answer), ["a", "b", "c"]);
        assert_eq!(answer.read(&playing(now, &["a", "b", "c", "clip:c", "x"])), News::Complete);
        assert_eq!(names(&answer), ["a", "b", "c"]);
    }

    #[test]
    fn the_last_answer_is_not_the_new_one() {
        let last = dj("two", Some("Got it."), true);
        let mut answer = Answer::to(last.clone());
        assert_eq!(answer.read(&playing(last, &["a", "b", "clip:b"])), News::Nothing);
        assert_eq!(answer.says, None);
        let new = dj("three", Some("Something else then."), true);
        assert_eq!(answer.read(&playing(new, &["d", "e", "clip:e"])), News::Complete);
        assert_eq!(answer.says.as_deref(), Some("Something else then."));
    }

    #[test]
    fn songs_that_were_skipped_stay_in_the_answer() {
        let now = dj("two", None, true);
        let mut answer = Answer::to(dj("one", None, false));
        answer.read(&playing(now.clone(), &["clip:a", "a", "b", "c", "clip:c"]));
        assert_eq!(answer.read(&playing(now, &["b", "c", "clip:c"])), News::Complete);
        assert_eq!(names(&answer), ["a", "b", "c"]);
    }

    #[test]
    fn what_somebody_queued_is_not_from_the_dj() {
        let mut player = playing(dj("two", None, true), &["a", "mine", "b", "clip:b"]);
        player.queued = 1;
        let mut answer = Answer::to(dj("one", None, false));
        answer.read(&player);
        assert_eq!(names(&answer), ["a", "b"]);
    }

    #[test]
    fn somebody_can_play_something_else() {
        let mut answer = Answer::to(dj("one", None, false));
        let mut player = playing(dj("one", None, false), &["a"]);
        player.dj = None;
        assert_eq!(answer.read(&player), News::Left);
        player.context = None;
        assert_eq!(answer.read(&player), News::Nothing);
    }
}
