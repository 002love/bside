use std::collections::HashSet;

use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use serde::{Serialize, de::DeserializeOwned};

use super::Database;
use super::cache_sync::DisjointTable;

impl Database {
    /// Reads a JSON value stored under `key`. Missing keys and values that no longer
    /// deserialize into `T` both yield `Ok(None)` so callers can fall back to defaults.
    pub fn get_setting_json<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()?;
        Ok(raw.and_then(|s| serde_json::from_str(&s).ok()))
    }

    pub fn set_setting_json<T: Serialize>(&self, key: &str, value: &T) -> Result<()> {
        let json = serde_json::to_string(value)?;
        self.with_disjoint_write(DisjointTable::Auxiliary, |conn| {
            conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value
                 WHERE value <> excluded.value",
                params![key, json],
            )?;
            Ok(())
        })
    }

    /// Replaces the stored set of the account's own Liked Songs in one transaction. Most syncs find
    /// nothing new, and those write nothing.
    pub fn replace_liked_tracks(&self, uris: &[String], synced_at_ms: i64) -> Result<()> {
        let stored = self.liked_track_uris()?;
        let new: HashSet<&String> = uris.iter().collect();
        if stored.len() == new.len() && new.iter().all(|uri| stored.contains(*uri)) {
            return Ok(());
        }
        self.with_data_write_tx(|db| {
            db.conn.execute("DELETE FROM own_liked_tracks", [])?;
            let mut stmt = db.conn.prepare(
                "INSERT OR IGNORE INTO own_liked_tracks (track_uri, synced_at_ms) VALUES (?1, ?2)",
            )?;
            for uri in uris {
                stmt.execute(params![uri, synced_at_ms])?;
            }
            Ok(())
        })
    }

    /// Notes songs that were saved or taken out here. Says how many of them that changed.
    pub fn change_liked_tracks(&self, uris: &[String], saved: bool, now_ms: i64) -> Result<usize> {
        self.with_data_write_tx(|db| {
            let mut changed = 0;
            for uri in uris {
                changed += match saved {
                    true => db.conn.execute(
                        "INSERT OR IGNORE INTO own_liked_tracks (track_uri, synced_at_ms) VALUES (?1, ?2)",
                        params![uri, now_ms],
                    )?,
                    false => db.conn.execute(
                        "DELETE FROM own_liked_tracks WHERE track_uri = ?1",
                        params![uri],
                    )?,
                };
            }
            Ok(changed)
        })
    }

    /// The ones among `uris` that are in Liked Songs.
    pub fn liked_among(&self, uris: &[String]) -> Result<HashSet<String>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT 1 FROM own_liked_tracks WHERE track_uri = ?1")?;
        let mut liked = HashSet::new();
        for uri in uris {
            if stmt.exists([uri])? {
                liked.insert(uri.clone());
            }
        }
        Ok(liked)
    }

    pub fn liked_track_uris(&self) -> Result<HashSet<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT track_uri FROM own_liked_tracks")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = HashSet::new();
        for uri in rows {
            out.insert(uri?);
        }
        Ok(out)
    }
}
