use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use serde::{Serialize, de::DeserializeOwned};

use super::Database;
use super::cache_sync::DisjointTable;

/// Enough for months of listening, and a few megabytes at most.
const MAX_PAGES: i64 = 300;
/// Whoever was not looked at for this long may have changed completely.
const GOOD_FOR_MS: i64 = 30 * 24 * 60 * 60 * 1000;

impl Database {
    /// The page of an artist or album as Spotify described it last. Without an account it is the
    /// one of whoever was signed in last.
    pub fn library_page<T: DeserializeOwned>(
        &self,
        account: Option<&str>,
        uri: &str,
        now_ms: i64,
    ) -> Result<Option<T>> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM library_pages
                 WHERE uri = ?1 AND (?2 IS NULL OR account = ?2) AND saved_at_ms > ?3
                 ORDER BY saved_at_ms DESC LIMIT 1",
                params![uri, account, now_ms - GOOD_FOR_MS],
                |row| row.get(0),
            )
            .optional()?;
        Ok(raw.and_then(|raw| serde_json::from_str(&raw).ok()))
    }

    pub fn keep_library_page<T: Serialize>(
        &self,
        account: &str,
        uri: &str,
        page: &T,
        now_ms: i64,
    ) -> Result<()> {
        let json = serde_json::to_string(page)?;
        self.with_disjoint_write(DisjointTable::Auxiliary, |conn| {
            let run = |c: &rusqlite::Connection| -> Result<()> {
                c.execute(
                    "INSERT INTO library_pages (account, uri, value, saved_at_ms) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(account, uri) DO UPDATE
                     SET value = excluded.value, saved_at_ms = excluded.saved_at_ms",
                    params![account, uri, json, now_ms],
                )?;
                c.execute(
                    "DELETE FROM library_pages WHERE rowid IN (
                         SELECT rowid FROM library_pages ORDER BY saved_at_ms DESC LIMIT -1 OFFSET ?1
                     )",
                    params![MAX_PAGES],
                )?;
                Ok(())
            };
            if conn.is_autocommit() {
                let tx = conn.unchecked_transaction()?;
                run(&tx)?;
                tx.commit()?;
            } else {
                run(conn)?;
            }
            Ok(())
        })
    }

    pub fn forget_library_page(&self, uri: &str) -> Result<()> {
        self.with_disjoint_write(DisjointTable::Auxiliary, |conn| {
            conn.execute("DELETE FROM library_pages WHERE uri = ?1", params![uri])?;
            Ok(())
        })
    }

    pub fn forget_library_pages(&self) -> Result<()> {
        self.with_disjoint_write(DisjointTable::Auxiliary, |conn| {
            conn.execute("DELETE FROM library_pages", [])?;
            Ok(())
        })
    }
}
