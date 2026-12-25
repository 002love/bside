//! Who listens to a song, an artist, an album or a playlist. Skipped plays do not count.

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{OptionalExtension, params, params_from_iter};
use serde::Serialize;

use super::Database;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListenedTo {
    Artist,
    Album,
    Playlist,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ListenedSong {
    pub uri: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Listener {
    pub user_uri: String,
    pub user_name: String,
    pub image_url: Option<String>,
    pub plays: i64,
    pub last_played_ms: i64,
    /// The song of it they play most.
    pub top_song: Option<ListenedSong>,
}

/// A song that friends played lately, with the ones who played it most first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FriendsSong {
    pub uri: String,
    pub name: String,
    /// All of them in one text, as Spotify writes it.
    pub artists: String,
    /// The one the address belongs to.
    pub artist_name: String,
    pub artist_uri: Option<String>,
    pub album_name: Option<String>,
    pub album_uri: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: i64,
    pub explicit: bool,
    pub listeners: Vec<String>,
}

/// So many songs that only one friend plays may stand in the list for each of them.
const ALONE_PER_FRIEND: usize = 2;
/// One record everybody plays must not fill the whole list.
const SONGS_PER_ARTIST: usize = 2;

/// More would not fit into one statement on old versions of SQLite.
const SONGS_AT_ONCE: usize = 500;

impl Database {
    /// The ones who play it most come first.
    pub fn query_listeners(&self, of: ListenedTo, uri: &str) -> Result<Vec<Listener>> {
        let which = match of {
            ListenedTo::Artist => "t.artist_uri = ?1",
            ListenedTo::Album => "t.album_uri = ?1",
            ListenedTo::Playlist => {
                "e.context_id IN (SELECT id FROM contexts WHERE context_uri = ?1)"
            }
        };
        let mut stmt = self.conn.prepare_cached(&format!(
            "
            SELECT u.user_uri, u.user_name, p.image_url, t.track_uri, t.track_name,
                   COUNT(*) AS plays, MAX(e.played_at_ms) AS last_played_ms
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            JOIN users u ON u.id = e.user_id
            LEFT JOIN friend_profiles p ON p.user_uri = u.user_uri
            WHERE {which} AND COALESCE(e.was_skipped, 0) = 0
            GROUP BY e.user_id, e.track_id
            ORDER BY plays DESC, last_played_ms DESC
            "
        ))?;
        let mut listeners: Vec<Listener> = Vec::new();
        let mut places: HashMap<String, usize> = HashMap::new();
        let mut rows = stmt.query(params![uri])?;
        while let Some(row) = rows.next()? {
            let user_uri: String = row.get(0)?;
            let (plays, last_played_ms): (i64, i64) = (row.get(5)?, row.get(6)?);
            if let Some(&place) = places.get(&user_uri) {
                let listener = &mut listeners[place];
                listener.plays += plays;
                listener.last_played_ms = listener.last_played_ms.max(last_played_ms);
                continue;
            }
            places.insert(user_uri.clone(), listeners.len());
            listeners.push(Listener {
                user_uri,
                user_name: row.get(1)?,
                image_url: row.get(2)?,
                plays,
                last_played_ms,
                top_song: Some(ListenedSong {
                    uri: row.get(3)?,
                    name: row.get(4)?,
                }),
            });
        }
        listeners.sort_by_key(|listener| {
            std::cmp::Reverse((listener.plays, listener.last_played_ms))
        });
        Ok(listeners)
    }

    /// The people who play each of the songs, the ones who play it most first. Songs nobody
    /// plays are missing.
    pub fn query_song_listeners(&self, uris: &[String]) -> Result<HashMap<String, Vec<String>>> {
        let mut listeners: HashMap<String, Vec<String>> = HashMap::new();
        for part in uris.chunks(SONGS_AT_ONCE) {
            let marks = vec!["?"; part.len()].join(",");
            let mut stmt = self.conn.prepare(&format!(
                "
                SELECT t.track_uri, u.user_uri
                FROM tracks t
                JOIN listen_events e ON e.track_id = t.id
                JOIN users u ON u.id = e.user_id
                WHERE t.track_uri IN ({marks}) AND COALESCE(e.was_skipped, 0) = 0
                GROUP BY t.id, e.user_id
                ORDER BY COUNT(*) DESC, MAX(e.played_at_ms) DESC
                "
            ))?;
            let mut rows = stmt.query(params_from_iter(part))?;
            while let Some(row) = rows.next()? {
                listeners.entry(row.get(0)?).or_default().push(row.get(1)?);
            }
        }
        Ok(listeners)
    }

    /// What friends played since `since_ms` and the account itself did not. Songs of several
    /// friends come first, then the ones somebody played most. No friend and no artist fills it alone.
    pub fn query_friends_songs(
        &self,
        since_ms: i64,
        self_uri: Option<&str>,
        limit: usize,
    ) -> Result<Vec<FriendsSong>> {
        let mut stmt = self.conn.prepare_cached(
            "
            SELECT e.track_id, u.user_uri, COUNT(*) AS plays, MAX(e.played_at_ms) AS last_ms
            FROM listen_events e
            JOIN users u ON u.id = e.user_id
            WHERE e.played_at_ms >= ?1 AND COALESCE(e.was_skipped, 0) = 0
            GROUP BY e.track_id, e.user_id
            ",
        )?;
        struct Played {
            people: Vec<(i64, i64, String)>,
            is_own: bool,
        }
        let mut songs: HashMap<i64, Played> = HashMap::new();
        let mut rows = stmt.query(params![since_ms])?;
        while let Some(row) = rows.next()? {
            let user_uri: String = row.get(1)?;
            let song = songs.entry(row.get(0)?).or_insert_with(|| Played {
                people: Vec::new(),
                is_own: false,
            });
            if self_uri.is_some_and(|own| own.eq_ignore_ascii_case(&user_uri)) {
                song.is_own = true;
            } else {
                song.people.push((row.get(2)?, row.get(3)?, user_uri));
            }
        }

        let mut ranked: Vec<(i64, Played)> = songs
            .into_iter()
            .filter(|(_, song)| !song.is_own && !song.people.is_empty())
            .collect();
        for (_, song) in &mut ranked {
            song.people.sort_by(|a, b| b.cmp(a));
        }
        ranked.sort_by_key(|(id, song)| {
            let plays: i64 = song.people.iter().map(|person| person.0).sum();
            let last_ms = song.people.iter().map(|person| person.1).max();
            std::cmp::Reverse((song.people.len(), plays, last_ms, *id))
        });

        let mut alone: HashMap<String, usize> = HashMap::new();
        let mut by_artist: HashMap<String, usize> = HashMap::new();
        let mut details = self.conn.prepare_cached(
            "
            SELECT track_uri, track_name, COALESCE(NULLIF(all_artists, ''), artist_name),
                   artist_name, NULLIF(artist_uri, ''), album_name, NULLIF(album_uri, ''),
                   NULLIF(cover_url, ''), COALESCE(duration_ms, 0), COALESCE(explicit, 0)
            FROM tracks
            WHERE id = ?1 AND item_type = 'track' AND track_uri LIKE 'spotify:track:%'
            ",
        )?;
        let mut found = Vec::new();
        for (id, song) in ranked {
            if found.len() == limit {
                break;
            }
            let listeners: Vec<String> =
                song.people.into_iter().map(|person| person.2).collect();
            let only = match listeners.as_slice() {
                [only] => Some(only.clone()),
                _ => None,
            };
            if let Some(only) = &only
                && alone.get(only) == Some(&ALONE_PER_FRIEND)
            {
                continue;
            }
            let song = details.query_row(params![id], |row| {
                Ok(FriendsSong {
                    uri: row.get(0)?,
                    name: row.get(1)?,
                    artists: row.get(2)?,
                    artist_name: row.get(3)?,
                    artist_uri: row.get(4)?,
                    album_name: row.get(5)?,
                    album_uri: row.get(6)?,
                    cover_url: row.get(7)?,
                    duration_ms: row.get(8)?,
                    explicit: row.get(9)?,
                    listeners,
                })
            });
            // A podcast has no place here.
            let Some(song) = song.optional()? else {
                continue;
            };
            let songs_by_them = by_artist.entry(song.artist_name.clone()).or_default();
            if *songs_by_them == SONGS_PER_ARTIST {
                continue;
            }
            *songs_by_them += 1;
            if let Some(only) = only {
                *alone.entry(only).or_default() += 1;
            }
            found.push(song);
        }
        Ok(found)
    }
}
