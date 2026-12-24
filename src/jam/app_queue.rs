//! The queue of somebody's Spotify app, and which of its songs everyone knows about already.

use std::collections::HashMap;

use crate::spotify::PlayerQueueItem;

/// While another device takes over, Spotify may show no queue for a while.
const FORGET_AFTER_MS: i64 = 60_000;

#[derive(Debug, Default)]
pub struct AppQueue {
    /// When Spotify last had the song in its queue.
    known: HashMap<String, i64>,
}

impl AppQueue {
    /// Everyone knows about this song, wherever it came from.
    pub fn know(&mut self, uri: &str, now: i64) {
        self.known.insert(uri.to_string(), now);
    }

    pub fn knows(&self, uri: &str) -> bool {
        self.known.contains_key(uri)
    }

    /// Spotify plays the song now. If it is queued once more after this, somebody wants it again.
    pub fn started(&mut self, uri: &str) {
        self.known.remove(uri);
    }

    /// Takes in what Spotify has queued now, and returns what nobody was told about. That stays
    /// so until [`Self::know`].
    pub fn news<'a>(
        &mut self,
        queued: &'a [PlayerQueueItem],
        now: i64,
    ) -> Vec<&'a PlayerQueueItem> {
        for track in queued {
            if let Some(seen_at_ms) = self.known.get_mut(&track.uri) {
                *seen_at_ms = now;
            }
        }
        self.known
            .retain(|_, seen_at_ms| now - *seen_at_ms < FORGET_AFTER_MS);
        let mut news: Vec<&PlayerQueueItem> = Vec::new();
        for track in queued {
            if !self.knows(&track.uri) && !news.iter().any(|new| new.uri == track.uri) {
                news.push(track);
            }
        }
        news
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue(songs: &[&str]) -> Vec<PlayerQueueItem> {
        let song = |uri: &&str| PlayerQueueItem {
            uri: uri.to_string(),
            name: uri.to_string(),
            artist_name: String::new(),
            album_name: None,
            cover_url: None,
            duration_ms: None,
            item_type: "track".to_string(),
        };
        songs.iter().map(song).collect()
    }

    #[test]
    fn a_song_is_news_until_everyone_knows() {
        let mut app = AppQueue::default();
        let uris = |news: Vec<&PlayerQueueItem>| -> Vec<String> {
            news.into_iter().map(|track| track.uri.clone()).collect()
        };
        app.know("one", 0);
        let songs = queue(&["one", "two", "two", "three"]);
        assert_eq!(uris(app.news(&songs, 1_000)), ["two", "three"]);
        app.know("two", 1_000);
        assert_eq!(uris(app.news(&songs, 2_000)), ["three"]);
        app.know("three", 2_000);

        // Another device takes over and shows no queue for a while.
        assert_eq!(app.news(&[], 30_000).len(), 0);
        assert_eq!(app.news(&songs, 40_000).len(), 0);
        // Whoever queues a song again after it played wants to hear it again.
        app.started("two");
        assert_eq!(uris(app.news(&songs, 41_000)), ["two"]);
        assert_eq!(app.news(&[], 41_000 + FORGET_AFTER_MS).len(), 0);
        assert_eq!(app.news(&songs, 42_000 + FORGET_AFTER_MS).len(), 3);
    }
}
