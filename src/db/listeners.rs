//! Who listens to a song, an artist, an album or a playlist. Skipped plays do not count.

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{params, params_from_iter};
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
}
