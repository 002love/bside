use anyhow::Result;
use rusqlite::{OptionalExtension, params};

use super::Database;

/// Pictures on the records of the DJ's moods. A mood has one at most.
impl Database {
    pub fn keep_mood_picture(&self, account: &str, mood: &str, id: &str, jpeg: &[u8]) -> Result<()> {
        self.conn.execute(
            "INSERT INTO mood_pictures (account, mood, id, jpeg) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(account, mood) DO UPDATE SET id = excluded.id, jpeg = excluded.jpeg",
            params![account, mood, id, jpeg],
        )?;
        Ok(())
    }

    pub fn mood_picture(&self, id: &str) -> Result<Option<Vec<u8>>> {
        let jpeg = self
            .conn
            .query_row(
                "SELECT jpeg FROM mood_pictures WHERE id = ?1 LIMIT 1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(jpeg)
    }

    pub fn forget_mood_picture(&self, account: &str, mood: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM mood_pictures WHERE account = ?1 AND mood = ?2",
            params![account, mood],
        )?;
        Ok(())
    }
}
